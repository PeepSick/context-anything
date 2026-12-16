import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  ensurePrivateDir,
  getPaths,
  safePathWithin,
  validateProjectId,
  assertNoSymlinkInChain
} from './security.mjs';

const DEFAULT_LOCK_TIMEOUT_MS = 15_000;
const DEFAULT_STALE_MS = 30_000;
const RETRY_INTERVAL_MS = 15;
const UNPARSEABLE_GRACE_MS = 1_500;
const RECLAIM_LOCK_STALE_MS = 5_000;

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

export function projectLockPath(projectId) {
  const safeId = validateProjectId(projectId);
  const { locksDir } = getPaths();
  return safePathWithin(locksDir, `${safeId}.lock`);
}

function readLockMetadata(lockPath) {
  try {
    assertNoSymlinkInChain(lockPath);
    const st = fs.lstatSync(lockPath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const raw = fs.readFileSync(lockPath, 'utf8');
    if (!raw.trim()) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isLockMetadataStale(lockPath, staleMs) {
  let st;
  try {
    assertNoSymlinkInChain(lockPath);
    st = fs.lstatSync(lockPath);
  } catch {
    return false;
  }
  const meta = readLockMetadata(lockPath);
  if (!meta) {
    // Allow brief grace period so an atomic opener finishing writeFileSync/fsyncSync is never treated as stale
    return Date.now() - st.mtimeMs > Math.min(staleMs, UNPARSEABLE_GRACE_MS);
  }
  const acquiredAt = Date.parse(meta.acquiredAt || '');
  const ageMs = Number.isFinite(acquiredAt) ? Date.now() - acquiredAt : (Date.now() - st.mtimeMs);
  const sameHost = !meta.host || meta.host === os.hostname();
  if (sameHost && Number.isInteger(meta.pid)) {
    if (isProcessAlive(meta.pid)) {
      return false; // Never break a lock held by a live local process
    }
    return true; // Confirmed dead local process
  }
  return ageMs > staleMs;
}

function tryAtomicReclaimStaleLock(lockPath, reclaimLockPath, locksDir, staleMs) {
  const reclaimNonce = crypto.randomBytes(8).toString('hex');
  const reclaimPayload = JSON.stringify({
    pid: process.pid,
    nonce: reclaimNonce,
    acquiredAt: new Date().toISOString()
  });

  let reclaimAcquired = false;
  try {
    assertNoSymlinkInChain(reclaimLockPath, locksDir);
    const rfd = fs.openSync(reclaimLockPath, 'wx', 0o600);
    try {
      fs.writeFileSync(rfd, reclaimPayload, 'utf8');
      fs.fsyncSync(rfd);
    } finally {
      fs.closeSync(rfd);
    }
    reclaimAcquired = true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    // Recover abandoned reclaim mutex only if its holder died or exceeded grace window
    try {
      const rSt = fs.lstatSync(reclaimLockPath);
      const rMeta = readLockMetadata(reclaimLockPath);
      const rDead = rMeta && Number.isInteger(rMeta.pid) && !isProcessAlive(rMeta.pid);
      const rExpired = Date.now() - rSt.mtimeMs > RECLAIM_LOCK_STALE_MS;
      if (rDead || rExpired) {
        fs.unlinkSync(reclaimLockPath);
      }
    } catch {
      // Concurrent reclaimer finished
    }
    return false;
  }

  try {
    if (!fs.existsSync(lockPath)) return true;
    // Re-verify inside the serialized reclaim mutex that the lock is STILL stale
    // and was NOT just replaced by a live winner!
    if (isLockMetadataStale(lockPath, staleMs)) {
      fs.unlinkSync(lockPath);
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (reclaimAcquired) {
      try {
        const rmMeta = readLockMetadata(reclaimLockPath);
        if (rmMeta && rmMeta.nonce === reclaimNonce && rmMeta.pid === process.pid) {
          fs.unlinkSync(reclaimLockPath);
        }
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export function acquireNamedLock(lockName, { timeoutMs = DEFAULT_LOCK_TIMEOUT_MS, staleMs = DEFAULT_STALE_MS, operation = 'write' } = {}) {
  const safeName = validateProjectId(lockName);
  const { locksDir } = getPaths();
  ensurePrivateDir(locksDir);
  const lockPath = safePathWithin(locksDir, `${safeName}.lock`);
  const reclaimLockPath = safePathWithin(locksDir, `${safeName}.reclaim.lock`);
  const nonce = crypto.randomBytes(8).toString('hex');
  const payload = JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    nonce,
    operation,
    acquiredAt: new Date().toISOString()
  });

  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      assertNoSymlinkInChain(lockPath, locksDir);
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, payload, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      return { lockPath, nonce, pid: process.pid };
    } catch (err) {
      // Windows can transiently report EPERM/EACCES (or ENOENT) while another process releases the lock file.
      const transientWindowsRace = process.platform === 'win32' &&
        ['EPERM', 'EACCES', 'ENOENT'].includes(err.code);
      if (err.code !== 'EEXIST' && !transientWindowsRace) throw err;
      try {
        if (isLockMetadataStale(lockPath, staleMs)) {
          const reclaimed = tryAtomicReclaimStaleLock(lockPath, reclaimLockPath, locksDir, staleMs);
          if (reclaimed) continue;
        }
      } catch {
        // Retry cleanly on next loop
      }
      if (Date.now() >= deadline) {
        const holder = readLockMetadata(lockPath);
        const lockErr = new Error(
          `Could not acquire lock for "${safeName}" within ${timeoutMs}ms` +
          (holder ? ` (held by pid ${holder.pid} for ${holder.operation}).` : '.')
        );
        lockErr.code = 'LOCK_TIMEOUT';
        throw lockErr;
      }
      sleepSync(RETRY_INTERVAL_MS);
    }
  }
}

export function releaseNamedLock(lockHandle) {
  if (!lockHandle) return false;
  try {
    const meta = readLockMetadata(lockHandle.lockPath);
    if (meta && meta.nonce === lockHandle.nonce && meta.pid === lockHandle.pid) {
      fs.unlinkSync(lockHandle.lockPath);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function readLockOwner(lockPath) {
  return readLockMetadata(lockPath);
}

export function acquireProjectLock(projectId, opts = {}) {
  const safeId = validateProjectId(projectId);
  return acquireNamedLock(safeId, opts);
}

export function releaseProjectLock(lockHandle) {
  return releaseNamedLock(lockHandle);
}

export function cleanupAbandonedTempFiles(maxAgeMs = 60_000) {
  const { projectsDir, backupsDir } = getPaths();
  let removed = 0;
  for (const dir of [projectsDir, backupsDir]) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.tmp')) continue;
      const full = path.join(dir, entry);
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        const pidMatch = entry.match(/\.(\d+)\.[0-9a-f]+\.tmp$/);
        const pid = pidMatch ? Number(pidMatch[1]) : null;
        const deadOwner = pid ? !isProcessAlive(pid) : false;
        if (deadOwner || Date.now() - st.mtimeMs > maxAgeMs) {
          fs.unlinkSync(full);
          removed++;
        }
      } catch {
        // Ignore race
      }
    }
  }
  return removed;
}

const heldProjectLocks = new Map();

export function withProjectLock(projectId, operation, fn, opts = {}) {
  const safeId = validateProjectId(projectId);
  const heldDepth = heldProjectLocks.get(safeId) || 0;
  if (heldDepth > 0) {
    heldProjectLocks.set(safeId, heldDepth + 1);
    try {
      return fn();
    } finally {
      const nextDepth = (heldProjectLocks.get(safeId) || 1) - 1;
      if (nextDepth <= 0) heldProjectLocks.delete(safeId);
      else heldProjectLocks.set(safeId, nextDepth);
    }
  }
  const handle = acquireProjectLock(safeId, { ...opts, operation });
  heldProjectLocks.set(safeId, 1);
  try {
    return fn();
  } finally {
    heldProjectLocks.delete(safeId);
    releaseProjectLock(handle);
  }
}

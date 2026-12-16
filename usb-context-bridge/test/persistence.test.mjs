import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function runCliAsync(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [path.join(ROOT, 'cli.mjs'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`Exit ${code}: ${stderr || stdout}`));
    });
  });
}

test('persistence: 20 concurrent writers preserve every checkpoint & decision without data loss', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-conc-'));
  const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
  try {
    await runCliAsync(['init', '--id', 'conc-proj', '--name', 'Concurrent Project', '--repo', dataDir], env);

    const writers = [];
    for (let i = 0; i < 20; i++) {
      writers.push(
        runCliAsync(
          ['checkpoint', 'conc-proj', '--agent', `agent-${i}`, '--done', `step-${i}`, '--summary', `cp-${i}`],
          env
        )
      );
    }
    await Promise.all(writers);

    const { stdout } = await runCliAsync(['status', 'conc-proj', '--json'], env);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.project.checkpoints.length, 20);
    assert.equal(parsed.project.taskState.completedSteps.length, 20);
    const cpIds = new Set(parsed.project.checkpoints.map((c) => c.checkpointId));
    assert.equal(cpIds.size, 20);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('persistence: revision conflict, corrupted JSON isolation, stale lock recovery, live lock protection, legacy migration, encrypted backup', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-pers-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}`);
  const lock = await import(`../lib/lock.mjs?t=${Date.now()}`);

  try {
    core.createProject({ projectId: 'alpha', name: 'Alpha' });
    const p1 = core.loadProject('alpha');
    assert.equal(p1.revision, 1);

    // Optimistic revision check rejects stale revision
    core.updateProjectFields('alpha', { name: 'Alpha Rev2' }, { expectedRevision: 1 });
    assert.throws(
      () => core.updateProjectFields('alpha', { name: 'Stale Write' }, { expectedRevision: 1 }),
      /Revision conflict/
    );

    // Corrupted unrelated file must not break listProjects()
    fs.writeFileSync(path.join(core.getPaths().projectsDir, 'broken.json'), '{not-valid-json', 'utf8');
    const listed = core.listProjects({ includeCorrupted: true });
    assert.equal(listed.length, 2);
    assert.equal(listed.find((x) => x.projectId === 'broken').corrupted, true);
    assert.equal(listed.find((x) => x.projectId === 'alpha').corrupted, false);

    // Live lock is NOT broken; dead-PID stale lock IS recovered
    const lockFile = lock.projectLockPath('alpha');
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: 999999, host: os.hostname(), nonce: 'dead', acquiredAt: '2020-01-01T00:00:00.000Z' }),
      'utf8'
    );
    const handle = lock.acquireProjectLock('alpha', { timeoutMs: 1000 });
    lock.releaseProjectLock(handle);

    // Live lock held by current process must timeout instead of stealing lock
    const liveHandle = lock.acquireProjectLock('alpha', { timeoutMs: 500 });
    assert.throws(
      () => lock.acquireProjectLock('alpha', { timeoutMs: 150, staleMs: 10 }),
      /Could not acquire lock/
    );
    lock.releaseProjectLock(liveHandle);

    // Legacy v0.2.0 migration creates backup and preserves decisions/checkpoints
    const legacy = {
      schemaVersion: '1.0',
      projectId: 'legacy-v2',
      name: 'Legacy Project',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      userContext: { preferredLanguage: 'tr', codingStyle: 'Clean' },
      projectContext: { repoPath: '', stack: 'Node' },
      taskState: { objective: 'Migrate safely', status: 'IN_PROGRESS', completedSteps: ['init'], pendingSteps: [], blockers: [], nextAction: 'test' },
      decisions: [{ id: 'DEC-001', summary: 'Use ESM', selectedApproach: 'ESM', rationale: 'Standard' }],
      workingState: { branch: 'main', commitSha: '' },
      checkpoints: []
    };
    fs.writeFileSync(core.projectFilePath('legacy-v2'), JSON.stringify(legacy), 'utf8');
    const migrated = core.loadProject('legacy-v2');
    assert.equal(migrated.schemaVersion, '1.1');
    assert.equal(migrated.decisions.length, 1);
    assert.equal(fs.readdirSync(core.getPaths().backupsDir).length >= 1, true);

    // Encrypted backup + restore round-trip
    const backupRes = core.backupProject('alpha', { password: 'super-secret-passphrase' });
    assert.equal(backupRes.encrypted, true);
    const restored = core.restoreBackup(backupRes.backupFile, {
      strategy: 'new-project',
      password: 'super-secret-passphrase'
    });
    assert.equal(restored.project.name, 'Alpha Rev2');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('persistence: adversarial multiprocess stale-lock reclamation never deletes newly acquired live lock', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-reclaim-race-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const lockMod = await import(`../lib/lock.mjs?t=${Date.now()}`);
  const lockModuleUrl = new URL('../lib/lock.mjs', import.meta.url).href;

  try {
    const lockFile = lockMod.projectLockPath('race-proj');
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    // Seed an expired dead-PID stale lock so all child reclaimers race simultaneously
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: 999998, host: os.hostname(), nonce: 'stale-dead', acquiredAt: '2020-01-01T00:00:00.000Z' }),
      'utf8'
    );

    const counterFile = path.join(dataDir, 'counter.txt');
    fs.writeFileSync(counterFile, '0', 'utf8');

    const workerScript = `
      import fs from 'node:fs';
      import { acquireProjectLock, releaseProjectLock, readLockOwner } from ${JSON.stringify(lockModuleUrl)};
      const handle = acquireProjectLock('race-proj', { timeoutMs: 10000, staleMs: 500 });
      try {
        const before = Number(fs.readFileSync(${JSON.stringify(counterFile)}, 'utf8'));
        const sab = new SharedArrayBuffer(4);
        Atomics.wait(new Int32Array(sab), 0, 0, 25);
        const ownerMid = readLockOwner(handle.lockPath);
        if (!ownerMid || ownerMid.nonce !== handle.nonce || ownerMid.pid !== process.pid) {
          throw new Error('LIVE_LOCK_STOLEN_OR_DELETED: expected ' + handle.nonce + ', got ' + JSON.stringify(ownerMid));
        }
        fs.writeFileSync(${JSON.stringify(counterFile)}, String(before + 1), 'utf8');
      } finally {
        const released = releaseProjectLock(handle);
        if (!released) throw new Error('RELEASE_MISMATCH');
      }
    `;

    const workers = Array.from({ length: 10 }, () => new Promise((resolve, reject) => {
      const child = spawn('node', ['--input-type=module', '-e', workerScript], {
        env: { ...process.env, USB_CONTEXT_DIR: dataDir },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let stderr = '';
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Race worker exited ${code}: ${stderr}`));
      });
    }));

    await Promise.all(workers);
    assert.equal(Number(fs.readFileSync(counterFile, 'utf8')), 10);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { sanitizeRemoteUrl, sha256Text, assertNoSymlinkInChain } from './security.mjs';

const DEFAULT_GIT_TIMEOUT_MS = 4000;
const MAX_FINGERPRINT_FILES = 100;
const MAX_FILE_HASH_BYTES = 512 * 1024;

function runGit(repoPath, args, timeoutMs = DEFAULT_GIT_TIMEOUT_MS) {
  return execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: repoPath,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'C' }
  });
}

function resolveWorkspaceList(entries = []) {
  return entries
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean)
    .map((entry) => path.resolve(entry));
}

function isInsideAnyWorkspace(repoPath, workspaces) {
  const resolvedRepo = path.resolve(repoPath);
  return workspaces.some((base) => resolvedRepo === base || resolvedRepo.startsWith(base + path.sep));
}

export function isWorkspaceApproved(repoPath, approvedWorkspaces = []) {
  if (!repoPath) return false;
  const allowedWorkspacesEnv = process.env.USB_CONTEXT_ALLOWED_WORKSPACES || process.env.CONTEXT_ANYTHING_ALLOWED_WORKSPACES;
  const envAllowed = resolveWorkspaceList(
    allowedWorkspacesEnv
      ? allowedWorkspacesEnv.split(path.delimiter)
      : []
  );
  if (envAllowed.length > 0) {
    // USB_CONTEXT_ALLOWED_WORKSPACES (or its CONTEXT_ANYTHING_ALLOWED_WORKSPACES alias) is a hard boundary.
    return isInsideAnyWorkspace(repoPath, envAllowed);
  }
  const localApproved = resolveWorkspaceList(Array.isArray(approvedWorkspaces) ? approvedWorkspaces : []);
  if (localApproved.length > 0) return isInsideAnyWorkspace(repoPath, localApproved);
  return true; // No restriction configured
}

function hashFileBounded(fullPath) {
  try {
    const st = fs.lstatSync(fullPath);
    if (st.isSymbolicLink()) return 'SYMLINK';
    if (!st.isFile()) return 'NON_FILE';
    if (st.size > MAX_FILE_HASH_BYTES) return `OVERSIZED:${st.size}`;
    const buf = fs.readFileSync(fullPath);
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  } catch {
    return 'UNREADABLE';
  }
}

function hasGitEntry(dir) {
  let current = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(current, '.git'))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

export function inspectGitRepo(repoPath, {
  timeoutMs = DEFAULT_GIT_TIMEOUT_MS,
  relevantFiles = [],
  approvedWorkspaces = [],
  requireApproval = false,
  repoPathApproval = null,
  allowUnapproved = false
} = {}) {
  if (!repoPath || typeof repoPath !== 'string') {
    return { available: false, code: 'NO_REPO_PATH', reason: 'Repository path is not configured.' };
  }

  if (repoPathApproval === 'UNAPPROVED' && !allowUnapproved) {
    return {
      available: false,
      code: 'UNAPPROVED_IMPORTED_WORKSPACE',
      reason: `Imported repository path "${repoPath}" requires local approval (context-anything approve-repo <id>) or relocation (context-anything relocate <id> --repo <path>) before automatic Git inspection.`
    };
  }

  void requireApproval; // Workspace allowlists are always enforced when configured.
  if (!isWorkspaceApproved(repoPath, approvedWorkspaces)) {
    return {
      available: false,
      code: 'UNAPPROVED_WORKSPACE',
      reason: `Repository path "${repoPath}" is outside approved local workspaces (USB_CONTEXT_ALLOWED_WORKSPACES / CONTEXT_ANYTHING_ALLOWED_WORKSPACES / approvedWorkspaces).`
    };
  }

  try {
    assertNoSymlinkInChain(repoPath);
    if (!fs.existsSync(repoPath) || !fs.statSync(repoPath).isDirectory()) {
      return { available: false, code: 'MISSING_REPOSITORY', reason: `Directory not found: ${repoPath}` };
    }
  } catch (err) {
    return { available: false, code: 'MISSING_REPOSITORY', reason: err.message };
  }

  try {
    const inside = runGit(repoPath, ['rev-parse', '--is-inside-work-tree'], timeoutMs).trim();
    if (inside !== 'true') {
      return { available: false, code: 'NOT_GIT_REPO', reason: 'Path is not inside a Git working tree.' };
    }

    const repoRoot = fs.realpathSync(runGit(repoPath, ['rev-parse', '--show-toplevel'], timeoutMs).trim());
    const gitCommonDir = runGit(repoPath, ['rev-parse', '--git-common-dir'], timeoutMs).trim();
    let remoteUrl = '';
    try {
      remoteUrl = sanitizeRemoteUrl(runGit(repoPath, ['remote', 'get-url', 'origin'], timeoutMs).trim());
    } catch {
      remoteUrl = '';
    }
    const repoIdentity = sha256Text(remoteUrl || path.basename(repoRoot)).slice(0, 24);

    // A repository with no commits yet has no HEAD to resolve, but its branch name is known.
    let commitSha = '';
    try {
      commitSha = runGit(repoPath, ['rev-parse', '--verify', 'HEAD'], timeoutMs).trim();
    } catch {
      commitSha = 'UNBORN_HEAD';
    }
    const branchRaw = commitSha === 'UNBORN_HEAD'
      ? runGit(repoPath, ['symbolic-ref', '--short', 'HEAD'], timeoutMs).trim()
      : runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'], timeoutMs).trim();
    const detachedHead = branchRaw === 'HEAD';

    const statusRaw = runGit(repoPath, ['status', '--porcelain=v1'], timeoutMs).trimEnd();
    const statusLines = statusRaw ? statusRaw.split(/\r?\n/).filter(Boolean) : [];
    const stagedFiles = [];
    const unstagedFiles = [];
    const untrackedFiles = [];
    const changedPaths = new Set();

    for (const line of statusLines) {
      const x = line[0] || ' ';
      const y = line[1] || ' ';
      const filePart = line.slice(3).trim();
      const targetFile = filePart.includes(' -> ') ? filePart.split(' -> ').pop() : filePart;
      changedPaths.add(targetFile);
      if (x === '?' && y === '?') {
        untrackedFiles.push(targetFile);
      } else {
        if (x !== ' ' && x !== '?') stagedFiles.push(`${x}:${targetFile}`);
        if (y !== ' ' && y !== '?') unstagedFiles.push(`${y}:${targetFile}`);
      }
    }

    const sortedChanged = [...changedPaths].sort().slice(0, MAX_FINGERPRINT_FILES);
    const fileDigests = {};
    for (const rel of sortedChanged) {
      const full = path.resolve(repoRoot, rel);
      if (full.startsWith(repoRoot + path.sep)) {
        fileDigests[rel] = hashFileBounded(full);
      }
    }

    const worktreeFingerprint = sha256Text(JSON.stringify({
      commitSha,
      statusLines: statusLines.slice(0, MAX_FINGERPRINT_FILES),
      fileDigests
    })).slice(0, 32);

    const relevantFileFingerprints = {};
    for (const rf of (Array.isArray(relevantFiles) ? relevantFiles : []).slice(0, 50)) {
      if (typeof rf !== 'string' || !rf.trim()) continue;
      const full = path.resolve(repoRoot, rf);
      if (full.startsWith(repoRoot + path.sep) && fs.existsSync(full)) {
        relevantFileFingerprints[rf] = hashFileBounded(full);
      } else {
        relevantFileFingerprints[rf] = 'MISSING';
      }
    }

    let recentCommits = [];
    if (commitSha !== 'UNBORN_HEAD') {
      try {
        const logRaw = runGit(repoPath, ['log', '-n', '5', '--oneline'], timeoutMs).trimEnd();
        recentCommits = logRaw ? logRaw.split(/\r?\n/) : [];
      } catch {
        recentCommits = [];
      }
    }

    // Local tracking ref only (no network): tells how far behind HEAD was at the last fetch.
    let remoteBehind = null;
    try {
      remoteBehind = Number(runGit(repoPath, ['rev-list', '--count', 'HEAD..@{upstream}'], timeoutMs).trim());
    } catch {
      remoteBehind = null;
    }

    return {
      available: true,
      remoteBehind,
      repoPath,
      repoRoot,
      gitCommonDir,
      remoteUrl,
      repoIdentity,
      branch: branchRaw,
      detachedHead,
      commitSha,
      dirtyCount: statusLines.length,
      dirtyFiles: statusLines.slice(0, 50).map((l) => l.trim()),
      stagedFiles: stagedFiles.slice(0, 50),
      unstagedFiles: unstagedFiles.slice(0, 50),
      untrackedFiles: untrackedFiles.slice(0, 50),
      worktreeFingerprint,
      relevantFileFingerprints,
      recentCommits,
      checkedAt: new Date().toISOString(),
      verificationStatus: 'TOOL_OBSERVED'
    };
  } catch (err) {
    const isTimeout = err.code === 'ETIMEDOUT' || /ETIMEDOUT|timed out/i.test(err.message || '');
    const isMissingGit = err.code === 'ENOENT';
    // A folder with no .git anywhere above it is a plain project, not a broken or wrong workspace.
    if (/not a git repository/i.test(String(err.stderr || err.message || '')) && !hasGitEntry(repoPath)) {
      return { available: false, code: 'NOT_GIT_REPO', reason: 'This folder is not a Git repository.' };
    }
    return {
      available: false,
      code: isTimeout ? 'GIT_TIMEOUT' : isMissingGit ? 'GIT_UNAVAILABLE' : 'GIT_ERROR',
      reason: isTimeout
        ? `Git inspection timed out after ${timeoutMs}ms`
        : isMissingGit
          ? 'git executable not found on PATH'
          : err.message
    };
  }
}

export function reconcileProjectState(project, { timeoutMs = DEFAULT_GIT_TIMEOUT_MS, requireApproval = false, allowUnapproved = false } = {}) {
  const latestCp = project.checkpoints?.[project.checkpoints.length - 1] || null;
  const repoPath = project.projectContext?.repoPath || '';
  const repoPathApproval = project.projectContext?.repoPathApproval || null;
  const approvedWorkspaces = project.projectContext?.approvedWorkspaces || [];
  const relevantFiles = project.taskState?.relevantFiles || [];

  const liveGit = repoPath
    ? inspectGitRepo(repoPath, { timeoutMs, relevantFiles, approvedWorkspaces, requireApproval, repoPathApproval, allowUnapproved })
    : { available: false, code: 'NO_REPO_PATH', reason: 'Repository path is not configured.' };

  const notes = [];
  let status = 'UNVERIFIED';

  // Verify checkpoint chain integrity first
  if (latestCp?.integrity?.digest) {
    // Integrity already validated on load; still verify parent linkage
    const cps = project.checkpoints || [];
    for (let i = 1; i < cps.length; i++) {
      if (cps[i].parentCheckpointId && cps[i].parentCheckpointId !== cps[i - 1].checkpointId) {
        // Note: pruning can leave an earlier boundary, only flag if broken inside retained chain
        const found = cps.slice(0, i).some((c) => c.checkpointId === cps[i].parentCheckpointId);
        if (!found && i > 0 && project.migrationMeta === undefined) {
          notes.push(`Checkpoint parent chain boundary at ${cps[i].checkpointId}.`);
        }
      }
    }
  }

  if (project._integrityError) {
    return {
      projectId: project.projectId,
      status: 'INTEGRITY_FAILURE',
      notes: [project._integrityError],
      latestCheckpoint: latestCp ? summarizeCp(latestCp) : null,
      liveGit
    };
  }

  if (!repoPath) {
    status = latestCp ? 'READY_WITH_LIMITATIONS' : 'NO_CHECKPOINT';
    notes.push(
      latestCp
        ? 'No repository path configured; Git workspace verification was skipped.'
        : 'No checkpoint recorded and no repository path configured.'
    );
    return { projectId: project.projectId, status, notes, latestCheckpoint: latestCp ? summarizeCp(latestCp) : null, liveGit };
  }

  if (liveGit.code === 'NOT_GIT_REPO' && !latestCp?.workingState?.commitSha) {
    notes.push('NO_GIT: file changes cannot be verified automatically; check files and tests yourself.');
    return { projectId: project.projectId, status: 'NO_GIT', notes, latestCheckpoint: latestCp ? summarizeCp(latestCp) : null, liveGit };
  }

  if (!liveGit.available) {
    if (liveGit.code === 'UNAPPROVED_IMPORTED_WORKSPACE' || liveGit.code === 'UNAPPROVED_WORKSPACE') {
      status = 'UNVERIFIED';
    } else if (liveGit.code === 'MISSING_REPOSITORY') {
      status = 'MISSING_REPOSITORY';
    } else {
      status = 'WORKSPACE_MISMATCH';
    }
    notes.push('Local Git repository could not be verified; workspace checks are limited.');
    return { projectId: project.projectId, status, notes, latestCheckpoint: latestCp ? summarizeCp(latestCp) : null, liveGit };
  }

  if (!latestCp) {
    status = 'NO_CHECKPOINT';
    notes.push('No checkpoint has been recorded yet; live Git repository is accessible.');
    return { projectId: project.projectId, status, notes, latestCheckpoint: null, liveGit };
  }

  const cpWs = latestCp.workingState || {};
  let hasStale = false;
  let hasWorktreeChange = false;
  let hasIdentityMismatch = false;

  if (cpWs.repoIdentity && liveGit.repoIdentity && cpWs.repoIdentity !== liveGit.repoIdentity) {
    hasIdentityMismatch = true;
    notes.push(`Repository identity changed (checkpoint=${cpWs.repoIdentity}, live=${liveGit.repoIdentity}).`);
  }
  if (cpWs.branch && cpWs.branch !== liveGit.branch) {
    hasStale = true;
    notes.push(`Branch changed: checkpoint="${cpWs.branch}", live="${liveGit.branch}".`);
  }
  if (cpWs.commitSha && cpWs.commitSha !== liveGit.commitSha) {
    hasStale = true;
    notes.push(`Commit SHA changed: checkpoint=${cpWs.commitSha.slice(0, 8)}, live=${liveGit.commitSha.slice(0, 8)}.`);
  }
  if (
    !hasStale &&
    cpWs.worktreeFingerprint &&
    liveGit.worktreeFingerprint &&
    cpWs.worktreeFingerprint !== liveGit.worktreeFingerprint
  ) {
    hasWorktreeChange = true;
    notes.push('Working tree files changed on the same commit since the last checkpoint.');
  }

  if (hasIdentityMismatch) {
    status = 'WORKSPACE_MISMATCH';
  } else if (hasStale) {
    status = 'STALE_CONTEXT';
  } else if (hasWorktreeChange) {
    status = 'WORKTREE_CHANGED';
  } else if (liveGit.commitSha === 'UNBORN_HEAD') {
    status = 'READY_WITH_LIMITATIONS';
    notes.push('NO_COMMITS: make a first commit to verify changes.');
  } else if (liveGit.detachedHead) {
    status = 'READY_WITH_LIMITATIONS';
    notes.push('Repository is in detached HEAD state.');
  } else if (!cpWs.commitSha) {
    status = 'READY_WITH_LIMITATIONS';
    notes.push('Last checkpoint had no Git commit baseline; live Git state verified now.');
  } else {
    status = 'READY';
  }

  // Warnings do not change the status. Without a network call "not behind" cannot be claimed.
  notes.push(
    liveGit.remoteBehind > 0
      ? `REMOTE_BEHIND: ${liveGit.remoteBehind} commits (last fetch)`
      : 'REMOTE_STATUS: UNKNOWN'
  );
  if (liveGit.dirtyCount > 0) notes.push(`DIRTY_WORKTREE: ${liveGit.dirtyCount} files`);
  notes.push('TEST_STATUS: REVERIFICATION_REQUIRED');

  // Check evidence freshness against live Git
  if (project.workingState?.lastTestResult && project.workingState.lastTestFingerprint) {
    if (
      project.workingState.lastTestCommitSha !== liveGit.commitSha ||
      project.workingState.lastTestFingerprint !== liveGit.worktreeFingerprint
    ) {
      notes.push('Previously recorded test result is STALE relative to current working tree.');
    }
  }

  return {
    projectId: project.projectId,
    status,
    notes,
    latestCheckpoint: summarizeCp(latestCp),
    liveGit
  };
}

function summarizeCp(cp) {
  return {
    checkpointId: cp.checkpointId,
    createdAt: cp.createdAt,
    sourceAgent: cp.sourceAgent,
    kind: cp.kind || 'manual',
    label: cp.label || '',
    summary: cp.summary
  };
}

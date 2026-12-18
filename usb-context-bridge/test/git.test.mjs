import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('git: USB_CONTEXT_ALLOWED_WORKSPACES is enforced as a hard allowlist', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-git-allow-'));
  const dataDir = path.join(tmp, 'data');
  const repoDir = path.join(tmp, 'repo');
  const allowedDir = path.join(tmp, 'allowed');
  fs.mkdirSync(repoDir);
  fs.mkdirSync(allowedDir);
  process.env.USB_CONTEXT_DIR = dataDir;
  const previousAllowed = process.env.USB_CONTEXT_ALLOWED_WORKSPACES;

  const core = await import(`../core.mjs?t=${Date.now()}`);

  try {
    git(repoDir, ['init']);
    git(repoDir, ['config', 'user.email', 'test@example.com']);
    git(repoDir, ['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'console.log(1);\n', 'utf8');
    git(repoDir, ['add', 'app.js']);
    git(repoDir, ['commit', '-m', 'initial commit']);

    core.createProject({ projectId: 'allow-proj', name: 'Allow Proj', repoPath: repoDir });

    // Outside the configured allowlist: refuse Git inspection (even with local approval).
    process.env.USB_CONTEXT_ALLOWED_WORKSPACES = allowedDir;
    const denied = core.reconcileProject('allow-proj');
    assert.equal(denied.liveGit.available, false);
    assert.equal(denied.liveGit.code, 'UNAPPROVED_WORKSPACE');
    assert.equal(denied.status, 'UNVERIFIED');
    assert.throws(() => core.relocateProject('allow-proj', repoDir), /outside approved local workspaces/);

    // Inside the allowlist: inspection works.
    process.env.USB_CONTEXT_ALLOWED_WORKSPACES = tmp;
    const allowed = core.reconcileProject('allow-proj');
    assert.equal(allowed.liveGit.available, true);
    assert.equal(allowed.status, 'NO_CHECKPOINT');

    // Path-delimited multiple roots are accepted.
    process.env.USB_CONTEXT_ALLOWED_WORKSPACES = [allowedDir, repoDir].join(path.delimiter);
    assert.equal(core.reconcileProject('allow-proj').liveGit.available, true);
  } finally {
    if (previousAllowed === undefined) delete process.env.USB_CONTEXT_ALLOWED_WORKSPACES;
    else process.env.USB_CONTEXT_ALLOWED_WORKSPACES = previousAllowed;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('git: clean, dirty, same-commit worktree change, branch/commit change, detached HEAD, missing & relocated repo', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-git-'));
  const dataDir = path.join(tmp, 'data');
  const repoDir = path.join(tmp, 'repo');
  fs.mkdirSync(repoDir);
  process.env.USB_CONTEXT_DIR = dataDir;

  const core = await import(`../core.mjs?t=${Date.now()}`);

  try {
    git(repoDir, ['init']);
    git(repoDir, ['config', 'user.email', 'test@example.com']);
    git(repoDir, ['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'console.log(1);\n', 'utf8');
    git(repoDir, ['add', 'app.js']);
    git(repoDir, ['commit', '-m', 'initial commit']);

    core.createProject({ projectId: 'git-proj', name: 'Git Proj', repoPath: repoDir });
    // No checkpoint yet -> must be NO_CHECKPOINT (never READY)
    assert.equal(core.reconcileProject('git-proj').status, 'NO_CHECKPOINT');

    // Create checkpoint -> READY
    core.createCheckpoint('git-proj', {
      sourceAgent: 'claude-code',
      nextAction: 'Add feature',
      testResult: '10/10 passed'
    });
    const recReady = core.reconcileProject('git-proj');
    assert.equal(recReady.status, 'READY');

    // Modify file on SAME commit -> must detect WORKTREE_CHANGED!
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'console.log(2);\n', 'utf8');
    const recDirty = core.reconcileProject('git-proj');
    assert.equal(recDirty.status, 'WORKTREE_CHANGED');
    assert.ok(recDirty.notes.some((n) => n.includes('STALE')));

    // Commit change -> STALE_CONTEXT
    git(repoDir, ['add', 'app.js']);
    git(repoDir, ['commit', '-m', 'second commit']);
    assert.equal(core.reconcileProject('git-proj').status, 'STALE_CONTEXT');

    // Detached HEAD -> READY_WITH_LIMITATIONS after checkpoint
    const headSha = git(repoDir, ['rev-parse', 'HEAD']);
    git(repoDir, ['checkout', '--detach', headSha]);
    core.createCheckpoint('git-proj', { sourceAgent: 'codex', nextAction: 'Verify detached' });
    assert.equal(core.reconcileProject('git-proj').status, 'READY_WITH_LIMITATIONS');

    // Relocate repository
    const repo2 = path.join(tmp, 'repo-moved');
    fs.cpSync(repoDir, repo2, { recursive: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
    assert.equal(core.reconcileProject('git-proj').status, 'MISSING_REPOSITORY');

    core.relocateProject('git-proj', repo2);
    core.createCheckpoint('git-proj', { sourceAgent: 'cli', nextAction: 'Resumed' });
    assert.equal(core.reconcileProject('git-proj').status, 'READY_WITH_LIMITATIONS');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('git: preflight warns about remote lag, dirty worktree and unverified tests', async () => {
  const { reconcileProjectState } = await import('../lib/git.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-behind-'));
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
  try {
    const origin = path.join(tmp, 'origin');
    const clone = path.join(tmp, 'clone');
    fs.mkdirSync(origin);
    git(origin, 'init', '-q');
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(tmp, 'clone', '-q', origin, clone);
    const project = { projectId: 'p', projectContext: { repoPath: clone }, checkpoints: [{ checkpointId: 'c1', workingState: {} }] };

    let rec = reconcileProjectState(project);
    assert.ok(rec.notes.includes('REMOTE_STATUS: UNKNOWN'), rec.notes.join('; '));
    assert.ok(rec.notes.includes('TEST_STATUS: REVERIFICATION_REQUIRED'));
    assert.ok(!rec.notes.some((n) => n.startsWith('DIRTY_WORKTREE')));

    git(origin, 'commit', '-q', '--allow-empty', '-m', 'two');
    git(clone, 'fetch', '-q');
    fs.writeFileSync(path.join(clone, 'new.txt'), 'x');
    rec = reconcileProjectState(project);
    assert.ok(rec.notes.includes('REMOTE_BEHIND: 1 commits (last fetch)'), rec.notes.join('; '));
    assert.ok(rec.notes.includes('DIRTY_WORKTREE: 1 files'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

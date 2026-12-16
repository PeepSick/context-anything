import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'cli.mjs');

function runCli(args, env, cwd = ROOT) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

test('rebrand: Context Anything package metadata, CLI aliases, and zero-dependency standalone package', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@peepsick/context-anything');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.repository.url, 'https://github.com/PeepSick/context-anything.git');
  assert.equal(pkg.homepage, 'https://contextanything.com');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.deepEqual(pkg.bin, {
    'context-anything': './cli.mjs',
    ctxa: './cli.mjs',
    'usb-ctx': './cli.mjs'
  });

  const help = runCli(['help'], { ...process.env });
  assert.match(help, /Context Anything CLI v/);
  assert.match(help, /context-anything <command>/);
  assert.match(help, /ctxa <command>/);
  assert.match(help, /usb-ctx <command>.*Backward-compatible alias/);
  assert.equal(help.includes('USB Context Bridge CLI'), false);

  const version = runCli(['--version'], { ...process.env });
  assert.equal(version.trim(), `@peepsick/context-anything v${pkg.version}`);
});

test('migration: existing USB Context Bridge data stays usable with old and new environment variables and no data loss', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-migration-'));
  const dataDir = path.join(tmp, 'legacy-data');
  const baseEnv = { ...process.env };
  delete baseEnv.USB_CONTEXT_DIR;
  delete baseEnv.CONTEXT_ANYTHING_DIR;
  const legacyEnv = { ...baseEnv, USB_CONTEXT_DIR: dataDir };
  const aliasEnv = { ...baseEnv, CONTEXT_ANYTHING_DIR: dataDir };

  const previousUsbDir = process.env.USB_CONTEXT_DIR;
  const previousAliasDir = process.env.CONTEXT_ANYTHING_DIR;
  process.env.USB_CONTEXT_DIR = dataDir;
  delete process.env.CONTEXT_ANYTHING_DIR;
  const core = await import(`../core.mjs?t=${Date.now()}`);

  try {
    core.createProject({ projectId: 'legacy-app', name: 'Legacy App', repoPath: tmp });
    core.updateTaskState('legacy-app', {
      objective: 'Continue work after the Context Anything rebrand',
      nextAction: 'Verify legacy data',
      addPendingStep: 'Keep checkpoints intact'
    });
    core.recordDecision('legacy-app', {
      summary: 'Keep the legacy data directory name',
      selectedApproach: 'Continue reading ~/.usb-context-bridge',
      rationale: 'Existing installations must not lose context',
      critical: true,
      pin: true
    });
    const checkpoint = core.createCheckpoint('legacy-app', {
      sourceAgent: 'claude-code',
      summary: 'Pre-rebrand checkpoint',
      nextAction: 'Resume without data loss',
      protect: true
    });
    const before = core.loadProject('legacy-app');

    // New CLI/env alias reads the existing installation without rewriting or losing data.
    const docAlias = JSON.parse(runCli(['doctor', '--json'], aliasEnv));
    assert.equal(docAlias.ok, true);
    assert.equal(docAlias.projectCount, 1);
    assert.equal(path.resolve(docAlias.dataDir), path.resolve(dataDir));

    const statusAlias = JSON.parse(runCli(['status', 'legacy-app', '--json'], aliasEnv));
    assert.equal(statusAlias.project.projectId, 'legacy-app');
    assert.equal(statusAlias.project.taskState.objective, 'Continue work after the Context Anything rebrand');
    assert.equal(statusAlias.project.taskState.nextAction, before.taskState.nextAction);
    assert.ok(statusAlias.project.taskState.pendingSteps.includes('Keep checkpoints intact'));
    assert.equal(statusAlias.project.decisions.length, before.decisions.length);
    assert.equal(statusAlias.project.decisions[0].summary, 'Keep the legacy data directory name');
    assert.equal(statusAlias.project.checkpoints.length, before.checkpoints.length);
    assert.equal(statusAlias.project.checkpoints[0].checkpointId, before.checkpoints[0].checkpointId);
    assert.equal(statusAlias.project.checkpoints[0].digest, before.checkpoints[0].digest);

    const verifyAlias = JSON.parse(runCli(['verify', 'legacy-app', '--json'], aliasEnv));
    assert.equal(verifyAlias.validSchema, true);
    assert.equal(verifyAlias.schemaVersion, before.schemaVersion);
    assert.equal(verifyAlias.checkpointCount, before.checkpoints.length);
    assert.equal(verifyAlias.brokenParentLinks, 0);
    assert.equal(verifyAlias.cleanSecrets, true);

    // Export and package validation keep the same schema/digest under the new command alias.
    const pkgPath = path.join(tmp, 'legacy-export.json');
    runCli(['export', 'legacy-app', '--format', 'json', '--full', '--out', pkgPath], aliasEnv);
    const validated = JSON.parse(runCli(['validate', pkgPath, '--json'], aliasEnv));
    assert.equal(validated.valid, true);
    assert.equal(validated.verifiedIntegrity, true);
    const exported = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert.equal(exported.projectId, 'legacy-app');
    assert.equal(exported.sourceAgent, 'context-anything');

    // The legacy env var also still works and sees the identical data.
    const statusLegacy = JSON.parse(runCli(['status', 'legacy-app', '--json'], legacyEnv));
    assert.equal(statusLegacy.project.revision, before.revision);
    assert.equal(statusLegacy.project.checkpoints[0].checkpointId, before.checkpoints[0].checkpointId);
    assert.equal(statusLegacy.project.decisions[0].summary, 'Keep the legacy data directory name');

    // Legacy encrypted backup format restores intact.
    const backup = core.backupProject('legacy-app', { password: 'legacy-test-passphrase' });
    const restored = core.restoreBackup(backup.backupFile, {
      strategy: 'new-project',
      newProjectId: 'legacy-app-restored',
      password: 'legacy-test-passphrase'
    });
    assert.equal(restored.project.projectId, 'legacy-app-restored');
    assert.equal(restored.project.taskState.objective, 'Continue work after the Context Anything rebrand');
    assert.equal(restored.project.decisions[0].summary, 'Keep the legacy data directory name');
    assert.equal(restored.project.checkpoints.length, before.checkpoints.length);
  } finally {
    if (previousUsbDir === undefined) delete process.env.USB_CONTEXT_DIR;
    else process.env.USB_CONTEXT_DIR = previousUsbDir;
    if (previousAliasDir === undefined) delete process.env.CONTEXT_ANYTHING_DIR;
    else process.env.CONTEXT_ANYTHING_DIR = previousAliasDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('migration: default data directory and CONTEXT_ANYTHING_* aliases keep legacy precedence', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-env-alias-'));
  const security = await import(`../lib/security.mjs?t=${Date.now()}`);
  const git = await import(`../lib/git.mjs?t=${Date.now()}`);
  const saved = {
    dir: process.env.USB_CONTEXT_DIR,
    aliasDir: process.env.CONTEXT_ANYTHING_DIR,
    allowed: process.env.USB_CONTEXT_ALLOWED_WORKSPACES,
    aliasAllowed: process.env.CONTEXT_ANYTHING_ALLOWED_WORKSPACES
  };
  try {
    delete process.env.USB_CONTEXT_DIR;
    delete process.env.CONTEXT_ANYTHING_DIR;
    assert.equal(security.getDataDir(), path.resolve(os.homedir(), '.usb-context-bridge'));

    process.env.CONTEXT_ANYTHING_DIR = path.join(tmp, 'alias-data');
    assert.equal(security.getDataDir(), path.resolve(tmp, 'alias-data'));

    process.env.USB_CONTEXT_DIR = path.join(tmp, 'legacy-data');
    assert.equal(security.getDataDir(), path.resolve(tmp, 'legacy-data'), 'Legacy USB_CONTEXT_DIR keeps precedence over the alias');

    const allowedDir = path.join(tmp, 'workspace');
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(allowedDir);
    fs.mkdirSync(outsideDir);
    delete process.env.USB_CONTEXT_ALLOWED_WORKSPACES;
    process.env.CONTEXT_ANYTHING_ALLOWED_WORKSPACES = allowedDir;
    assert.equal(git.isWorkspaceApproved(allowedDir), true);
    assert.equal(git.isWorkspaceApproved(outsideDir), false);
    // Legacy allowlist takes precedence when both variables are set.
    process.env.USB_CONTEXT_ALLOWED_WORKSPACES = outsideDir;
    assert.equal(git.isWorkspaceApproved(outsideDir), true);
    assert.equal(git.isWorkspaceApproved(allowedDir), false);
  } finally {
    for (const [key, value] of [
      ['USB_CONTEXT_DIR', saved.dir],
      ['CONTEXT_ANYTHING_DIR', saved.aliasDir],
      ['USB_CONTEXT_ALLOWED_WORKSPACES', saved.allowed],
      ['CONTEXT_ANYTHING_ALLOWED_WORKSPACES', saved.aliasAllowed]
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

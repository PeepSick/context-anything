import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SETUP_PATH = path.resolve(ROOT, '..', 'setup.mjs');

function runCli(args, env, cwd = ROOT) {
  return execFileSync('node', [path.join(ROOT, 'cli.mjs'), ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

test('cli: end-to-end lifecycle, watch initial/--once checkpoint counts & singleton lock, recover, search, validate, verify, clean install/upgrade/uninstall', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-cli-'));
  const dataDir = path.join(tmp, 'data');
  const env = { ...process.env, USB_CONTEXT_DIR: dataDir };

  try {
    const doc = JSON.parse(runCli(['doctor', '--json'], env));
    assert.equal(doc.ok, true);
    assert.equal(doc.version, '0.3.2');

    runCli(['init', '--id', 'cli-app', '--name', 'CLI App', '--repo', tmp, '--stack', 'Node.js'], env);
    // Duplicate init exits with conflict code 3
    let exitCode = 0;
    try {
      runCli(['init', '--id', 'cli-app', '--name', 'Dup'], env);
    } catch (e) {
      exitCode = e.status;
    }
    assert.equal(exitCode, 3);

    // Watch --once on brand-new project MUST persist initial checkpoint (0 -> 1)
    assert.equal(JSON.parse(runCli(['status', 'cli-app', '--json'], env)).project.checkpoints.length, 0);
    const wInit = JSON.parse(runCli(['watch', 'cli-app', '--once', '--json'], env));
    assert.equal(wInit.checkpointCreated, true);
    assert.equal(JSON.parse(runCli(['status', 'cli-app', '--json'], env)).project.checkpoints.length, 1);

    // Running watch --once again without any state change MUST NOT create duplicate checkpoint
    const wNoop = JSON.parse(runCli(['watch', 'cli-app', '--once', '--json'], env));
    assert.equal(wNoop.checkpointCreated, false);
    assert.equal(JSON.parse(runCli(['status', 'cli-app', '--json'], env)).project.checkpoints.length, 1);

    // Watcher singleton refuses a concurrent second watcher on same project
    const bgWatch = spawn('node', [path.join(ROOT, 'cli.mjs'), 'watch', 'cli-app', '--interval', '30'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Watcher startup timeout')), 4000);
      bgWatch.stdout.on('data', (d) => {
        if (d.toString().includes('Watching project')) {
          clearTimeout(timer);
          resolve();
        }
      });
      bgWatch.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Background watcher exited prematurely with ${code}`));
      });
    });

    let dupWatchErr = '';
    try {
      runCli(['watch', 'cli-app', '--once'], env);
    } catch (e) {
      dupWatchErr = e.stderr.toString();
    }
    assert.match(dupWatchErr, /already running/);
    bgWatch.kill('SIGTERM');
    await new Promise((resolve) => bgWatch.on('close', resolve));

    runCli(['task', 'cli-app', '--objective', 'Implement OAuth PKCE', '--next', 'Write tests', '--file', 'auth.mjs'], env);
    runCli([
      'decision', 'cli-app',
      '--summary', 'Use S256 PKCE',
      '--selected', 'SHA-256 code challenge',
      '--rationale', 'Prevents interception',
      '--critical', '--pin'
    ], env);
    runCli(['checkpoint', 'cli-app', '--agent', 'claude-code', '--label', 'handoff-1', '--protect', '--next', 'Run suite'], env);

    // Search
    const searchOut = JSON.parse(runCli(['search', 'cli-app', 'PKCE', '--json'], env));
    assert.ok(searchOut.count >= 2);

    // Verify
    const verifyOut = JSON.parse(runCli(['verify', 'cli-app', '--json'], env));
    assert.equal(verifyOut.validSchema, true);
    assert.equal(verifyOut.cleanSecrets, true);

    // Recover latest checkpoint
    const recOut = JSON.parse(runCli(['recover', 'cli-app', '--json'], env));
    assert.equal(recOut.recovered, true);
    assert.equal(recOut.sourceAgent, 'claude-code');

    // Export full & validate
    const pkgPath = path.join(tmp, 'pkg.json');
    runCli(['export', 'cli-app', '--format', 'json', '--full', '--out', pkgPath], env);
    const valOut = JSON.parse(runCli(['validate', pkgPath, '--json'], env));
    assert.equal(valOut.valid, true);
    assert.equal(valOut.verifiedIntegrity, true);

    // Import dry-run detects existing project
    const dryOut = JSON.parse(runCli(['import', pkgPath, '--dry-run', '--json'], env));
    assert.equal(dryOut.exists, true);

    // Revoke requires --confirm
    let revokeExit = 0;
    try {
      runCli(['revoke', 'cli-app'], env);
    } catch (e) {
      revokeExit = e.status;
    }
    assert.notEqual(revokeExit, 0);
    runCli(['revoke', 'cli-app', '--confirm'], env);

    // Clean install from setup.mjs -> upgrade -> setup -> uninstall (preserves user data!) -> verify package cleanliness
    execFileSync('node', [path.join(ROOT, 'scripts', 'generate-setup.mjs')], { stdio: 'pipe' });
    const cleanInstallDir = path.join(tmp, 'clean-install');
    execFileSync('node', [SETUP_PATH, '--dir', cleanInstallDir, '--no-zip'], { env, stdio: 'pipe' });
    execFileSync('node', [SETUP_PATH, '--dir', cleanInstallDir, '--upgrade', '--no-zip'], { env, stdio: 'pipe' });
    const cleanDoc = JSON.parse(
      execFileSync('node', [path.join(cleanInstallDir, 'cli.mjs'), 'doctor', '--json'], { env, encoding: 'utf8' })
    );
    assert.equal(cleanDoc.ok, true);
    const uninstallOut = JSON.parse(
      execFileSync('node', [path.join(cleanInstallDir, 'cli.mjs'), 'uninstall', '--confirm', '--json'], { env, encoding: 'utf8' })
    );
    assert.equal(uninstallOut.uninstalled, true);
    assert.equal(uninstallOut.purgedData, false);
    assert.ok(fs.existsSync(dataDir), 'Default uninstall must preserve user context directory');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SETUP_PATH = path.resolve(ROOT, '..', 'setup.mjs');

test('installer: deterministic generate-setup + valid extraction + Unicode/spaces + overwrite protection + missing zip', async () => {
  execFileSync('node', [path.join(ROOT, 'scripts', 'generate-setup.mjs')], { stdio: 'pipe' });
  assert.ok(fs.existsSync(SETUP_PATH));
  const setupModule = await import(`file://${SETUP_PATH}?t=${Date.now()}`);
  const setupSource = fs.readFileSync(SETUP_PATH, 'utf8');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-inst-'));
  try {
    const unicodeDir = path.join(tmp, 'café 测试 target dir');
    const res = setupModule.extractBundle(setupSource, {
      targetDir: unicodeDir,
      createZip: true,
      zipCommand: 'nonexistent-zip-binary-for-test'
    });
    assert.equal(res.dryRun, false);
    assert.ok(res.fileCount >= 20);
    assert.equal(res.zip.created, false);
    assert.ok(fs.existsSync(path.join(unicodeDir, 'core.mjs')));
    assert.ok(fs.existsSync(path.join(unicodeDir, 'cli.mjs')));
    assert.ok(fs.existsSync(path.join(unicodeDir, 'server.mjs')));
    assert.ok(fs.existsSync(path.join(unicodeDir, 'index.html')));

    // Existing installation must refuse silent overwrite
    assert.throws(
      () => setupModule.extractBundle(setupSource, { targetDir: unicodeDir, createZip: false }),
      /already exists/
    );

    // Upgrade flag succeeds
    const res2 = setupModule.extractBundle(setupSource, { targetDir: unicodeDir, upgrade: true, createZip: false });
    assert.equal(res2.fileCount, res.fileCount);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installer: rejects missing markers, duplicate markers, duplicate entries, path traversal, absolute paths, and symlinks', async (t) => {
  const setupModule = await import(`file://${SETUP_PATH}?t=${Date.now()}`);
  const setupSource = fs.readFileSync(SETUP_PATH, 'utf8');

  // Missing end marker (v0.2.0 truncation bug)
  const truncated = setupSource.replace('__USB_BUNDLE_END_V3__*/', '');
  assert.throws(() => setupModule.parseAndValidateBundle(truncated), /markers missing/i);

  // Duplicate start markers
  const duplicatedMarkers = setupSource + '\n/*__USB_BUNDLE_START_V3__\n';
  assert.throws(() => setupModule.parseAndValidateBundle(duplicatedMarkers), /Duplicate bundle markers/i);

  // Path traversal entry
  const traversal = setupSource.replace('===FILE: LICENSE===', '===FILE: ../evil.txt===');
  assert.throws(() => setupModule.parseAndValidateBundle(traversal), /traversal/i);

  // Absolute path entry
  const absEntry = setupSource.replace('===FILE: LICENSE===', '===FILE: /etc/passwd===');
  assert.throws(() => setupModule.parseAndValidateBundle(absEntry), /Absolute path/i);

  // Duplicate filename entry
  const dupFile = setupSource.replace('===FILE: LICENSE===', '===FILE: core.mjs===');
  assert.throws(() => setupModule.parseAndValidateBundle(dupFile), /Duplicate file entry/i);

  // Symlink escape on target directory
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-sym-'));
  try {
    const realTarget = path.join(tmp, 'real');
    fs.mkdirSync(realTarget);
    const linkDir = path.join(tmp, 'link');
    // On Windows an unprivileged process usually cannot create a symlink (EPERM);
    // a directory junction is the same kind of reparse point for this check and
    // still has to be rejected by the installer.
    let linkCreated = false;
    try {
      fs.symlinkSync(realTarget, linkDir);
      linkCreated = true;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'EINVAL', 'ENOTSUP'].includes(err.code)) throw err;
      try {
        fs.symlinkSync(realTarget, linkDir, 'junction');
        linkCreated = true;
      } catch (junctionErr) {
        if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(junctionErr.code)) throw junctionErr;
      }
    }
    if (!linkCreated) {
      t.skip('symlinks are not permitted for this process on this OS (EPERM); cannot exercise the symlink-rejection check');
      return;
    }
    assert.throws(
      () => setupModule.extractBundle(setupSource, { targetDir: linkDir, createZip: false }),
      /Symlink rejected/i
    );
  } finally {
    // Remove the link itself without walking into the target
    try { fs.rmSync(path.join(tmp, 'link'), { recursive: false, force: true }); } catch { /* best effort */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installer: public distribution contains zero AI Studio wrapper, React/Vite/Express/GenAI dependencies, or env files', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@peepsick/context-anything');
  assert.equal(pkg.dependencies, undefined, 'Runtime dependencies must be completely absent');
  assert.equal(pkg.devDependencies, undefined, 'Landing-page build devDependencies must stay out of the standalone product package');
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, 'npm package must define explicit files allowlist');
  const setupSource = fs.readFileSync(SETUP_PATH, 'utf8');
  for (const forbidden of ['@google/genai', 'vite.config', 'react-dom', '.env.example', 'Paste_December']) {
    assert.equal(setupSource.includes(forbidden), false, `Forbidden artifact string "${forbidden}" found in setup.mjs`);
  }
});

test('installer and server run when started through a symlinked directory', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-link-'));
  const link = path.join(tmp, 'repo-link');
  try {
    fs.symlinkSync(path.resolve(ROOT, '..'), link, process.platform === 'win32' ? 'junction' : 'dir');
    const target = path.join(tmp, 'out');
    execFileSync(process.execPath, [path.join(link, 'setup.mjs'), '--dir', target], { stdio: 'pipe' });
    assert.ok(fs.existsSync(path.join(target, 'cli.mjs')), 'installer did nothing through a symlinked path');

    const reply = execFileSync(process.execPath, [path.join(link, 'usb-context-bridge', 'server.mjs'), '--mcp', '--allow-global'], {
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n',
      env: { ...process.env, USB_CONTEXT_DIR: path.join(tmp, 'data') },
      encoding: 'utf8',
      timeout: 20000
    });
    assert.match(reply, /"id":1/, 'MCP server did not answer through a symlinked path');
  } finally {
    fs.rmSync(link, { recursive: false, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

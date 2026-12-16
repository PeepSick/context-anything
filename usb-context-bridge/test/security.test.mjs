import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('security: secret detection across values & keys, non-echoing errors, prototype pollution, symlink escape', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-sec-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}`);
  const sec = await import(`../lib/security.mjs?t=${Date.now()}`);
  const comp = await import(`../lib/compaction.mjs?t=${Date.now()}`);

  try {
    const fakeOpenAi = 'sk-proj-' + 'AbCdEf1234567890GhIjKlMnOpQr';
    const fakeGithub = 'ghp_' + '1234567890abcdef1234567890abcd';
    const fakeDb = 'postgres://admin:SuperSecretPass99@db.example.com:5432/prod';

    for (const secret of [fakeOpenAi, fakeGithub, fakeDb]) {
      const findings = sec.scanForSecrets({ note: secret });
      assert.ok(findings.length > 0, `Expected secret finding for ${secret.slice(0, 6)}`);
      try {
        sec.assertNoSecrets({ note: secret }, 'test-export');
        assert.fail('Should have thrown');
      } catch (err) {
        assert.equal(err.code, 'SECRET_DETECTED');
        assert.equal(err.message.includes(secret), false, 'Error message must NEVER echo secret value');
      }
    }

    // Prototype pollution rejection on JSON parse
    assert.throws(
      () => sec.safeJsonParse('{"__proto__":{"polluted":true}}'),
      /prototype-pollution/i
    );
    assert.throws(
      () => sec.safeJsonParse('{"a":{"constructor":{"x":1}}}'),
      /prototype-pollution/i
    );

    // Excessive nesting depth rejection
    let nested = '{}';
    for (let i = 0; i < 25; i++) nested = `{"a":${nested}}`;
    assert.throws(() => sec.safeJsonParse(nested), /nesting depth/i);

    // Final serialized output scanning in formatMarkdownResume / formatCompactPrompt
    core.createProject({ projectId: 'sec-proj', name: 'Sec Proj' });
    const p = core.loadProject('sec-proj');
    // Simulate secret injected into liveGit metadata (e.g. dirty filename or reason)
    const fakeRec = {
      status: 'WORKSPACE_MISMATCH',
      notes: [`error with ${fakeGithub}`],
      liveGit: { available: false, reason: fakeGithub }
    };
    assert.throws(
      () => comp.formatMarkdownResume(p, fakeRec),
      /Secret protection blocked/
    );
    assert.throws(
      () => comp.formatCompactPrompt(p, fakeRec),
      /Secret protection blocked/
    );

    // Symlink escape on project file read/write
    const outsideFile = path.join(dataDir, 'outside.json');
    fs.writeFileSync(outsideFile, '{"projectId":"sym-proj"}', 'utf8');
    const symProjectFile = path.join(core.getPaths().projectsDir, 'sym-proj.json');
    // On Windows an unprivileged process usually cannot create a file symlink
    // (EPERM). A junction to the outside file is still a reparse point that the
    // loader must reject, so try it before skipping.
    let linkCreated = false;
    try {
      fs.symlinkSync(outsideFile, symProjectFile);
      linkCreated = true;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'EINVAL', 'ENOTSUP'].includes(err.code)) throw err;
      try {
        fs.symlinkSync(outsideFile, symProjectFile, 'junction');
        linkCreated = true;
      } catch (junctionErr) {
        if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(junctionErr.code)) throw junctionErr;
      }
    }
    if (!linkCreated) {
      t.skip('symlinks are not permitted for this process on this OS (EPERM); cannot exercise the symlink-escape check');
      return;
    }
    assert.throws(() => core.loadProject('sym-proj'), /symbolic link rejected/i);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('security: OS-level symlink ancestors are allowed while symlinks below trusted roots are rejected', async (t) => {
  const sec = await import(`../lib/security.mjs?t=${Date.now()}`);

  if (process.platform !== 'win32') {
    // On macOS /tmp and /var are OS-owned symlinks; a data dir below /tmp must remain usable.
    const tmpRoot = fs.existsSync('/tmp') ? '/tmp' : os.tmpdir();
    const realDir = fs.mkdtempSync(path.join(tmpRoot, 'usb-os-symlink-'));
    try {
      sec.assertNoSymlinkInChain(realDir);
      sec.ensurePrivateDir(realDir);
      sec.assertNoSymlinkInChain(path.join(realDir, 'missing.json'));
    } finally {
      fs.rmSync(realDir, { recursive: true, force: true });
    }
  }

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-symlink-root-'));
  const target = path.join(base, 'target');
  const link = path.join(base, 'linked-data');
  fs.mkdirSync(target);
  try {
    let linkCreated = false;
    try {
      fs.symlinkSync(target, link, 'dir');
      linkCreated = true;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'EINVAL', 'ENOTSUP'].includes(err.code)) throw err;
    }
    if (linkCreated) {
      assert.throws(() => sec.assertNoSymlinkInChain(link), /symbolic link rejected/i);
      assert.throws(() => sec.ensurePrivateDir(path.join(link, 'child')), /symbolic link rejected/i);
    } else {
      t.diagnostic('symlink creation is not permitted for this process; leaf symlink rejection could not be exercised');
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

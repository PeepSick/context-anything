import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as core from '../core.mjs';
import { MAX_JSON_BYTES } from '../lib/security.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function makeHarness() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-preserve-'));
  const dataDir = path.join(base, 'data');
  const workDir = path.join(base, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
  const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'cli.mjs'), ...args], {
    cwd: workDir,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024
  });
  return { base, dataDir, workDir, env, run };
}

test('original preservation: --out rejects the data store and refuses overwriting existing files without --force', () => {
  const h = makeHarness();
  const oldDir = process.env.USB_CONTEXT_DIR;
  process.env.USB_CONTEXT_DIR = h.dataDir;
  try {
    assert.equal(h.run(['init', '--id', 'out-app', '--name', 'Out App']).status, 0);
    assert.equal(h.run(['task', 'out-app', '--objective', 'Preserve original bytes', '--next', 'Review outputs']).status, 0);
    assert.equal(h.run(['decision', 'out-app', '--summary', 'Keep original data', '--selected', 'Reject store writes', '--rationale', 'No silent overwrite']).status, 0);
    assert.equal(h.run(['checkpoint', 'out-app', '--agent', 'test']).status, 0);
    const storeProject = path.join(h.dataDir, 'projects', 'out-app.json');
    const beforeHash = sha256File(storeProject);

    const storeCommands = [
      ['compact', 'out-app', '--out', storeProject],
      ['compact', 'out-app', '--out', path.join(h.dataDir, 'new-output.txt')],
      ['handoff', 'out-app', '--to', 'manual', '--out', storeProject],
      ['resume', 'out-app', '--format', 'markdown', '--out', storeProject],
      ['export', 'out-app', '--format', 'json', '--out', path.join(h.dataDir, 'export.json')],
      ['backup', 'out-app', '--out', path.join(h.dataDir, 'backup.json')]
    ];
    for (const args of storeCommands) {
      const res = h.run(args);
      assert.notEqual(res.status, 0, `${args.join(' ')} must fail inside the store`);
      assert.match(res.stderr, /Refusing to write output inside the Context Anything data store/i);
      assert.equal(sha256File(storeProject), beforeHash, `${args.join(' ')} must not modify project bytes`);
      assert.equal(core.loadProject('out-app').projectId, 'out-app');
    }

    const existingOut = path.join(h.workDir, 'existing.md');
    fs.writeFileSync(existingOut, 'MY NOTES\n', 'utf8');
    const overwriteCommands = [
      ['compact', 'out-app', '--out', existingOut],
      ['handoff', 'out-app', '--to', 'manual', '--out', existingOut],
      ['resume', 'out-app', '--format', 'markdown', '--out', existingOut],
      ['export', 'out-app', '--format', 'json', '--out', existingOut],
      ['backup', 'out-app', '--out', existingOut]
    ];
    for (const args of overwriteCommands) {
      const res = h.run(args);
      assert.notEqual(res.status, 0, `${args.join(' ')} must refuse overwrite without --force`);
      assert.match(res.stderr, /without --force/i);
      assert.equal(fs.readFileSync(existingOut, 'utf8'), 'MY NOTES\n');
    }
    for (const args of overwriteCommands) {
      const res = h.run([...args, '--force']);
      assert.equal(res.status, 0, `${args.join(' ')} --force failed: ${res.stderr}`);
      assert.notEqual(fs.readFileSync(existingOut, 'utf8'), 'MY NOTES\n');
      fs.writeFileSync(existingOut, 'MY NOTES\n', 'utf8');
    }

    const freshOut = path.join(h.workDir, 'fresh.md');
    const fresh = h.run(['handoff', 'out-app', '--to', 'manual', '--out', freshOut]);
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.ok(fs.readFileSync(freshOut, 'utf8').trim().length > 20);
  } finally {
    if (oldDir === undefined) delete process.env.USB_CONTEXT_DIR;
    else process.env.USB_CONTEXT_DIR = oldDir;
    fs.rmSync(h.base, { recursive: true, force: true });
  }
});

test('original preservation: automatic checkpoint retention archives dropped checkpoints before trimming', () => {
  const h = makeHarness();
  const oldDir = process.env.USB_CONTEXT_DIR;
  process.env.USB_CONTEXT_DIR = h.dataDir;
  try {
    assert.equal(h.run(['init', '--id', 'retain-app', '--name', 'Retain App']).status, 0);
    const first = core.createCheckpoint('retain-app', { sourceAgent: 'test', summary: 'first checkpoint' });
    for (let i = 0; i < 101; i += 1) {
      core.createCheckpoint('retain-app', { sourceAgent: 'test', summary: `retention-${i}` });
    }
    const project = core.loadProject('retain-app');
    assert.ok(project.checkpoints.length <= 100, `expected <=100 checkpoints, got ${project.checkpoints.length}`);
    assert.equal(project.checkpoints.some((c) => c.checkpointId === first.checkpointId), false);

    const backupsDir = core.getPaths().backupsDir;
    const archives = fs.readdirSync(backupsDir).filter((f) => f.endsWith('.checkpoints-archive.json'));
    assert.ok(archives.length >= 1, 'dropped checkpoints must be archived before deletion');
    const archived = archives.flatMap((f) => JSON.parse(fs.readFileSync(path.join(backupsDir, f), 'utf8')).checkpoints);
    const archivedFirst = archived.find((c) => c.checkpointId === first.checkpointId);
    assert.ok(archivedFirst, 'first dropped checkpoint must be present in archive');
    assert.equal(archivedFirst.integrity.digest, first.integrity.digest);
    for (const f of archives) {
      const parsed = JSON.parse(fs.readFileSync(path.join(backupsDir, f), 'utf8'));
      assert.equal(parsed.archiveType, 'checkpoint-archive');
      assert.equal(parsed.projectId, 'retain-app');
    }
  } finally {
    if (oldDir === undefined) delete process.env.USB_CONTEXT_DIR;
    else process.env.USB_CONTEXT_DIR = oldDir;
    fs.rmSync(h.base, { recursive: true, force: true });
  }
});

test('original preservation: writes above 5 MB are rejected before writing and existing project stays readable', () => {
  const h = makeHarness();
  const oldDir = process.env.USB_CONTEXT_DIR;
  process.env.USB_CONTEXT_DIR = h.dataDir;
  try {
    assert.equal(h.run(['init', '--id', 'size-app', '--name', 'Size App']).status, 0);

    const directFile = path.join(h.base, 'direct.json');
    fs.writeFileSync(directFile, '{"ok":true}\n', 'utf8');
    assert.throws(
      () => core.atomicWriteJson(directFile, { blob: 'a'.repeat(5 * 1024 * 1024 + 64) }),
      (err) => err.code === 'PAYLOAD_TOO_LARGE' && /size limit/i.test(err.message)
    );
    assert.equal(fs.readFileSync(directFile, 'utf8'), '{"ok":true}\n');

    const projectFile = path.join(h.dataDir, 'projects', 'size-app.json');
    const bigSteps = Array.from({ length: 450 }, (_, i) => `${i}-${'a'.repeat(3900)}`);
    core.updateTaskState('size-app', { completedSteps: bigSteps });
    const firstSize = fs.statSync(projectFile).size;
    const firstHash = sha256File(projectFile);
    assert.ok(firstSize < MAX_JSON_BYTES, `first write unexpectedly large: ${firstSize}`);

    assert.throws(
      () => core.updateTaskState('size-app', { nextAction: 'more' }),
      (err) => err.code === 'PAYLOAD_TOO_LARGE'
    );
    assert.equal(sha256File(projectFile), firstHash);
    assert.equal(fs.statSync(projectFile).size, firstSize);
    assert.equal(fs.readdirSync(core.getPaths().projectsDir).filter((f) => f.endsWith('.tmp')).length, 0);
    assert.equal(core.loadProject('size-app').projectId, 'size-app');

    const compact = h.run(['compact', 'size-app']);
    assert.equal(compact.status, 0, compact.stderr);
    const recover = h.run(['recover', 'size-app', '--json']);
    assert.equal(recover.status, 0, recover.stderr);
    assert.equal(JSON.parse(recover.stdout).recovered, true);
  } finally {
    if (oldDir === undefined) delete process.env.USB_CONTEXT_DIR;
    else process.env.USB_CONTEXT_DIR = oldDir;
    fs.rmSync(h.base, { recursive: true, force: true });
  }
});

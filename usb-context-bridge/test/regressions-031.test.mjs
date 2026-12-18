// Regression tests for the 0.3.1 fixes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'cli.mjs');

function workspace(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ctxa-031-${name}-`));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const env = { ...process.env, USB_CONTEXT_DIR: path.join(tmp, 'data'), GIT_CEILING_DIRECTORIES: tmp };
  const run = (...args) => execFileSync('node', [CLI, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const fail = (...args) => spawnSync('node', [CLI, ...args], { env, encoding: 'utf8' });
  const task = () => JSON.parse(run('status', 'p', '--json')).project;
  run('init', '--id', 'p', '--name', 'p', '--repo', repo);
  return { tmp, repo, env, run, fail, task, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test('0.3.1: repeated flags are all applied', () => {
  const w = workspace('repeat');
  try {
    w.run('task', 'p', '--pending', 'a', '--pending', 'b', '--pending=c', '--file', 'x.js', '--file', 'y.js', '--blocker', 'k', '--blocker', 'l');
    w.run('task', 'p', '--done', 'a', '--done', 'b', '--resolve-blocker', 'k', '--resolve-blocker', 'l');
    const ts = w.task().taskState;
    assert.deepEqual(ts.completedSteps, ['a', 'b']);
    assert.deepEqual(ts.pendingSteps, ['c']);
    assert.deepEqual(ts.relevantFiles, ['x.js', 'y.js']);
    assert.deepEqual(ts.blockers, []);
  } finally {
    w.done();
  }
});

test('0.3.1: invalid options fail loudly and write nothing', () => {
  const w = workspace('invalid');
  try {
    const before = w.task().revision;
    const cases = [
      ['task', 'p', '--bogus', 'x'],
      ['task', 'p', '--done'],
      ['task', 'p'],
      ['task', 'p', '--next', 'a', '--next', 'b'],
      ['task', 'p', '--revision', 'abc', '--next', 'a'],
      ['task', 'p', '-x', '--next', 'a'],
      ['checkpoint', 'p', '--agnet', 'x'],
      ['resume', 'p', '--max-chars', 'lots']
    ];
    for (const args of cases) {
      const r = w.fail(...args);
      assert.notEqual(r.status, 0, args.join(' '));
      assert.match(r.stderr, /^Error: /, args.join(' '));
    }
    assert.equal(w.task().revision, before);
  } finally {
    w.done();
  }
});

test('0.3.1: pending items complete by ID, including records that predate IDs', () => {
  const w = workspace('ids');
  try {
    w.run('task', 'p', '--pending', 'write the parser', '--pending', 'add docs');
    // The stored record keeps the 0.3.0 shape: pendingSteps is still a string array.
    assert.deepEqual(w.task().taskState.pendingSteps, ['write the parser', 'add docs']);
    const id = w.run('status', 'p').match(/pending {2}(P-[0-9a-f]{8}) {2}write the parser/)[1];
    assert.ok(w.run('resume', 'p', '--format', 'prompt').includes(`[${id}] write the parser`));

    const unknown = w.fail('task', 'p', '--done-id', 'P-00000000');
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /No pending item/);

    w.run('task', 'p', '--done-id', id);
    assert.deepEqual(w.task().taskState.pendingSteps, ['add docs']);
    assert.deepEqual(w.task().taskState.completedSteps, ['write the parser']);

    const loose = w.fail('task', 'p', '--done', 'added the docs');
    assert.equal(loose.status, 0);
    assert.match(loose.stderr, /--done-id/);
  } finally {
    w.done();
  }
});

test('0.3.1: answered questions can be closed', () => {
  const w = workspace('questions');
  try {
    w.run('task', 'p', '--question', 'Should the parser accept empty input?');
    const id = w.run('status', 'p').match(/question (Q-[0-9a-f]{8})/)[1];
    assert.ok(w.run('resume', 'p', '--format', 'prompt').includes('OPEN QUESTIONS:'));

    w.run('task', 'p', '--close-question', id, '--answer', 'Yes, it returns an empty list.');
    for (const format of ['prompt', 'markdown']) {
      const text = w.run('resume', 'p', '--format', format);
      assert.ok(!text.includes('OPEN QUESTIONS:'), format);
      assert.match(text, /ANSWERED QUESTIONS: .*Should the parser accept empty input\? => Yes, it returns an empty list\./, format);
    }
    assert.notEqual(w.fail('task', 'p', '--close-question', id).status, 0);
  } finally {
    w.done();
  }
});

test('0.3.1: a folder without Git reports NO_GIT, not a workspace mismatch', () => {
  const w = workspace('nogit');
  try {
    w.run('checkpoint', 'p', '--agent', 'test');
    const rec = JSON.parse(w.run('reconcile', 'p', '--json'));
    assert.equal(rec.status, 'NO_GIT');
    assert.equal(rec.liveGit.code, 'NOT_GIT_REPO');
    assert.ok(!/fatal|Command failed/.test(rec.liveGit.reason));
  } finally {
    w.done();
  }
});

test('0.3.1: a Git baseline that disappears is still a workspace mismatch', () => {
  const w = workspace('lostgit');
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: w.repo, stdio: 'pipe' });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    w.run('checkpoint', 'p', '--agent', 'test');
    fs.rmSync(path.join(w.repo, '.git'), { recursive: true, force: true });
    assert.equal(JSON.parse(w.run('reconcile', 'p', '--json')).status, 'WORKSPACE_MISMATCH');
  } finally {
    w.done();
  }
});

test('0.3.1: size estimate is never presented as measured token savings', () => {
  const w = workspace('metrics');
  try {
    const res = JSON.parse(w.run('resume', 'p', '--format', 'json'));
    assert.equal(res.measuredTokensSaved, null);
    assert.ok(w.run('resume', 'p', '--format', 'prompt').includes('not measured token savings'));
  } finally {
    w.done();
  }
});

const pending = (w) => Object.fromEntries(
  [...w.run('status', 'p').matchAll(/pending {2}(P-[0-9a-f]{8}(?:-\d+)?) {2}(.*)/g)].map((m) => [m[2].trim(), m[1]])
);

test('0.3.1: a task ID survives editing its text', async () => {
  const w = workspace('edit');
  process.env.USB_CONTEXT_DIR = w.env.USB_CONTEXT_DIR;
  try {
    const core = await import('../core.mjs');
    w.run('task', 'p', '--pending', 'first', '--pending', 'second', '--pending', 'third');
    const before = pending(w);
    const save = (pendingSteps, completedSteps = w.task().taskState.completedSteps) =>
      core.updateProjectFields('p', { taskState: { ...w.task().taskState, pendingSteps, completedSteps } });

    save(['first', 'second, reworded', 'third']);
    assert.equal(pending(w)['second, reworded'], before.second);

    // Edit and reorder in one save: unchanged lines keep their IDs wherever they moved.
    save(['third', 'first', 'second, reworded again']);
    assert.equal(pending(w).third, before.third);
    assert.equal(pending(w).first, before.first);

    // A line moved to completed is not an edit of the line that takes its place.
    save(['third', 'second, reworded again', 'brand new'], ['first']);
    assert.notEqual(pending(w)['brand new'], before.first);

    // Re-adding a text whose ID was carried away by an edit gets a different ID.
    w.run('task', 'p', '--pending', 'second');
    const ids = Object.values(pending(w));
    assert.equal(new Set(ids).size, ids.length);

    w.run('task', 'p', '--done-id', before.third);
    assert.ok(w.task().taskState.completedSteps.includes('third'));
  } finally {
    w.done();
  }
});

test('0.3.1: identical pending texts get separate IDs', () => {
  const w = workspace('twins');
  try {
    w.run('task', 'p', '--pending', 'retry', '--pending', 'retry');
    const ids = [...w.run('status', 'p').matchAll(/pending {2}(\S+)/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, 2);
    w.run('task', 'p', '--done-id', ids[1]);
    assert.deepEqual(w.task().taskState.itemIds, [{ id: ids[0], text: 'retry' }]);
  } finally {
    w.done();
  }
});

test('0.3.1: importing a package keeps open questions and IDs', async () => {
  const w = workspace('merge');
  process.env.USB_CONTEXT_DIR = w.env.USB_CONTEXT_DIR;
  try {
    w.run('task', 'p', '--pending', 'local item');
    const exported = path.join(w.repo, 'p.json');
    w.run('export', 'p', '--format', 'json', '--full', '--out', exported);
    const id = pending(w)['local item'];
    w.run('task', 'p', '--question', 'Which port?');
    w.run('import', exported, '--strategy', 'merge', '--confirm');
    const ts = w.task().taskState;
    assert.equal(ts.openQuestions.length, 1);
    assert.deepEqual(ts.itemIds, [{ id, text: 'local item' }]);
  } finally {
    w.done();
  }
});

test('0.3.2: a repository with no commits is not a workspace mismatch', () => {
  const w = workspace('unborn');
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: w.repo, stdio: 'ignore' });
    git('init', '-q');
    w.run('checkpoint', 'p', '--next', 'x');
    const before = w.run('resume', 'p', '--format', 'prompt');
    assert.match(before, /PREFLIGHT: READY_WITH_LIMITATIONS/);
    assert.match(before, /NO_COMMITS/);
    git('commit', '-q', '--allow-empty', '-m', 'first');
    assert.match(w.run('resume', 'p', '--format', 'prompt'), /PREFLIGHT: STALE_CONTEXT/);
  } finally {
    w.done();
  }
});

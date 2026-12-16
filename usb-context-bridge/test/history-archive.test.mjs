import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function withCore(prefix) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}-${Math.random()}`);
  return { core, dataDir };
}

function breakBackupsDir(core) {
  const backupsDir = core.getPaths().backupsDir;
  fs.rmSync(backupsDir, { recursive: true, force: true });
  fs.writeFileSync(backupsDir, 'not-a-directory', 'utf8');
  return backupsDir;
}

function restoreBackupsDir(backupsDir) {
  fs.rmSync(backupsDir, { force: true });
  fs.mkdirSync(backupsDir, { recursive: true });
}

test('P1-3: evidence cap archives dropped records before trimming, and archive failure stops the update', async () => {
  const { core, dataDir } = await withCore('ctxa-evidence-archive-');
  try {
    core.createProject({ projectId: 'evcap', name: 'Evidence cap' });
    for (let i = 0; i < 50; i++) {
      core.updateTaskState('evcap', { evidence: { summary: `EV${i}#` } }, { autoCheckpoint: false });
    }
    assert.equal(core.loadProject('evcap').taskState.verificationEvidence.length, 50);

    const backupsDir = core.getPaths().backupsDir;
    core.updateTaskState('evcap', { evidence: { summary: 'EV50#' } }, { autoCheckpoint: false });
    const capped = core.loadProject('evcap');
    assert.equal(capped.taskState.verificationEvidence.length, 50);
    assert.equal(capped.taskState.verificationEvidence[0].summary, 'EV1#');
    assert.equal(capped.taskState.verificationEvidence[49].summary, 'EV50#');
    const evidenceArchives = fs.readdirSync(backupsDir).filter((f) => f.startsWith('evcap.') && f.endsWith('.evidence-archive.json'));
    assert.equal(evidenceArchives.length, 1, 'one evidence archive is written before trimming');
    const archive = JSON.parse(fs.readFileSync(path.join(backupsDir, evidenceArchives[0]), 'utf8'));
    assert.equal(archive.archiveType, 'verification-evidence-archive');
    assert.equal(archive.projectId, 'evcap');
    assert.equal(archive.reason, 'task-evidence-cap');
    assert.equal(archive.recordCount, 1);
    assert.equal(archive.verificationEvidence.length, 1);
    assert.equal(archive.verificationEvidence[0].summary, 'EV0#');

    // updateProjectFields (MCP/HTTP PUT path) must archive too.
    core.createProject({ projectId: 'evput', name: 'Evidence PUT cap' });
    for (let i = 0; i < 50; i++) {
      core.updateTaskState('evput', { evidence: { summary: `PUT${i}#` } }, { autoCheckpoint: false });
    }
    core.updateProjectFields('evput', { taskState: { evidence: { summary: 'PUT50#' } } });
    const putCapped = core.loadProject('evput');
    assert.equal(putCapped.taskState.verificationEvidence.length, 50);
    assert.equal(putCapped.taskState.verificationEvidence[0].summary, 'PUT1#');
    assert.equal(putCapped.taskState.verificationEvidence[49].summary, 'PUT50#');
    const putArchives = fs.readdirSync(backupsDir).filter((f) => f.startsWith('evput.') && f.endsWith('.evidence-archive.json'));
    assert.equal(putArchives.length, 1);
    const putArchive = JSON.parse(fs.readFileSync(path.join(backupsDir, putArchives[0]), 'utf8'));
    assert.equal(putArchive.verificationEvidence[0].summary, 'PUT0#');

    // Negative: if archiving fails, the update is rejected and the dropped record stays canonical.
    core.createProject({ projectId: 'evfail', name: 'Evidence archive failure' });
    for (let i = 0; i < 50; i++) {
      core.updateTaskState('evfail', { evidence: { summary: `KEEP${i}#` } }, { autoCheckpoint: false });
    }
    const savedBackupsDir = breakBackupsDir(core);
    assert.throws(
      () => core.updateTaskState('evfail', { evidence: { summary: 'SHOULD_NOT_WRITE#' } }, { autoCheckpoint: false }),
      /ENOTDIR|EEXIST|not a directory|backups/i
    );
    restoreBackupsDir(savedBackupsDir);
    const preserved = core.loadProject('evfail');
    assert.equal(preserved.taskState.verificationEvidence.length, 50);
    assert.equal(preserved.taskState.verificationEvidence[0].summary, 'KEEP0#');
    assert.equal(preserved.taskState.verificationEvidence.some((e) => e.summary === 'SHOULD_NOT_WRITE#'), false);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-3: task history cap archives dropped tasks before trimming, and archive failure stops the update', async () => {
  const { core, dataDir } = await withCore('ctxa-history-archive-');
  try {
    core.createProject({ projectId: 'histcap', name: 'History cap' });
    for (let i = 0; i < 52; i++) {
      core.updateTaskState('histcap', { objective: `T${i}` }, { newTask: true, autoCheckpoint: false });
    }
    const capped = core.loadProject('histcap');
    assert.equal(capped.taskHistory.length, 50);
    assert.equal(capped.taskHistory[0].objective, 'T1');
    assert.equal(capped.taskHistory[49].objective, 'T50');
    assert.equal(capped.taskState.objective, 'T51');
    const backupsDir = core.getPaths().backupsDir;
    const historyArchives = fs.readdirSync(backupsDir).filter((f) => f.startsWith('histcap.') && f.endsWith('.task-history-archive.json'));
    assert.equal(historyArchives.length, 1, 'one task-history archive is written before trimming');
    const archive = JSON.parse(fs.readFileSync(path.join(backupsDir, historyArchives[0]), 'utf8'));
    assert.equal(archive.archiveType, 'task-history-archive');
    assert.equal(archive.projectId, 'histcap');
    assert.equal(archive.reason, 'task-history-cap');
    assert.equal(archive.recordCount, 1);
    assert.equal(archive.taskHistory.length, 1);
    assert.equal(archive.taskHistory[0].objective, 'T0');

    // Negative: archive failure must not trim or write the new task.
    core.createProject({ projectId: 'histfail', name: 'History archive failure' });
    for (let i = 0; i < 51; i++) {
      core.updateTaskState('histfail', { objective: `H${i}` }, { newTask: true, autoCheckpoint: false });
    }
    const savedBackupsDir = breakBackupsDir(core);
    assert.throws(
      () => core.updateTaskState('histfail', { objective: 'H51' }, { newTask: true, autoCheckpoint: false }),
      /ENOTDIR|EEXIST|not a directory|backups/i
    );
    restoreBackupsDir(savedBackupsDir);
    const preserved = core.loadProject('histfail');
    assert.equal(preserved.taskHistory.length, 50);
    assert.equal(preserved.taskHistory[0].objective, 'H0');
    assert.equal(preserved.taskHistory[49].objective, 'H49');
    assert.equal(preserved.taskState.objective, 'H50');
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

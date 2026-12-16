import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

async function withCore(prefix) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}-${Math.random()}`);
  return { core, dataDir };
}

test('closure: output guard rejects Windows UNC/device paths', async () => {
  const { core, dataDir } = await withCore('ctxa-guard-');
  try {
    if (process.platform === 'win32') {
      for (const target of ['\\\\localhost\\C$\\project.json', '\\\\?\\C:\\temp\\project.json', '\\\\.\\C:\\temp\\project.json', '//localhost/share/project.json']) {
        assert.throws(
          () => core.assertOutputPathAllowed(target, { force: true }),
          (err) => err.code === 'OUTPUT_PATH_FORBIDDEN' && /UNC\/device/i.test(err.message),
          `expected UNC/device path rejection for ${target}`
        );
      }
    }
    const storeTarget = path.join(dataDir, 'projects', 'inside.json');
    assert.throws(
      () => core.assertOutputPathAllowed(storeTarget, { force: true }),
      (err) => err.code === 'OUTPUT_PATH_FORBIDDEN'
    );
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('closure: legacy schema migration keeps unknown fields in a byte-identical raw backup', async () => {
  const { core, dataDir } = await withCore('ctxa-migraw-');
  try {
    const legacy = {
      schemaVersion: '1.0',
      projectId: 'oldraw',
      name: 'Old Raw Project',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      legacyNotes: 'LEGACY-EXTRA-FIELD-KEEP-ME',
      userContext: {},
      projectContext: {},
      taskState: { objective: 'Continue legacy work', status: 'IN_PROGRESS' },
      decisions: [],
      workingState: {},
      checkpoints: []
    };
    core.ensureDirs();
    const rawText = JSON.stringify(legacy, null, 2);
    const fp = core.projectFilePath('oldraw');
    fs.writeFileSync(fp, rawText, 'utf8');
    const migrated = core.loadProject('oldraw');
    assert.equal(migrated.schemaVersion, '1.1');
    assert.equal(migrated.projectId, 'oldraw');
    assert.equal(migrated.integrity.algorithm, 'sha256-canonical-v1');
    const backupsDir = core.getPaths().backupsDir;
    const rawBackups = fs.readdirSync(backupsDir).filter((f) => f.startsWith('oldraw.') && f.endsWith('.pre-migration.raw.json'));
    assert.equal(rawBackups.length, 1);
    const backupText = fs.readFileSync(path.join(backupsDir, rawBackups[0]), 'utf8');
    assert.equal(backupText, rawText, 'raw backup must be a byte-identical copy of the pre-migration file');
    assert.equal(JSON.parse(backupText).legacyNotes, 'LEGACY-EXTRA-FIELD-KEEP-ME');
    assert.equal(core.verifyProject('oldraw').cleanIntegrity, true);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('closure: one corrupted checkpoint is isolated with raw backup while the project stays usable', async () => {
  const { core, dataDir } = await withCore('ctxa-isolate-');
  try {
    core.createProject({ projectId: 'iso', name: 'Isolation' });
    core.updateTaskState('iso', { objective: 'Keep working with valid checkpoints' }, { autoCheckpoint: false });
    const cp0 = core.createCheckpoint('iso', { sourceAgent: 'test', summary: 'cp-0' });
    const cp1 = core.createCheckpoint('iso', { sourceAgent: 'test', summary: 'cp-1-corrupt-me' });
    const cp2 = core.createCheckpoint('iso', { sourceAgent: 'test', summary: 'cp-2' });
    const fp = core.projectFilePath('iso');
    const tampered = JSON.parse(fs.readFileSync(fp, 'utf8'));
    tampered.checkpoints[1].summary = 'TAMPERED MIDDLE CHECKPOINT';
    const tamperedRaw = Buffer.from(JSON.stringify(tampered, null, 2), 'utf8');
    fs.writeFileSync(fp, tamperedRaw);

    const isolated = core.loadProject('iso');
    assert.equal(isolated.checkpoints.length, 2);
    assert.deepEqual(isolated.checkpoints.map((c) => c.checkpointId), [cp0.checkpointId, cp2.checkpointId]);
    assert.equal(isolated.checkpoints.some((c) => c.summary === 'TAMPERED MIDDLE CHECKPOINT'), false);
    const quarantine = isolated.migrationMeta?.checkpointQuarantine;
    assert.ok(quarantine, 'quarantine migration metadata must be recorded');
    assert.equal(quarantine.reason, 'corrupted-checkpoints-isolated');
    assert.equal(quarantine.quarantined.length, 1);
    assert.equal(quarantine.quarantined[0].checkpointId, cp1.checkpointId);
    const backupsDir = core.getPaths().backupsDir;
    const rawBackup = path.join(backupsDir, quarantine.backupFile);
    assert.deepEqual(fs.readFileSync(rawBackup), tamperedRaw, 'raw pre-quarantine backup must be byte-identical');
    assert.ok(fs.readdirSync(backupsDir).some((f) => f.startsWith('iso.') && f.endsWith('.pre-checkpoint-quarantine.raw.json')));

    // Read/continuation paths no longer fail because of the one corrupted checkpoint.
    const resumed = core.formatMarkdownResume(isolated, core.reconcileProject('iso'));
    assert.match(resumed, /Keep working with valid checkpoints/);
    const verified = core.verifyProject('iso');
    assert.equal(verified.validSchema, true);
    assert.equal(verified.cleanIntegrity, true);
    assert.equal(verified.checkpointCount, 2);

    // A checkpoint with its integrity field removed is also isolated, not silently trusted.
    core.createProject({ projectId: 'isomissing', name: 'Isolation missing checkpoint hash' });
    core.updateTaskState('isomissing', { objective: 'Missing cp hash' }, { autoCheckpoint: false });
    const miss0 = core.createCheckpoint('isomissing', { sourceAgent: 'test', summary: 'valid-cp' });
    core.createCheckpoint('isomissing', { sourceAgent: 'test', summary: 'missing-hash-cp' });
    const missPath = core.projectFilePath('isomissing');
    const missRaw = JSON.parse(fs.readFileSync(missPath, 'utf8'));
    delete missRaw.checkpoints[1].integrity;
    fs.writeFileSync(missPath, JSON.stringify(missRaw, null, 2), 'utf8');
    const missIsolated = core.loadProject('isomissing');
    assert.equal(missIsolated.checkpoints.length, 1);
    assert.equal(missIsolated.checkpoints[0].checkpointId, miss0.checkpointId);
    assert.equal(missIsolated.migrationMeta.checkpointQuarantine.quarantined.length, 1);

    // Project-level integrity is still enforced when no checkpoint is corrupted.
    core.createProject({ projectId: 'fieldtamper', name: 'Field tamper' });
    const tamperPath = core.projectFilePath('fieldtamper');
    const tamperRaw = JSON.parse(fs.readFileSync(tamperPath, 'utf8'));
    tamperRaw.projectContext.projectInstructions = 'SILENT-TAMPER';
    fs.writeFileSync(tamperPath, JSON.stringify(tamperRaw, null, 2), 'utf8');
    assert.throws(() => core.loadProject('fieldtamper'), /Project integrity mismatch/i);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('closure: budget uses characters; approxTokens is display-only and help says model limits are the user responsibility', async () => {
  const { core, dataDir } = await withCore('ctxa-budget-');
  try {
    const comp = await import(`../lib/compaction.mjs?t=${Date.now()}-${Math.random()}`);
    core.createProject({ projectId: 'budget', name: 'Budget' });
    core.updateTaskState('budget', { objective: 'PROTECTED-BUDGET-OBJECTIVE', acceptanceCriteria: ['criteria-1'] }, { autoCheckpoint: false });
    for (let i = 0; i < 4; i++) {
      core.recordDecision('budget', {
        summary: `Budget decision ${i} summary `.padEnd(100, 's'),
        selectedApproach: `approach-${i}`,
        rejectedAlternatives: `rejected-${i}`,
        rationale: `rationale-${i} `.padEnd(500, 'r')
      }, { autoCheckpoint: false });
    }
    const project = core.loadProject('budget');
    const rec = core.reconcileProject('budget');
    const prompt = comp.formatCompactPrompt(project, rec, { maxChars: 3000 });
    assert.ok(prompt.length <= 3000, 'character budget must be enforced');
    assert.match(prompt, /\[BUDGET WARNING: .*fit 3000 chars \(~750 approx tokens\)/);
    assert.match(prompt, /PROTECTED-BUDGET-OBJECTIVE/);
    assert.throws(
      () => comp.formatCompactPrompt(project, rec, { maxChars: 300 }),
      (err) => err.code === 'BUDGET_INSUFFICIENT' && typeof err.requiredChars === 'number' && err.budget === 300 && /approx tokens/.test(err.message)
    );
    const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs');
    const help = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /character limit enforced/i);
    assert.match(help.stdout, /never guarantees a model's real context-window limit/i);
    assert.match(help.stdout, /you are responsible for the target model's limit/i);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('canonical store: update archives previous record, delete copies raw file, project integrity detects tampering', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-canonical-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}-canonical`);

  try {
    // Project integrity is written on creation and updated on every write.
    core.createProject({ projectId: 'canon', name: 'Canonical' });
    const fp = core.projectFilePath('canon');
    const createdRaw = JSON.parse(fs.readFileSync(fp, 'utf8'));
    assert.equal(createdRaw.integrity.algorithm, 'sha256-canonical-v1');
    assert.match(createdRaw.integrity.digest, /^[0-9a-f]{64}$/);
    const { integrity: createdIntegrity, ...createdBody } = createdRaw;
    assert.equal(createdIntegrity.digest, core.sha256Canonical(createdBody));

    core.updateTaskState('canon', { objective: 'OLD_OBJECTIVE', nextAction: 'Keep old data' }, { autoCheckpoint: false });
    core.recordDecision('canon', {
      summary: 'OLD_DECISION_SUMMARY',
      selectedApproach: 'OLD_APPROACH',
      rationale: 'OLD_RATIONALE',
      critical: true,
      autoCheckpoint: false
    });
    core.updateProjectFields('canon', {
      userContext: { approvalRules: 'OLD_RULE: keep original approval rule' },
      projectContext: { projectInstructions: 'OLD_PROJECT_INSTRUCTIONS' }
    });
    const beforeUpdate = JSON.parse(fs.readFileSync(fp, 'utf8'));
    assert.equal(beforeUpdate.integrity.digest, core.sha256Canonical((() => { const { integrity, ...rest } = beforeUpdate; return rest; })()));

    // P0-1: updateProjectFields archives old values before replacing userContext, projectContext, decisions.
    const backupsBefore = new Set(fs.readdirSync(core.getPaths().backupsDir));
    const updated = core.updateProjectFields('canon', {
      userContext: { approvalRules: 'NEW_RULE' },
      projectContext: { projectInstructions: 'NEW_PROJECT_INSTRUCTIONS', architectureSummary: 'NEW_ARCH' },
      decisions: []
    });
    assert.equal(updated.projectContext.projectInstructions, 'NEW_PROJECT_INSTRUCTIONS');
    assert.equal(updated.userContext.approvalRules, 'NEW_RULE');
    assert.equal(updated.decisions.length, 0);
    const newBackups = fs.readdirSync(core.getPaths().backupsDir).filter((f) => !backupsBefore.has(f));
    assert.ok(newBackups.length >= 1, 'update must create a pre-update backup');
    const preUpdateBackup = JSON.parse(fs.readFileSync(path.join(core.getPaths().backupsDir, newBackups[0]), 'utf8'));
    const backupPkg = preUpdateBackup.package || preUpdateBackup;
    assert.equal(backupPkg.projectContext.projectInstructions, 'OLD_PROJECT_INSTRUCTIONS');
    assert.equal(backupPkg.userContext.approvalRules, 'OLD_RULE: keep original approval rule');
    assert.ok(backupPkg.decisions.some((d) => d.summary === 'OLD_DECISION_SUMMARY'));

    // P0-1: archive failure must stop the update and leave the canonical record unchanged.
    const backupsDir = core.getPaths().backupsDir;
    fs.rmSync(backupsDir, { recursive: true, force: true });
    fs.writeFileSync(backupsDir, 'not-a-directory', 'utf8');
    assert.throws(() => core.updateProjectFields('canon', { projectContext: { projectInstructions: 'SHOULD_NOT_WRITE' } }));
    fs.rmSync(backupsDir, { force: true });
    fs.mkdirSync(backupsDir, { recursive: true });
    assert.equal(core.loadProject('canon').projectContext.projectInstructions, 'NEW_PROJECT_INSTRUCTIONS');
    assert.equal(core.loadProject('canon').userContext.approvalRules, 'NEW_RULE');

    // P1-1: tampering with project fields breaks integrity verification on load.
    const tampered = JSON.parse(fs.readFileSync(fp, 'utf8'));
    tampered.userContext.approvalRules = 'TAMPERED_RULE';
    fs.writeFileSync(fp, JSON.stringify(tampered, null, 2), 'utf8');
    assert.throws(() => core.loadProject('canon'), /Project integrity mismatch/i);

    // Legacy records without the integrity field are still accepted.
    const legacyNoIntegrity = JSON.parse(fs.readFileSync(fp, 'utf8'));
    delete legacyNoIntegrity.integrity;
    legacyNoIntegrity.userContext.approvalRules = 'LEGACY_VALID_RULE';
    fs.writeFileSync(fp, JSON.stringify(legacyNoIntegrity, null, 2), 'utf8');
    assert.equal(core.loadProject('canon').userContext.approvalRules, 'LEGACY_VALID_RULE');

    // P0-2: delete copies the raw file first; corrupted files can be revoked with a byte-identical raw copy.
    core.createProject({ projectId: 'delete-ok', name: 'Delete OK' });
    const deletePath = core.projectFilePath('delete-ok');
    const deleteRaw = fs.readFileSync(deletePath);
    const delRes = core.deleteProject('delete-ok');
    assert.equal(delRes.deleted, true);
    assert.ok(delRes.backupFile && fs.existsSync(delRes.backupFile), 'delete must report an existing raw backup');
    assert.deepEqual(fs.readFileSync(delRes.backupFile), deleteRaw);
    assert.equal(fs.existsSync(deletePath), false);

    const corruptedPath = core.projectFilePath('corrupted-delete');
    fs.writeFileSync(corruptedPath, '{not-valid-json', 'utf8');
    const corruptedRes = core.deleteProject('corrupted-delete');
    assert.equal(corruptedRes.deleted, true);
    assert.equal(fs.readFileSync(corruptedRes.backupFile, 'utf8'), '{not-valid-json');
    assert.equal(fs.existsSync(corruptedPath), false);

    // P0-2: if the raw backup cannot be created, deletion must stop and the project must remain readable.
    core.createProject({ projectId: 'delete-fail', name: 'Delete Fail' });
    const keepPath = core.projectFilePath('delete-fail');
    fs.rmSync(backupsDir, { recursive: true, force: true });
    fs.writeFileSync(backupsDir, 'not-a-directory', 'utf8');
    assert.throws(() => core.deleteProject('delete-fail'));
    fs.rmSync(backupsDir, { force: true });
    fs.mkdirSync(backupsDir, { recursive: true });
    assert.equal(fs.existsSync(keepPath), true);
    assert.equal(core.loadProject('delete-fail').name, 'Delete Fail');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

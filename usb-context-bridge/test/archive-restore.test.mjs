import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs');

async function withCore(prefix) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}-${Math.random()}`);
  const server = await import(`../server.mjs?t=${Date.now()}-${Math.random()}`);
  return { core, server, dataDir };
}

function runCli(args, dataDir) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, USB_CONTEXT_DIR: dataDir }
  });
}

function archiveFiles(core, projectId, suffix) {
  const backupsDir = core.getPaths().backupsDir;
  return fs.readdirSync(backupsDir).filter((f) => f.startsWith(`${projectId}.`) && f.endsWith(suffix));
}

test('archives: checkpoint archive is versioned, hash-sealed, tamper-evident, and restorable via CLI and MCP', async () => {
  const { core, server, dataDir } = await withCore('ctxa-archive-checkpoint-');
  try {
    core.createProject({ projectId: 'arcapp', name: 'Archive App' });
    core.updateProjectFields('arcapp', { retentionPolicy: { maxCheckpoints: 5 } });
    const created = [];
    for (let i = 0; i < 7; i++) {
      created.push(core.createCheckpoint('arcapp', { sourceAgent: 'test', summary: `cp-${i}` }));
    }
    const files = archiveFiles(core, 'arcapp', '.checkpoints-archive.json');
    assert.equal(files.length, 2);
    const backupsDir = core.getPaths().backupsDir;
    const archives = files.map((f) => ({
      file: f,
      path: path.join(backupsDir, f),
      data: JSON.parse(fs.readFileSync(path.join(backupsDir, f), 'utf8'))
    })).sort((a, b) => String(a.data.checkpoints[0].createdAt).localeCompare(String(b.data.checkpoints[0].createdAt)));
    for (const entry of archives) {
      const archive = entry.data;
      assert.equal(archive.archiveType, 'checkpoint-archive');
      assert.equal(archive.archiveVersion, 1);
      assert.ok(archive.archiveId);
      assert.equal(archive.projectId, 'arcapp');
      assert.equal(archive.integrity.algorithm, 'sha256-canonical-v1');
      const { integrity, ...archiveBody } = archive;
      assert.equal(integrity.digest, core.sha256Canonical(archiveBody));
    }
    const combinedArchived = archives.flatMap((entry) => entry.data.checkpoints);
    assert.equal(combinedArchived.length, 2);
    assert.deepEqual(combinedArchived[0], created[0]);
    assert.deepEqual(combinedArchived[1], created[1]);

    const listed = core.listArchives('arcapp');
    const checkpointListed = listed.filter((a) => a.archiveType === 'checkpoint-archive');
    assert.equal(checkpointListed.length, 2);
    assert.ok(listed.every((a) => a.integrityValid === true));
    assert.equal(checkpointListed.reduce((sum, a) => sum + a.recordCount, 0), 2);

    // Tampered archive must be rejected; missing integrity must be rejected too.
    const firstArchive = archives[0].data;
    const { integrity: _integrity, ...archiveBody } = firstArchive;
    const tamperedPath = path.join(backupsDir, 'arcapp.tampered.checkpoints-archive.json');
    fs.writeFileSync(tamperedPath, JSON.stringify({ ...firstArchive, reason: 'tampered' }), 'utf8');
    assert.throws(() => core.restoreArchive(tamperedPath), (err) => err.code === 'ARCHIVE_INTEGRITY_MISMATCH');
    const unsignedPath = path.join(backupsDir, 'arcapp.unsigned.checkpoints-archive.json');
    fs.writeFileSync(unsignedPath, JSON.stringify(archiveBody), 'utf8');
    assert.throws(() => core.restoreArchive(unsignedPath), (err) => err.code === 'ARCHIVE_INTEGRITY_MISSING');
    const outside = path.join(dataDir, 'outside-archive.json');
    fs.writeFileSync(outside, fs.readFileSync(archives[0].path), 'utf8');
    assert.throws(() => core.restoreArchive(outside), (err) => err.code === 'ARCHIVE_PATH_FORBIDDEN');

    // Restore by core: exact archived record content and checkpoint digests are preserved.
    let totalRestored = 0;
    for (const entry of archives) {
      const restored = core.restoreArchive(entry.path, { projectId: 'arcapp' });
      assert.equal(restored.alreadyPresent, false);
      totalRestored += restored.restoredCount;
    }
    assert.equal(totalRestored, 2);
    const after = core.loadProject('arcapp');
    assert.equal(after.checkpoints.length, 7);
    assert.deepEqual(after.checkpoints[0], combinedArchived[0]);
    assert.deepEqual(after.checkpoints[1], combinedArchived[1]);
    const verified = core.verifyProject('arcapp');
    assert.equal(verified.cleanIntegrity, true);
    assert.equal(verified.brokenParentLinks, 0);
    // Idempotent restore does not duplicate records.
    const second = core.restoreArchive(archives[0].file, { projectId: 'arcapp' });
    assert.equal(second.alreadyPresent, true);
    assert.equal(second.restoredCount, 0);
    assert.equal(core.loadProject('arcapp').checkpoints.length, 7);

    // MCP: scoped listing/restore, wrong-project denial, read-only denial.
    core.createProject({ projectId: 'mcpapp', name: 'MCP Archive App' });
    core.updateProjectFields('mcpapp', { retentionPolicy: { maxCheckpoints: 5 } });
    for (let i = 0; i < 6; i++) core.createCheckpoint('mcpapp', { sourceAgent: 'test', summary: `mcp-cp-${i}` });
    const mcpFiles = archiveFiles(core, 'mcpapp', '.checkpoints-archive.json');
    assert.equal(mcpFiles.length, 1);
    const mcpArchive = JSON.parse(fs.readFileSync(path.join(backupsDir, mcpFiles[0]), 'utf8'));
    const scoped = server.createMcpExecutor({ scopedProjectId: 'mcpapp' }).executeMcpTool;
    const listedScoped = scoped('usb_context_list_archives', {});
    const scopedArchives = listedScoped.filter((a) => a.archiveType === 'checkpoint-archive');
    assert.equal(scopedArchives.length, 1);
    assert.equal(scopedArchives[0].projectId, 'mcpapp');
    assert.ok(listedScoped.every((a) => a.projectId === 'mcpapp'));
    assert.throws(() => scoped('usb_context_list_archives', { projectId: 'arcapp' }), /Access denied/);
    assert.throws(() => scoped('usb_context_restore_archive', { projectId: 'arcapp', archiveFile: files[0] }), /Access denied/);
    assert.throws(
      () => scoped('usb_context_restore_archive', { projectId: 'mcpapp', archiveFile: archives[0].path }),
      (err) => err.code === 'ARCHIVE_PROJECT_MISMATCH'
    );
    const readOnly = server.createMcpExecutor({ scopedProjectId: 'mcpapp', readOnly: true }).executeMcpTool;
    assert.throws(
      () => readOnly('usb_context_restore_archive', { projectId: 'mcpapp', archiveFile: mcpFiles[0] }),
      /Permission denied/
    );
    const mcpRestored = scoped('usb_context_restore_archive', { projectId: 'mcpapp', archiveFile: mcpFiles[0] });
    assert.equal(mcpRestored.restoredCount, 1);
    assert.deepEqual(mcpRestored.project.checkpoints[0], mcpArchive.checkpoints[0]);
    const mcpHistory = scoped('usb_context_history', { projectId: 'mcpapp' });
    assert.ok(mcpHistory.some((cp) => cp.checkpointId === mcpArchive.checkpoints[0].checkpointId), 'authorized MCP history must see restored checkpoint');

    // CLI: archives + restore + restore-archive + verify.
    core.createProject({ projectId: 'cliarc', name: 'CLI Archive App' });
    core.updateProjectFields('cliarc', { retentionPolicy: { maxCheckpoints: 5 } });
    for (let i = 0; i < 6; i++) core.createCheckpoint('cliarc', { sourceAgent: 'test', summary: `cli-cp-${i}` });
    const cliArchiveFiles = archiveFiles(core, 'cliarc', '.checkpoints-archive.json');
    assert.equal(cliArchiveFiles.length, 1);
    const cliArchiveFile = cliArchiveFiles[0];
    const cliArchive = JSON.parse(fs.readFileSync(path.join(backupsDir, cliArchiveFile), 'utf8'));
    const cliList = runCli(['archives', 'cliarc', '--json'], dataDir);
    assert.equal(cliList.status, 0, cliList.stderr);
    assert.equal(JSON.parse(cliList.stdout)[0].integrityValid, true);
    const cliRestore = runCli(['restore', path.join(backupsDir, cliArchiveFile), '--strategy', 'merge', '--json'], dataDir);
    assert.equal(cliRestore.status, 0, cliRestore.stderr);
    const cliRestoreJson = JSON.parse(cliRestore.stdout);
    assert.equal(cliRestoreJson.strategy, 'archive-restore');
    assert.equal(cliRestoreJson.project.checkpoints[0].checkpointId, cliArchive.checkpoints[0].checkpointId);
    const cliRestoreArchive = runCli(['restore-archive', cliArchiveFile, '--project', 'cliarc', '--json'], dataDir);
    assert.equal(cliRestoreArchive.status, 0, cliRestoreArchive.stderr);
    assert.equal(JSON.parse(cliRestoreArchive.stdout).alreadyPresent, true);
    assert.equal(core.loadProject('cliarc').checkpoints[0].checkpointId, cliArchive.checkpoints[0].checkpointId);
    const cliVerify = runCli(['verify', 'cliarc', '--json'], dataDir);
    assert.equal(cliVerify.status, 0, cliVerify.stderr);
    assert.equal(JSON.parse(cliVerify.stdout).cleanIntegrity, true);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('archives: evidence and task-history archives are hash-sealed and restore exact dropped records', async () => {
  const { core, dataDir } = await withCore('ctxa-archive-history-');
  try {
    core.createProject({ projectId: 'evarc', name: 'Evidence Archive' });
    for (let i = 0; i < 50; i++) {
      core.updateTaskState('evarc', { evidence: { summary: `EV${i}#` } }, { autoCheckpoint: false });
    }
    core.updateTaskState('evarc', { evidence: { summary: 'EV50#' } }, { autoCheckpoint: false });
    const backupsDir = core.getPaths().backupsDir;
    const evArchiveFile = archiveFiles(core, 'evarc', '.evidence-archive.json')[0];
    const evArchive = JSON.parse(fs.readFileSync(path.join(backupsDir, evArchiveFile), 'utf8'));
    assert.equal(evArchive.integrity.algorithm, 'sha256-canonical-v1');
    const { integrity: evIntegrity, ...evBody } = evArchive;
    assert.equal(evIntegrity.digest, core.sha256Canonical(evBody));
    const evRestored = core.restoreArchive(evArchiveFile, { projectId: 'evarc' });
    assert.equal(evRestored.restoredCount, 1);
    const evProject = core.loadProject('evarc');
    assert.equal(evProject.taskState.verificationEvidence.length, 51);
    assert.deepEqual(evProject.taskState.verificationEvidence[0], evArchive.verificationEvidence[0]);
    assert.equal(evProject.taskState.verificationEvidence[0].summary, 'EV0#');
    assert.equal(evProject.taskState.verificationEvidence[50].summary, 'EV50#');

    core.createProject({ projectId: 'tharc', name: 'Task History Archive' });
    for (let i = 0; i < 52; i++) {
      core.updateTaskState('tharc', { objective: `T${i}` }, { newTask: true, autoCheckpoint: false });
    }
    const thArchiveFile = archiveFiles(core, 'tharc', '.task-history-archive.json')[0];
    const thArchive = JSON.parse(fs.readFileSync(path.join(backupsDir, thArchiveFile), 'utf8'));
    assert.equal(thArchive.integrity.algorithm, 'sha256-canonical-v1');
    const thRestored = core.restoreArchive(thArchiveFile, { projectId: 'tharc' });
    assert.equal(thRestored.restoredCount, 1);
    const thProject = core.loadProject('tharc');
    assert.equal(thProject.taskHistory.length, 51);
    assert.deepEqual(thProject.taskHistory[0], thArchive.taskHistory[0]);
    assert.equal(thProject.taskHistory[0].objective, 'T0');
    assert.equal(thProject.taskHistory[50].objective, 'T50');
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('integrity: missing project hash is reported by verify and migrated only with raw backup and recorded migration', async () => {
  const { core, dataDir } = await withCore('ctxa-missing-hash-');
  try {
    core.createProject({ projectId: 'legacyhash', name: 'Legacy Hash' });
    core.updateTaskState('legacyhash', { objective: 'KEEP-THIS-OBJECTIVE' }, { autoCheckpoint: false });
    const fp = core.projectFilePath('legacyhash');
    const rawWithIntegrity = fs.readFileSync(fp);
    const parsed = JSON.parse(rawWithIntegrity.toString('utf8'));
    delete parsed.integrity;
    const rawWithoutIntegrity = Buffer.from(JSON.stringify(parsed, null, 2), 'utf8');
    fs.writeFileSync(fp, rawWithoutIntegrity);

    // Direct verify reports missing integrity instead of silently validating it.
    const before = core.verifyProject('legacyhash');
    assert.equal(before.cleanIntegrity, false);
    assert.equal(before.integrity.present, false);
    assert.equal(before.integrity.status, 'MISSING');
    assert.ok(before.warnings.some((w) => /integrity hash is missing/i.test(w)));
    const cliBefore = runCli(['verify', 'legacyhash', '--json'], dataDir);
    assert.equal(cliBefore.status, 2);

    // Load performs a recorded, backed-up migration; raw bytes are preserved for recovery.
    const loaded = core.loadProject('legacyhash');
    assert.equal(loaded.taskState.objective, 'KEEP-THIS-OBJECTIVE');
    const migratedRaw = JSON.parse(fs.readFileSync(fp, 'utf8'));
    assert.equal(migratedRaw.integrity.algorithm, 'sha256-canonical-v1');
    const { integrity, ...body } = migratedRaw;
    assert.equal(integrity.digest, core.sha256Canonical(body));
    assert.equal(migratedRaw.migrationMeta.integrityBackfill.previousIntegrity, 'missing');
    assert.ok(migratedRaw.migrationMeta.integrityBackfill.backupFile.endsWith('.pre-integrity-seal.raw.json'));
    const backupsDir = core.getPaths().backupsDir;
    const rawBackup = path.join(backupsDir, migratedRaw.migrationMeta.integrityBackfill.backupFile);
    assert.deepEqual(fs.readFileSync(rawBackup), rawWithoutIntegrity);
    const auditFiles = fs.readdirSync(backupsDir).filter((f) => f.startsWith('legacyhash.') && f.endsWith('.integrity-migration.json'));
    assert.equal(auditFiles.length, 1);
    const audit = JSON.parse(fs.readFileSync(path.join(backupsDir, auditFiles[0]), 'utf8'));
    assert.equal(audit.migrationType, 'integrity-backfill');
    assert.equal(audit.backupSha256, migratedRaw.migrationMeta.integrityBackfill.backupSha256);
    assert.equal(audit.projectIntegrityDigest, migratedRaw.integrity.digest);

    const after = core.verifyProject('legacyhash');
    assert.equal(after.cleanIntegrity, true);
    assert.equal(after.integrity.status, 'VALID_WITH_RECORDED_BACKFILL');
    assert.equal(after.integrity.backfilled, true);
    assert.ok(after.warnings.some((w) => /backfilled/i.test(w)));
    const backupCount = fs.readdirSync(backupsDir).length;
    core.loadProject('legacyhash');
    assert.equal(fs.readdirSync(backupsDir).length, backupCount, 'migration must run only once');
    assert.equal(core.loadProject('legacyhash').taskState.objective, 'KEEP-THIS-OBJECTIVE');

    // A present-but-tampered hash still fails closed.
    const tampered = JSON.parse(fs.readFileSync(fp, 'utf8'));
    tampered.taskState.objective = 'TAMPERED';
    fs.writeFileSync(fp, JSON.stringify(tampered, null, 2), 'utf8');
    assert.throws(() => core.loadProject('legacyhash'), /Project integrity mismatch/i);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

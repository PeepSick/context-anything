import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs');
const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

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

test('B1: project-field tampering combined with a corrupt checkpoint is never quarantined/re-sealed; quarantine warnings stay persistent', async () => {
  const { core, dataDir } = await withCore('ctxa-b1-');
  try {
    for (const [label, mutate] of [
      ['decision', (p) => { p.decisions[0].selectedApproach = 'EVIL-APPROACH'; }],
      ['instructions', (p) => { p.projectContext.projectInstructions = 'EVIL-INSTRUCTIONS'; }],
      ['approvalRules', (p) => { p.userContext.approvalRules = 'EVIL-APPROVAL-RULE'; }],
      ['protectedFacts', (p) => { p.taskState.acceptanceCriteria = ['EVIL-ACCEPTANCE']; p.taskState.blockers = ['EVIL-BLOCKER']; }]
    ]) {
      const id = `b1-${label}`;
      core.createProject({ projectId: id, name: id });
      core.recordDecision(id, { summary: 'safe decision', selectedApproach: 'SAFE-APPROACH', rationale: 'safe', critical: true }, { autoCheckpoint: false });
      core.updateProjectFields(id, { projectContext: { projectInstructions: 'SAFE-INSTRUCTIONS' }, userContext: { approvalRules: 'SAFE-APPROVAL-RULE' } });
      core.updateTaskState(id, { objective: 'SAFE-OBJECTIVE', acceptanceCriteria: ['SAFE-ACCEPTANCE'], blockers: ['SAFE-BLOCKER'] }, { autoCheckpoint: false });
      core.createCheckpoint(id, { sourceAgent: 'test', summary: 'cp-0', refreshGit: false });
      const fp = core.projectFilePath(id);
      const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
      mutate(raw);
      raw.checkpoints[0].summary = 'CORRUPTED-CHECKPOINT';
      fs.writeFileSync(fp, JSON.stringify(raw, null, 2), 'utf8');
      assert.throws(() => core.loadProject(id), /Project integrity mismatch.*core non-checkpoint fields/i, `${label} tamper must fail closed`);
      assert.throws(() => core.verifyProject(id), /integrity mismatch/i);
      // No quarantine/reseal occurred; the raw backups directory only has normal pre-update backups, no quarantine record in project.
      const after = JSON.parse(fs.readFileSync(fp, 'utf8'));
      assert.equal(after.decisions[0].selectedApproach === 'EVIL-APPROACH' || after.projectContext.projectInstructions === 'EVIL-INSTRUCTIONS' || after.userContext.approvalRules === 'EVIL-APPROVAL-RULE' || after.taskState.blockers.includes('EVIL-BLOCKER'), true);
    }

    // Valid core + corrupt checkpoint only: quarantine allowed, with persistent verify warning.
    core.createProject({ projectId: 'b1-ok', name: 'B1 OK' });
    core.updateTaskState('b1-ok', { objective: 'KEEP-SAFE' }, { autoCheckpoint: false });
    core.createCheckpoint('b1-ok', { sourceAgent: 'test', summary: 'cp-ok', refreshGit: false });
    core.createCheckpoint('b1-ok', { sourceAgent: 'test', summary: 'cp-bad', refreshGit: false });
    const okPath = core.projectFilePath('b1-ok');
    const okRaw = JSON.parse(fs.readFileSync(okPath, 'utf8'));
    okRaw.checkpoints[1].summary = 'ONLY-CHECKPOINT-CORRUPT';
    fs.writeFileSync(okPath, JSON.stringify(okRaw, null, 2), 'utf8');
    const loaded = core.loadProject('b1-ok');
    assert.equal(loaded.checkpoints.length, 1);
    const verified = core.verifyProject('b1-ok');
    assert.equal(verified.integrity.status, 'VALID');
    assert.ok(verified.warnings.some((w) => /Corrupted checkpoints were quarantined/i.test(w)), 'verify must persist a quarantine warning');
    assert.ok(loaded.migrationMeta.checkpointQuarantine);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('B2: canonical filesystem containment blocks 8.3, SUBST, ADS, trailing dot/space, junction, hardlink and UNC aliases across output commands', async () => {
  const { core, dataDir } = await withCore('ctxa-b2-');
  const substDrive = ['Q', 'R', 'S', 'T'].find((l) => !fs.existsSync(`${l}:\\`));
  try {
    core.createProject({ projectId: 'guard', name: 'Guard' });
    const storeFile = core.projectFilePath('guard');
    const before = sha(storeFile);
    const targetForms = process.platform === 'win32' ? [
      storeFile + '::$DATA', storeFile + '.', storeFile + ' ',
      dataDir + '.\\projects\\guard.json', dataDir + ' \\projects\\guard.json', dataDir + '\\projects.\\guard.json'
    ] : [storeFile, path.join(dataDir, 'projects', 'new-output.json')];
    if (process.platform === 'win32') {
      targetForms.push('\\\\localhost\\C$\\guard.json', '\\\\?\\' + storeFile, '\\\\.\\' + storeFile);
      try {
        const short = execSync(`cmd /c for %I in ("${dataDir}") do @echo %~sI`, { encoding: 'utf8' }).trim();
        if (short && short.toLowerCase() !== dataDir.toLowerCase()) targetForms.push(short + '\\projects\\guard.json');
      } catch {
        // 8.3 alias generation unavailable on this filesystem
      }
      if (substDrive) {
        spawnSync('subst', [`${substDrive}:`, dataDir]);
        if (fs.existsSync(`${substDrive}:\\`)) targetForms.push(`${substDrive}:\\projects\\guard.json`);
      }
    }
    for (const target of targetForms) {
      assert.throws(() => core.assertOutputPathAllowed(target, { force: true }), (err) => err.code === 'OUTPUT_PATH_FORBIDDEN', `alias must be rejected: ${target}`);
    }

    // Junction/symlink alias to the store, when OS permissions allow creating one.
    const aliasBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-b2-link-'));
    try {
      const junction = path.join(aliasBase, 'store-link');
      let linked = false;
      try {
        fs.symlinkSync(dataDir, junction, 'junction');
        linked = true;
      } catch {
        try {
          fs.symlinkSync(dataDir, junction, 'dir');
          linked = true;
        } catch {
          // privileges disallow symlink/junction creation
        }
      }
      if (linked) {
        assert.throws(() => core.assertOutputPathAllowed(path.join(junction, 'projects', 'guard.json'), { force: true }), (err) => err.code === 'OUTPUT_PATH_FORBIDDEN');
      }
      // Hardlink to a store file.
      const hard = path.join(aliasBase, 'hardlink.json');
      let hardlinked = false;
      try {
        fs.linkSync(storeFile, hard);
        hardlinked = true;
      } catch {
        // hardlink unsupported/permission denied
      }
      if (hardlinked) {
        assert.throws(() => core.assertOutputPathAllowed(hard, { force: true }), (err) => err.code === 'OUTPUT_PATH_FORBIDDEN');
      }
    } finally {
      fs.rmSync(aliasBase, { recursive: true, force: true });
    }

    // CLI protection applies to every output-producing command (not only compact), including --force.
    const cliForms = targetForms.filter((t) => process.platform === 'win32' || t === targetForms[0]).slice(0, 4);
    for (const target of cliForms) {
      for (const args of [
        ['compact', 'guard', '--out', target, '--force'],
        ['handoff', 'guard', '--to', 'manual', '--out', target, '--force'],
        ['resume', 'guard', '--format', 'markdown', '--out', target, '--force'],
        ['export', 'guard', '--format', 'json', '--out', target, '--force'],
        ['backup', 'guard', '--out', target, '--force']
      ]) {
        const res = runCli(args, dataDir);
        assert.notEqual(res.status, 0, `${args[0]} must refuse alias target ${target}`);
        assert.equal(sha(storeFile), before, `${args[0]} must not modify the canonical store through alias ${target}`);
      }
    }
  } finally {
    if (substDrive) spawnSync('subst', [`${substDrive}:`, '/d']);
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('B3: unsigned backups require --allow-unsigned with warning/audit/UNVERIFIED provenance; digest mismatch is never bypassed', async () => {
  const { core, dataDir } = await withCore('ctxa-b3-');
  try {
    core.createProject({ projectId: 'unsigned', name: 'Unsigned' });
    core.updateProjectFields('unsigned', { projectContext: { projectInstructions: 'REAL-INSTRUCTIONS' } });
    const backup = core.backupProject('unsigned');
    const rawPkg = JSON.parse(fs.readFileSync(backup.backupFile, 'utf8'));
    const stripped = JSON.parse(JSON.stringify(rawPkg));
    delete stripped.integrity;
    stripped.projectContext.projectInstructions = 'FORGED-INSTRUCTIONS';
    const unsignedFile = path.join(dataDir, 'unsigned-forged.json');
    fs.writeFileSync(unsignedFile, JSON.stringify(stripped, null, 2), 'utf8');

    const refused = runCli(['restore', unsignedFile, '--strategy', 'replace', '--confirm'], dataDir);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /allow-unsigned/i);
    assert.equal(core.loadProject('unsigned').projectContext.projectInstructions, 'REAL-INSTRUCTIONS');

    const accepted = runCli(['restore', unsignedFile, '--strategy', 'replace', '--confirm', '--allow-unsigned'], dataDir);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.match(accepted.stderr, /WARNING:.*UNVERIFIED/i);
    const restored = core.loadProject('unsigned');
    assert.equal(restored.projectContext.projectInstructions, 'FORGED-INSTRUCTIONS');
    assert.equal(restored.userContext.provenance, 'UNVERIFIED');
    assert.ok(restored.migrationMeta.unsignedRecovery, 'unsigned recovery must be recorded in the project');
    const audits = fs.readdirSync(core.getPaths().backupsDir).filter((f) => f.startsWith('unsigned-restore.') && f.endsWith('.json'));
    assert.ok(audits.length >= 1, 'persistent unsigned-restore audit file required');

    // Known digest mismatch must never be accepted, even with --allow-unsigned.
    const tampered = JSON.parse(JSON.stringify(rawPkg));
    tampered.projectContext.projectInstructions = 'SIGNED-BUT-TAMPERED';
    const tamperedFile = path.join(dataDir, 'signed-tampered.json');
    fs.writeFileSync(tamperedFile, JSON.stringify(tampered, null, 2), 'utf8');
    const rejected = runCli(['restore', tamperedFile, '--strategy', 'replace', '--confirm', '--allow-unsigned'], dataDir);
    assert.equal(rejected.status, 2);
    assert.match(rejected.stderr, /integrity verification failed|integrity mismatch/i);
    assert.equal(core.loadProject('unsigned').projectContext.projectInstructions, 'FORGED-INSTRUCTIONS');
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('B4: pre-revoke raw, pre-update backup, pre-migration raw recovery and corrupted backup visibility work across CLI/MCP/HTTP', async () => {
  const { core, server, dataDir } = await withCore('ctxa-b4-');
  const httpServer = server.createHttpServer({ port: 0 });
  await new Promise((resolve) => httpServer.server.listen(0, '127.0.0.1', resolve));
  const port = httpServer.server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const authHeaders = { Authorization: `Bearer ${httpServer.apiToken}`, 'Content-Type': 'application/json' };
  try {
    // Pre-update backup: MCP discovery + restore restores old instruction value without losing newer records.
    core.createProject({ projectId: 'preupd', name: 'Pre Update' });
    core.updateProjectFields('preupd', { projectContext: { projectInstructions: 'OLD-INSTRUCTIONS' } });
    core.updateProjectFields('preupd', { projectContext: { projectInstructions: 'NEW-INSTRUCTIONS' } });
    const backupsDir = core.getPaths().backupsDir;
    const preBackup = fs.readdirSync(backupsDir).find((f) =>
      f.startsWith('preupd.') && f.endsWith('.backup.json') && fs.readFileSync(path.join(backupsDir, f), 'utf8').includes('OLD-INSTRUCTIONS')
    );
    assert.ok(preBackup, 'pre-update backup file with OLD-INSTRUCTIONS expected');
    const mcp = server.createMcpExecutor().executeMcpTool;
    const listedMcp = mcp('usb_context_list_archives', { projectId: 'preupd' });
    assert.ok(listedMcp.some((a) => a.archiveFile === preBackup && a.archiveType === 'full-backup' && a.integrityValid === true), 'MCP must list pre-update backup');
    const restoredMcp = mcp('usb_context_restore_archive', { projectId: 'preupd', archiveFile: preBackup });
    assert.equal(restoredMcp.restored, true);
    assert.equal(core.loadProject('preupd').projectContext.projectInstructions, 'OLD-INSTRUCTIONS');
    assert.equal(core.verifyProject('preupd').cleanIntegrity, true);

    // Pre-revoke raw backup: exact restoration by CLI after the project is deleted (survives separate process restart).
    core.createProject({ projectId: 'prerevoke', name: 'Pre Revoke' });
    core.updateProjectFields('prerevoke', { retentionPolicy: { maxCheckpoints: 7 }, projectContext: { projectInstructions: 'KEEP-REVOKE' } });
    core.updateTaskState('prerevoke', { objective: 'RESTORE-ME', nextAction: 'NEXT-STEP' }, { autoCheckpoint: false });
    const beforeRaw = JSON.parse(fs.readFileSync(core.projectFilePath('prerevoke'), 'utf8'));
    const del = core.deleteProject('prerevoke');
    assert.equal(fs.existsSync(core.projectFilePath('prerevoke')), false);
    const rawList = core.listArchives('prerevoke');
    const rawEntry = rawList.find((a) => a.archiveFile === path.basename(del.backupFile));
    assert.ok(rawEntry, 'pre-revoke raw backup must be discoverable');
    assert.equal(rawEntry.archiveType, 'raw-project-backup');
    assert.equal(rawEntry.integrityValid, true);
    const cliRestore = runCli(['restore', del.backupFile, '--json'], dataDir);
    assert.equal(cliRestore.status, 0, cliRestore.stderr);
    const restoredRaw = core.loadProject('prerevoke');
    assert.equal(restoredRaw.taskState.objective, 'RESTORE-ME');
    assert.equal(restoredRaw.projectContext.projectInstructions, 'KEEP-REVOKE');
    assert.equal(restoredRaw.retentionPolicy.maxCheckpoints, 7);
    for (const k of Object.keys(beforeRaw)) {
      if (['revision', 'updatedAt', 'integrity', 'coreIntegrity'].includes(k)) continue;
      assert.deepEqual(restoredRaw[k], beforeRaw[k], `raw restore must preserve ${k}`);
    }
    assert.ok(core.verifyProject('prerevoke').cleanIntegrity);

    // Pre-migration raw legacy backup: default reject; explicit --allow-unsigned with warning/audit/UNVERIFIED.
    core.ensureDirs();
    const legacyRaw = { schemaVersion: '1.0', projectId: 'oldrec', name: 'Old Recovery', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', legacyField: 'KEEP-IN-RAW', userContext: {}, projectContext: {}, taskState: { objective: 'LEGACY-OBJECTIVE', status: 'IN_PROGRESS' }, decisions: [], workingState: {}, checkpoints: [] };
    fs.writeFileSync(core.projectFilePath('oldrec'), JSON.stringify(legacyRaw, null, 2), 'utf8');
    core.loadProject('oldrec');
    const migrationRawFile = fs.readdirSync(core.getPaths().backupsDir).find((f) => f.startsWith('oldrec.') && f.endsWith('.pre-migration.raw.json'));
    assert.ok(migrationRawFile);
    const rejectedLegacy = runCli(['restore', path.join(core.getPaths().backupsDir, migrationRawFile), '--strategy', 'new-project', '--id', 'oldrec-copy'], dataDir);
    assert.equal(rejectedLegacy.status, 2);
    assert.match(rejectedLegacy.stderr, /allow-unsigned/i);
    const acceptedLegacy = runCli(['restore', path.join(core.getPaths().backupsDir, migrationRawFile), '--strategy', 'new-project', '--id', 'oldrec-copy', '--allow-unsigned'], dataDir);
    assert.equal(acceptedLegacy.status, 0, acceptedLegacy.stderr);
    assert.match(acceptedLegacy.stderr, /WARNING:.*UNVERIFIED/i);
    const oldCopy = core.loadProject('oldrec-copy');
    assert.equal(oldCopy.taskState.objective, 'LEGACY-OBJECTIVE');
    assert.equal(oldCopy.userContext.provenance, 'UNVERIFIED');
    assert.ok(oldCopy.migrationMeta.unsignedRecovery);

    // Pre-checkpoint-quarantine raw backup remains visible with explicit integrity warning.
    core.createProject({ projectId: 'quarantine-visible', name: 'Quarantine Visible' });
    core.createCheckpoint('quarantine-visible', { sourceAgent: 'test', summary: 'cp-a', refreshGit: false });
    core.createCheckpoint('quarantine-visible', { sourceAgent: 'test', summary: 'cp-b', refreshGit: false });
    const qp = core.projectFilePath('quarantine-visible');
    const qraw = JSON.parse(fs.readFileSync(qp, 'utf8'));
    qraw.checkpoints[1].summary = 'CORRUPT';
    fs.writeFileSync(qp, JSON.stringify(qraw, null, 2), 'utf8');
    core.loadProject('quarantine-visible');
    const quarantineFiles = fs.readdirSync(core.getPaths().backupsDir).filter((f) => f.startsWith('quarantine-visible.') && f.endsWith('.pre-checkpoint-quarantine.raw.json'));
    assert.equal(quarantineFiles.length, 1);
    const qList = core.listArchives('quarantine-visible');
    const qEntry = qList.find((a) => a.archiveFile === quarantineFiles[0]);
    assert.ok(qEntry && qEntry.backupKind === 'raw-project');
    assert.equal(qEntry.integrityValid, false, 'corrupted raw quarantine backup must be visible as invalid');
    assert.match(String(qEntry.integrityError), /integrity/i);

    // HTTP: authentication + recovery via /api/backups and /api/backups/restore; unsigned import warning/audit; scoped isolation.
    const unauth = await fetch(`${baseUrl}/api/backups?projectId=preupd`);
    assert.equal(unauth.status, 401);
    const listRes = await fetch(`${baseUrl}/api/backups?projectId=preupd`, { headers: authHeaders });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.ok(listJson.backups.some((a) => a.archiveType === 'full-backup'));
    const restoreRes = await fetch(`${baseUrl}/api/backups/restore`, {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ archiveFile: preBackup, projectId: 'preupd' })
    });
    assert.equal(restoreRes.status, 200, await restoreRes.clone().text());
    const restoredHttp = await restoreRes.json();
    assert.ok(restoredHttp.project);

    // HTTP unsigned import: default reject; allowUnsigned=true accepted with warning/audit/UNVERIFIED.
    const unsignedPkg = JSON.parse(fs.readFileSync(core.backupProject('prerevoke').backupFile, 'utf8'));
    delete unsignedPkg.integrity;
    const httpUnsignedReject = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ package: unsignedPkg, strategy: 'new-project', newProjectId: 'http-unsigned' })
    });
    assert.equal(httpUnsignedReject.status, 400);
    const rejectBody = await httpUnsignedReject.json();
    assert.equal(rejectBody.code, 'UNSIGNED_PACKAGE_REFUSED');
    const httpUnsignedAllow = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ package: unsignedPkg, strategy: 'new-project', newProjectId: 'http-unsigned', allowUnsigned: true })
    });
    assert.equal(httpUnsignedAllow.status, 201, await httpUnsignedAllow.clone().text());
    const allowBody = await httpUnsignedAllow.json();
    assert.equal(allowBody.unsignedAccepted, true);
    assert.match(allowBody.warning, /UNVERIFIED/i);
    assert.ok(allowBody.auditFile && fs.existsSync(allowBody.auditFile));

    // HTTP raw pre-revoke recovery + project isolation (scoped server).
    const rawHttpRes = await fetch(`${baseUrl}/api/backups/restore`, {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ archiveFile: path.basename(del.backupFile), projectId: 'prerevoke' })
    });
    assert.equal(rawHttpRes.status, 200, await rawHttpRes.clone().text());
    const scopedServer = server.createHttpServer({ port: 0, scopedProjectId: 'preupd' });
    await new Promise((resolve) => scopedServer.server.listen(0, '127.0.0.1', resolve));
    try {
      const sPort = scopedServer.server.address().port;
      const forbidden = await fetch(`http://127.0.0.1:${sPort}/api/backups?projectId=prerevoke`, {
        headers: { Authorization: `Bearer ${scopedServer.apiToken}` }
      });
      assert.equal(forbidden.status, 403);
    } finally {
      await new Promise((resolve) => scopedServer.server.close(resolve));
    }
  } finally {
    await new Promise((resolve) => httpServer.server.close(resolve));
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


function startRealServerProcess(dataDir) {
  const child = spawn(process.execPath, [SERVER, '--port', '0'], {
    env: { ...process.env, USB_CONTEXT_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const ready = new Promise((resolve, reject) => {
    const deadline = Date.now() + 15000;
    const timer = setInterval(() => {
      const m = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearInterval(timer);
        const port = Number(m[1]);
        const runtimeFile = path.join(dataDir, 'runtime', `server-${port}.json`);
        try {
          const meta = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
          resolve({ port, apiToken: meta.apiToken, runtimeFile });
        } catch (err) {
          clearInterval(timer);
          reject(new Error(`Server runtime auth file unreadable: ${err.message}; stderr=${stderr}`));
        }
        return;
      }
      if (child.exitCode !== null || Date.now() > deadline) {
        clearInterval(timer);
        reject(new Error(`HTTP server did not become ready (code=${child.exitCode}); stderr=${stderr}`));
      }
    }, 25);
    child.once('error', (err) => { clearInterval(timer); reject(err); });
    child.once('exit', (code) => {
      if (!stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/)) {
        clearInterval(timer);
        reject(new Error(`HTTP server exited early (code=${code}); stderr=${stderr}`));
      }
    });
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        resolve();
      };
      child.once('exit', finish);
      child.once('close', finish);
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      const force = setTimeout(() => {
        if (finished) return;
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        setTimeout(finish, 500);
      }, 1500);
      force.unref?.();
    });
  };
  return { child, ready, stop };
}

test('B4 restart: a real separate HTTP server process restores a pre-update backup after restart with Bearer auth and no manual file changes', async () => {
  const { core, dataDir } = await withCore('ctxa-b4-restart-');
  const servers = [];
  try {
    core.createProject({ projectId: 'restart-app', name: 'Restart App' });
    core.updateProjectFields('restart-app', { projectContext: { projectInstructions: 'OLD-INSTRUCTIONS' } });
    core.updateProjectFields('restart-app', { projectContext: { projectInstructions: 'NEW-INSTRUCTIONS' } });
    const backupsDir = core.getPaths().backupsDir;
    const backupFile = fs.readdirSync(backupsDir).find((f) =>
      f.startsWith('restart-app.') && f.endsWith('.backup.json') && fs.readFileSync(path.join(backupsDir, f), 'utf8').includes('OLD-INSTRUCTIONS')
    );
    assert.ok(backupFile, 'pre-update backup with OLD-INSTRUCTIONS must exist before restart');
    const backupPath = path.join(backupsDir, backupFile);
    const backupBytesBefore = fs.readFileSync(backupPath);
    const backupShaBefore = sha(backupPath);
    const backupPkg = JSON.parse(backupBytesBefore.toString('utf8'));

    // First real HTTP server process: start, confirm ready, then stop it (process termination, not in-process close).
    const first = startRealServerProcess(dataDir);
    servers.push(first);
    await first.ready;
    await first.stop();

    // Second fresh process on the same data directory: auth discovery + list + restore over HTTP.
    const second = startRealServerProcess(dataDir);
    servers.push(second);
    const { port, apiToken } = await second.ready;
    const baseUrl = `http://127.0.0.1:${port}`;
    const headers = { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' };
    const unauth = await fetch(`${baseUrl}/api/backups?projectId=restart-app`);
    assert.equal(unauth.status, 401);
    const listRes = await fetch(`${baseUrl}/api/backups?projectId=restart-app`, { headers });
    assert.equal(listRes.status, 200, await listRes.clone().text());
    const listed = await listRes.json();
    const found = listed.backups.find((b) => b.archiveFile === backupFile && b.archiveType === 'full-backup');
    assert.ok(found, 'restarted server must list the pre-update backup via Bearer-authenticated HTTP');
    assert.equal(found.integrityValid, true);
    const restoreRes = await fetch(`${baseUrl}/api/backups/restore`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ archiveFile: backupFile, projectId: 'restart-app' })
    });
    assert.equal(restoreRes.status, 200, await restoreRes.clone().text());
    const restoredRes = await restoreRes.json();
    assert.equal(restoredRes.project.projectId, 'restart-app');
    await second.stop();

    // No manual filesystem manipulation occurred: the backup file bytes must remain byte-identical.
    assert.equal(sha(backupPath), backupShaBefore, 'backup archive bytes must be untouched by restore');
    assert.deepEqual(fs.readFileSync(backupPath), backupBytesBefore);

    // Restored project returns to OLD instructions and keeps the original snapshot fields.
    const restored = core.loadProject('restart-app');
    assert.equal(restored.projectContext.projectInstructions, 'OLD-INSTRUCTIONS');
    assert.equal(restored.userContext.provenance, backupPkg.userContext.provenance);
    const verified = core.verifyProject('restart-app');
    assert.equal(verified.cleanIntegrity, true);
    assert.equal(verified.validSchema, true);

    // Compare the restored project record against the backup package snapshot. Only the
    // fields the product legitimately updates on restore (revision/updatedAt/integrity/coreIntegrity)
    // are excluded; all snapshot fields must match exactly.
    for (const key of ['name', 'userContext', 'projectContext', 'taskState', 'decisions', 'taskHistory', 'workingState', 'checkpoints']) {
      assert.deepEqual(restored[key], backupPkg[key], `restored field ${key} must equal the pre-update backup snapshot`);
    }
    // Shared project fields from the backup package snapshot (package-only metadata such as
    // packageId/sourceAgent/scope/createdAt/expiresAt/provenance is intentionally excluded).
    const snapshotComparable = Object.fromEntries(
      Object.entries(backupPkg).filter(([key]) => !['schemaVersion', 'packageType', 'packageId', 'workspaceId', 'projectId', 'sourceAgent', 'createdAt', 'expiresAt', 'parentCheckpointId', 'revision', 'scope', 'provenance', 'integrity'].includes(key))
    );
    const restoredComparable = Object.fromEntries(
      Object.keys(snapshotComparable).map((key) => [key, restored[key]])
    );
    assert.deepEqual(restoredComparable, snapshotComparable, 'restored snapshot fields must be byte-for-byte equivalent to the backup record after excluding only product-updated revision/updatedAt/integrity/coreIntegrity fields');
  } finally {
    for (const s of servers) {
      try { await s.stop(); } catch { /* best-effort cleanup */ }
    }
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

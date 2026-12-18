import fs from 'node:fs';
import { itemId, pendingItems, setPendingItems, addPendingItem, replacePendingItems } from './lib/items.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  getDataDir,
  getPaths,
  ensureDirs,
  isPathWithinOrEqual,
  validateProjectId,
  slugifyId,
  projectFilePath,
  safePathWithin,
  readFileBounded,
  safeJsonParse,
  atomicWriteJson,
  atomicWriteFile,
  assertOutputPathAllowed,
  writeGuardedOutput,
  sha256Canonical,
  sha256Text,
  scanForSecrets,
  assertNoSecrets,
  redactTextSecrets,
  encryptPortableBackup,
  decryptPortableBackup,
  assertNoSymlinkInChain,
  MAX_JSON_BYTES
} from './lib/security.mjs';
import {
  withProjectLock,
  cleanupAbandonedTempFiles
} from './lib/lock.mjs';
import {
  CURRENT_SCHEMA_VERSION,
  TASK_STATUSES,
  DECISION_VALIDITIES,
  createEmptyProject,
  isLegacyProject,
  migrateProjectRecord,
  validateProjectRecord,
  validateUniversalPackage,
  validateCheckpointEntry
} from './lib/schema.mjs';
import {
  inspectGitRepo,
  reconcileProjectState
} from './lib/git.mjs';
import {
  formatMarkdownResume,
  formatCompactPrompt,
  buildContextManifest,
  searchProjectContext,
  approxTokens,
  formatAdaptiveResume,
  budgetInsufficientError,
  selectAdaptiveStrategy,
  extractProjectRecord,
  ADAPTIVE_MODEL
} from './lib/compaction.mjs';
import {
  measureContextTransfer,
  measureProjectTransfer,
  formatContextMetricsLine,
  withContextMetrics
} from './lib/context-metrics.mjs';

export {
  getDataDir,
  getPaths,
  ensureDirs,
  isPathWithinOrEqual,
  validateProjectId,
  slugifyId,
  projectFilePath,
  safePathWithin,
  safeJsonParse,
  atomicWriteJson,
  atomicWriteFile,
  assertOutputPathAllowed,
  writeGuardedOutput,
  sha256Canonical,
  sha256Text,
  scanForSecrets,
  assertNoSecrets,
  redactTextSecrets,
  encryptPortableBackup,
  decryptPortableBackup,
  cleanupAbandonedTempFiles,
  CURRENT_SCHEMA_VERSION,
  TASK_STATUSES,
  DECISION_VALIDITIES,
  createEmptyProject,
  validateProjectRecord,
  validateUniversalPackage,
  inspectGitRepo,
  formatMarkdownResume,
  formatCompactPrompt,
  buildContextManifest,
  searchProjectContext,
  approxTokens,
  formatAdaptiveResume,
  budgetInsufficientError,
  selectAdaptiveStrategy,
  extractProjectRecord,
  ADAPTIVE_MODEL,
  measureContextTransfer,
  measureProjectTransfer,
  formatContextMetricsLine,
  withContextMetrics
};

export const DATA_DIR = getDataDir();
export const PROJECTS_DIR = getPaths().projectsDir;

function sealProjectRecord(project) {
  const { integrity: _ignoredIntegrity, coreIntegrity: _ignoredCoreIntegrity, ...rest } = project;
  const { checkpoints: _ignoredCheckpoints, ...coreBody } = rest;
  const withCoreIntegrity = {
    ...rest,
    coreIntegrity: {
      algorithm: 'sha256-canonical-v1',
      digest: sha256Canonical(coreBody)
    }
  };
  return {
    ...withCoreIntegrity,
    integrity: {
      algorithm: 'sha256-canonical-v1',
      digest: sha256Canonical(withCoreIntegrity)
    }
  };
}

function loadProjectRawUnsafe(projectId) {
  const file = projectFilePath(projectId);
  if (!fs.existsSync(file)) {
    const err = new Error(`Project not found: ${projectId}`);
    err.code = 'PROJECT_NOT_FOUND';
    throw err;
  }
  const raw = readFileBounded(file, MAX_JSON_BYTES);
  return safeJsonParse(raw);
}

function quarantineCorruptedCheckpoints(projectId, raw) {
  // B1: never bypass project integrity for non-checkpoint fields. Quarantine is
  // allowed only when the separate non-checkpoint coreIntegrity digest matches.
  if (!raw || !raw.coreIntegrity) return null;
  const rawCheckpoints = Array.isArray(raw.checkpoints) ? raw.checkpoints : [];
  const validCheckpoints = [];
  const quarantined = [];
  for (let i = 0; i < rawCheckpoints.length; i++) {
    const cp = rawCheckpoints[i];
    try {
      validateCheckpointEntry(cp, i);
      validCheckpoints.push(cp);
    } catch (err) {
      quarantined.push({
        index: i,
        checkpointId: cp && cp.checkpointId ? String(cp.checkpointId) : `index-${i}`,
        error: err.message
      });
    }
  }
  if (quarantined.length === 0) return null;
  const { integrity: _ignoredIntegrity, ...withoutIntegrity } = raw;
  const cleaned = { ...withoutIntegrity, checkpoints: validCheckpoints };
  // Validate the remaining project structure; only checkpoint corruption is isolated.
  const cleanedValidated = validateProjectRecord(cleaned);
  const { backupsDir } = ensureDirs();
  const filePath = projectFilePath(projectId);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const rawBackup = safePathWithin(backupsDir, `${projectId}.${ts}.${crypto.randomBytes(2).toString('hex')}.pre-checkpoint-quarantine.raw.json`);
  fs.copyFileSync(filePath, rawBackup);
  const backupBytes = fs.readFileSync(rawBackup);
  const backupSha256 = crypto.createHash('sha256').update(backupBytes).digest('hex');
  const migratedAt = new Date().toISOString();
  const quarantineMeta = {
    migratedAt,
    reason: 'corrupted-checkpoints-isolated',
    backupFile: path.basename(rawBackup),
    backupSha256,
    fromRevision: raw.revision || 1,
    toRevision: (raw.revision || 1) + 1,
    quarantined
  };
  const existingMeta = cleanedValidated.migrationMeta && typeof cleanedValidated.migrationMeta === 'object' && !Array.isArray(cleanedValidated.migrationMeta)
    ? cleanedValidated.migrationMeta
    : {};
  const withMeta = {
    ...cleanedValidated,
    revision: (raw.revision || 1) + 1,
    updatedAt: migratedAt,
    migrationMeta: {
      ...existingMeta,
      checkpointQuarantine: {
        ...quarantineMeta,
        previousBackfill: existingMeta.integrityBackfill || null
      }
    }
  };
  delete withMeta.integrity;
  const sealed = validateProjectRecord(sealProjectRecord(withMeta));
  assertNoSecrets(sealed, 'project-checkpoint-quarantine');
  atomicWriteJson(filePath, sealed);
  if (process.stderr && typeof process.stderr.write === 'function') {
    process.stderr.write(
      `[context-anything] WARNING: Project "${projectId}" had ${quarantined.length} corrupted checkpoint(s) isolated (${quarantined.map((q) => q.checkpointId).join(', ')}). Raw backup saved as backups/${path.basename(rawBackup)}; quarantine recorded in migrationMeta.checkpointQuarantine.\n`
    );
  }
  return sealed;
}

export function loadProject(projectId, { autoMigrate = true } = {}) {
  ensureDirs();
  let parsed = loadProjectRawUnsafe(projectId);
  if (autoMigrate && (isLegacyProject(parsed) || parsed.integrity === undefined)) {
    parsed = withProjectLock(projectId, 'migrate', () => {
      let current = loadProjectRawUnsafe(projectId);
      if (isLegacyProject(current)) {
        const { backupsDir } = ensureDirs();
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const rawBackup = safePathWithin(backupsDir, `${projectId}.${ts}.${crypto.randomBytes(2).toString('hex')}.pre-migration.raw.json`);
        fs.copyFileSync(projectFilePath(projectId), rawBackup);
        const migrated = migrateProjectRecord(current);
        migrated.revision = (current.revision || 0) + 1;
        current = validateProjectRecord(sealProjectRecord(migrated));
        assertNoSecrets(current, 'project-migrate');
        atomicWriteJson(projectFilePath(projectId), current);
      }
      if (current.integrity === undefined) {
        const { backupsDir } = ensureDirs();
        const filePath = projectFilePath(projectId);
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const rawBackup = safePathWithin(backupsDir, `${projectId}.${ts}.${crypto.randomBytes(2).toString('hex')}.pre-integrity-seal.raw.json`);
        fs.copyFileSync(filePath, rawBackup);
        const backupBytes = fs.readFileSync(rawBackup);
        const backupSha256 = crypto.createHash('sha256').update(backupBytes).digest('hex');
        const migratedAt = new Date().toISOString();
        const backfillMeta = {
          migratedAt,
          previousIntegrity: 'missing',
          backupFile: path.basename(rawBackup),
          backupSha256,
          fromRevision: current.revision || 1,
          toRevision: current.revision || 1
        };
        const existingMeta = current.migrationMeta && typeof current.migrationMeta === 'object' && !Array.isArray(current.migrationMeta)
          ? current.migrationMeta
          : {};
        const withMeta = {
          ...current,
          migrationMeta: { ...existingMeta, integrityBackfill: backfillMeta }
        };
        const sealed = validateProjectRecord(sealProjectRecord(withMeta));
        assertNoSecrets(sealed, 'project-integrity-backfill');
        const auditFile = safePathWithin(backupsDir, `${projectId}.${ts}.${crypto.randomBytes(2).toString('hex')}.integrity-migration.json`);
        atomicWriteJson(auditFile, {
          migrationType: 'integrity-backfill',
          projectId,
          ...backfillMeta,
          migrationRecordFile: path.basename(auditFile),
          projectIntegrityDigest: sealed.integrity.digest
        });
        atomicWriteJson(filePath, sealed);
        if (process.stderr && typeof process.stderr.write === 'function') {
          process.stderr.write(
            `[context-anything] WARNING: Project "${projectId}" had no integrity hash. Raw backup saved as backups/${path.basename(rawBackup)}; migration recorded in migrationMeta.integrityBackfill and backups/${path.basename(auditFile)}.\n`
          );
        }
        current = sealed;
      }
      return current;
    });
  }
  try {
    return validateProjectRecord(parsed);
  } catch (err) {
    if (!autoMigrate) throw err;
    return withProjectLock(projectId, 'quarantine-checkpoints', () => {
      const fresh = loadProjectRawUnsafe(projectId);
      try {
        return validateProjectRecord(fresh);
      } catch (freshErr) {
        const isolated = quarantineCorruptedCheckpoints(projectId, fresh);
        if (!isolated) throw freshErr;
        return isolated;
      }
    });
  }
}

export function saveProject(project, { expectedRevision = null, operation = 'save' } = {}) {
  ensureDirs();
  validateProjectId(project.projectId);
  const validated = validateProjectRecord(sealProjectRecord(project));
  assertNoSecrets(validated, 'project-save');

  return withProjectLock(validated.projectId, operation, () => {
    const fp = projectFilePath(validated.projectId);
    if (expectedRevision !== null && fs.existsSync(fp)) {
      const cur = safeJsonParse(readFileBounded(fp, MAX_JSON_BYTES));
      const curRev = cur.revision || 1;
      if (curRev !== expectedRevision) {
        const err = new Error(
          `Revision conflict for project "${validated.projectId}": expected revision ${expectedRevision}, found ${curRev}.`
        );
        err.code = 'REVISION_CONFLICT';
        err.expectedRevision = expectedRevision;
        err.actualRevision = curRev;
        throw err;
      }
      validated.revision = curRev + 1;
    } else if (fs.existsSync(fp)) {
      const cur = safeJsonParse(readFileBounded(fp, MAX_JSON_BYTES));
      validated.revision = (cur.revision || 1) + 1;
    } else {
      validated.revision = validated.revision || 1;
    }
    validated.updatedAt = new Date().toISOString();
    delete validated.integrity;
    const sealed = validateProjectRecord(sealProjectRecord(validated));
    assertNoSecrets(sealed, 'project-save');
    atomicWriteJson(fp, sealed);
    return sealed;
  });
}

export function createProject({ projectId, name, repoPath = '', stack = '', language = 'en', userDeclared = false, overwrite = false }) {
  ensureDirs();
  const safeId = validateProjectId(projectId || slugifyId(name));
  return withProjectLock(safeId, 'init', () => {
    const fp = projectFilePath(safeId);
    if (fs.existsSync(fp) && !overwrite) {
      const err = new Error(`Project already exists: "${safeId}". Choose a different --id or remove it first.`);
      err.code = 'PROJECT_EXISTS';
      throw err;
    }
    if (fs.existsSync(fp) && overwrite) {
      const existing = loadProjectRawUnsafe(safeId);
      createBackupSnapshot(existing, 'pre-init-overwrite');
    }
    const project = createEmptyProject({ projectId: safeId, name: name || safeId, repoPath, stack, language, userDeclared });
    if (repoPath) {
      const git = inspectGitRepo(repoPath, { relevantFiles: [] });
      if (git.available) {
        project.projectContext.repoIdentity = git.repoIdentity;
        project.workingState = { ...project.workingState, ...git };
      }
    }
    const sealed = validateProjectRecord(sealProjectRecord(project));
    assertNoSecrets(sealed, 'project-init');
    atomicWriteJson(fp, sealed);
    return sealed;
  });
}

export function listProjects({ includeCorrupted = true } = {}) {
  const { projectsDir } = ensureDirs();
  const results = [];
  for (const f of fs.readdirSync(projectsDir)) {
    if (!f.endsWith('.json')) continue;
    const full = path.join(projectsDir, f);
    try {
      const raw = readFileBounded(full, MAX_JSON_BYTES);
      const data = safeJsonParse(raw);
      const latestCp = data.checkpoints?.[data.checkpoints.length - 1] || null;
      results.push({
        projectId: data.projectId,
        name: data.name,
        updatedAt: data.updatedAt,
        revision: data.revision || 1,
        repoPath: data.projectContext?.repoPath || '',
        taskStatus: data.taskState?.status || 'UNKNOWN',
        objective: data.taskState?.objective || '',
        checkpointCount: data.checkpoints?.length || 0,
        decisionCount: data.decisions?.length || 0,
        latestCheckpointAt: latestCp?.createdAt || null,
        sourceAgent: data.taskState?.assignedAgent || 'unassigned',
        corrupted: false
      });
    } catch (err) {
      if (includeCorrupted) {
        results.push({
          projectId: f.replace(/\.json$/, ''),
          name: `[CORRUPTED: ${f}]`,
          updatedAt: '',
          corrupted: true,
          error: err.message
        });
      }
    }
  }
  return results.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

export function deleteProject(projectId) {
  ensureDirs();
  const safeId = validateProjectId(projectId);
  return withProjectLock(safeId, 'delete', () => {
    const fp = projectFilePath(safeId);
    if (!fs.existsSync(fp)) {
      const err = new Error(`Project not found: ${safeId}`);
      err.code = 'PROJECT_NOT_FOUND';
      throw err;
    }
    const { backupsDir } = ensureDirs();
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const rawBackup = safePathWithin(backupsDir, `${safeId}.${ts}.${crypto.randomBytes(2).toString('hex')}.pre-revoke.raw.json`);
    try {
      fs.copyFileSync(fp, rawBackup);
    } catch (err) {
      const wrapped = new Error(`Could not create raw pre-revoke backup; project "${safeId}" was not deleted: ${err.message}`);
      wrapped.code = 'BACKUP_FAILED';
      throw wrapped;
    }
    fs.unlinkSync(fp);
    return { deleted: true, projectId: safeId, backupFile: rawBackup };
  });
}

export function updateProjectFields(projectId, patch = {}, { expectedRevision = null, sourceAgent = 'user' } = {}) {
  ensureDirs();
  const safeId = validateProjectId(projectId);
  return withProjectLock(safeId, 'update-project', () => {
    const cur = loadProject(safeId);
    checkRevision(cur, expectedRevision);

    const updated = structuredClone(cur);
    if (patch.name !== undefined) updated.name = String(patch.name).trim() || cur.name;
    if (patch.userContext && typeof patch.userContext === 'object') {
      updated.userContext = {
        ...cur.userContext,
        ...patch.userContext,
        provenance: 'USER_DECLARED'
      };
    }
    if (patch.projectContext && typeof patch.projectContext === 'object') {
      updated.projectContext = { ...cur.projectContext, ...patch.projectContext };
    }
    if (patch.taskState && typeof patch.taskState === 'object') {
      updated.taskState = applyTaskPatch(cur.taskState, patch.taskState, sourceAgent);
      if (Array.isArray(updated.taskState.verificationEvidence)) {
        updated.taskState.verificationEvidence = retainEvidenceOrArchive(safeId, updated.taskState.verificationEvidence, 'project-update-evidence-cap');
      }
    }
    if (patch.workingState && typeof patch.workingState === 'object') {
      updated.workingState = { ...cur.workingState, ...patch.workingState };
    }
    if (Array.isArray(patch.decisions)) {
      updated.decisions = patch.decisions;
    }
    if (patch.retentionPolicy && typeof patch.retentionPolicy === 'object') {
      updated.retentionPolicy = { ...cur.retentionPolicy, ...patch.retentionPolicy };
    }

    updated.revision = (cur.revision || 1) + 1;
    updated.updatedAt = new Date().toISOString();
    const validated = validateProjectRecord(sealProjectRecord(updated));
    assertNoSecrets(validated, 'project-update');
    // P0-1: archive the previous record before an update can replace any fields.
    createBackupSnapshot(cur, 'pre-update-project');
    atomicWriteJson(projectFilePath(safeId), validated);
    return validated;
  });
}

function checkRevision(project, expectedRevision) {
  if (expectedRevision !== null && expectedRevision !== undefined) {
    const curRev = project.revision || 1;
    if (Number(expectedRevision) !== curRev) {
      const err = new Error(`Revision conflict: expected ${expectedRevision}, current is ${curRev}.`);
      err.code = 'REVISION_CONFLICT';
      err.expectedRevision = Number(expectedRevision);
      err.actualRevision = curRev;
      throw err;
    }
  }
}

function completeStep(taskState, step) {
  taskState.completedSteps = [...(taskState.completedSteps || []), step];
  if (Array.isArray(taskState.pendingSteps)) {
    setPendingItems(taskState, pendingItems(taskState).filter((item) => item.text !== step));
  }
}

function applyTaskPatch(curTask, patch, sourceAgent) {
  const next = { ...curTask };
  const now = new Date().toISOString();
  const strFields = ['objective', 'nextAction', 'assignedAgent'];
  for (const f of strFields) {
    if (patch[f] !== undefined) next[f] = String(patch[f]);
  }
  if (patch.status !== undefined) {
    if (!TASK_STATUSES.has(patch.status)) {
      throw new Error(`Invalid task status: "${patch.status}".`);
    }
    next.status = patch.status;
  }
  const arrFields = [
    'acceptanceCriteria',
    'completedSteps',
    'pendingSteps',
    'blockers',
    'dependencies',
    'relevantFiles',
    'requiredApprovals'
  ];
  for (const f of arrFields) {
    if (Array.isArray(patch[f])) next[f] = patch[f].map((x) => String(x));
  }
  const list = (v) => (v === undefined || v === null ? [] : [v].flat()).filter(Boolean).map(String);
  let items = pendingItems(curTask);
  if (Array.isArray(patch.pendingSteps)) {
    items = replacePendingItems(items, next.pendingSteps, next.completedSteps || []);
  }
  setPendingItems(next, items);
  for (const id of list(patch.completeStepId)) {
    const item = items.find((p) => p.id === id);
    if (!item) throw new Error(`No pending item with id "${id}".`);
    items = items.filter((p) => p !== item);
    setPendingItems(next, items);
    next.completedSteps = [...(next.completedSteps || []), item.text];
  }
  for (const step of list(patch.addCompletedStep)) {
    completeStep(next, step);
  }
  for (const step of list(patch.addPendingStep)) {
    setPendingItems(next, addPendingItem(pendingItems(next), step));
  }
  for (const blocker of list(patch.addBlocker)) {
    next.blockers = [...(next.blockers || []), blocker];
  }
  for (const blocker of list(patch.resolveBlocker)) {
    next.blockers = (next.blockers || []).filter((b) => b !== blocker);
  }
  for (const text of list(patch.addQuestion)) {
    const id = itemId('Q', text);
    if (!(next.openQuestions || []).some((q) => q.id === id)) {
      next.openQuestions = [...(next.openQuestions || []), { id, text, status: 'OPEN', answer: '', askedAt: now, closedAt: '' }];
    }
  }
  const closing = list(patch.closeQuestion);
  if (patch.answer !== undefined && closing.length !== 1) {
    throw new Error('An answer requires exactly one question to close.');
  }
  for (const id of closing) {
    if (!(next.openQuestions || []).some((q) => q.id === id && q.status !== 'CLOSED')) {
      throw new Error(`No open question with id "${id}".`);
    }
    next.openQuestions = next.openQuestions.map((q) => (q.id === id
      ? { ...q, status: 'CLOSED', answer: String(patch.answer ?? ''), closedAt: now }
      : q));
  }
  if (patch.evidence && typeof patch.evidence === 'object') {
    next.verificationEvidence = [
      ...(next.verificationEvidence || []),
      {
        id: `ev-${crypto.randomBytes(3).toString('hex')}`,
        source: sourceAgent || patch.sourceAgent || 'agent',
        timestamp: now,
        repositoryRevision: patch.evidence.repositoryRevision || '',
        worktreeFingerprint: patch.evidence.worktreeFingerprint || '',
        environment: patch.evidence.environment || process.platform,
        evidenceType: patch.evidence.evidenceType || 'command',
        evidenceReference: patch.evidence.evidenceReference || '',
        summary: patch.evidence.summary || '',
        verificationStatus: patch.evidence.verificationStatus || 'AGENT_REPORTED'
      }
    ];
  }
  next.lastUpdateSource = sourceAgent || patch.assignedAgent || next.lastUpdateSource || 'agent';
  next.lastUpdateTimestamp = now;
  next.revision = (curTask.revision || 1) + 1;
  return next;
}

export function updateTaskState(projectId, patch = {}, { expectedRevision = null, sourceAgent = 'agent', newTask = false, autoCheckpoint = true } = {}) {
  ensureDirs();
  const safeId = validateProjectId(projectId);
  return withProjectLock(safeId, 'update-task', () => {
    const project = loadProject(safeId);
    checkRevision(project, expectedRevision);

    if (newTask && project.taskState?.objective) {
      const nextHistory = [
        ...(project.taskHistory || []),
        { ...structuredClone(project.taskState), archivedAt: new Date().toISOString() }
      ];
      project.taskHistory = retainTaskHistoryOrArchive(safeId, nextHistory, 'task-history-cap');
      project.taskState = {
        ...createEmptyProject({ projectId: safeId, name: project.name }).taskState,
        assignedAgent: sourceAgent || 'agent'
      };
    }

    project.taskState = applyTaskPatch(project.taskState, patch, sourceAgent);
    if (Array.isArray(project.taskState.verificationEvidence)) {
      project.taskState.verificationEvidence = retainEvidenceOrArchive(safeId, project.taskState.verificationEvidence, 'task-evidence-cap');
    }

    if (patch.testResult) {
      const git = project.projectContext?.repoPath
        ? inspectGitRepo(project.projectContext.repoPath, {
            relevantFiles: project.taskState.relevantFiles,
            approvedWorkspaces: project.projectContext?.approvedWorkspaces || [],
            repoPathApproval: project.projectContext?.repoPathApproval || null
          })
        : null;
      project.workingState.lastTestResult = String(patch.testResult);
      project.workingState.lastTestStatus = patch.testVerified === true ? 'INDEPENDENTLY_VERIFIED' : 'AGENT_REPORTED';
      project.workingState.lastTestTimestamp = new Date().toISOString();
      project.workingState.lastTestSource = sourceAgent || 'agent';
      if (git?.available) {
        project.workingState.lastTestCommitSha = git.commitSha;
        project.workingState.lastTestFingerprint = git.worktreeFingerprint;
      }
    }

    if (autoCheckpoint) {
      const cp = buildCheckpointObject(project, {
        sourceAgent: sourceAgent || 'auto-task',
        kind: 'auto-task',
        summary: `Task update: ${project.taskState.nextAction || project.taskState.objective || project.taskState.status}`,
        refreshGit: true
      });
      project.checkpoints = retainCheckpointsOrArchive(safeId, [...(project.checkpoints || []), cp], project.retentionPolicy, 'auto-task-retention');
    }

    project.revision = (project.revision || 1) + 1;
    project.updatedAt = new Date().toISOString();
    const validated = validateProjectRecord(sealProjectRecord(project));
    assertNoSecrets(validated, 'task-update');
    atomicWriteJson(projectFilePath(safeId), validated);
    return { taskState: validated.taskState, revision: validated.revision, pendingItems: pendingItems(validated.taskState) };
  });
}

function splitCheckpointRetention(checkpoints, policy = {}) {
  const maxCount = Math.max(5, Number(policy?.maxCheckpoints || 100));
  if (checkpoints.length <= maxCount) return { kept: checkpoints, dropped: [] };
  const protectedCps = checkpoints.filter((c) => c.protected);
  const unprotected = checkpoints.filter((c) => !c.protected);
  const keepUnprotectedCount = Math.max(1, maxCount - protectedCps.length);
  const keptUnprotected = unprotected.slice(-keepUnprotectedCount);
  const keptSet = new Set([...protectedCps, ...keptUnprotected].map((c) => c.checkpointId));
  return {
    kept: checkpoints.filter((c) => keptSet.has(c.checkpointId)),
    dropped: checkpoints.filter((c) => !keptSet.has(c.checkpointId))
  };
}

function applyCheckpointRetention(checkpoints, policy = {}) {
  return splitCheckpointRetention(checkpoints, policy).kept;
}

const ARCHIVE_SUFFIXES = {
  'checkpoint-archive': 'checkpoints-archive.json',
  'verification-evidence-archive': 'evidence-archive.json',
  'task-history-archive': 'task-history-archive.json'
};

function sealArchiveRecord(archive) {
  const { integrity: _ignoredIntegrity, ...rest } = archive;
  return {
    ...rest,
    integrity: {
      algorithm: 'sha256-canonical-v1',
      digest: sha256Canonical(rest)
    }
  };
}

function writeVerifiedArchive(projectId, { archiveType, fieldName, records, reason }) {
  if (!ARCHIVE_SUFFIXES[archiveType]) throw new Error(`Unsupported archiveType: ${archiveType}`);
  if (!Array.isArray(records) || records.length === 0) return null;
  const safeId = validateProjectId(projectId);
  const { backupsDir } = ensureDirs();
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const archive = sealArchiveRecord({
    archiveType,
    archiveVersion: 1,
    archiveId: `arc-${crypto.randomBytes(6).toString('hex')}`,
    projectId: safeId,
    archivedAt: new Date().toISOString(),
    reason,
    recordCount: records.length,
    ...(archiveType === 'checkpoint-archive' ? { checkpointCount: records.length } : {}),
    [fieldName]: records
  });
  assertNoSecrets(archive, archiveType);
  const target = safePathWithin(backupsDir, `${safeId}.${ts}.${crypto.randomBytes(2).toString('hex')}.${ARCHIVE_SUFFIXES[archiveType]}`);
  atomicWriteJson(target, archive);
  return target;
}

function archiveDroppedCheckpoints(projectId, dropped, reason = 'auto-retention') {
  return writeVerifiedArchive(projectId, {
    archiveType: 'checkpoint-archive',
    fieldName: 'checkpoints',
    records: dropped,
    reason
  });
}

function retainCheckpointsOrArchive(projectId, checkpoints, policy, reason = 'auto-retention') {
  const { kept, dropped } = splitCheckpointRetention(checkpoints, policy);
  if (dropped.length > 0) archiveDroppedCheckpoints(projectId, dropped, reason);
  return kept;
}

function splitOldestOverLimit(records, limit) {
  const items = Array.isArray(records) ? records : [];
  if (items.length <= limit) return { kept: items, dropped: [] };
  return { kept: items.slice(-limit), dropped: items.slice(0, items.length - limit) };
}

function archiveDroppedHistoryRecords(projectId, { archiveType, fieldName, dropped, reason }) {
  return writeVerifiedArchive(projectId, { archiveType, fieldName, records: dropped, reason });
}

function retainEvidenceOrArchive(projectId, evidence, reason = 'verification-evidence-cap') {
  const { kept, dropped } = splitOldestOverLimit(evidence, 50);
  if (dropped.length > 0) {
    archiveDroppedHistoryRecords(projectId, {
      archiveType: 'verification-evidence-archive',
      fieldName: 'verificationEvidence',
      dropped,
      reason
    });
  }
  return kept;
}

function retainTaskHistoryOrArchive(projectId, history, reason = 'task-history-cap') {
  const { kept, dropped } = splitOldestOverLimit(history, 50);
  if (dropped.length > 0) {
    archiveDroppedHistoryRecords(projectId, {
      archiveType: 'task-history-archive',
      fieldName: 'taskHistory',
      dropped,
      reason
    });
  }
  return kept;
}

function isArchiveEnvelope(value) {
  return Boolean(
    value && typeof value === 'object' && !Array.isArray(value) &&
    Object.prototype.hasOwnProperty.call(ARCHIVE_SUFFIXES, value.archiveType)
  );
}

function verifyArchiveEnvelope(archive) {
  if (!isArchiveEnvelope(archive)) {
    const err = new Error('Not a Context Anything archive envelope.');
    err.code = 'ARCHIVE_TYPE_INVALID';
    throw err;
  }
  if (!archive.integrity || typeof archive.integrity !== 'object' || Array.isArray(archive.integrity)) {
    const err = new Error('Archive integrity hash is missing; refusing to trust an unverifiable archive.');
    err.code = 'ARCHIVE_INTEGRITY_MISSING';
    throw err;
  }
  if (archive.integrity.algorithm !== 'sha256-canonical-v1' || typeof archive.integrity.digest !== 'string' || !/^[0-9a-f]{64}$/i.test(archive.integrity.digest)) {
    const err = new Error('Invalid archive integrity algorithm or digest format.');
    err.code = 'ARCHIVE_INTEGRITY_INVALID';
    throw err;
  }
  const { integrity, ...rest } = archive;
  const expected = sha256Canonical(rest);
  if (integrity.digest.toLowerCase() !== expected) {
    const err = new Error(`Archive integrity mismatch (expected ${expected.slice(0, 12)}..., got ${integrity.digest.slice(0, 12)}...). Archive may be corrupted or tampered.`);
    err.code = 'ARCHIVE_INTEGRITY_MISMATCH';
    throw err;
  }
  return archive;
}

function archiveRecords(archive) {
  if (archive.archiveType === 'checkpoint-archive') {
    if (!Array.isArray(archive.checkpoints)) throw new Error('Checkpoint archive is missing checkpoints[].');
    archive.checkpoints.forEach((cp, i) => validateCheckpointEntry(cp, i));
    return archive.checkpoints;
  }
  if (archive.archiveType === 'verification-evidence-archive') {
    if (!Array.isArray(archive.verificationEvidence)) throw new Error('Evidence archive is missing verificationEvidence[].');
    for (const record of archive.verificationEvidence) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Evidence archive contains an invalid record.');
    }
    return archive.verificationEvidence;
  }
  if (archive.archiveType === 'task-history-archive') {
    if (!Array.isArray(archive.taskHistory)) throw new Error('Task-history archive is missing taskHistory[].');
    for (const record of archive.taskHistory) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Task-history archive contains an invalid record.');
    }
    return archive.taskHistory;
  }
  throw new Error(`Unsupported archiveType: ${archive.archiveType}`);
}

function resolveArchiveFile(archiveFile) {
  if (!archiveFile || typeof archiveFile !== 'string') {
    const err = new Error('Archive file path or filename is required.');
    err.code = 'ARCHIVE_NOT_FOUND';
    throw err;
  }
  const { backupsDir } = ensureDirs();
  const raw = archiveFile.trim();
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(backupsDir, raw);
  const root = path.resolve(backupsDir);
  if (!isPathWithinOrEqual(candidate, root) || path.resolve(candidate) === root) {
    const err = new Error('Archive path must stay inside the data backups directory.');
    err.code = 'ARCHIVE_PATH_FORBIDDEN';
    throw err;
  }
  assertNoSymlinkInChain(candidate, root);
  if (!fs.existsSync(candidate)) {
    const err = new Error(`Archive not found: ${raw}`);
    err.code = 'ARCHIVE_NOT_FOUND';
    throw err;
  }
  const st = fs.lstatSync(candidate);
  if (!st.isFile() || st.isSymbolicLink()) {
    const err = new Error('Archive path must point to a regular file.');
    err.code = 'ARCHIVE_PATH_FORBIDDEN';
    throw err;
  }
  return candidate;
}

function isUniversalPackageRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && typeof value.packageId === 'string' && Array.isArray(value.scope));
}

function isRawProjectRecordValue(value) {
  return Boolean(
    value && typeof value === 'object' && !Array.isArray(value) &&
    typeof value.projectId === 'string' && value.schemaVersion !== undefined &&
    value.taskState && Array.isArray(value.decisions) && Array.isArray(value.checkpoints) &&
    typeof value.packageId !== 'string'
  );
}

function backupReasonFromName(name) {
  if (name.endsWith('.pre-revoke.raw.json')) return 'pre-revoke';
  if (name.endsWith('.pre-migration.raw.json')) return 'pre-migration';
  if (name.endsWith('.pre-integrity-seal.raw.json')) return 'pre-integrity-seal';
  if (name.endsWith('.pre-checkpoint-quarantine.raw.json')) return 'pre-checkpoint-quarantine';
  if (name.endsWith('.backup.json')) return 'full-backup';
  return 'backup';
}

function inspectBackupFile(resolved, { expectedProjectId = null } = {}) {
  const raw = readFileBounded(resolved, MAX_JSON_BYTES);
  const parsed = safeJsonParse(raw);
  if (isArchiveEnvelope(parsed)) {
    verifyArchiveEnvelope(parsed);
    validateProjectId(parsed.projectId);
    if (expectedProjectId && parsed.projectId !== expectedProjectId) {
      const err = new Error(`Archive belongs to project "${parsed.projectId}", not "${expectedProjectId}".`);
      err.code = 'ARCHIVE_PROJECT_MISMATCH';
      throw err;
    }
    archiveRecords(parsed);
    assertNoSecrets(parsed, 'archive-read');
    return {
      kind: 'archive', archive: parsed, parsed, archiveFile: resolved,
      archiveType: parsed.archiveType, projectId: parsed.projectId,
      archiveDigest: parsed.integrity.digest, digest: parsed.integrity.digest
    };
  }
  if (isUniversalPackageRecord(parsed)) {
    let verified;
    try {
      verified = validateUniversalPackage(parsed, { allowLegacyUnsigned: false });
    } catch (err) {
      if (!parsed.integrity) err.code = err.code || 'ARCHIVE_INTEGRITY_MISSING';
      throw err;
    }
    validateProjectId(parsed.projectId);
    if (expectedProjectId && parsed.projectId !== expectedProjectId) {
      const err = new Error(`Archive belongs to project "${parsed.projectId}", not "${expectedProjectId}".`);
      err.code = 'ARCHIVE_PROJECT_MISMATCH';
      throw err;
    }
    assertNoSecrets(verified.package, 'backup-read');
    return {
      kind: 'package', parsed, package: verified.package, archiveFile: resolved,
      archiveType: parsed.packageType === 'full-backup' ? 'full-backup' : 'universal-package',
      projectId: parsed.projectId, archiveDigest: parsed.integrity?.digest || null,
      digest: parsed.integrity?.digest || null
    };
  }
  if (isRawProjectRecordValue(parsed)) {
    validateProjectId(parsed.projectId);
    if (expectedProjectId && parsed.projectId !== expectedProjectId) {
      const err = new Error(`Backup belongs to project "${parsed.projectId}", not "${expectedProjectId}".`);
      err.code = 'ARCHIVE_PROJECT_MISMATCH';
      throw err;
    }
    if (parsed.integrity === undefined) {
      const err = new Error('Raw backup integrity metadata is missing; refusing to trust an unverifiable backup without explicit legacy recovery.');
      err.code = 'ARCHIVE_INTEGRITY_MISSING';
      throw err;
    }
    validateProjectRecord(parsed);
    assertNoSecrets(parsed, 'raw-backup-read');
    return {
      kind: 'raw-project', parsed, archiveFile: resolved,
      archiveType: 'raw-project-backup', projectId: parsed.projectId,
      archiveDigest: parsed.integrity.digest, digest: parsed.integrity.digest,
      reason: backupReasonFromName(path.basename(resolved))
    };
  }
  const err = new Error('Not a Context Anything archive or recognized project backup.');
  err.code = 'ARCHIVE_TYPE_INVALID';
  throw err;
}

export function listArchives(projectId = null, { verifyIntegrity = true } = {}) {
  const { backupsDir } = ensureDirs();
  const expectedId = projectId ? validateProjectId(projectId) : null;
  const results = [];
  const entries = fs.readdirSync(backupsDir).filter((name) =>
    Object.values(ARCHIVE_SUFFIXES).some((suffix) => name.endsWith(`.${suffix}`)) ||
    name.endsWith('.backup.json') ||
    name.endsWith('.raw.json')
  );
  for (const name of entries) {
    if (expectedId && !name.startsWith(`${expectedId}.`)) continue;
    const full = path.join(backupsDir, name);
    try {
      const raw = readFileBounded(full, MAX_JSON_BYTES);
      let parsed;
      try {
        parsed = safeJsonParse(raw);
      } catch (parseErr) {
        if (!expectedId) continue;
        results.push({
          archiveFile: name,
          archiveId: null,
          archiveType: 'corrupted-backup',
          archiveVersion: null,
          projectId: expectedId,
          archivedAt: fs.statSync(full).mtime.toISOString(),
          reason: backupReasonFromName(name),
          recordCount: 0,
          integrityAlgorithm: null,
          integrityDigest: null,
          integrityValid: false,
          integrityError: parseErr.code || parseErr.message,
          corrupted: true
        });
        continue;
      }
      if (isArchiveEnvelope(parsed)) {
        let integrityValid = null;
        let integrityError = null;
        if (verifyIntegrity) {
          try {
            verifyArchiveEnvelope(parsed);
            integrityValid = true;
          } catch (err) {
            integrityValid = false;
            integrityError = err.code || err.message;
          }
        }
        const records = archiveRecords(parsed);
        results.push({
          archiveFile: name,
          archiveId: parsed.archiveId || null,
          archiveType: parsed.archiveType,
          archiveVersion: parsed.archiveVersion,
          projectId: parsed.projectId,
          archivedAt: parsed.archivedAt,
          reason: parsed.reason,
          recordCount: records.length,
          integrityAlgorithm: parsed.integrity?.algorithm || null,
          integrityDigest: parsed.integrity?.digest || null,
          integrityValid,
          integrityError
        });
        continue;
      }
      if (isUniversalPackageRecord(parsed)) {
        let integrityValid = true;
        let integrityError = null;
        if (!parsed.integrity) {
          integrityValid = false;
          integrityError = 'ARCHIVE_INTEGRITY_MISSING';
        } else if (verifyIntegrity) {
          try {
            validateUniversalPackage(parsed, { allowLegacyUnsigned: false });
          } catch (err) {
            integrityValid = false;
            integrityError = err.code || err.message;
          }
        }
        if (expectedId && parsed.projectId !== expectedId) continue;
        results.push({
          archiveFile: name,
          archiveId: parsed.packageId || null,
          archiveType: parsed.packageType === 'full-backup' ? 'full-backup' : 'universal-package',
          archiveVersion: 1,
          projectId: parsed.projectId,
          archivedAt: parsed.createdAt,
          reason: parsed.sourceAgent || 'backup',
          recordCount: (Array.isArray(parsed.decisions) ? parsed.decisions.length : 0) +
            (Array.isArray(parsed.checkpoints) ? parsed.checkpoints.length : 0) +
            (Array.isArray(parsed.taskHistory) ? parsed.taskHistory.length : 0) +
            (Array.isArray(parsed.taskState?.verificationEvidence) ? parsed.taskState.verificationEvidence.length : 0),
          integrityAlgorithm: parsed.integrity?.algorithm || null,
          integrityDigest: parsed.integrity?.digest || null,
          integrityValid,
          integrityError,
          backupKind: 'package'
        });
        continue;
      }
      if (isRawProjectRecordValue(parsed)) {
        let integrityValid = null;
        let integrityError = null;
        if (parsed.integrity === undefined) {
          integrityValid = false;
          integrityError = 'PROJECT_INTEGRITY_MISSING';
        } else if (verifyIntegrity) {
          try {
            validateProjectRecord(parsed);
            integrityValid = true;
          } catch (err) {
            integrityValid = false;
            integrityError = err.code || err.message;
          }
        }
        if (expectedId && parsed.projectId !== expectedId) continue;
        results.push({
          archiveFile: name,
          archiveId: null,
          archiveType: 'raw-project-backup',
          archiveVersion: 1,
          projectId: parsed.projectId,
          archivedAt: parsed.updatedAt || fs.statSync(full).mtime.toISOString(),
          reason: backupReasonFromName(name),
          recordCount: (Array.isArray(parsed.decisions) ? parsed.decisions.length : 0) +
            (Array.isArray(parsed.checkpoints) ? parsed.checkpoints.length : 0) +
            (Array.isArray(parsed.taskHistory) ? parsed.taskHistory.length : 0) +
            (Array.isArray(parsed.taskState?.verificationEvidence) ? parsed.taskState.verificationEvidence.length : 0),
          integrityAlgorithm: parsed.integrity?.algorithm || null,
          integrityDigest: parsed.integrity?.digest || null,
          integrityValid,
          integrityError,
          backupKind: 'raw-project'
        });
        continue;
      }
    } catch (err) {
      if (!expectedId) continue;
      results.push({
        archiveFile: name,
        archiveId: null,
        archiveType: 'corrupted-backup',
        archiveVersion: null,
        projectId: expectedId,
        archivedAt: fs.existsSync(full) ? fs.statSync(full).mtime.toISOString() : '',
        reason: backupReasonFromName(name),
        recordCount: 0,
        integrityAlgorithm: null,
        integrityDigest: null,
        integrityValid: false,
        integrityError: err.code || err.message,
        corrupted: true
      });
    }
  }
  return results.sort((a, b) => String(b.archivedAt || '').localeCompare(String(a.archivedAt || '')));
}

function mergeRecordsUnion(primary, secondary, keyFn) {
  const out = [];
  const seen = new Set();
  for (const list of [primary, secondary]) {
    for (const item of Array.isArray(list) ? list : []) {
      const key = keyFn(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(structuredClone(item));
    }
  }
  return out;
}

function projectRecordFromPackage(pkg, targetId) {
  const base = createEmptyProject({
    projectId: targetId,
    name: pkg.name || targetId,
    repoPath: typeof pkg.projectContext?.repoPath === 'string' ? pkg.projectContext.repoPath : '',
    stack: pkg.projectContext?.stack || '',
    language: pkg.userContext?.preferredLanguage || 'en'
  });
  const record = {
    ...base,
    name: pkg.name || targetId,
    userContext: pkg.userContext && typeof pkg.userContext === 'object' ? { ...base.userContext, ...pkg.userContext } : base.userContext,
    projectContext: pkg.projectContext && typeof pkg.projectContext === 'object' ? { ...base.projectContext, ...pkg.projectContext } : base.projectContext,
    taskState: pkg.taskState && typeof pkg.taskState === 'object' ? { ...base.taskState, ...pkg.taskState } : base.taskState,
    taskHistory: Array.isArray(pkg.taskHistory) ? structuredClone(pkg.taskHistory) : [],
    decisions: Array.isArray(pkg.decisions) ? structuredClone(pkg.decisions) : [],
    workingState: pkg.workingState && typeof pkg.workingState === 'object' ? { ...base.workingState, ...pkg.workingState } : base.workingState,
    checkpoints: Array.isArray(pkg.checkpoints) ? structuredClone(pkg.checkpoints) : [],
    retentionPolicy: pkg.retentionPolicy && typeof pkg.retentionPolicy === 'object' ? { ...base.retentionPolicy, ...pkg.retentionPolicy } : base.retentionPolicy
  };
  return validateProjectRecord(record);
}

function mergeSnapshotIntoProject(current, snapshot) {
  const updated = structuredClone(current);
  if (snapshot.name) updated.name = snapshot.name;
  if (snapshot.userContext) updated.userContext = structuredClone(snapshot.userContext);
  if (snapshot.projectContext) updated.projectContext = structuredClone(snapshot.projectContext);
  if (snapshot.workingState) updated.workingState = structuredClone(snapshot.workingState);
  if (snapshot.migrationMeta) updated.migrationMeta = structuredClone(snapshot.migrationMeta);
  if (snapshot.retentionPolicy) updated.retentionPolicy = structuredClone(snapshot.retentionPolicy);
  if (snapshot.taskState) {
    const curEvidence = Array.isArray(current.taskState?.verificationEvidence) ? current.taskState.verificationEvidence : [];
    const snapEvidence = Array.isArray(snapshot.taskState?.verificationEvidence) ? snapshot.taskState.verificationEvidence : [];
    updated.taskState = { ...structuredClone(current.taskState || {}), ...structuredClone(snapshot.taskState) };
    updated.taskState.verificationEvidence = mergeRecordsUnion(
      curEvidence,
      snapEvidence,
      (e) => (e && e.id ? `id:${e.id}` : `hash:${sha256Canonical(e)}`)
    );
  }
  updated.decisions = mergeRecordsUnion(current.decisions, snapshot.decisions, (d) => String(d.id || ''));
  updated.checkpoints = mergeRecordsUnion(current.checkpoints, snapshot.checkpoints, (cp) => String(cp.checkpointId || ''))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  updated.taskHistory = mergeRecordsUnion(current.taskHistory, snapshot.taskHistory, (e) => sha256Canonical(e));
  return updated;
}

function restoreSnapshotRecord(projectId, inspection, { projectId: requestedId = null, expectedRevision = null } = {}) {
  const targetId = validateProjectId(requestedId || inspection.projectId);
  if (inspection.projectId !== targetId) {
    const err = new Error(`Backup belongs to project "${inspection.projectId}", not "${targetId}".`);
    err.code = 'ARCHIVE_PROJECT_MISMATCH';
    throw err;
  }
  const snapshot = inspection.kind === 'raw-project'
    ? validateProjectRecord(inspection.parsed)
    : projectRecordFromPackage(inspection.package, targetId);
  return withProjectLock(targetId, 'restore-backup-snapshot', () => {
    const targetPath = projectFilePath(targetId);
    const exists = fs.existsSync(targetPath);
    if (!exists) {
      const created = {
        ...structuredClone(inspection.kind === 'raw-project' ? inspection.parsed : snapshot),
        projectId: targetId,
        revision: (snapshot.revision || 1) + 1,
        updatedAt: new Date().toISOString()
      };
      delete created.integrity;
      delete created.coreIntegrity;
      const validated = validateProjectRecord(sealProjectRecord(created));
      assertNoSecrets(validated, 'backup-snapshot-restore');
      atomicWriteJson(targetPath, validated);
      return {
        restored: true,
        alreadyPresent: false,
        archiveType: inspection.archiveType,
        archiveId: inspection.parsed?.archiveId || inspection.parsed?.packageId || null,
        archiveFile: path.basename(inspection.archiveFile),
        archiveDigest: inspection.archiveDigest,
        projectId: targetId,
        restoredCount: 1,
        revision: validated.revision,
        project: validated
      };
    }
    const project = loadProject(targetId);
    checkRevision(project, expectedRevision);
    const merged = mergeSnapshotIntoProject(project, snapshot);
    const normalizedCurrent = { ...project }; delete normalizedCurrent.integrity; delete normalizedCurrent.coreIntegrity;
    const normalizedMerged = { ...merged }; delete normalizedMerged.integrity; delete normalizedMerged.coreIntegrity;
    if (sha256Canonical(normalizedCurrent) === sha256Canonical(normalizedMerged)) {
      return {
        restored: true,
        alreadyPresent: true,
        archiveType: inspection.archiveType,
        archiveId: inspection.parsed?.archiveId || inspection.parsed?.packageId || null,
        archiveFile: path.basename(inspection.archiveFile),
        archiveDigest: inspection.archiveDigest,
        projectId: targetId,
        restoredCount: 0,
        revision: project.revision || 1,
        project
      };
    }
    const backup = createBackupSnapshot(project, 'pre-archive-restore');
    merged.revision = (project.revision || 1) + 1;
    merged.updatedAt = new Date().toISOString();
    const validated = validateProjectRecord(sealProjectRecord(merged));
    assertNoSecrets(validated, 'backup-snapshot-restore');
    atomicWriteJson(targetPath, validated);
    return {
      restored: true,
      alreadyPresent: false,
      archiveType: inspection.archiveType,
      archiveId: inspection.parsed?.archiveId || inspection.parsed?.packageId || null,
      archiveFile: path.basename(inspection.archiveFile),
      archiveDigest: inspection.archiveDigest,
      projectId: targetId,
      restoredCount: 1,
      backupFile: backup.backupFile,
      revision: validated.revision,
      project: validated
    };
  });
}

export function restoreArchive(archiveFile, { projectId = null, expectedRevision = null } = {}) {
  ensureDirs();
  const resolvedInput = resolveArchiveFile(archiveFile);
  const archiveArgs = projectId ? { expectedProjectId: validateProjectId(projectId) } : {};
  const inspection = inspectBackupFile(resolvedInput, archiveArgs);
  if (inspection.kind !== 'archive') {
    return restoreSnapshotRecord(projectId, inspection, { projectId, expectedRevision });
  }
  const archive = inspection.parsed;
  const resolved = inspection.archiveFile;
  const archiveDigest = inspection.archiveDigest;
  const targetId = validateProjectId(projectId || archive.projectId);
  if (archive.projectId !== targetId) {
    const err = new Error(`Archive belongs to project "${archive.projectId}", not "${targetId}".`);
    err.code = 'ARCHIVE_PROJECT_MISMATCH';
    throw err;
  }
  const records = archiveRecords(archive);
  return withProjectLock(targetId, 'restore-archive', () => {
    const project = loadProject(targetId);
    checkRevision(project, expectedRevision);
    const updated = structuredClone(project);
    let restoredRecords = [];
    if (archive.archiveType === 'checkpoint-archive') {
      const existingIds = new Set((updated.checkpoints || []).map((cp) => cp.checkpointId));
      restoredRecords = records.filter((cp) => !existingIds.has(cp.checkpointId)).map((cp) => structuredClone(cp));
      for (const cp of restoredRecords) existingIds.add(cp.checkpointId);
      updated.checkpoints = [...restoredRecords, ...(updated.checkpoints || [])]
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    } else if (archive.archiveType === 'verification-evidence-archive') {
      const current = Array.isArray(updated.taskState?.verificationEvidence) ? updated.taskState.verificationEvidence : [];
      const seen = new Set(current.map((e) => (e && e.id ? `id:${e.id}` : `hash:${sha256Canonical(e)}`)));
      restoredRecords = records.filter((e) => {
        const key = e && e.id ? `id:${e.id}` : `hash:${sha256Canonical(e)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).map((e) => structuredClone(e));
      updated.taskState = { ...updated.taskState, verificationEvidence: [...restoredRecords, ...current] };
    } else if (archive.archiveType === 'task-history-archive') {
      const current = Array.isArray(updated.taskHistory) ? updated.taskHistory : [];
      const seen = new Set(current.map((e) => sha256Canonical(e)));
      restoredRecords = records.filter((e) => {
        const key = sha256Canonical(e);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).map((e) => structuredClone(e));
      updated.taskHistory = [...restoredRecords, ...current];
    }
    if (restoredRecords.length === 0) {
      return {
        restored: true,
        alreadyPresent: true,
        archiveType: archive.archiveType,
        archiveId: archive.archiveId || null,
        archiveFile: path.basename(resolved),
        archiveDigest,
        projectId: targetId,
        restoredCount: 0,
        revision: project.revision || 1,
        project
      };
    }
    const backup = createBackupSnapshot(project, 'pre-archive-restore');
    updated.revision = (project.revision || 1) + 1;
    updated.updatedAt = new Date().toISOString();
    const validated = validateProjectRecord(sealProjectRecord(updated));
    assertNoSecrets(validated, 'archive-restore');
    atomicWriteJson(projectFilePath(targetId), validated);
    return {
      restored: true,
      alreadyPresent: false,
      archiveType: archive.archiveType,
      archiveId: archive.archiveId || null,
      archiveFile: path.basename(resolved),
      archiveDigest,
      projectId: targetId,
      restoredCount: restoredRecords.length,
      backupFile: backup.backupFile,
      revision: validated.revision,
      project: validated
    };
  });
}

function buildCheckpointObject(project, { sourceAgent = 'manual', kind = 'manual', label = '', isProtected = false, summary = '', nextAction = '', completedStep = '', testResult = '', refreshGit = true } = {}) {
  for (const step of [completedStep || []].flat()) {
    completeStep(project.taskState, String(step));
  }
  if (nextAction) {
    project.taskState.nextAction = String(nextAction);
  }
  if (sourceAgent) {
    project.taskState.assignedAgent = String(sourceAgent);
  }
  if (refreshGit && project.projectContext?.repoPath) {
    const git = inspectGitRepo(project.projectContext.repoPath, {
      relevantFiles: project.taskState?.relevantFiles || [],
      approvedWorkspaces: project.projectContext?.approvedWorkspaces || [],
      repoPathApproval: project.projectContext?.repoPathApproval || null
    });
    if (git.available) {
      project.workingState = {
        ...project.workingState,
        repoRoot: git.repoRoot,
        repoIdentity: git.repoIdentity,
        branch: git.branch,
        detachedHead: git.detachedHead,
        commitSha: git.commitSha,
        dirtyFiles: git.dirtyFiles,
        stagedFiles: git.stagedFiles,
        unstagedFiles: git.unstagedFiles,
        untrackedFiles: git.untrackedFiles,
        worktreeFingerprint: git.worktreeFingerprint,
        relevantFileFingerprints: git.relevantFileFingerprints,
        recentCommits: git.recentCommits,
        checkedAt: git.checkedAt,
        verificationStatus: 'TOOL_OBSERVED'
      };
    } else {
      // Never preserve stale TOOL_OBSERVED status when a fresh Git inspection fails
      project.workingState = {
        ...project.workingState,
        checkedAt: new Date().toISOString(),
        verificationStatus: 'UNVERIFIED'
      };
    }
  }
  if (testResult) {
    project.workingState.lastTestResult = String(testResult);
    project.workingState.lastTestStatus = 'AGENT_REPORTED';
    project.workingState.lastTestTimestamp = new Date().toISOString();
    project.workingState.lastTestSource = sourceAgent || 'agent';
    project.workingState.lastTestCommitSha = project.workingState.commitSha || '';
    project.workingState.lastTestFingerprint = project.workingState.worktreeFingerprint || '';
  }

  const prevCp = project.checkpoints?.[project.checkpoints.length - 1] || null;
  const cpCore = {
    checkpointId: `cp-${crypto.randomBytes(6).toString('hex')}`,
    parentCheckpointId: prevCp?.checkpointId || null,
    createdAt: new Date().toISOString(),
    sourceAgent: String(sourceAgent || 'manual'),
    kind,
    label: String(label || ''),
    protected: Boolean(isProtected),
    summary: String(summary || project.taskState.nextAction || 'Checkpoint'),
    taskState: structuredClone(project.taskState),
    workingState: structuredClone(project.workingState),
    decisionCount: project.decisions.length
  };
  assertNoSecrets(cpCore, 'checkpoint-create');
  cpCore.integrity = { algorithm: 'sha256-canonical-v1', digest: sha256Canonical(cpCore) };
  return cpCore;
}

export function createCheckpoint(projectId, opts = {}) {
  ensureDirs();
  const safeId = validateProjectId(projectId);
  return withProjectLock(safeId, 'checkpoint', () => {
    const project = loadProject(safeId);
    checkRevision(project, opts.expectedRevision);
    const cpCore = buildCheckpointObject(project, opts);
    project.checkpoints = retainCheckpointsOrArchive(safeId, [...(project.checkpoints || []), cpCore], project.retentionPolicy, 'checkpoint-retention');
    project.revision = (project.revision || 1) + 1;
    project.updatedAt = new Date().toISOString();
    const validated = validateProjectRecord(sealProjectRecord(project));
    assertNoSecrets(validated, 'checkpoint-save');
    atomicWriteJson(projectFilePath(safeId), validated);
    return cpCore;
  });
}

export function recordDecision(projectId, { summary, problem = '', selectedApproach, rejectedAlternatives = '', rationale, author = 'user', critical = false, pinned = false, tags = [], supersedesId = null, expectedRevision = null, autoCheckpoint = true } = {}) {
  ensureDirs();
  const safeId = validateProjectId(projectId);
  if (!summary || !selectedApproach || !rationale) {
    throw new Error('Decision requires summary, selectedApproach, and rationale.');
  }
  return withProjectLock(safeId, 'decision', () => {
    const project = loadProject(safeId);
    checkRevision(project, expectedRevision);

    const nextNum = project.decisions.reduce((max, d) => {
      const m = String(d.id || '').match(/^DEC-(\d+)$/);
      return m ? Math.max(max, Number(m[1])) : max;
    }, project.decisions.length) + 1;

    const dec = {
      id: `DEC-${String(nextNum).padStart(3, '0')}`,
      summary: String(summary),
      problem: String(problem || ''),
      selectedApproach: String(selectedApproach),
      rejectedAlternatives: String(rejectedAlternatives || ''),
      rationale: String(rationale),
      author: String(author || 'user'),
      timestamp: new Date().toISOString(),
      validity: 'ACTIVE',
      critical: Boolean(critical),
      pinned: Boolean(pinned),
      tags: Array.isArray(tags) ? tags.map(String) : [],
      supersededBy: null,
      provenance: author === 'user' || author === 'cli' ? 'USER_DECLARED' : 'AGENT_REPORTED'
    };
    assertNoSecrets(dec, 'decision-record');

    if (supersedesId) {
      const target = project.decisions.find((d) => d.id === supersedesId);
      if (!target) throw new Error(`Cannot supersede unknown decision: ${supersedesId}`);
      target.validity = 'SUPERSEDED';
      target.supersededBy = dec.id;
    }

    project.decisions.push(dec);
    if (autoCheckpoint) {
      const cp = buildCheckpointObject(project, {
        sourceAgent: author || 'decision',
        kind: 'auto-decision',
        summary: `Decision [${dec.id}]: ${dec.summary}`,
        refreshGit: false
      });
      project.checkpoints = retainCheckpointsOrArchive(safeId, [...(project.checkpoints || []), cp], project.retentionPolicy, 'auto-decision-retention');
    }

    project.revision = (project.revision || 1) + 1;
    project.updatedAt = new Date().toISOString();
    const validated = validateProjectRecord(sealProjectRecord(project));
    assertNoSecrets(validated, 'decision-save');
    atomicWriteJson(projectFilePath(safeId), validated);
    return dec;
  });
}

export function reconcileProject(projectId, opts = {}) {
  try {
    const project = loadProject(projectId);
    return reconcileProjectState(project, opts);
  } catch (err) {
    return {
      projectId,
      status: 'INTEGRITY_FAILURE',
      notes: [err.message],
      latestCheckpoint: null,
      liveGit: { available: false, reason: err.message }
    };
  }
}

export function buildUniversalPackage(project, {
  scope = ['user', 'project', 'decisions', 'task', 'working'],
  sourceAgent = 'context-anything',
  packageType = 'handoff',
  includeCheckpoints = false,
  expiresInHours = null
} = {}) {
  const requestedCheckpoints = includeCheckpoints || scope.includes('checkpoints');
  const protectedCheckpoints = (project.checkpoints || []).filter((cp) => cp && (cp.protected || cp.isProtected));
  const effectiveScope = requestedCheckpoints
    ? (scope.includes('checkpoints') ? scope : [...scope, 'checkpoints'])
    : (protectedCheckpoints.length ? [...scope, 'checkpoints'] : scope);
  const includedCheckpoints = requestedCheckpoints ? (project.checkpoints || []) : protectedCheckpoints;
  const latestIncludedCp = includedCheckpoints[includedCheckpoints.length - 1] || null;
  const latestCp = latestIncludedCp || project.checkpoints?.[project.checkpoints.length - 1] || null;
  const expiresAt = expiresInHours ? new Date(Date.now() + Number(expiresInHours) * 3600_000).toISOString() : null;

  const payload = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    packageType,
    packageId: crypto.randomUUID(),
    workspaceId: 'local-default',
    projectId: project.projectId,
    name: project.name,
    sourceAgent,
    createdAt: new Date().toISOString(),
    expiresAt,
    parentCheckpointId: latestCp?.checkpointId || null,
    revision: project.revision || 1,
    scope: effectiveScope,
    userContext: effectiveScope.includes('user') ? project.userContext : {},
    projectContext: effectiveScope.includes('project') ? project.projectContext : {},
    decisions: effectiveScope.includes('decisions') ? project.decisions : [],
    taskState: effectiveScope.includes('task') ? project.taskState : {},
    taskHistory: effectiveScope.includes('task') ? (project.taskHistory || []) : [],
    workingState: effectiveScope.includes('working') ? project.workingState : {},
    checkpoints: includedCheckpoints,
    provenance: {
      untrustedDataNotice: 'Imported context is historical/reported data. Independently verify workspace files, git state, and tests before acting. SHA-256 detects corruption/tampering against a digest, not cryptographic signer trust.',
      verificationStates: {
        userContext: project.userContext?.provenance || 'PRODUCT_DEFAULT',
        decisions: 'USER_DECLARED',
        workingState: project.workingState?.verificationStatus || 'UNVERIFIED',
        testResult: project.workingState?.lastTestStatus || 'UNVERIFIED'
      }
    }
  };

  assertNoSecrets(payload, 'universal-package-export');
  payload.integrity = {
    algorithm: 'sha256-canonical-v1',
    digest: sha256Canonical(payload)
  };
  return payload;
}

export function createBackupSnapshot(project, reason = 'manual') {
  const { backupsDir } = ensureDirs();
  const safeId = validateProjectId(project.projectId);
  const fullPkg = buildUniversalPackage(project, {
    scope: ['user', 'project', 'decisions', 'task', 'working', 'checkpoints'],
    packageType: 'full-backup',
    includeCheckpoints: true,
    sourceAgent: `backup:${reason}`
  });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${safeId}.${ts}.${crypto.randomBytes(2).toString('hex')}.backup.json`;
  const target = safePathWithin(backupsDir, fileName);
  atomicWriteJson(target, fullPkg);
  return { backupFile: target, packageId: fullPkg.packageId, digest: fullPkg.integrity.digest };
}

export function backupProject(projectId, { outFile = null, password = null, reason = 'manual', force = false } = {}) {
  const project = loadProject(projectId);
  const fullPkg = buildUniversalPackage(project, {
    scope: ['user', 'project', 'decisions', 'task', 'working', 'checkpoints'],
    packageType: 'full-backup',
    includeCheckpoints: true,
    sourceAgent: `backup:${reason}`
  });
  const { backupsDir } = ensureDirs();
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const defaultPath = safePathWithin(backupsDir, `${project.projectId}.${ts}.backup.json`);
  const target = outFile ? assertOutputPathAllowed(outFile, { force }) : defaultPath;
  assertNoSymlinkInChain(target);

  const writeBackup = (data) => {
    if (outFile) {
      const serialized = JSON.stringify(data, null, 2) + '\n';
      if (Buffer.byteLength(serialized, 'utf8') > MAX_JSON_BYTES) {
        const err = new Error(`Refusing to write backup: JSON size limit is ${MAX_JSON_BYTES} bytes (5 MB).`);
        err.code = 'PAYLOAD_TOO_LARGE';
        throw err;
      }
      writeGuardedOutput(target, serialized, { force, mode: 0o600 });
    } else {
      atomicWriteJson(target, data);
    }
  };
  if (password) {
    const encrypted = encryptPortableBackup(fullPkg, password);
    writeBackup(encrypted);
    return { backupFile: target, encrypted: true, digest: fullPkg.integrity.digest };
  }
  writeBackup(fullPkg);
  return { backupFile: target, encrypted: false, digest: fullPkg.integrity.digest };
}

function writeUnsignedRestoreAudit({ resolved, rawText, strategy, targetProjectId }) {
  const { backupsDir } = ensureDirs();
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const auditFile = safePathWithin(backupsDir, `unsigned-restore.${ts}.${crypto.randomBytes(3).toString('hex')}.json`);
  atomicWriteJson(auditFile, {
    migrationType: 'unsigned-restore',
    restoredAt: new Date().toISOString(),
    sourceFile: path.basename(resolved),
    sourceSha256: sha256Text(rawText),
    strategy,
    targetProjectId: String(targetProjectId || 'unknown'),
    provenance: 'UNVERIFIED',
    warning: 'Unsigned or legacy backup accepted only with --allow-unsigned; provenance is UNVERIFIED.'
  });
  return auditFile;
}

function markUnsignedRecovery(targetId, audit) {
  return withProjectLock(targetId, 'mark-unsigned-recovery', () => {
    const project = loadProject(targetId);
    const existingMeta = project.migrationMeta && typeof project.migrationMeta === 'object' && !Array.isArray(project.migrationMeta)
      ? project.migrationMeta
      : {};
    const updated = {
      ...project,
      userContext: { ...project.userContext, provenance: 'UNVERIFIED' },
      workingState: { ...project.workingState, verificationStatus: 'UNVERIFIED', lastTestStatus: project.workingState?.lastTestResult ? 'UNVERIFIED' : project.workingState?.lastTestStatus || 'UNVERIFIED' },
      migrationMeta: {
        ...existingMeta,
        unsignedRecovery: {
          restoredAt: new Date().toISOString(),
          sourceFile: path.basename(audit.sourceFile),
          sourceSha256: audit.sourceSha256,
          provenance: 'UNVERIFIED',
          warning: audit.warning
        }
      },
      revision: (project.revision || 1) + 1,
      updatedAt: new Date().toISOString()
    };
    const validated = validateProjectRecord(sealProjectRecord(updated));
    assertNoSecrets(validated, 'unsigned-recovery');
    atomicWriteJson(projectFilePath(targetId), validated);
    return validated;
  });
}

function restoreRawProjectRecord(parsed, rawText, resolved, { strategy, confirm, newProjectId, allowUnsigned }) {
  let record;
  let unsigned = false;
  if (parsed.integrity !== undefined) {
    record = validateProjectRecord(parsed);
  } else {
    if (!allowUnsigned) {
      const err = new Error('Refusing unsigned/integrity-less backup by default. Use --allow-unsigned for explicit legacy recovery; provenance will be UNVERIFIED.');
      err.code = 'UNSIGNED_PACKAGE_REFUSED';
      throw err;
    }
    unsigned = true;
    record = isLegacyProject(parsed)
      ? migrateProjectRecord(parsed)
      : validateProjectRecord(parsed);
  }
  if (!['reject', 'new-project', 'replace', 'merge'].includes(strategy)) {
    throw new Error(`Invalid import strategy "${strategy}". Use: reject, new-project, merge, replace.`);
  }
  const targetId = validateProjectId(newProjectId || record.projectId);
  const audit = unsigned
    ? { sourceFile: path.basename(resolved), sourceSha256: sha256Text(rawText), warning: 'Unsigned or legacy backup accepted only with --allow-unsigned; provenance is UNVERIFIED.' }
    : null;
  let auditFile = null;
  if (unsigned) {
    auditFile = writeUnsignedRestoreAudit({ resolved, rawText, strategy, targetProjectId: targetId });
  }
  return withProjectLock(targetId, 'restore-raw', () => {
    const targetPath = projectFilePath(targetId);
    const exists = fs.existsSync(targetPath);
    if (exists && strategy === 'reject') {
      const err = new Error(`Import conflict: project "${targetId}" already exists. Use --strategy new-project, merge, or replace --confirm.`);
      err.code = 'IMPORT_CONFLICT';
      throw err;
    }
    if (exists && strategy === 'replace' && !confirm) {
      const err = new Error(`Replace strategy requires explicit confirmation (--confirm) for existing project "${targetId}".`);
      err.code = 'CONFIRMATION_REQUIRED';
      throw err;
    }
    let finalRecord;
    if (exists) {
      const existing = loadProject(targetId);
      if (strategy === 'merge') {
        finalRecord = mergeProjects(existing, record);
      } else {
        const replacement = {
          ...structuredClone(record),
          projectId: targetId,
          revision: (existing.revision || 1) + 1,
          updatedAt: new Date().toISOString()
        };
        delete replacement.integrity;
        delete replacement.coreIntegrity;
        finalRecord = validateProjectRecord(sealProjectRecord(replacement));
      }
    } else if (!unsigned && record.integrity && record.projectId === targetId) {
      // Exact restoration of an integrity-sealed raw record: preserve original metadata,
      // revision, updatedAt and both integrity digests byte-for-byte in meaning.
      finalRecord = validateProjectRecord(record);
    } else {
      const fresh = {
        ...structuredClone(record),
        projectId: targetId,
        revision: (record.revision || 1) + 1,
        updatedAt: new Date().toISOString()
      };
      delete fresh.integrity;
      delete fresh.coreIntegrity;
      finalRecord = validateProjectRecord(sealProjectRecord(fresh));
    }
    if (exists) {
      const existingForBackup = loadProject(targetId);
      createBackupSnapshot(existingForBackup, 'pre-raw-restore');
    }
    if (unsigned) {
      finalRecord.userContext = { ...finalRecord.userContext, provenance: 'UNVERIFIED' };
      finalRecord.workingState = { ...finalRecord.workingState, verificationStatus: 'UNVERIFIED' };
      finalRecord = validateProjectRecord(sealProjectRecord(finalRecord));
    }
    assertNoSecrets(finalRecord, 'raw-restore');
    atomicWriteJson(targetPath, finalRecord);
    if (unsigned && auditFile) {
      finalRecord = markUnsignedRecovery(targetId, { ...audit, sourceFile: resolved });
    }
    return {
      project: finalRecord,
      strategy,
      kind: 'raw-project-backup',
      verifiedIntegrity: !unsigned,
      unsignedAccepted: unsigned,
      warning: unsigned ? audit.warning : null,
      auditFile
    };
  });
}

export function restoreBackup(backupPath, { strategy = 'reject', confirm = false, newProjectId = null, password = null, allowUnsigned = false } = {}) {
  const resolved = path.resolve(String(backupPath));
  const raw = readFileBounded(resolved, MAX_JSON_BYTES);
  let parsed = safeJsonParse(raw);
  if (parsed.encryptedFormat === 'usb-context-bridge-enc-v1') {
    parsed = decryptPortableBackup(parsed, password);
  }
  if (isArchiveEnvelope(parsed)) {
    const restored = restoreArchive(resolved);
    return { project: restored.project, strategy: 'archive-restore', archiveRestore: restored };
  }
  if (isRawProjectRecordValue(parsed)) {
    return restoreRawProjectRecord(parsed, raw, resolved, { strategy, confirm, newProjectId, allowUnsigned });
  }
  const isUnsigned = !parsed || typeof parsed !== 'object' || !parsed.integrity;
  if (isUnsigned) {
    if (!allowUnsigned) {
      const err = new Error('Refusing unsigned/integrity-less backup by default. Use --allow-unsigned for explicit legacy recovery; provenance will be UNVERIFIED.');
      err.code = 'UNSIGNED_PACKAGE_REFUSED';
      throw err;
    }
    const targetGuess = newProjectId || parsed?.projectId || 'unknown';
    const auditFile = writeUnsignedRestoreAudit({ resolved, rawText: raw, strategy, targetProjectId: targetGuess });
    const importRes = importPackage(parsed, { strategy, confirm, newProjectId, allowLegacyUnsigned: true });
    const targetId = importRes.project.projectId;
    const updatedProject = markUnsignedRecovery(targetId, {
      sourceFile: path.basename(resolved),
      sourceSha256: sha256Text(raw),
      warning: 'Unsigned or legacy backup accepted only with --allow-unsigned; provenance is UNVERIFIED.'
    });
    return {
      ...importRes,
      project: updatedProject,
      unsignedAccepted: true,
      warning: 'Unsigned or legacy backup accepted only with --allow-unsigned; provenance is UNVERIFIED.',
      auditFile
    };
  }
  return importPackage(parsed, { strategy, confirm, newProjectId, allowLegacyUnsigned: false });
}

export function importUnsignedPackageObject(rawPkg, { strategy = 'reject', confirm = false, dryRun = false, newProjectId = null, sourceLabel = 'http-import' } = {}) {
  const rawText = JSON.stringify(rawPkg);
  const syntheticPath = path.join(ensureDirs().backupsDir, String(sourceLabel).replace(/[^a-zA-Z0-9._-]/g, '_') || 'payload.json');
  if (dryRun) {
    return importPackage(rawPkg, { strategy, confirm, dryRun: true, newProjectId, allowLegacyUnsigned: true });
  }
  const auditFile = writeUnsignedRestoreAudit({ resolved: syntheticPath, rawText, strategy, targetProjectId: newProjectId || rawPkg?.projectId || 'unknown' });
  const importRes = importPackage(rawPkg, { strategy, confirm, newProjectId, allowLegacyUnsigned: true });
  const updatedProject = markUnsignedRecovery(importRes.project.projectId, {
    sourceFile: path.basename(syntheticPath),
    sourceSha256: sha256Text(rawText),
    warning: 'Unsigned or legacy backup accepted only with --allow-unsigned; provenance is UNVERIFIED.'
  });
  return {
    ...importRes,
    project: updatedProject,
    unsignedAccepted: true,
    warning: 'Unsigned or legacy backup accepted only with --allow-unsigned; provenance is UNVERIFIED.',
    auditFile
  };
}

export function restoreRawProjectObject(raw, { strategy = 'reject', confirm = false, newProjectId = null, allowUnsigned = false, sourceLabel = 'http-import' } = {}) {
  const rawText = JSON.stringify(raw);
  const syntheticPath = path.join(ensureDirs().backupsDir, String(sourceLabel).replace(/[^a-zA-Z0-9._-]/g, '_') || 'payload.json');
  return restoreRawProjectRecord(raw, rawText, syntheticPath, { strategy, confirm, newProjectId, allowUnsigned });
}

function buildImportedProjectRecord(targetId, src, existingApprovalRules = null) {
  const importedRepoPath = typeof src.projectContext?.repoPath === 'string' ? src.projectContext.repoPath : '';
  const base = createEmptyProject({
    projectId: targetId,
    name: src.name || targetId,
    repoPath: importedRepoPath,
    stack: src.projectContext?.stack || '',
    language: src.userContext?.preferredLanguage || 'en'
  });
  const sanitizedProjectContext = src.projectContext
    ? {
        ...base.projectContext,
        ...src.projectContext,
        repoPath: importedRepoPath,
        // Imported allowlists MUST NOT grant local trust; imported repo paths stay unapproved until relocated or explicitly approved locally.
        approvedWorkspaces: [],
        repoPathApproval: importedRepoPath ? 'UNAPPROVED' : 'NONE'
      }
    : {
        ...base.projectContext,
        approvedWorkspaces: [],
        repoPathApproval: importedRepoPath ? 'UNAPPROVED' : 'NONE'
      };
  const importedUserContext = src.userContext && typeof src.userContext === 'object' ? { ...src.userContext } : {};
  // Imported context is untrusted data: never let it replace local approval rules or claim trusted provenance.
  delete importedUserContext.approvalRules;
  delete importedUserContext.provenance;
  const localApprovalRules =
    typeof existingApprovalRules === 'string' && existingApprovalRules.trim().length > 0
      ? existingApprovalRules
      : base.userContext.approvalRules;
  const imported = {
    ...base,
    userContext: {
      ...base.userContext,
      ...importedUserContext,
      approvalRules: localApprovalRules,
      provenance: 'UNVERIFIED'
    },
    projectContext: sanitizedProjectContext,
    taskState: src.taskState ? { ...base.taskState, ...src.taskState } : base.taskState,
    taskHistory: Array.isArray(src.taskHistory) ? src.taskHistory : [],
    decisions: Array.isArray(src.decisions) ? src.decisions : [],
    workingState: {
      ...(src.workingState ? { ...base.workingState, ...src.workingState } : base.workingState),
      verificationStatus: 'UNVERIFIED',
      lastTestStatus: 'UNVERIFIED'
    },
    checkpoints: Array.isArray(src.checkpoints) ? src.checkpoints : []
  };
  const validated = validateProjectRecord(sealProjectRecord(migrateProjectRecord(imported)));
  assertNoSecrets(validated, 'import-save');
  return validated;
}

export function importPackage(rawPkg, {
  strategy = 'reject',
  confirm = false,
  dryRun = false,
  newProjectId = null,
  allowLegacyUnsigned = false
} = {}) {
  ensureDirs();
  const validStrategies = new Set(['reject', 'new-project', 'merge', 'replace']);
  if (!validStrategies.has(strategy)) {
    throw new Error(`Invalid import strategy "${strategy}". Use: reject, new-project, merge, replace.`);
  }

  const verified = validateUniversalPackage(rawPkg, { allowLegacyUnsigned });
  const src = verified.package;

  if (dryRun) {
    let previewId = validateProjectId(newProjectId || src.projectId);
    if (strategy === 'new-project' && !newProjectId) {
      let candidate = `${src.projectId}-import`;
      let n = 2;
      while (fs.existsSync(projectFilePath(candidate))) {
        candidate = `${src.projectId}-import-${n++}`;
      }
      previewId = validateProjectId(candidate);
    }
    const previewExists = fs.existsSync(projectFilePath(previewId));
    return {
      dryRun: true,
      targetProjectId: previewId,
      exists: previewExists,
      conflict: previewExists && strategy === 'reject',
      strategy,
      verifiedIntegrity: verified.verifiedIntegrity,
      kind: verified.kind,
      decisionCount: Array.isArray(src.decisions) ? src.decisions.length : 0,
      checkpointCount: Array.isArray(src.checkpoints) ? src.checkpoints.length : 0
    };
  }

  // When strategy is new-project without an explicit target ID, allocate & lock candidate atomically
  // so concurrent imports can never compute the same -import name and overwrite each other.
  if (strategy === 'new-project' && !newProjectId) {
    let n = 1;
    while (n <= 1000) {
      const candidateRaw = n === 1 ? `${src.projectId}-import` : `${src.projectId}-import-${n}`;
      const candidateId = validateProjectId(candidateRaw);
      const created = withProjectLock(candidateId, 'import:new-project', () => {
        const candidatePath = projectFilePath(candidateId);
        if (fs.existsSync(candidatePath)) return null;
        const validated = buildImportedProjectRecord(candidateId, src);
        atomicWriteJson(candidatePath, validated);
        return { project: validated, verifiedIntegrity: verified.verifiedIntegrity, kind: verified.kind, strategy };
      });
      if (created) return created;
      n++;
    }
    throw new Error(`Could not allocate unique project ID for "${src.projectId}-import".`);
  }

  const targetId = validateProjectId(newProjectId || src.projectId);
  const targetPath = projectFilePath(targetId);

  return withProjectLock(targetId, `import:${strategy}`, () => {
    const existsLocked = fs.existsSync(targetPath);

    if (existsLocked && (strategy === 'reject' || strategy === 'new-project')) {
      const err = new Error(
        `Import conflict: project "${targetId}" already exists. Use --strategy new-project, merge, or replace --confirm.`
      );
      err.code = 'IMPORT_CONFLICT';
      err.projectId = targetId;
      throw err;
    }

    if (existsLocked && strategy === 'replace' && !confirm) {
      const err = new Error(`Replace strategy requires explicit confirmation (--confirm) for existing project "${targetId}".`);
      err.code = 'CONFIRMATION_REQUIRED';
      err.projectId = targetId;
      throw err;
    }

    let existingApprovalRules = null;
    if (existsLocked && strategy === 'replace') {
      const existing = loadProjectRawUnsafe(targetId);
      createBackupSnapshot(existing, 'pre-replace-import');
      existingApprovalRules = existing?.userContext?.approvalRules ?? null;
    }

    if (existsLocked && strategy === 'merge') {
      const existing = loadProject(targetId);
      const merged = mergeProjects(existing, src);
      merged.revision = (existing.revision || 1) + 1;
      merged.updatedAt = new Date().toISOString();
      const validated = validateProjectRecord(sealProjectRecord(merged));
      assertNoSecrets(validated, 'import-merge');
      atomicWriteJson(targetPath, validated);
      return { project: validated, verifiedIntegrity: verified.verifiedIntegrity, kind: verified.kind, strategy };
    }

    const validated = buildImportedProjectRecord(targetId, src, existingApprovalRules);
    atomicWriteJson(targetPath, validated);
    return { project: validated, verifiedIntegrity: verified.verifiedIntegrity, kind: verified.kind, strategy };
  });
}

function canonicalDecisionForMerge(d) {
  return {
    id: String(d.id || ''),
    summary: String(d.summary || ''),
    problem: String(d.problem || ''),
    selectedApproach: String(d.selectedApproach || ''),
    rejectedAlternatives: String(d.rejectedAlternatives || ''),
    rationale: String(d.rationale || ''),
    author: String(d.author || ''),
    timestamp: String(d.timestamp || ''),
    validity: String(d.validity || 'ACTIVE'),
    critical: Boolean(d.critical),
    pinned: Boolean(d.pinned),
    tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
    supersededBy: d.supersededBy ? String(d.supersededBy) : null,
    provenance: String(d.provenance || 'USER_DECLARED')
  };
}

function canonicalCheckpointForMerge(cp) {
  const { integrity, ...rest } = cp || {};
  return {
    ...rest,
    kind: cp?.kind || 'manual',
    label: cp?.label || '',
    protected: Boolean(cp?.protected)
  };
}

function mergeProjects(existing, incoming) {
  const conflicts = [];
  if (incoming.taskState?.objective && existing.taskState?.objective && incoming.taskState.objective !== existing.taskState.objective) {
    conflicts.push(`Objective differs: existing="${existing.taskState.objective}" vs incoming="${incoming.taskState.objective}"`);
  }
  if (incoming.taskState?.nextAction && existing.taskState?.nextAction && incoming.taskState.nextAction !== existing.taskState.nextAction) {
    conflicts.push(`NextAction differs: existing="${existing.taskState.nextAction}" vs incoming="${incoming.taskState.nextAction}"`);
  }

  const decMap = new Map();
  for (const d of existing.decisions || []) decMap.set(d.id, d);
  for (const d of incoming.decisions || []) {
    if (!decMap.has(d.id)) {
      decMap.set(d.id, d);
    } else {
      const prev = decMap.get(d.id);
      if (sha256Canonical(canonicalDecisionForMerge(prev)) !== sha256Canonical(canonicalDecisionForMerge(d))) {
        conflicts.push(`Decision ${d.id} has conflicting canonical fields`);
      }
    }
  }

  const cpMap = new Map();
  for (const c of existing.checkpoints || []) cpMap.set(c.checkpointId, c);
  for (const c of incoming.checkpoints || []) {
    if (!cpMap.has(c.checkpointId)) {
      cpMap.set(c.checkpointId, c);
    } else {
      const prevCp = cpMap.get(c.checkpointId);
      if (sha256Canonical(canonicalCheckpointForMerge(prevCp)) !== sha256Canonical(canonicalCheckpointForMerge(c))) {
        conflicts.push(`Checkpoint ${c.checkpointId} has conflicting canonical content`);
      }
    }
  }

  if (conflicts.length > 0) {
    const err = new Error(`Merge conflict detected (manual reconciliation required): ${conflicts.join('; ')}`);
    err.code = 'MERGE_CONFLICT';
    err.conflicts = conflicts;
    throw err;
  }

  const mergedCps = [...cpMap.values()].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));

  const completed = [...new Set([...(existing.taskState?.completedSteps || []), ...(incoming.taskState?.completedSteps || [])])];
  const pending = [...new Set([...(existing.taskState?.pendingSteps || []), ...(incoming.taskState?.pendingSteps || [])])].filter(
    (s) => !completed.includes(s)
  );

  const questions = new Map();
  for (const q of [...(existing.taskState?.openQuestions || []), ...(incoming.taskState?.openQuestions || [])]) {
    if (questions.get(q.id)?.status !== 'CLOSED') questions.set(q.id, q);
  }

  const knownIds = new Map();
  for (const item of [...pendingItems(incoming.taskState), ...pendingItems(existing.taskState)]) knownIds.set(item.text, item.id);
  const mergedItems = pending.map((text) => ({ id: knownIds.get(text), text }));
  if (new Set(mergedItems.map((item) => item.id)).size !== mergedItems.length) {
    mergedItems.splice(0, mergedItems.length, ...replacePendingItems([], pending));
  }

  // Preserve existing local workspace approval; never adopt untrusted incoming approvedWorkspaces or repoPath automatically.
  const existingRepo = existing.projectContext?.repoPath || '';
  const incomingRepo = incoming.projectContext?.repoPath || '';
  const mergedProjectContext = existingRepo
    ? { ...existing.projectContext }
    : {
        ...existing.projectContext,
        repoPath: incomingRepo,
        approvedWorkspaces: [],
        repoPathApproval: incomingRepo ? 'UNAPPROVED' : 'NONE'
      };

  const retainedCheckpoints = retainCheckpointsOrArchive(existing.projectId, mergedCps, existing.retentionPolicy, 'merge-retention');

  return {
    ...existing,
    projectContext: mergedProjectContext,
    decisions: [...decMap.values()],
    checkpoints: retainedCheckpoints,
    taskState: {
      ...existing.taskState,
      objective: existing.taskState?.objective || incoming.taskState?.objective || '',
      nextAction: existing.taskState?.nextAction || incoming.taskState?.nextAction || '',
      completedSteps: completed,
      pendingSteps: pending,
      itemIds: mergedItems,
      ...(questions.size ? { openQuestions: [...questions.values()] } : {})
    }
  };
}

export function getProjectRecord(projectId, recordId) {
  const id = validateProjectId(projectId);
  const project = loadProject(id);
  const found = extractProjectRecord(project, recordId);
  if (!found) {
    const err = new Error(`Record not found: ${recordId}`);
    err.code = 'RECORD_NOT_FOUND';
    throw err;
  }
  const result = { projectId: id, recordId: found.id, kind: found.kind, record: found.record };
  assertNoSecrets(result, 'targeted-record');
  return result;
}

export function verifyProject(projectId) {
  const fp = projectFilePath(projectId);
  if (!fs.existsSync(fp)) throw new Error(`Project not found: ${projectId}`);
  const raw = readFileBounded(fp, MAX_JSON_BYTES);
  const parsed = safeJsonParse(raw);
  const integrityPresent = Object.prototype.hasOwnProperty.call(parsed, 'integrity') && parsed.integrity !== undefined;
  const validated = validateProjectRecord(parsed);
  const findings = scanForSecrets(validated);

  const cps = validated.checkpoints || [];
  let brokenLinks = 0;
  for (let i = 1; i < cps.length; i++) {
    validateCheckpointEntry(cps[i], i);
    if (cps[i].parentCheckpointId && cps[i].parentCheckpointId !== cps[i - 1].checkpointId) {
      brokenLinks++;
    }
  }

  const backfill = validated.migrationMeta && typeof validated.migrationMeta === 'object'
    ? validated.migrationMeta.integrityBackfill || null
    : null;
  const quarantine = validated.migrationMeta && typeof validated.migrationMeta === 'object'
    ? validated.migrationMeta.checkpointQuarantine || null
    : null;
  const warnings = [];
  if (!integrityPresent) {
    warnings.push('Project integrity hash is missing. Load the project to create a raw backup and recorded integrity backfill, or re-initialize it.');
  }
  if (backfill) {
    warnings.push(`Project integrity hash was backfilled at ${backfill.migratedAt || 'unknown time'} with a raw backup (${backfill.backupFile || 'unknown'}).`);
  }
  if (quarantine) {
    warnings.push(`Corrupted checkpoints were quarantined at ${quarantine.migratedAt || 'unknown time'} (${(quarantine.quarantined || []).map((q) => q.checkpointId).join(', ')}); raw backup: ${quarantine.backupFile || 'unknown'}.`);
  }

  return {
    projectId: validated.projectId,
    validSchema: true,
    schemaVersion: validated.schemaVersion,
    revision: validated.revision || 1,
    checkpointCount: cps.length,
    brokenParentLinks: brokenLinks,
    secretFindings: findings,
    cleanSecrets: findings.length === 0,
    cleanIntegrity: integrityPresent,
    integrity: {
      present: integrityPresent,
      status: integrityPresent ? (backfill ? 'VALID_WITH_RECORDED_BACKFILL' : 'VALID') : 'MISSING',
      algorithm: parsed.integrity?.algorithm || null,
      digest: parsed.integrity?.digest || null,
      backfilled: Boolean(backfill),
      migration: backfill
    },
    warnings
  };
}

export function gcCheckpoints(projectId, { dryRun = true, maxKeep = null } = {}) {
  const safeId = validateProjectId(projectId);
  return withProjectLock(safeId, 'gc', () => {
    const project = loadProject(safeId);
    const policy = {
      ...(project.retentionPolicy || { maxCheckpoints: 100 }),
      ...(maxKeep ? { maxCheckpoints: Number(maxKeep) } : {})
    };
    const before = project.checkpoints || [];
    const after = applyCheckpointRetention(before, policy);
    const removed = before.filter((c) => !after.some((k) => k.checkpointId === c.checkpointId));
    if (!dryRun && removed.length > 0) {
      createBackupSnapshot(project, 'pre-gc');
      project.checkpoints = after;
      project.revision = (project.revision || 1) + 1;
      project.updatedAt = new Date().toISOString();
      const validated = validateProjectRecord(sealProjectRecord(project));
      assertNoSecrets(validated, 'gc-save');
      atomicWriteJson(projectFilePath(safeId), validated);
    }
    return {
      projectId: safeId,
      dryRun,
      beforeCount: before.length,
      afterCount: after.length,
      removedCount: removed.length,
      protectedPreserved: after.filter((c) => c.protected).length
    };
  });
}

export function recoverProject(projectId, { checkpointId = null } = {}) {
  ensureDirs();
  const safeId = validateProjectId(projectId);
  const raw = loadProjectRawUnsafe(safeId);
  const rawCheckpoints = Array.isArray(raw.checkpoints) ? raw.checkpoints : [];
  const validCheckpoints = [];
  const corruptedCheckpoints = [];

  for (let i = 0; i < rawCheckpoints.length; i++) {
    const cp = rawCheckpoints[i];
    try {
      validateCheckpointEntry(cp, i);
      validCheckpoints.push(cp);
    } catch (err) {
      corruptedCheckpoints.push({
        index: i,
        checkpointId: cp?.checkpointId || `index-${i}`,
        createdAt: cp?.createdAt || null,
        error: err.message
      });
    }
  }

  // Validate remaining project metadata with valid checkpoints isolated.
  // Project-level integrity is intentionally not enforced here because recovery may remove corrupted checkpoints.
  const { integrity: _rawIntegrity, ...rawWithoutIntegrity } = raw;
  const cleanedRaw = { ...rawWithoutIntegrity, checkpoints: validCheckpoints };
  const safeProject = isLegacyProject(cleanedRaw)
    ? migrateProjectRecord(cleanedRaw)
    : validateProjectRecord(cleanedRaw);
  assertNoSecrets(safeProject, 'recover-project');

  if (checkpointId) {
    const badRequested = corruptedCheckpoints.find((c) => c.checkpointId === checkpointId);
    if (badRequested) {
      const err = new Error(`Requested checkpoint "${checkpointId}" failed integrity validation: ${badRequested.error}`);
      err.code = 'INTEGRITY_FAILURE';
      throw err;
    }
  }

  if (!validCheckpoints.length) {
    return {
      recovered: false,
      projectId: safeProject.projectId,
      corruptedCheckpoints,
      recoveredFromCorruptedHistory: false,
      reason: corruptedCheckpoints.length
        ? 'All persisted checkpoints failed integrity validation; no valid checkpoint available for recovery.'
        : 'No persisted checkpoints found for recovery. Current draft task state is still intact.',
      taskState: safeProject.taskState,
      reconciliation: reconcileProjectState(safeProject)
    };
  }

  const target = checkpointId
    ? validCheckpoints.find((c) => c.checkpointId === checkpointId)
    : validCheckpoints[validCheckpoints.length - 1];
  if (!target) {
    throw new Error(`Checkpoint not found: ${checkpointId}`);
  }

  const ageMs = Date.now() - Date.parse(target.createdAt);
  const rec = reconcileProjectState(safeProject);
  const baseWarning = 'Unrecorded conversation reasoning after abrupt termination cannot be recovered. Local Git working tree changes were preserved without modification.';
  const warning = corruptedCheckpoints.length
    ? `Newer or historical checkpoint entries (${corruptedCheckpoints.map((c) => c.checkpointId).join(', ')}) failed integrity verification and were skipped; recovered from latest valid checkpoint "${target.checkpointId}". ${baseWarning}`
    : baseWarning;

  return {
    recovered: true,
    projectId: safeProject.projectId,
    checkpointId: target.checkpointId,
    createdAt: target.createdAt,
    ageSeconds: Math.max(0, Math.round(ageMs / 1000)),
    kind: target.kind || 'manual',
    sourceAgent: target.sourceAgent,
    summary: target.summary,
    recoveredFromCorruptedHistory: corruptedCheckpoints.length > 0,
    corruptedCheckpoints,
    recoveredTaskState: target.taskState,
    recoveredWorkingState: target.workingState,
    liveReconciliation: rec,
    warning
  };
}

export function relocateProject(projectId, newRepoPath) {
  if (!newRepoPath) throw new Error('New repository path (--repo) is required.');
  const resolved = path.resolve(String(newRepoPath));
  const git = inspectGitRepo(resolved, { allowUnapproved: true });
  if (!git.available) {
    throw new Error(`Cannot relocate to "${resolved}": ${git.reason}`);
  }
  return updateProjectFields(projectId, {
    projectContext: {
      repoPath: resolved,
      repoIdentity: git.repoIdentity,
      repoPathApproval: 'LOCAL_VERIFIED',
      approvedWorkspaces: [path.dirname(resolved)]
    },
    workingState: {
      ...git
    }
  }, { sourceAgent: 'relocate' });
}

export function approveProjectWorkspace(projectId) {
  const proj = loadProject(projectId);
  const repoPath = proj.projectContext?.repoPath || '';
  if (!repoPath) {
    throw new Error(`Project "${projectId}" has no configured repository path to approve.`);
  }
  return relocateProject(projectId, repoPath);
}

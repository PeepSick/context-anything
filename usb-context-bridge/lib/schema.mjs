import crypto from 'node:crypto';
import {
  PROHIBITED_KEYS,
  MAX_NESTING_DEPTH,
  MAX_STRING_LENGTH,
  sha256Canonical,
  validateProjectId,
  assertNoSecrets
} from './security.mjs';

export const CURRENT_SCHEMA_VERSION = '1.1';
export const SUPPORTED_SCHEMA_VERSIONS = new Set(['1.0', '1.1']);
export const TASK_STATUSES = new Set(['PENDING', 'IN_PROGRESS', 'BLOCKED', 'REVIEW', 'COMPLETED', 'CANCELLED']);
export const ALLOWED_SCOPES = new Set(['user', 'project', 'decisions', 'task', 'working', 'checkpoints']);
export const DECISION_VALIDITIES = new Set(['ACTIVE', 'SUPERSEDED', 'DEPRECATED']);
export const PROVENANCE_STATES = new Set([
  'USER_DECLARED',
  'AGENT_REPORTED',
  'TOOL_OBSERVED',
  'INDEPENDENTLY_VERIFIED',
  'UNVERIFIED',
  'STALE',
  'CONFLICTED',
  'PRODUCT_DEFAULT'
]);
export const APPROVAL_STATES = new Set(['NONE', 'UNAPPROVED', 'LOCAL_VERIFIED']);

const ALLOWED_PACKAGE_KEYS = new Set([
  'schemaVersion',
  'packageType',
  'packageId',
  'workspaceId',
  'projectId',
  'name',
  'sourceAgent',
  'createdAt',
  'expiresAt',
  'parentCheckpointId',
  'revision',
  'scope',
  'userContext',
  'projectContext',
  'decisions',
  'taskState',
  'taskHistory',
  'workingState',
  'checkpoints',
  'provenance',
  'integrity'
]);

const ALLOWED_PROJECT_KEYS = new Set([
  'schemaVersion',
  'projectId',
  'name',
  'createdAt',
  'updatedAt',
  'revision',
  'retentionPolicy',
  'userContext',
  'projectContext',
  'taskState',
  'taskHistory',
  'decisions',
  'workingState',
  'checkpoints',
  'migrationMeta',
  'integrity',
  'coreIntegrity'
]);

function assertNoProhibitedKeys(obj, depth = 0, pathStr = 'root') {
  if (depth > MAX_NESTING_DEPTH) {
    throw new Error(`Object nesting exceeds maximum depth (${MAX_NESTING_DEPTH}) at ${pathStr}.`);
  }
  if (obj === null || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    if (obj.length > 5000) throw new Error(`Array exceeds maximum length at ${pathStr}.`);
    for (let i = 0; i < obj.length; i++) {
      assertNoProhibitedKeys(obj[i], depth + 1, `${pathStr}[${i}]`);
    }
    return;
  }
  for (const key of Object.keys(obj)) {
    if (PROHIBITED_KEYS.has(key)) {
      throw new Error(`Prohibited key "${key}" detected at ${pathStr}.`);
    }
    assertNoProhibitedKeys(obj[key], depth + 1, `${pathStr}.${key}`);
  }
}

function assertString(val, field, { required = false, maxLen = MAX_STRING_LENGTH } = {}) {
  if (val === undefined || val === null) {
    if (required) throw new Error(`Missing required string field: ${field}`);
    return;
  }
  if (typeof val !== 'string') throw new Error(`Field "${field}" must be a string.`);
  if (val.length > maxLen) throw new Error(`Field "${field}" exceeds max length (${maxLen}).`);
}

function assertIsoDate(val, field, { required = false } = {}) {
  if (val === undefined || val === null || val === '') {
    if (required) throw new Error(`Missing required timestamp: ${field}`);
    return;
  }
  assertString(val, field, { maxLen: 64 });
  if (Number.isNaN(Date.parse(val))) {
    throw new Error(`Invalid ISO timestamp at "${field}".`);
  }
}

function assertStringArray(val, field, { maxItems = 500, maxItemLen = 4000 } = {}) {
  if (val === undefined) return;
  if (!Array.isArray(val)) throw new Error(`Field "${field}" must be an array.`);
  if (val.length > maxItems) throw new Error(`Array "${field}" exceeds max items (${maxItems}).`);
  for (let i = 0; i < val.length; i++) {
    assertString(val[i], `${field}[${i}]`, { required: true, maxLen: maxItemLen });
  }
}

export function createDefaultUserContext(language = 'en', isDefault = true) {
  return {
    preferredLanguage: language === 'tr' ? 'tr' : 'en',
    codingStyle: 'Clean, modular structure without unnecessary abstractions',
    testingExpectations: 'Verify relevant tests and build commands after changes',
    approvalRules: 'Require explicit user approval for destructive actions and external/production changes',
    provenance: isDefault ? 'PRODUCT_DEFAULT' : 'USER_DECLARED'
  };
}

export function createEmptyProject({ projectId, name, repoPath = '', stack = '', language = 'en', userDeclared = false }) {
  const now = new Date().toISOString();
  const safeId = validateProjectId(projectId);
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    projectId: safeId,
    name: String(name || safeId).slice(0, 160),
    createdAt: now,
    updatedAt: now,
    revision: 1,
    retentionPolicy: {
      maxCheckpoints: 100,
      maxStorageBytes: 2 * 1024 * 1024
    },
    userContext: createDefaultUserContext(language, !userDeclared),
    projectContext: {
      repoPath: String(repoPath || ''),
      repoIdentity: '',
      stack: String(stack || ''),
      architectureSummary: '',
      buildCommand: '',
      testCommand: '',
      importantFiles: [],
      knownLimitations: [],
      milestone: '',
      projectInstructions: '',
      repoPathApproval: repoPath ? 'LOCAL_VERIFIED' : 'NONE',
      approvedWorkspaces: []
    },
    taskState: {
      taskId: `task-${crypto.randomBytes(3).toString('hex')}`,
      objective: '',
      acceptanceCriteria: [],
      status: 'IN_PROGRESS',
      assignedAgent: 'unassigned',
      completedSteps: [],
      pendingSteps: [],
      blockers: [],
      dependencies: [],
      relevantFiles: [],
      nextAction: '',
      requiredApprovals: [],
      verificationEvidence: [],
      lastUpdateSource: 'init',
      lastUpdateTimestamp: now,
      revision: 1
    },
    taskHistory: [],
    decisions: [],
    workingState: {
      repoRoot: '',
      repoIdentity: '',
      branch: '',
      detachedHead: false,
      commitSha: '',
      dirtyFiles: [],
      stagedFiles: [],
      unstagedFiles: [],
      untrackedFiles: [],
      worktreeFingerprint: '',
      relevantFileFingerprints: {},
      recentCommits: [],
      checkedAt: '',
      verificationStatus: 'UNVERIFIED',
      lastTestResult: '',
      lastTestCommitSha: '',
      lastTestFingerprint: '',
      lastTestStatus: 'UNVERIFIED',
      lastTestTimestamp: '',
      lastTestSource: '',
      unresolvedErrors: []
    },
    checkpoints: []
  };
}

export function isLegacyProject(data) {
  if (!data || typeof data !== 'object') return false;
  return (
    data.schemaVersion === '1.0' ||
    !Number.isInteger(data.revision) ||
    !data.taskState ||
    !Array.isArray(data.taskHistory) ||
    !data.retentionPolicy
  );
}

export function migrateProjectRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Cannot migrate invalid project record.');
  }
  assertNoProhibitedKeys(raw);
  const projectId = validateProjectId(raw.projectId);
  const base = createEmptyProject({
    projectId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : projectId,
    repoPath: raw.projectContext?.repoPath || '',
    stack: raw.projectContext?.stack || '',
    language: raw.userContext?.preferredLanguage || 'en',
    userDeclared: Boolean(raw.userContext && raw.userContext.provenance === 'USER_DECLARED')
  });

  const migrated = {
    ...base,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    createdAt: raw.createdAt || base.createdAt,
    updatedAt: raw.updatedAt || base.updatedAt,
    revision: Number.isInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1,
    retentionPolicy: { ...base.retentionPolicy, ...(raw.retentionPolicy || {}) },
    userContext: {
      ...base.userContext,
      ...(raw.userContext || {}),
      provenance: raw.userContext?.provenance || 'PRODUCT_DEFAULT'
    },
    projectContext: {
      ...base.projectContext,
      ...(raw.projectContext || {}),
      repoPathApproval: APPROVAL_STATES.has(raw.projectContext?.repoPathApproval)
        ? raw.projectContext.repoPathApproval
        : (raw.projectContext?.repoPath ? 'LOCAL_VERIFIED' : 'NONE')
    },
    taskState: {
      ...base.taskState,
      ...(raw.taskState || {}),
      acceptanceCriteria: Array.isArray(raw.taskState?.acceptanceCriteria) ? raw.taskState.acceptanceCriteria : [],
      completedSteps: Array.isArray(raw.taskState?.completedSteps) ? raw.taskState.completedSteps : [],
      pendingSteps: Array.isArray(raw.taskState?.pendingSteps) ? raw.taskState.pendingSteps : [],
      blockers: Array.isArray(raw.taskState?.blockers) ? raw.taskState.blockers : [],
      dependencies: Array.isArray(raw.taskState?.dependencies) ? raw.taskState.dependencies : [],
      relevantFiles: Array.isArray(raw.taskState?.relevantFiles) ? raw.taskState.relevantFiles : [],
      requiredApprovals: Array.isArray(raw.taskState?.requiredApprovals) ? raw.taskState.requiredApprovals : [],
      verificationEvidence: Array.isArray(raw.taskState?.verificationEvidence) ? raw.taskState.verificationEvidence : [],
      revision: Number.isInteger(raw.taskState?.revision) ? raw.taskState.revision : 1
    },
    taskHistory: Array.isArray(raw.taskHistory) ? raw.taskHistory : [],
    decisions: Array.isArray(raw.decisions)
      ? raw.decisions.map((d) => ({
          ...d,
          validity: DECISION_VALIDITIES.has(d?.validity) ? d.validity : 'ACTIVE',
          critical: Boolean(d?.critical),
          pinned: Boolean(d?.pinned),
          tags: Array.isArray(d?.tags) ? d.tags : [],
          supersededBy: d?.supersededBy || null,
          provenance: d?.provenance || 'USER_DECLARED'
        }))
      : [],
    workingState: {
      ...base.workingState,
      ...(raw.workingState || {}),
      verificationStatus: PROVENANCE_STATES.has(raw.workingState?.verificationStatus)
        ? raw.workingState.verificationStatus
        : 'UNVERIFIED',
      lastTestStatus: PROVENANCE_STATES.has(raw.workingState?.lastTestStatus)
        ? raw.workingState.lastTestStatus
        : raw.workingState?.lastTestResult ? 'AGENT_REPORTED' : 'UNVERIFIED'
    },
    checkpoints: Array.isArray(raw.checkpoints)
      ? raw.checkpoints.map((cp) => ({
          ...cp,
          kind: cp?.kind || 'manual',
          label: cp?.label || '',
          protected: Boolean(cp?.protected)
        }))
      : [],
    migrationMeta: raw.migrationMeta || (raw.schemaVersion !== CURRENT_SCHEMA_VERSION ? {
      migratedFrom: raw.schemaVersion || '0.2.0',
      migratedAt: new Date().toISOString()
    } : undefined)
  };

  if (!migrated.migrationMeta) delete migrated.migrationMeta;
  return validateProjectRecord(migrated);
}

export function validateCheckpointEntry(cp, index = 0) {
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) {
    throw new Error(`Invalid checkpoint at index ${index}.`);
  }
  assertString(cp.checkpointId, `checkpoints[${index}].checkpointId`, { required: true, maxLen: 64 });
  assertIsoDate(cp.createdAt, `checkpoints[${index}].createdAt`, { required: true });
  assertString(cp.sourceAgent, `checkpoints[${index}].sourceAgent`, { required: true, maxLen: 120 });
  assertString(cp.summary, `checkpoints[${index}].summary`, { maxLen: 4000 });
  if (cp.parentCheckpointId !== null && cp.parentCheckpointId !== undefined) {
    assertString(cp.parentCheckpointId, `checkpoints[${index}].parentCheckpointId`, { maxLen: 64 });
  }
  if (!cp.integrity || typeof cp.integrity !== 'object' || Array.isArray(cp.integrity)) {
    throw new Error(`Checkpoint integrity metadata is missing at ${cp.checkpointId}.`);
  }
  if (cp.integrity.algorithm !== 'sha256-canonical-v1' || typeof cp.integrity.digest !== 'string') {
    throw new Error(`Invalid checkpoint integrity metadata at ${cp.checkpointId}.`);
  }
  const { integrity, protected: isProtected, label, kind, ...rest } = cp;
  // Note: in v0.2.0, integrity was computed over cpCore before label/protected/kind existed on v1.1;
  // support verifying either v1.1 core or v0.2.0 core shape accurately.
  const digestV11 = sha256Canonical({ ...rest, ...(label !== undefined ? { label } : {}), ...(kind !== undefined ? { kind } : {}), ...(isProtected !== undefined ? { protected: isProtected } : {}) });
  const digestV10 = sha256Canonical(rest);
  if (integrity.digest !== digestV11 && integrity.digest !== digestV10) {
    throw new Error(`Checkpoint integrity mismatch at ${cp.checkpointId}.`);
  }
  return cp;
}

export function validateProjectRecord(project) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) {
    throw new Error('Project record must be a JSON object.');
  }
  assertNoProhibitedKeys(project);
  for (const k of Object.keys(project)) {
    if (!ALLOWED_PROJECT_KEYS.has(k)) {
      throw new Error(`Unknown top-level field in project record: "${k}".`);
    }
  }
  if (!SUPPORTED_SCHEMA_VERSIONS.has(project.schemaVersion)) {
    throw new Error(`Unsupported schemaVersion: "${project.schemaVersion}".`);
  }
  validateProjectId(project.projectId);
  if (project.coreIntegrity !== undefined) {
    if (!project.coreIntegrity || typeof project.coreIntegrity !== 'object' || Array.isArray(project.coreIntegrity)) {
      throw new Error('Invalid project core integrity metadata.');
    }
    if (project.coreIntegrity.algorithm !== 'sha256-canonical-v1' || typeof project.coreIntegrity.digest !== 'string' || !/^[0-9a-f]{64}$/i.test(project.coreIntegrity.digest)) {
      throw new Error('Invalid project core integrity algorithm or digest format.');
    }
    const { integrity: _i, coreIntegrity, checkpoints: _c, ...coreBody } = project;
    const expectedCore = sha256Canonical(coreBody);
    if (coreIntegrity.digest.toLowerCase() !== expectedCore) {
      throw new Error(`Project integrity mismatch (core non-checkpoint fields; expected ${expectedCore.slice(0, 12)}..., got ${coreIntegrity.digest.slice(0, 12)}...). Non-checkpoint fields may be corrupted or modified.`);
    }
  }
  if (project.integrity !== undefined) {
    if (!project.integrity || typeof project.integrity !== 'object' || Array.isArray(project.integrity)) {
      throw new Error('Invalid project integrity metadata.');
    }
    if (project.integrity.algorithm !== 'sha256-canonical-v1' || typeof project.integrity.digest !== 'string' || !/^[0-9a-f]{64}$/i.test(project.integrity.digest)) {
      throw new Error('Invalid project integrity algorithm or digest format.');
    }
    const { integrity, ...withoutIntegrity } = project;
    const expected = sha256Canonical(withoutIntegrity);
    if (integrity.digest.toLowerCase() !== expected) {
      throw new Error(`Project integrity mismatch (expected ${expected.slice(0, 12)}..., got ${integrity.digest.slice(0, 12)}...). File may be accidentally corrupted or modified.`);
    }
  }
  assertString(project.name, 'name', { required: true, maxLen: 200 });
  assertIsoDate(project.createdAt, 'createdAt', { required: true });
  assertIsoDate(project.updatedAt, 'updatedAt', { required: true });

  if (project.projectContext?.repoPathApproval !== undefined && !APPROVAL_STATES.has(project.projectContext.repoPathApproval)) {
    throw new Error(`Invalid projectContext.repoPathApproval: "${project.projectContext.repoPathApproval}".`);
  }

  if (project.taskState) {
    if (!TASK_STATUSES.has(project.taskState.status || 'IN_PROGRESS')) {
      throw new Error(`Invalid taskState.status: "${project.taskState.status}".`);
    }
    assertString(project.taskState.objective, 'taskState.objective', { maxLen: 8000 });
    assertString(project.taskState.nextAction, 'taskState.nextAction', { maxLen: 4000 });
    assertStringArray(project.taskState.completedSteps, 'taskState.completedSteps');
    assertStringArray(project.taskState.pendingSteps, 'taskState.pendingSteps');
    assertStringArray(project.taskState.blockers, 'taskState.blockers');
    assertStringArray(project.taskState.acceptanceCriteria, 'taskState.acceptanceCriteria');
    assertStringArray(project.taskState.dependencies, 'taskState.dependencies');
    assertStringArray(project.taskState.relevantFiles, 'taskState.relevantFiles');
    assertStringArray(project.taskState.requiredApprovals, 'taskState.requiredApprovals');
    const itemIds = project.taskState.itemIds;
    if (itemIds !== undefined) {
      if (!Array.isArray(itemIds) || itemIds.length > 500) {
        throw new Error('taskState.itemIds must be an array of at most 500 items.');
      }
      itemIds.forEach((item, i) => {
        assertString(item?.id, `taskState.itemIds[${i}].id`, { required: true, maxLen: 64 });
        assertString(item.text, `taskState.itemIds[${i}].text`, { maxLen: 4000 });
      });
    }
    const questions = project.taskState.openQuestions;
    if (questions !== undefined) {
      if (!Array.isArray(questions) || questions.length > 500) {
        throw new Error('taskState.openQuestions must be an array of at most 500 items.');
      }
      questions.forEach((q, i) => {
        assertString(q?.id, `taskState.openQuestions[${i}].id`, { required: true, maxLen: 64 });
        assertString(q.text, `taskState.openQuestions[${i}].text`, { required: true, maxLen: 4000 });
        assertString(q.answer, `taskState.openQuestions[${i}].answer`, { maxLen: 4000 });
      });
    }
  }

  if (!Array.isArray(project.decisions)) {
    throw new Error('project.decisions must be an array.');
  }
  for (let i = 0; i < project.decisions.length; i++) {
    const d = project.decisions[i];
    if (!d || typeof d !== 'object') throw new Error(`Invalid decision at index ${i}.`);
    assertString(d.id, `decisions[${i}].id`, { required: true, maxLen: 64 });
    assertString(d.summary, `decisions[${i}].summary`, { required: true, maxLen: 2000 });
    assertString(d.selectedApproach, `decisions[${i}].selectedApproach`, { required: true, maxLen: 4000 });
    assertString(d.rationale, `decisions[${i}].rationale`, { required: true, maxLen: 8000 });
    if (d.validity && !DECISION_VALIDITIES.has(d.validity)) {
      throw new Error(`Invalid decision validity at ${d.id}: "${d.validity}".`);
    }
  }

  if (!Array.isArray(project.checkpoints)) {
    throw new Error('project.checkpoints must be an array.');
  }
  for (let i = 0; i < project.checkpoints.length; i++) {
    validateCheckpointEntry(project.checkpoints[i], i);
  }
  return project;
}

export function validateUniversalPackage(pkg, { allowLegacyUnsigned = false } = {}) {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw new Error('Import package must be a JSON object.');
  }
  assertNoProhibitedKeys(pkg);
  for (const k of Object.keys(pkg)) {
    if (!ALLOWED_PACKAGE_KEYS.has(k)) {
      throw new Error(`Unknown or prohibited field in package: "${k}".`);
    }
  }

  if (!SUPPORTED_SCHEMA_VERSIONS.has(pkg.schemaVersion)) {
    throw new Error(`Unsupported package schemaVersion: "${pkg.schemaVersion}".`);
  }

  // Distinguish raw project dump (legacy v0.2.0 or direct file) vs Universal Package
  const isUniversal = typeof pkg.packageId === 'string' && Array.isArray(pkg.scope);
  if (!isUniversal) {
    if (!allowLegacyUnsigned) {
      throw new Error('Package is missing required Universal Package metadata (packageId, scope, integrity).');
    }
    const migrated = migrateProjectRecord(pkg);
    assertNoSecrets(migrated, 'legacy-package-import');
    return { kind: 'legacy-unverified', verifiedIntegrity: false, package: migrated };
  }

  assertString(pkg.packageId, 'packageId', { required: true, maxLen: 128 });
  validateProjectId(pkg.projectId);
  assertString(pkg.sourceAgent, 'sourceAgent', { required: true, maxLen: 128 });
  assertIsoDate(pkg.createdAt, 'createdAt', { required: true });

  if (pkg.expiresAt !== null && pkg.expiresAt !== undefined) {
    assertIsoDate(pkg.expiresAt, 'expiresAt', { required: true });
    if (Date.parse(pkg.expiresAt) < Date.now()) {
      throw new Error(`Package expired at ${pkg.expiresAt}.`);
    }
  }

  if (!Array.isArray(pkg.scope) || pkg.scope.length === 0) {
    throw new Error('Package scope must be a non-empty array.');
  }
  for (const s of pkg.scope) {
    if (!ALLOWED_SCOPES.has(s)) {
      throw new Error(`Invalid scope declaration: "${s}".`);
    }
  }

  if (pkg.parentCheckpointId !== null && pkg.parentCheckpointId !== undefined) {
    assertString(pkg.parentCheckpointId, 'parentCheckpointId', { maxLen: 64 });
  }

  if (!pkg.integrity || typeof pkg.integrity !== 'object') {
    if (!allowLegacyUnsigned) {
      throw new Error('Package integrity envelope is missing.');
    }
  } else {
    if (pkg.integrity.algorithm !== 'sha256-canonical-v1') {
      throw new Error(`Unsupported integrity algorithm: "${pkg.integrity.algorithm}".`);
    }
    if (typeof pkg.integrity.digest !== 'string' || !/^[0-9a-f]{64}$/i.test(pkg.integrity.digest)) {
      throw new Error('Invalid SHA-256 integrity digest format.');
    }
    const withoutIntegrity = { ...pkg };
    delete withoutIntegrity.integrity;
    const expected = sha256Canonical(withoutIntegrity);
    if (pkg.integrity.digest.toLowerCase() !== expected) {
      throw new Error(
        `SHA-256 integrity verification failed (expected ${expected.slice(0, 12)}..., got ${pkg.integrity.digest.slice(0, 12)}...). Package may be corrupted or tampered.`
      );
    }
  }

  if (pkg.checkpoints !== undefined) {
    if (!Array.isArray(pkg.checkpoints)) throw new Error('Package checkpoints must be an array.');
    for (let i = 0; i < pkg.checkpoints.length; i++) {
      validateCheckpointEntry(pkg.checkpoints[i], i);
    }
    if (pkg.parentCheckpointId && pkg.checkpoints.length > 0) {
      const hasParent = pkg.checkpoints.some((c) => c.checkpointId === pkg.parentCheckpointId);
      if (!hasParent) {
        throw new Error(`Package parentCheckpointId "${pkg.parentCheckpointId}" not found in included checkpoints.`);
      }
    }
  }

  assertNoSecrets(pkg, 'package-import');

  return {
    kind: pkg.packageType || 'universal-package',
    verifiedIntegrity: Boolean(pkg.integrity?.digest),
    package: pkg
  };
}

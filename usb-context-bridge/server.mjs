#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { spawn } from 'node:child_process';
import * as core from './core.mjs';
import * as platforms from './lib/platforms.mjs';
import { readFileBounded, MAX_JSON_BYTES } from './lib/security.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

function parseServerArgs(argv) {
  const opts = {
    mcp: false,
    project: null,
    allowGlobal: false,
    readOnly: false,
    port: Number(process.env.USB_CONTEXT_PORT || process.env.CONTEXT_ANYTHING_PORT || 4747)
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mcp') opts.mcp = true;
    else if (a === '--read-only') opts.readOnly = true;
    else if (a === '--allow-global' || a === '--global') opts.allowGlobal = true;
    else if (a === '--project' && argv[i + 1]) {
      opts.project = core.validateProjectId(argv[++i]);
    } else if (a.startsWith('--project=')) {
      opts.project = core.validateProjectId(a.slice('--project='.length));
    } else if (a === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    }
  }
  return opts;
}

const OPTS = parseServerArgs(process.argv.slice(2));
const SUPPORTED_MCP_VERSIONS = ['2024-11-05', '2025-03-26'];
const MAX_MCP_LINE_BYTES = 2 * 1024 * 1024;

export const MCP_TOOLS = [
  {
    name: 'usb_context_status',
    description: 'List accessible projects or inspect summary status + live Git reconciliation for projectId.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { projectId: { type: 'string' } }
    }
  },
  {
    name: 'usb_context_get',
    description: 'Read the validated project, or one targeted record with recordId (DEC-*, cp-*, taskState.*, projectContext.*, taskHistory.N, ev-*).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        recordId: { type: 'string' }
      }
    }
  },
  {
    name: 'usb_context_checkpoint',
    description: 'Persist a SHA-256 verified checkpoint, bind live Git state, and run secret protection.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'sourceAgent'],
      properties: {
        projectId: { type: 'string' },
        sourceAgent: { type: 'string' },
        summary: { type: 'string' },
        completedStep: { type: 'string' },
        nextAction: { type: 'string' },
        testResult: { type: 'string' },
        label: { type: 'string' },
        protect: { type: 'boolean' },
        expectedRevision: { type: 'integer' }
      }
    }
  },
  {
    name: 'usb_context_record_decision',
    description: 'Record a technical decision, rejected alternatives, rationale, and optional critical/pinned flags.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'summary', 'selectedApproach', 'rationale'],
      properties: {
        projectId: { type: 'string' },
        summary: { type: 'string' },
        problem: { type: 'string' },
        selectedApproach: { type: 'string' },
        rejectedAlternatives: { type: 'string' },
        rationale: { type: 'string' },
        author: { type: 'string' },
        critical: { type: 'boolean' },
        pinned: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' } },
        supersedesId: { type: 'string' },
        expectedRevision: { type: 'integer' }
      }
    }
  },
  {
    name: 'usb_context_update_task',
    description: 'Partially update structured task fields with optimistic revision checks and auto-checkpoint.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        sourceAgent: { type: 'string' },
        expectedRevision: { type: 'integer' },
        newTask: { type: 'boolean' },
        objective: { type: 'string' },
        status: { type: 'string', enum: ['PENDING', 'IN_PROGRESS', 'BLOCKED', 'REVIEW', 'COMPLETED', 'CANCELLED'] },
        nextAction: { type: 'string' },
        addCompletedStep: { type: 'string' },
        completeStepId: { type: 'string', description: 'ID of a pending item (P-xxxxxxxx) to mark completed.' },
        addPendingStep: { type: 'string' },
        addQuestion: { type: 'string', description: 'Record an open question.' },
        closeQuestion: { type: 'string', description: 'ID of an open question (Q-xxxxxxxx) to close.' },
        answer: { type: 'string', description: 'Answer for the question being closed.' },
        addBlocker: { type: 'string' },
        resolveBlocker: { type: 'string' },
        acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        dependencies: { type: 'array', items: { type: 'string' } },
        relevantFiles: { type: 'array', items: { type: 'string' } },
        requiredApprovals: { type: 'array', items: { type: 'string' } },
        testResult: { type: 'string' }
      }
    }
  },
  {
    name: 'usb_context_update_project',
    description: 'Update project metadata (stack, architectureSummary, milestone, projectInstructions) with revision check.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        sourceAgent: { type: 'string' },
        expectedRevision: { type: 'integer' },
        name: { type: 'string' },
        stack: { type: 'string' },
        architectureSummary: { type: 'string' },
        milestone: { type: 'string' },
        projectInstructions: { type: 'string' },
        knownLimitations: { type: 'array', items: { type: 'string' } }
      }
    }
  },
  {
    name: 'usb_context_resume',
    description: 'Run Git preflight reconciliation and return a secret-scanned, untrusted-data-framed resume package.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        format: { type: 'string', enum: ['markdown', 'prompt', 'json'], default: 'markdown' },
        maxChars: { type: 'integer', minimum: 400, maximum: 200000 },
        strategy: { type: 'string', enum: ['auto', 'full', 'compact', 'retrieval', 'hybrid'], default: 'auto' },
        targetContextChars: { type: 'integer', minimum: 400, maximum: 100000000 },
        taskType: { type: 'string' }
      }
    }
  },
  {
    name: 'usb_context_reconcile',
    description: 'Compare last checkpoint against live local Git branch, commit, and same-commit working tree.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: { projectId: { type: 'string' } }
    }
  },
  {
    name: 'usb_context_history',
    description: 'List checkpoint history for a project (secret-scanned).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: { projectId: { type: 'string' } }
    }
  },
  {
    name: 'usb_context_search',
    description: 'Search across task steps, blockers, architecture, decisions, and checkpoints.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'query'],
      properties: {
        projectId: { type: 'string' },
        query: { type: 'string' }
      }
    }
  },
  {
    name: 'usb_context_validate',
    description: 'Validate stored project schema, checkpoint integrity chain, and secret cleanliness.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: { projectId: { type: 'string' } }
    }
  },
  {
    name: 'usb_context_export',
    description: 'Produce a fail-closed, secret-scanned Universal Context Package.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        format: { type: 'string', enum: ['json', 'markdown', 'prompt'], default: 'json' },
        includeCheckpoints: { type: 'boolean', default: false },
        maxChars: { type: 'integer', minimum: 400, maximum: 200000 },
        strategy: { type: 'string', enum: ['auto', 'full', 'compact', 'retrieval', 'hybrid'], default: 'auto' },
        targetContextChars: { type: 'integer', minimum: 400, maximum: 100000000 },
        taskType: { type: 'string' }
      }
    }
  },
  {
    name: 'usb_context_list_archives',
    description: 'List sealed, hash-verified recovery archives in the local backups directory, optionally filtered by project.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { projectId: { type: 'string' } }
    }
  },
  {
    name: 'usb_context_restore_archive',
    description: 'Verify an archive hash and restore its records into the project. The archive must live inside the data backups directory; a pre-restore backup is created first.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'archiveFile'],
      properties: {
        projectId: { type: 'string' },
        archiveFile: { type: 'string' },
        expectedRevision: { type: 'integer', minimum: 1 }
      }
    }
  }
];

function elapsedMsServer(startedAt) {
  return Math.max(0, Math.round((performance.now() - startedAt) * 100) / 100);
}

function withStrategyMetricsServer(metrics, strategy) {
  return {
    ...metrics,
    strategyRequested: strategy.requested,
    strategySelected: strategy.selected,
    strategyReasonCode: strategy.reasonCode,
    strategyReason: strategy.reason
  };
}

function adaptiveArgs(args, defaultFormat) {
  return {
    format: args.format || defaultFormat,
    strategy: args.strategy || 'auto',
    targetContextChars: args.targetContextChars ?? null,
    taskType: args.taskType || 'unknown',
    maxChars: args.maxChars
  };
}

const WRITE_TOOLS = new Set([
  'usb_context_checkpoint',
  'usb_context_record_decision',
  'usb_context_update_task',
  'usb_context_update_project',
  'usb_context_restore_archive'
]);

function validateToolArgs(toolDef, args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    const err = new Error('Tool arguments must be an object.');
    err.rpcCode = -32602;
    throw err;
  }
  const schema = toolDef.inputSchema;
  for (const reqKey of schema.required || []) {
    if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === '') {
      const err = new Error(`Invalid params: missing required argument "${reqKey}".`);
      err.rpcCode = -32602;
      throw err;
    }
  }
  if (schema.additionalProperties === false) {
    const allowed = new Set(Object.keys(schema.properties || {}));
    for (const k of Object.keys(args)) {
      if (!allowed.has(k)) {
        const err = new Error(`Invalid params: unknown argument "${k}".`);
        err.rpcCode = -32602;
        throw err;
      }
    }
  }
  for (const [k, prop] of Object.entries(schema.properties || {})) {
    const val = args[k];
    if (val === undefined) continue;
    if (prop.type === 'string' && typeof val !== 'string') {
      const err = new Error(`Invalid params: "${k}" must be a string.`);
      err.rpcCode = -32602;
      throw err;
    }
    if (prop.type === 'boolean' && typeof val !== 'boolean') {
      const err = new Error(`Invalid params: "${k}" must be a boolean.`);
      err.rpcCode = -32602;
      throw err;
    }
    if (prop.type === 'integer' && (!Number.isInteger(val) || (prop.minimum !== undefined && val < prop.minimum) || (prop.maximum !== undefined && val > prop.maximum))) {
      const err = new Error(`Invalid params: "${k}" must be an integer within bounds.`);
      err.rpcCode = -32602;
      throw err;
    }
    if (prop.type === 'array' && (!Array.isArray(val) || val.some((x) => typeof x !== 'string'))) {
      const err = new Error(`Invalid params: "${k}" must be an array of strings.`);
      err.rpcCode = -32602;
      throw err;
    }
    if (prop.enum && !prop.enum.includes(val)) {
      const err = new Error(`Invalid params: "${k}" must be one of ${prop.enum.join(', ')}.`);
      err.rpcCode = -32602;
      throw err;
    }
  }
}

export function createMcpExecutor({ scopedProjectId = null, readOnly = false } = {}) {
  let dirtyDuringSession = false;

  function assertProjectAccess(requestedId) {
    const safeId = core.validateProjectId(requestedId);
    if (scopedProjectId && safeId !== scopedProjectId) {
      throw new Error(`Access denied: this MCP session is scoped strictly to project "${scopedProjectId}".`);
    }
    return safeId;
  }

  function executeMcpTool(name, rawArgs = {}) {
    const toolDef = MCP_TOOLS.find((t) => t.name === name);
    if (!toolDef) {
      const err = new Error(`Unknown tool: ${name}`);
      err.rpcCode = -32602;
      throw err;
    }
    const args = core.safeJsonParse(JSON.stringify(rawArgs || {}));
    validateToolArgs(toolDef, args);

    if (readOnly && WRITE_TOOLS.has(name)) {
      throw new Error(`Permission denied: MCP server is running in --read-only mode.`);
    }

    switch (name) {
      case 'usb_context_status': {
        if (args.projectId) {
          const id = assertProjectAccess(args.projectId);
          const project = core.loadProject(id);
          const res = {
            project: {
              projectId: project.projectId,
              name: project.name,
              revision: project.revision,
              taskState: project.taskState
            },
            reconciliation: core.reconcileProject(id)
          };
          core.assertNoSecrets(res, 'mcp-status');
          return res;
        }
        let projects = core.listProjects();
        if (scopedProjectId) {
          projects = projects.filter((p) => p.projectId === scopedProjectId);
        }
        core.assertNoSecrets(projects, 'mcp-status-list');
        return { scopedProjectId: scopedProjectId || null, readOnly, projects };
      }

      case 'usb_context_get': {
        const id = assertProjectAccess(args.projectId);
        if (args.recordId) {
          return core.getProjectRecord(id, args.recordId);
        }
        const project = core.loadProject(id);
        core.assertNoSecrets(project, 'mcp-get');
        return project;
      }

      case 'usb_context_checkpoint': {
        const id = assertProjectAccess(args.projectId);
        dirtyDuringSession = true;
        const before = core.loadProject(id);
        const startedAt = performance.now();
        const cp = core.createCheckpoint(id, {
          sourceAgent: args.sourceAgent,
          summary: args.summary || '',
          completedStep: args.completedStep || '',
          nextAction: args.nextAction || '',
          testResult: args.testResult || '',
          label: args.label || '',
          isProtected: Boolean(args.protect),
          expectedRevision: args.expectedRevision ?? null
        });
        const metrics = core.measureProjectTransfer({
          project: before,
          optimizedText: JSON.stringify(cp, null, 2),
          label: 'checkpoint',
          processingTimeMs: elapsedMsServer(startedAt)
        });
        return core.withContextMetrics(cp, metrics);
      }

      case 'usb_context_record_decision': {
        const id = assertProjectAccess(args.projectId);
        dirtyDuringSession = true;
        return core.recordDecision(id, {
          summary: args.summary,
          problem: args.problem || '',
          selectedApproach: args.selectedApproach,
          rejectedAlternatives: args.rejectedAlternatives || '',
          rationale: args.rationale,
          author: args.author || 'mcp-agent',
          critical: Boolean(args.critical),
          pinned: Boolean(args.pinned),
          tags: args.tags || [],
          supersedesId: args.supersedesId || null,
          expectedRevision: args.expectedRevision ?? null
        });
      }

      case 'usb_context_update_task': {
        const id = assertProjectAccess(args.projectId);
        dirtyDuringSession = true;
        const { projectId, sourceAgent, expectedRevision, newTask, ...patch } = args;
        return core.updateTaskState(id, patch, {
          expectedRevision: expectedRevision ?? null,
          sourceAgent: sourceAgent || 'mcp-agent',
          newTask: Boolean(newTask),
          autoCheckpoint: true
        });
      }

      case 'usb_context_update_project': {
        const id = assertProjectAccess(args.projectId);
        dirtyDuringSession = true;
        const { projectId, sourceAgent, expectedRevision, name: projName, ...ctxFields } = args;
        return core.updateProjectFields(
          id,
          {
            ...(projName ? { name: projName } : {}),
            ...(Object.keys(ctxFields).length ? { projectContext: ctxFields } : {})
          },
          { expectedRevision: expectedRevision ?? null, sourceAgent: sourceAgent || 'mcp-agent' }
        );
      }

      case 'usb_context_resume': {
        const id = assertProjectAccess(args.projectId);
        const project = core.loadProject(id);
        const rec = core.reconcileProject(id);
        const startedAt = performance.now();
        const adaptive = core.formatAdaptiveResume(project, rec, adaptiveArgs(args, 'markdown'));
        const strategy = adaptive.strategy;
        if (adaptive.format === 'json') {
          const includeCheckpoints = Boolean(args.includeCheckpoints) || strategy.selected === 'full';
          const outObj = {
            reconciliation: rec,
            package: core.buildUniversalPackage(project, {
              includeCheckpoints,
              packageType: includeCheckpoints ? 'full-backup' : 'handoff'
            }),
            manifest: adaptive.manifest,
            strategy
          };
          const text = JSON.stringify(outObj, null, 2);
          const metrics = withStrategyMetricsServer(core.measureProjectTransfer({
            project,
            optimizedText: text,
            label: 'json',
            processingTimeMs: elapsedMsServer(startedAt)
          }), strategy);
          const withMetrics = core.withContextMetrics(outObj, metrics);
          core.assertNoSecrets(withMetrics, 'mcp-resume-json');
          return withMetrics;
        }
        const label = adaptive.format === 'prompt' ? 'compact' : 'handoff';
        const metrics = withStrategyMetricsServer(core.measureProjectTransfer({
          project,
          optimizedText: adaptive.text,
          label,
          processingTimeMs: elapsedMsServer(startedAt)
        }), strategy);
        return core.withContextMetrics({ format: adaptive.format, content: adaptive.text, manifest: adaptive.manifest, strategy }, metrics);
      }

      case 'usb_context_reconcile': {
        const id = assertProjectAccess(args.projectId);
        const rec = core.reconcileProject(id);
        core.assertNoSecrets(rec, 'mcp-reconcile');
        return rec;
      }

      case 'usb_context_history': {
        const id = assertProjectAccess(args.projectId);
        const cps = core.loadProject(id).checkpoints || [];
        core.assertNoSecrets(cps, 'mcp-history');
        return cps;
      }

      case 'usb_context_search': {
        const id = assertProjectAccess(args.projectId);
        const project = core.loadProject(id);
        return core.searchProjectContext(project, args.query);
      }

      case 'usb_context_validate': {
        const id = assertProjectAccess(args.projectId);
        return core.verifyProject(id);
      }

      case 'usb_context_list_archives': {
        const effectiveId = args.projectId ? assertProjectAccess(args.projectId) : (scopedProjectId || null);
        const list = core.listArchives(effectiveId);
        core.assertNoSecrets(list, 'mcp-list-archives');
        return list;
      }

      case 'usb_context_restore_archive': {
        const id = assertProjectAccess(args.projectId);
        dirtyDuringSession = true;
        const res = core.restoreArchive(args.archiveFile, {
          projectId: id,
          expectedRevision: args.expectedRevision ?? null
        });
        core.assertNoSecrets(res, 'mcp-restore-archive');
        return res;
      }

      case 'usb_context_export': {
        const id = assertProjectAccess(args.projectId);
        const project = core.loadProject(id);
        const rec = core.reconcileProject(id);
        const startedAt = performance.now();
        const adaptive = core.formatAdaptiveResume(project, rec, adaptiveArgs(args, 'json'));
        const strategy = adaptive.strategy;
        if (adaptive.format === 'markdown' || adaptive.format === 'prompt') {
          const label = adaptive.format === 'prompt' ? 'compact' : 'handoff';
          const metrics = withStrategyMetricsServer(core.measureProjectTransfer({
            project,
            optimizedText: adaptive.text,
            label,
            processingTimeMs: elapsedMsServer(startedAt)
          }), strategy);
          return core.withContextMetrics({ format: adaptive.format, content: adaptive.text, manifest: adaptive.manifest, strategy }, metrics);
        }
        const includeCheckpoints = Boolean(args.includeCheckpoints) || strategy.selected === 'full';
        const pkg = core.buildUniversalPackage(project, {
          includeCheckpoints,
          packageType: includeCheckpoints ? 'full-backup' : 'handoff'
        });
        core.assertNoSecrets(pkg, 'mcp-export-json');
        const text = JSON.stringify(pkg, null, 2);
        const metrics = withStrategyMetricsServer(core.measureProjectTransfer({
          project,
          optimizedText: text,
          label: 'json',
          processingTimeMs: elapsedMsServer(startedAt)
        }), strategy);
        return core.withContextMetrics({ format: 'json', package: pkg, manifest: adaptive.manifest, strategy }, metrics);
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  return {
    executeMcpTool,
    hasDirtySession: () => dirtyDuringSession
  };
}

export function createJsonRpcHandler(executor) {
  let initialized = false;
  let clientInitializedNotification = false;

  return function handleJsonRpcRequest(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    }

    const isNotification = msg.id === undefined || msg.id === null;
    if (isNotification) {
      if (msg.method === 'notifications/initialized') {
        clientInitializedNotification = true;
      }
      return null;
    }

    try {
      if (msg.method === 'initialize') {
        initialized = true;
        const reqVer = msg.params?.protocolVersion;
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: SUPPORTED_MCP_VERSIONS.includes(reqVer) ? reqVer : '2025-03-26',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'context-anything', version: PKG.version }
          }
        };
      }

      if (msg.method === 'ping') {
        return { jsonrpc: '2.0', id: msg.id, result: {} };
      }

      if (msg.method === 'tools/list') {
        return { jsonrpc: '2.0', id: msg.id, result: { tools: MCP_TOOLS, initialized, clientInitializedNotification } };
      }

      if (msg.method === 'tools/call') {
        const toolName = msg.params?.name;
        if (typeof toolName !== 'string' || !toolName) {
          return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params: tool name is required.' } };
        }
        const toolExists = MCP_TOOLS.some((t) => t.name === toolName);
        if (!toolExists) {
          return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Unknown tool: ${toolName}` } };
        }
        try {
          const result = executor.executeMcpTool(toolName, msg.params?.arguments || {});
          const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text }], isError: false }
          };
        } catch (toolErr) {
          if (toolErr.rpcCode === -32602) {
            return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: core.redactTextSecrets(toolErr.message) } };
          }
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: `Error: ${core.redactTextSecrets(toolErr.message)}` }], isError: true }
          };
        }
      }

      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    } catch (err) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: core.redactTextSecrets(err.message) } };
    }
  };
}

function startMcpStdio() {
  if (!OPTS.project && !OPTS.allowGlobal) {
    process.stderr.write(
      '[context-anything] Refusing implicit global MCP access. Pass --project <projectId> (recommended) or explicitly pass --allow-global.\n'
    );
    process.exit(1);
  }
  core.ensureDirs();
  const executor = createMcpExecutor({ scopedProjectId: OPTS.project, readOnly: OPTS.readOnly });
  const handleRpc = createJsonRpcHandler(executor);

  process.stderr.write(
    `[context-anything] MCP stdio v${PKG.version} ready. Scope=${OPTS.project || 'GLOBAL_EXPLICIT'} ReadOnly=${OPTS.readOnly}\n`
  );

  const onShutdown = (reason) => {
    if (OPTS.project && !OPTS.readOnly && executor.hasDirtySession()) {
      try {
        core.createCheckpoint(OPTS.project, {
          sourceAgent: 'mcp-shutdown',
          kind: 'auto-shutdown',
          summary: `Graceful MCP stdio shutdown (${reason})`
        });
      } catch {
        // Best-effort
      }
    }
  };

  process.on('SIGINT', () => { onShutdown('SIGINT'); process.exit(0); });
  process.on('SIGTERM', () => { onShutdown('SIGTERM'); process.exit(0); });

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (Buffer.byteLength(trimmed, 'utf8') > MAX_MCP_LINE_BYTES) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message exceeds 2MB size limit' } })}\n`);
      return;
    }
    try {
      const parsed = core.safeJsonParse(trimmed, { maxBytes: MAX_MCP_LINE_BYTES });
      const res = handleRpc(parsed);
      if (res) process.stdout.write(`${JSON.stringify(res)}\n`);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
    }
  });
  rl.on('close', () => {
    onShutdown('stdin-close');
  });
}

// ---------- Hardened Local HTTP Server ----------

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function isAllowedHost(hostHeader, boundPort) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const normalized = hostHeader.trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${boundPort}` ||
    normalized === `localhost:${boundPort}` ||
    normalized === `[::1]:${boundPort}`
  );
}

function isAllowedOrigin(originHeader, boundPort) {
  if (!originHeader) return true; // Non-browser clients (curl/CLI) omit Origin
  try {
    const u = new URL(originHeader);
    return (
      u.protocol === 'http:' &&
      (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1' || u.hostname === '[::1]') &&
      Number(u.port || 80) === boundPort
    );
  } catch {
    return false;
  }
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (req.method !== 'GET' && req.method !== 'DELETE' && ct && ct !== 'application/json') {
      const err = new Error('Content-Type must be application/json.');
      err.statusCode = 415;
      return reject(err);
    }
    let total = 0;
    const chunks = [];
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        const err = new Error('Request exceeds 2MB size limit.');
        err.statusCode = 413;
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw.trim()) return resolve({});
        resolve(core.safeJsonParse(raw, { maxBytes }));
      } catch (e) {
        const err = new Error(`Malformed or unsafe JSON body: ${e.message}`);
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function baseSecurityHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
    ...extra
  };
}

function sendJson(res, status, data, extraHeaders = {}) {
  const text = JSON.stringify(data, null, 2);
  res.writeHead(status, baseSecurityHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }));
  res.end(text);
}

export function createHttpServer({ port = OPTS.port, scopedProjectId = OPTS.project, readOnly = OPTS.readOnly } = {}) {
  const paths = core.ensureDirs();
  const serverScript = path.join(__dirname, 'server.mjs');
  const cliScript = path.join(__dirname, 'cli.mjs');

  const apiToken = crypto.randomBytes(32).toString('hex');
  const pairingCode = crypto.randomBytes(6).toString('hex'); // 12-char pairing code
  const sessionSecret = crypto.randomBytes(32);
  let launchTicket = null; // { code, expiresAt }: single-use, short-lived auto-pairing for "dashboard"
  const sessions = new Map(); // sid -> { csrfToken, expiresAt }
  const rateBuckets = new Map(); // key -> { count, resetAt }

  const executor = createMcpExecutor({ scopedProjectId, readOnly });
  const handleRpc = createJsonRpcHandler(executor);

  function checkRateLimit(key, maxRequests = 120, windowMs = 60_000) {
    const now = Date.now();
    let b = rateBuckets.get(key);
    if (!b || now > b.resetAt) {
      b = { count: 0, resetAt: now + windowMs };
      rateBuckets.set(key, b);
    }
    b.count++;
    return b.count <= maxRequests;
  }

  function signSid(sid) {
    const sig = crypto.createHmac('sha256', sessionSecret).update(sid).digest('hex');
    return `${sid}.${sig}`;
  }

  function verifySidCookie(cookieVal) {
    if (!cookieVal || typeof cookieVal !== 'string') return null;
    const dot = cookieVal.indexOf('.');
    if (dot === -1) return null;
    const sid = cookieVal.slice(0, dot);
    const sig = cookieVal.slice(dot + 1);
    const expected = crypto.createHmac('sha256', sessionSecret).update(sid).digest('hex');
    if (!constantTimeEqual(sig, expected)) return null;
    const sess = sessions.get(sid);
    if (!sess || sess.expiresAt < Date.now()) {
      sessions.delete(sid);
      return null;
    }
    return { sid, ...sess };
  }

  function authenticateRequest(req) {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      const token = auth.slice(7).trim();
      if (constantTimeEqual(token, apiToken)) {
        return { authenticated: true, mode: 'bearer' };
      }
      return { authenticated: false };
    }
    const cookies = parseCookies(req.headers.cookie);
    const sess = verifySidCookie(cookies.usb_ctx_sid);
    if (!sess) return { authenticated: false };
    const csrf = req.headers['x-csrf-token'];
    if (typeof csrf !== 'string' || !constantTimeEqual(csrf, sess.csrfToken)) {
      return { authenticated: false, reason: 'CSRF token invalid or missing' };
    }
    return { authenticated: true, mode: 'session', sid: sess.sid };
  }

  function createLaunchUrl(listeningPort) {
    launchTicket = { code: crypto.randomBytes(24).toString('hex'), expiresAt: Date.now() + 60_000 };
    // The ticket travels in the URL fragment, which browsers never send to a server or a Referer header.
    return `http://127.0.0.1:${listeningPort}/#launch=${launchTicket.code}`;
  }

  function consumeLaunchTicket(code) {
    if (!launchTicket || launchTicket.expiresAt < Date.now() || !constantTimeEqual(code, launchTicket.code)) return false;
    launchTicket = null;
    return true;
  }

  let actualPort = port;
  let runtimeFile = null;

  const server = http.createServer(async (req, res) => {
    const boundPort = server.address()?.port || actualPort;
    if (!isAllowedHost(req.headers.host, boundPort)) {
      return sendJson(res, 403, { error: 'Forbidden: invalid Host header.' });
    }
    if (!isAllowedOrigin(req.headers.origin, boundPort)) {
      return sendJson(res, 403, { error: 'Forbidden: cross-origin request rejected.' });
    }
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      return sendJson(res, 403, { error: 'Forbidden: cross-site fetch rejected.' });
    }

    try {
      let url;
      try {
        url = new URL(req.url, `http://127.0.0.1:${boundPort}`);
      } catch {
        return sendJson(res, 400, { error: 'Bad Request: invalid URL.' });
      }
      const p = url.pathname;
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        const htmlPath = path.join(__dirname, 'index.html');
        if (!fs.existsSync(htmlPath)) {
          res.writeHead(404, baseSecurityHeaders());
          return res.end('index.html not found.');
        }
        const nonce = crypto.randomBytes(16).toString('base64');
        const html = fs.readFileSync(htmlPath, 'utf8')
          .replace(/<style>/, `<style nonce="${nonce}">`)
          .replace(/<script>/, `<script nonce="${nonce}">`);
        const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`;
        res.writeHead(200, baseSecurityHeaders({
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': csp
        }));
        return res.end(html);
      }

      if (p === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          version: PKG.version,
          requiresAuth: true,
          mcpHttpStatus: 'LIMITED_AUTHENTICATED_JSONRPC_BRIDGE (use stdio --mcp for primary MCP transport)'
        });
      }

      if (p === '/api/auth/pair' && req.method === 'POST') {
        if (!checkRateLimit('pair', 15, 60_000)) {
          return sendJson(res, 429, { error: 'Too many pairing attempts. Wait 60 seconds.' });
        }
        const body = await readJsonBody(req, 8 * 1024);
        const code = String(body.code || '').trim();
        if (!constantTimeEqual(code, pairingCode) && !constantTimeEqual(code, apiToken) && !consumeLaunchTicket(code)) {
          return sendJson(res, 401, { error: 'Invalid pairing code.' });
        }
        const sid = crypto.randomBytes(24).toString('hex');
        const csrfToken = crypto.randomBytes(24).toString('hex');
        const expiresAt = Date.now() + 12 * 3600_000;
        sessions.set(sid, { csrfToken, expiresAt });
        const cookie = `usb_ctx_sid=${signSid(sid)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`;
        return sendJson(res, 200, { authenticated: true, csrfToken, expiresAt: new Date(expiresAt).toISOString() }, { 'Set-Cookie': cookie });
      }

      if (p === '/api/auth/logout' && req.method === 'POST') {
        const authRes = authenticateRequest(req);
        if (authRes.sid) sessions.delete(authRes.sid);
        return sendJson(res, 200, { authenticated: false }, {
          'Set-Cookie': 'usb_ctx_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
        });
      }

      // All endpoints below require authentication
      const auth = authenticateRequest(req);
      if (!auth.authenticated) {
        return sendJson(res, 401, { error: auth.reason || 'Authentication required.' });
      }

      if (!checkRateLimit(`api:${req.socket.remoteAddress || 'local'}`, 300, 60_000)) {
        return sendJson(res, 429, { error: 'Rate limit exceeded.' });
      }

      if (p === '/api/info' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          version: PKG.version,
          dataDir: paths.dataDir,
          serverScript,
          cliScript,
          scopedProjectId: scopedProjectId || null,
          readOnly,
          platforms: platforms.getPlatformDefinitions(serverScript, boundPort, {
            projectId: scopedProjectId,
            allowGlobal: !scopedProjectId,
            readOnly
          }),
          agentInstructions: platforms.AGENT_INSTRUCTION_CONTENT
        });
      }

      if (p === '/mcp' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const rpcRes = handleRpc(body);
        if (!rpcRes) {
          res.writeHead(202, baseSecurityHeaders());
          return res.end();
        }
        return sendJson(res, 200, rpcRes);
      }

      if (p === '/api/platforms/detect' && req.method === 'GET') {
        return sendJson(res, 200, { platforms: platforms.detectPlatforms(serverScript, boundPort) });
      }

      if (p === '/api/projects' && req.method === 'GET') {
        let projects = core.listProjects({ includeCorrupted: true });
        if (scopedProjectId) projects = projects.filter((x) => x.projectId === scopedProjectId);
        core.assertNoSecrets(projects, 'http-project-list');
        return sendJson(res, 200, { projects });
      }

      if (p === '/api/projects' && req.method === 'POST') {
        if (readOnly || scopedProjectId) {
          return sendJson(res, 403, { error: 'Creating projects is disabled in scoped/read-only mode.' });
        }
        const body = await readJsonBody(req);
        const projectId = body.projectId ? core.validateProjectId(body.projectId) : core.slugifyId(body.name);
        const project = core.createProject({
          projectId,
          name: body.name || projectId,
          repoPath: body.repoPath || '',
          stack: body.stack || '',
          language: body.language || 'en',
          userDeclared: Boolean(body.language)
        });
        return sendJson(res, 201, { project });
      }

      const m = p.match(/^\/api\/projects\/([a-zA-Z0-9_-]{1,64})(?:\/([a-z-]+))?$/);
      if (m) {
        const projectId = core.validateProjectId(m[1]);
        if (scopedProjectId && projectId !== scopedProjectId) {
          return sendJson(res, 403, { error: 'Forbidden: project outside server scope.' });
        }
        const action = m[2];
        const isMutation = req.method !== 'GET';
        if (readOnly && isMutation) {
          return sendJson(res, 403, { error: 'Forbidden: server is in read-only mode.' });
        }

        if (!action && req.method === 'GET') {
          const project = core.loadProject(projectId);
          core.assertNoSecrets(project, 'http-project-get');
          const rec = core.reconcileProject(projectId);
          const startedAt = performance.now();
          const preview = core.formatMarkdownResume(project, rec);
          const metrics = core.measureProjectTransfer({
            project,
            optimizedText: preview,
            label: 'handoff',
            processingTimeMs: elapsedMsServer(startedAt)
          });
          return sendJson(res, 200, core.withContextMetrics({ project, reconciliation: rec }, metrics));
        }
        if (!action && req.method === 'PUT') {
          const body = await readJsonBody(req);
          const updated = core.updateProjectFields(projectId, body, {
            expectedRevision: body.expectedRevision ?? null,
            sourceAgent: 'dashboard'
          });
          return sendJson(res, 200, { project: updated, reconciliation: core.reconcileProject(projectId) });
        }
        if (!action && req.method === 'DELETE') {
          return sendJson(res, 200, core.deleteProject(projectId));
        }
        if (action === 'checkpoint' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const before = core.loadProject(projectId);
          const startedAt = performance.now();
          const cp = core.createCheckpoint(projectId, body);
          const metrics = core.measureProjectTransfer({
            project: before,
            optimizedText: JSON.stringify(cp, null, 2),
            label: 'checkpoint',
            processingTimeMs: elapsedMsServer(startedAt)
          });
          return sendJson(res, 201, core.withContextMetrics({
            checkpoint: cp,
            project: core.loadProject(projectId),
            reconciliation: core.reconcileProject(projectId)
          }, metrics));
        }
        if (action === 'decision' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const dec = core.recordDecision(projectId, body);
          return sendJson(res, 201, { decision: dec, project: core.loadProject(projectId) });
        }
        if (action === 'task' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const resTask = core.updateTaskState(projectId, body, {
            expectedRevision: body.expectedRevision ?? null,
            sourceAgent: body.sourceAgent || 'dashboard',
            newTask: Boolean(body.newTask)
          });
          return sendJson(res, 200, { ...resTask, project: core.loadProject(projectId) });
        }
        if (action === 'export' && req.method === 'GET') {
          const format = url.searchParams.get('format') || 'json';
          const includeCheckpoints = url.searchParams.get('full') === 'true';
          const maxChars = url.searchParams.get('maxChars') ? Number(url.searchParams.get('maxChars')) : undefined;
          if (!['json', 'markdown', 'prompt'].includes(format)) {
            return sendJson(res, 400, { error: 'Invalid export format.' });
          }
          const project = core.loadProject(projectId);
          const rec = core.reconcileProject(projectId);
          const startedAt = performance.now();
          let output;
          let metrics;
          if (format === 'json') {
            output = core.buildUniversalPackage(project, {
              includeCheckpoints,
              packageType: includeCheckpoints ? 'full-backup' : 'handoff'
            });
            core.assertNoSecrets(output, 'http-export-json');
            metrics = core.measureProjectTransfer({
              project,
              optimizedText: JSON.stringify(output, null, 2),
              label: 'json',
              processingTimeMs: elapsedMsServer(startedAt)
            });
          } else {
            output = format === 'prompt'
              ? core.formatCompactPrompt(project, rec, { maxChars })
              : core.formatMarkdownResume(project, rec, { maxChars });
            metrics = core.measureProjectTransfer({
              project,
              optimizedText: output,
              label: format === 'prompt' ? 'compact' : 'handoff',
              processingTimeMs: elapsedMsServer(startedAt)
            });
          }
          const manifest = core.buildContextManifest(project, rec, {
            maxChars: Number.isFinite(maxChars) ? maxChars : 12000
          });
          return sendJson(res, 200, core.withContextMetrics({ format, includeCheckpoints, output, manifest }, metrics));
        }
        if (action === 'backups' && req.method === 'GET') {
          const list = core.listArchives(projectId);
          core.assertNoSecrets(list, 'http-project-backups');
          return sendJson(res, 200, { backups: list, archives: list });
        }
        if (action === 'restore-archive' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const restored = core.restoreArchive(body.archiveFile, {
            projectId,
            expectedRevision: body.expectedRevision ?? null
          });
          core.assertNoSecrets(restored, 'http-restore-archive');
          return sendJson(res, 200, restored);
        }
        if (action === 'recover' && req.method === 'GET') {
          const cpId = url.searchParams.get('checkpointId') || null;
          const rec = core.recoverProject(projectId, { checkpointId: cpId });
          core.assertNoSecrets(rec, 'http-recover');
          return sendJson(res, 200, rec);
        }
        if (action === 'verify' && req.method === 'GET') {
          return sendJson(res, 200, core.verifyProject(projectId));
        }
        if (action === 'approve-repo' && req.method === 'POST') {
          const updated = core.approveProjectWorkspace(projectId);
          return sendJson(res, 200, {
            project: updated,
            reconciliation: core.reconcileProject(projectId)
          });
        }
        if (action === 'git' && req.method === 'POST') {
          const proj = core.loadProject(projectId);
          const git = core.inspectGitRepo(proj.projectContext?.repoPath, {
            relevantFiles: proj.taskState?.relevantFiles || [],
            approvedWorkspaces: proj.projectContext?.approvedWorkspaces || [],
            repoPathApproval: proj.projectContext?.repoPathApproval || null
          });
          if (git.available) {
            core.updateProjectFields(projectId, { workingState: git }, { sourceAgent: 'git-refresh' });
          }
          return sendJson(res, 200, {
            git,
            project: core.loadProject(projectId),
            reconciliation: core.reconcileProject(projectId)
          });
        }
      }

      if (p === '/api/backups' && req.method === 'GET') {
        let effective = url.searchParams.get('projectId') || null;
        if (scopedProjectId) {
          if (effective && effective !== scopedProjectId) {
            return sendJson(res, 403, { error: 'Forbidden: project outside server scope.' });
          }
          effective = scopedProjectId;
        }
        const list = core.listArchives(effective);
        core.assertNoSecrets(list, 'http-backups');
        return sendJson(res, 200, { backups: list, archives: list });
      }

      if (p === '/api/backups/restore' && req.method === 'POST') {
        if (readOnly) {
          return sendJson(res, 403, { error: 'Forbidden: server is in read-only mode.' });
        }
        const body = await readJsonBody(req);
        const rawFile = String(body.archiveFile || '').trim();
        if (!rawFile || rawFile !== path.basename(rawFile)) {
          return sendJson(res, 400, { error: 'archiveFile must be a basename inside the data backups directory.' });
        }
        if (scopedProjectId && body.projectId && body.projectId !== scopedProjectId) {
          return sendJson(res, 403, { error: 'Forbidden: project outside server scope.' });
        }
        const full = core.safePathWithin(core.getPaths().backupsDir, rawFile);
        if (!fs.existsSync(full)) {
          return sendJson(res, 404, { error: `Backup not found: ${rawFile}` });
        }
        const allowUnsigned = Boolean(body.allowUnsigned || body.allowLegacyUnsigned);
        let result;
        try {
          const restored = core.restoreArchive(full, { projectId: body.projectId || null });
          result = { project: restored.project, strategy: 'archive-restore', archiveRestore: restored };
        } catch (restoreErr) {
          if (!body.password && !allowUnsigned) throw restoreErr;
          result = core.restoreBackup(full, {
            strategy: body.strategy || 'merge',
            confirm: Boolean(body.confirm),
            newProjectId: body.projectId || null,
            password: body.password || null,
            allowUnsigned
          });
        }
        if (result.unsignedAccepted || result.project?.migrationMeta?.unsignedRecovery) {
          process.stderr.write(`[http-warning] ${result.warning || 'Unsigned legacy backup accepted; provenance is UNVERIFIED.'}\n`);
        }
        return sendJson(res, 200, result);
      }

      if (p === '/api/import' && req.method === 'POST') {
        if (readOnly || scopedProjectId) {
          return sendJson(res, 403, { error: 'Import is disabled in scoped/read-only mode.' });
        }
        if (!checkRateLimit('import', 30, 60_000)) {
          return sendJson(res, 429, { error: 'Too many import requests.' });
        }
        const body = await readJsonBody(req, MAX_JSON_BYTES);
        const pkg = body.package ? body.package : body;
        const strategy = body.strategy || 'reject';
        const confirm = Boolean(body.confirm);
        const dryRun = Boolean(body.dryRun);
        const newProjectId = body.newProjectId || null;
        const allowUnsigned = Boolean(body.allowUnsigned || body.allowLegacyUnsigned);
        const isRawProject = pkg && typeof pkg === 'object' && !Array.isArray(pkg) &&
          typeof pkg.packageId !== 'string' && typeof pkg.projectId === 'string' &&
          pkg.schemaVersion !== undefined && pkg.taskState && Array.isArray(pkg.checkpoints);
        if (isRawProject) {
          const result = core.restoreRawProjectObject(pkg, {
            strategy,
            confirm,
            newProjectId,
            allowUnsigned,
            sourceLabel: body.sourceLabel || 'http-import.json'
          });
          if (result.unsignedAccepted) {
            process.stderr.write(`[http-warning] ${result.warning}\n`);
          }
          return sendJson(res, 201, result);
        }
        const isUnsigned = !pkg || typeof pkg !== 'object' || Array.isArray(pkg) || !pkg.integrity;
        if (isUnsigned) {
          if (!allowUnsigned) {
            const err = new Error('Refusing unsigned/integrity-less backup by default. Use allowUnsigned=true for explicit legacy recovery; provenance will be UNVERIFIED.');
            err.code = 'UNSIGNED_PACKAGE_REFUSED';
            throw err;
          }
          const result = core.importUnsignedPackageObject(pkg, {
            strategy, confirm, dryRun, newProjectId, sourceLabel: body.sourceLabel || 'http-import.json'
          });
          if (result.unsignedAccepted) {
            process.stderr.write(`[http-warning] ${result.warning}\n`);
          }
          return sendJson(res, result.dryRun ? 200 : 201, result);
        }
        const result = core.importPackage(pkg, {
          strategy,
          confirm,
          dryRun,
          newProjectId,
          allowLegacyUnsigned: false
        });
        return sendJson(res, result.dryRun ? 200 : 201, result);
      }

      return sendJson(res, 404, { error: 'Endpoint not found.' });
    } catch (err) {
      const status =
        err.statusCode ||
        (err.code === 'PROJECT_NOT_FOUND' ? 404 :
         err.code === 'PROJECT_EXISTS' || err.code === 'IMPORT_CONFLICT' || err.code === 'REVISION_CONFLICT' || err.code === 'MERGE_CONFLICT' ? 409 :
         400);
      const safeMessage = core.redactTextSecrets(err.message || 'Bad Request');
      if (status >= 500) {
        process.stderr.write(`[http-error] ${safeMessage}\n`);
        return sendJson(res, 500, { error: 'Internal server error.' });
      }
      return sendJson(res, status, {
        error: safeMessage,
        ...(err.code ? { code: err.code } : {}),
        ...(err.findings ? { findings: err.findings } : {})
      });
    }
  });

  server.maxConnections = 64;
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;

  function writeRuntimeAuthFile(listeningPort) {
    actualPort = listeningPort;
    runtimeFile = core.safePathWithin(paths.runtimeDir, `server-${listeningPort}.json`);
    core.atomicWriteJson(runtimeFile, {
      pid: process.pid,
      port: listeningPort,
      apiToken,
      pairingCode,
      startedAt: new Date().toISOString()
    });
  }

  function cleanupRuntimeAuthFile() {
    if (runtimeFile && fs.existsSync(runtimeFile)) {
      try { fs.unlinkSync(runtimeFile); } catch {}
    }
  }

  server.on('close', cleanupRuntimeAuthFile);

  return { server, apiToken, pairingCode, createLaunchUrl, writeRuntimeAuthFile, cleanupRuntimeAuthFile };
}

function openInBrowser(url) {
  const [cmd, args] = process.platform === 'win32'
    ? ['cmd.exe', ['/d', '/c', 'start', '', url]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true });
  child.on('error', () => {}); // No browser available: the printed address and token command still work.
  child.unref();
}

export function startHttpServer({ port = OPTS.port, scopedProjectId = OPTS.project, readOnly = OPTS.readOnly, tokenCommand = null, openBrowser = false } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Invalid port. Use a number between 0 and 65535.');
  }
  const { server, createLaunchUrl, writeRuntimeAuthFile, cleanupRuntimeAuthFile } = createHttpServer({ port, scopedProjectId, readOnly });
  const cliScript = path.join(__dirname, 'cli.mjs');
  const serverScript = path.join(__dirname, 'server.mjs');

  const shutdown = () => {
    cleanupRuntimeAuthFile();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.on('error', (err) => {
    const reason = err.code === 'EADDRINUSE'
      ? `Port ${port} is already in use. Close the other dashboard or pass --port <number>.`
      : err.message;
    process.stderr.write(`[context-anything] ${reason}\n`);
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    const addr = server.address();
    writeRuntimeAuthFile(addr.port);
    console.log(`Context Anything v${PKG.version}: http://127.0.0.1:${addr.port}`);
    console.log(`Authentication enabled. Run "${tokenCommand ? tokenCommand(addr.port) : `node ${cliScript} token`}" to get your browser pairing code.`);
    if (openBrowser) {
      console.log('Opening the dashboard in your browser. Keep this window open; press Ctrl+C to stop.');
      openInBrowser(createLaunchUrl(addr.port));
    }
    console.log(`CLI: node ${cliScript} help`);
    console.log(`MCP stdio (project-scoped): node ${serverScript} --mcp --project <projectId> (or pass --allow-global)`);
  });
}

// Compare real paths: argv[1] keeps symlinks (e.g. /tmp on macOS) while import.meta.url resolves them.
function realPathOrSelf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}
const isDirectRun = process.argv[1] && realPathOrSelf(process.argv[1]) === realPathOrSelf(fileURLToPath(import.meta.url));
if (isDirectRun) {
  if (OPTS.mcp) startMcpStdio();
  else startHttpServer();
}

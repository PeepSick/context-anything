#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import * as core from './core.mjs';
import * as platforms from './lib/platforms.mjs';
import { pendingItems, openQuestions } from './lib/items.mjs';
import { readFileBounded, MAX_JSON_BYTES, writeGuardedOutput } from './lib/security.mjs';
import { cleanupAbandonedTempFiles, acquireNamedLock, releaseNamedLock, readLockOwner } from './lib/lock.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'server.mjs');
const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

const BOOLEAN_FLAGS = new Set(['json', 'version', 'help', 'overwrite', 'new-task', 'protect', 'no-retrieval', 'force', 'full', 'critical', 'pin', 'allow-legacy', 'confirm', 'dry-run', 'allow-unsigned', 'detect', 'global', 'allow-global', 'read-only', 'apply', 'verify', 'rollback', 'remove', 'once', 'no-open', 'purge-data']);
const REPEATABLE_FLAGS = new Set(['done', 'done-id', 'pending', 'blocker', 'resolve-blocker', 'file', 'criteria', 'dep', 'approval', 'question', 'close-question']);
const NUMBER_FLAGS = new Set(['revision', 'max-chars', 'target-context-chars', 'interval', 'port', 'max-keep']);
const GLOBAL_FLAGS = ['json', 'version', 'help'];
const STRATEGY_FLAGS = 'strategy max-chars target-context-chars task-type no-retrieval out force';
const COMMAND_FLAGS = {
  doctor: '',
  init: 'id name repo stack lang overwrite',
  status: 'record',
  task: 'objective status next agent done done-id pending blocker resolve-blocker file criteria dep approval test revision new-task question close-question answer',
  checkpoint: 'agent kind label protect summary done next test revision',
  resume: `format full ${STRATEGY_FLAGS}`,
  export: `format full ${STRATEGY_FLAGS}`,
  compact: STRATEGY_FLAGS,
  decision: 'summary problem selected rejected rationale author critical pin tags supersedes revision',
  reconcile: '',
  history: '',
  search: '',
  validate: 'allow-legacy',
  verify: '',
  import: 'strategy confirm dry-run id allow-legacy password',
  handoff: `to ${STRATEGY_FLAGS}`,
  recover: 'checkpoint',
  relocate: 'repo',
  'approve-repo': '',
  watch: 'interval once',
  backup: 'out password force',
  restore: 'strategy confirm id password allow-unsigned',
  archives: '',
  'restore-archive': 'project id',
  platforms: 'detect',
  setup: 'detect id global allow-global read-only dry-run apply verify rollback remove',
  gc: 'dry-run apply max-keep',
  dashboard: 'port project read-only no-open',
  token: 'port',
  revoke: 'confirm',
  uninstall: 'confirm purge-data'
};

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  const errors = [];
  const set = (key, value) => {
    if (REPEATABLE_FLAGS.has(key)) {
      (flags[key] ||= []).push(value);
    } else if (Object.hasOwn(flags, key)) {
      errors.push(`--${key} was given more than once.`);
    } else {
      flags[key] = value;
    }
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eqIdx = a.indexOf('=');
      const key = eqIdx === -1 ? a.slice(2) : a.slice(2, eqIdx);
      let value = eqIdx === -1 ? undefined : a.slice(eqIdx + 1);
      const next = argv[i + 1];
      if (BOOLEAN_FLAGS.has(key)) {
        if (value === undefined && (next === 'true' || next === 'false')) {
          value = next;
          i++;
        }
        if (value !== undefined && value !== 'true' && value !== 'false') errors.push(`--${key} takes no value (or true/false).`);
        set(key, value !== 'false');
        continue;
      }
      if (value === undefined && next !== undefined && !next.startsWith('--')) {
        value = next;
        i++;
      }
      if (value === undefined) errors.push(`--${key} requires a value.`);
      else set(key, value);
    } else if (a === '-v') {
      flags.version = true;
    } else if (a === '-h') {
      flags.help = true;
    } else if (a.startsWith('-') && a.length > 1) {
      errors.push(`Unknown option "${a}".`);
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags, errors };
}

function validateArgs(cmd, flags, errors) {
  const known = Object.hasOwn(COMMAND_FLAGS, cmd);
  const allowed = new Set([...GLOBAL_FLAGS, ...(known ? COMMAND_FLAGS[cmd].split(' ') : [])]);
  const unknown = known ? Object.keys(flags).filter((k) => !allowed.has(k)) : [];
  const problems = [
    ...unknown.map((k) => `Unknown option "--${k}" for "${cmd}".`),
    ...errors.filter((e) => !unknown.some((k) => e.startsWith(`--${k} `))),
    ...Object.keys(flags).filter((k) => NUMBER_FLAGS.has(k) && !Number.isFinite(Number(flags[k]))).map((k) => `--${k} must be a number.`)
  ];
  if (problems.length) {
    throw new Error(`${problems.join(' ')} Run "context-anything --help" for usage.`);
  }
}

function out(data, asJson) {
  if (asJson) {
    const text = JSON.stringify(data, null, 2);
    core.assertNoSecrets(text, 'cli-json-output');
    console.log(text);
  } else if (typeof data === 'string') {
    core.assertNoSecrets(data, 'cli-text-output');
    console.log(data);
  } else {
    const text = JSON.stringify(data, null, 2);
    core.assertNoSecrets(text, 'cli-json-output');
    console.log(text);
  }
}

function elapsedMs(startedAt) {
  return Math.max(0, Math.round((performance.now() - startedAt) * 100) / 100);
}

function writeUserOutput(outArg, content, force = false) {
  return writeGuardedOutput(outArg, content, { force, mode: 0o600 });
}

function printOpenItems(taskState) {
  const lines = [
    ...pendingItems(taskState).map((p) => `  pending  ${p.id}  ${p.text}`),
    ...openQuestions(taskState).map((q) => `  question ${q.id}  ${q.text}`)
  ];
  if (lines.length) out(lines.join('\n'), false);
}

function printMetrics(metrics, label) {
  const line = core.formatContextMetricsLine(metrics, label);
  core.assertNoSecrets(line, 'cli-context-metrics');
  console.log(line);
}

function adaptiveOptions(flags, defaultStrategy = 'auto') {
  return {
    strategy: flags.strategy || defaultStrategy,
    targetContextChars: flags['target-context-chars'] !== undefined ? Number(flags['target-context-chars']) : null,
    taskType: flags['task-type'] || 'unknown',
    retrievalAvailable: flags['no-retrieval'] ? false : true,
    maxChars: flags['max-chars'] !== undefined ? Number(flags['max-chars']) : undefined
  };
}

function withStrategyMetrics(metrics, strategy) {
  return {
    ...metrics,
    strategyRequested: strategy.requested,
    strategySelected: strategy.selected,
    strategyReasonCode: strategy.reasonCode,
    strategyReason: strategy.reason
  };
}

function printStrategy(strategy) {
  console.log(`Strategy: ${strategy.selected.toUpperCase()} (${strategy.reasonCode}; requested=${strategy.requested}) — ${strategy.reason}`);
}

function printHelp() {
  console.log(`Context Anything CLI v${PKG.version}

Usage:
  context-anything <command> [args] [flags]
  ctxa <command> [args] [flags]            Short alias
  usb-ctx <command> [args] [flags]         Backward-compatible alias

Commands:
  doctor                                 Check installation health, Node LTS, Git, data dir, and schemas
  init       [--id id] [--name name] [--repo .] [--stack "..."] [--lang en|tr] [--overwrite]
  status     [projectId] [--record recordId] [--json]
                                         List projects, inspect status, or fetch one targeted record
  task       <projectId> [flags]         Update structured task fields:
                                         --objective --status --next --agent --test --new-task
                                         Repeatable: --done --done-id --pending --blocker --resolve-blocker
                                         --file --criteria --dep --approval --question --close-question
                                         Close a question with its answer: --close-question <id> --answer "..."
  checkpoint <projectId> --agent <name>  Create a SHA-256 verified checkpoint (--label, --protect)
  decision   <projectId> --summary ... --selected ... --rationale ...
                                         Record a technical decision (--rejected, --critical, --pin)
  resume     <projectId> [--format markdown|prompt|json] [--strategy auto|full|compact|retrieval|hybrid]
             [--target-context-chars N] [--task-type type] [--max-chars N] [--out file] [--force]
  compact    <projectId> [--strategy auto|full|compact|retrieval|hybrid] [--max-chars N] [--out file] [--json] [--force]
  reconcile  <projectId> [--json]        Run accurate Git preflight (branch, commit, same-commit worktree)
  history    <projectId> [--json]        Show checkpoint history
  search     <projectId> <query>         Search objectives, steps, decisions, and checkpoints
  validate   <file.json> [--allow-legacy] Verify schema, SHA-256 integrity, expiration, and secrets
  verify     <projectId> [--json]        Verify stored project schema, checkpoint chain, and secrets
  export     <projectId> [--format json|markdown|prompt] [--full] [--strategy ...] [--target-context-chars N] [--max-chars N] [--out file] [--force]
  import     <file.json> [--dry-run] [--strategy reject|new-project|merge|replace] [--confirm]
  handoff    <projectId> --to <platform> [--out file] [--json] [--force] [--strategy ...]
  recover    <projectId> [--checkpoint id] Inspect latest valid checkpoint without resetting Git
  relocate   <projectId> --repo <path>   Relocate project repository path across computers
  approve-repo <projectId>               Approve an imported local repoPath for automatic Git inspection
  watch      <projectId> [--interval 60] Optional lightweight watcher for Git/task changes
  backup     <projectId> [--out file] [--password pass] [--force]
  restore    <backupFile> [--strategy ...] [--confirm] [--password pass] [--allow-unsigned]
                                         Restore archive/backup; unsigned legacy requires --allow-unsigned (UNVERIFIED + audit)
  archives   [projectId] [--json]        List sealed recovery archives and hash verification status
  restore-archive <archiveFile> [--project id] [--json]
                                         Verify archive hash and restore records (pre-restore backup first)
  platforms  [--detect] [--json]         List platforms and evidence-backed support status
  setup      [platform|rules] [--detect] [--id proj] [--global] [--allow-global] [--read-only] [--dry-run] [--apply] [--verify] [--rollback] [--remove]
  gc         <projectId> [--dry-run|--apply] [--max-keep N]
  dashboard  [--port N] [--project id] [--read-only] [--no-open]
                                         Start the local web dashboard and open it, already paired
  token                                  Show current local HTTP pairing code (from 0600 runtime file)
  revoke     <projectId> --confirm       Delete local project (creates pre-revoke backup first)
  uninstall  [--confirm] [--purge-data]  Remove platform configs safely (preserves context data by default)

Global Flags:
  --json     Machine-readable JSON output
  --version  Print version

Budget note: --max-chars is a character limit enforced on output. approxTokens is a rough display estimate only and never guarantees a model's real context-window limit; you are responsible for the target model's limit.`);
}

function exitCodeForError(err) {
  if (!err) return 1;
  if (err.code === 'BUDGET_INSUFFICIENT') return 5;
  if (err.code === 'PROJECT_EXISTS' || err.code === 'IMPORT_CONFLICT' || err.code === 'REVISION_CONFLICT' || err.code === 'MERGE_CONFLICT' || err.code === 'CONFIRMATION_REQUIRED' || err.code === 'OUTPUT_EXISTS') {
    return 3;
  }
  if (err.code === 'SECRET_DETECTED' || err.code === 'OUTPUT_PATH_FORBIDDEN' || err.code === 'PAYLOAD_TOO_LARGE' || err.code === 'ARCHIVE_PATH_FORBIDDEN' || err.code === 'ARCHIVE_INTEGRITY_MISSING' || err.code === 'ARCHIVE_INTEGRITY_INVALID' || err.code === 'ARCHIVE_INTEGRITY_MISMATCH' || err.code === 'ARCHIVE_TYPE_INVALID' || err.code === 'ARCHIVE_PROJECT_MISMATCH' || err.code === 'UNSIGNED_PACKAGE_REFUSED' || /integrity|schema|invalid|expired|prohibited|traversal|symlink|size limit/i.test(err.message || '')) {
    return 2;
  }
  return 1;
}

function runDoctor(asJson) {
  const paths = core.ensureDirs();
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeSupported = nodeMajor >= 18;
  const nodeLtsRecommended = nodeMajor >= 20;
  const gitCheck = core.inspectGitRepo(process.cwd());
  const cleanedTemps = cleanupAbandonedTempFiles();
  const projects = core.listProjects({ includeCorrupted: true });
  const corrupted = projects.filter((p) => p.corrupted);
  const detectedPlatforms = platforms.detectPlatforms(SERVER_SCRIPT);

  const report = {
    ok: nodeSupported && corrupted.length === 0,
    version: PKG.version,
    nodeVersion: process.version,
    nodeCompatibility: nodeSupported ? (nodeLtsRecommended ? 'LTS_RECOMMENDED' : 'COMPATIBLE_UPGRADE_TO_LTS_20_PLUS') : 'UNSUPPORTED',
    platform: process.platform,
    dataDir: paths.dataDir,
    abandonedTempFilesCleaned: cleanedTemps,
    projectCount: projects.length,
    corruptedProjects: corrupted,
    cwdGitStatus: gitCheck.available ? 'GIT_REPO' : gitCheck.code || 'NOT_GIT',
    platforms: detectedPlatforms
  };

  if (asJson) return out(report, true);

  console.log(`Context Anything Doctor v${PKG.version}`);
  console.log(`Node.js: ${process.version} (${report.nodeCompatibility})`);
  console.log(`OS: ${process.platform} (${process.arch})`);
  console.log(`Data directory: ${paths.dataDir}`);
  console.log(`Projects: ${projects.length} total, ${corrupted.length} corrupted`);
  if (corrupted.length) {
    for (const c of corrupted) console.log(`  [CORRUPTED] ${c.projectId}: ${c.error}`);
  }
  console.log(`Cleaned abandoned temp files: ${cleanedTemps}`);
  console.log(`Detected local agent CLIs: ${detectedPlatforms.filter((p) => p.binaryInstalled).map((p) => p.id).join(', ') || 'none'}`);
}

async function promptInteractiveSetup() {
  const defs = platforms.getPlatformDefinitions(SERVER_SCRIPT);
  const keys = Object.keys(defs);
  console.log('Select a platform to inspect or configure (project-scoped MCP preferred):');
  keys.forEach((k, idx) => console.log(`  ${idx + 1}. ${k.padEnd(13)} - ${defs[k].name} [${defs[k].supportLevel}]`));
  console.log(`  ${keys.length + 1}. rules         - Manage AGENTS.md / CLAUDE.md / GEMINI.md`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => rl.question(q, resolve));
  try {
    const choiceRaw = (await ask('Enter number or platform id: ')).trim();
    let target = choiceRaw;
    const num = Number(choiceRaw);
    if (Number.isInteger(num) && num >= 1 && num <= keys.length) target = keys[num - 1];
    else if (num === keys.length + 1) target = 'rules';
    const projIdInput = (await ask('Project ID to scope MCP server (leave empty only if opting into --allow-global): ')).trim();
    let allowGlobal = false;
    if (!projIdInput) {
      const globalConfirm = (await ask('Allow multi-project global MCP access? (y/N): ')).trim().toLowerCase();
      allowGlobal = globalConfirm === 'y' || globalConfirm === 'yes';
      if (!allowGlobal) {
        console.log('Cancelled (specify a Project ID or explicitly accept global access).');
        return;
      }
    }
    const preview = platforms.applyPlatformSetup(target, SERVER_SCRIPT, {
      projectScope: true,
      projectId: projIdInput || null,
      allowGlobal,
      dryRun: true
    });
    console.log('\nDry-run preview:\n', JSON.stringify(preview, null, 2));
    const confirm = (await ask('Apply changes? (y/N): ')).trim().toLowerCase();
    if (confirm === 'y' || confirm === 'yes') {
      const res = platforms.applyPlatformSetup(target, SERVER_SCRIPT, {
        projectScope: true,
        projectId: projIdInput || null,
        allowGlobal,
        dryRun: false
      });
      console.log('Result:', JSON.stringify(res, null, 2));
    } else {
      console.log('Cancelled (no files modified).');
    }
  } finally {
    rl.close();
  }
}

function computeWatchStateDigest(taskState, workingOrGit) {
  return core.sha256Canonical({
    taskRev: taskState?.revision || 1,
    branch: workingOrGit?.branch || '',
    commitSha: workingOrGit?.commitSha || '',
    fp: workingOrGit?.worktreeFingerprint || ''
  });
}

function runWatch(projectId, intervalSec = 60, once = false, asJson = false) {
  const safeId = core.validateProjectId(projectId);
  core.ensureDirs();
  // Verify project exists before acquiring watcher singleton lock
  core.loadProject(safeId);

  let watchLock;
  try {
    watchLock = acquireNamedLock(`watch-${safeId}`, { timeoutMs: 250, operation: 'watch' });
  } catch (err) {
    if (err.code === 'LOCK_TIMEOUT') {
      const lockFile = core.safePathWithin(core.getPaths().locksDir, `watch-${safeId}.lock`);
      const owner = readLockOwner(lockFile);
      throw new Error(
        `A watcher is already running for "${safeId}"` +
        (owner?.pid ? ` (PID ${owner.pid}).` : '.')
      );
    }
    throw err;
  }

  const intervalMs = Math.max(5, Number(intervalSec) || 60) * 1000;
  let lastDigest = '';
  let timer = null;
  let cleanedUp = false;

  const releaseWatcherLock = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    releaseNamedLock(watchLock);
  };

  const cleanup = (signal) => {
    if (timer) clearInterval(timer);
    try {
      const proj = core.loadProject(safeId);
      if (proj.projectContext?.repoPath) {
        core.createCheckpoint(safeId, {
          sourceAgent: 'watcher-shutdown',
          kind: 'auto-shutdown',
          summary: `Graceful watcher shutdown (${signal})`
        });
      }
    } catch {
      // Best-effort final checkpoint
    }
    releaseWatcherLock();
    process.exit(0);
  };

  const tick = () => {
    const proj = core.loadProject(safeId);
    const repoApproved = proj.projectContext?.repoPath && proj.projectContext?.repoPathApproval !== 'UNAPPROVED';
    const git = repoApproved ? core.inspectGitRepo(proj.projectContext.repoPath) : null;
    const digest = computeWatchStateDigest(proj.taskState, git?.available ? git : proj.workingState);
    const cps = proj.checkpoints || [];
    const latestCp = cps[cps.length - 1] || null;
    const latestCpDigest = latestCp
      ? computeWatchStateDigest(latestCp.taskState, latestCp.workingState)
      : null;

    let created = null;
    if (lastDigest === '') {
      // Initial observation: persist a checkpoint if none exist yet OR live state already diverged from latest checkpoint
      if (!latestCp || digest !== latestCpDigest) {
        const kind = !latestCp ? 'auto-init' : 'auto-git';
        created = core.createCheckpoint(safeId, {
          sourceAgent: 'watcher',
          kind,
          summary: !latestCp
            ? 'Initial watcher checkpoint'
            : (git?.available
                ? `Auto-watch initial delta (${git.branch} @ ${git.commitSha.slice(0, 8)}, ${git.dirtyCount} dirty)`
                : 'Auto-watch task change')
        });
        if (!asJson) {
          console.log(`[${new Date().toISOString()}] Auto-checkpoint (${kind}): ${created.checkpointId}`);
        }
      }
      lastDigest = digest;
    } else if (digest !== lastDigest) {
      created = core.createCheckpoint(safeId, {
        sourceAgent: 'watcher',
        kind: 'auto-git',
        summary: git?.available
          ? `Auto-watch change (${git.branch} @ ${git.commitSha.slice(0, 8)}, ${git.dirtyCount} dirty)`
          : 'Auto-watch task change'
      });
      if (!asJson) {
        console.log(`[${new Date().toISOString()}] Auto-checkpoint: ${created.checkpointId}`);
      }
      lastDigest = digest;
    }
    return { projectId: safeId, once, checkpointCreated: Boolean(created), checkpoint: created, digest };
  };

  if (once) {
    try {
      const res = tick();
      if (asJson) out(res, true);
      return res;
    } finally {
      releaseWatcherLock();
    }
  }

  process.on('SIGINT', () => cleanup('SIGINT'));
  process.on('SIGTERM', () => cleanup('SIGTERM'));
  process.on('exit', releaseWatcherLock);

  tick();
  console.log(`Watching project "${safeId}" every ${intervalMs / 1000}s (PID ${process.pid}). Press Ctrl+C to stop.`);
  timer = setInterval(() => {
    try {
      tick();
    } catch (err) {
      console.error(`[watch error] ${err.message}`);
    }
  }, intervalMs);
}

async function main() {
  const { positionals, flags, errors } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];
  validateArgs(cmd, flags, errors);
  const asJson = Boolean(flags.json);

  if (flags.version || cmd === 'version' || cmd === '--version') {
    out(asJson ? { name: PKG.name, version: PKG.version } : `${PKG.name} v${PKG.version}`, asJson);
    return;
  }

  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  switch (cmd) {
    case 'doctor': {
      runDoctor(asJson);
      break;
    }

    case 'init': {
      const name = flags.name || positionals[1] || path.basename(process.cwd());
      const projectId = flags.id ? core.validateProjectId(flags.id) : core.slugifyId(name);
      const repoPath = flags.repo ? path.resolve(String(flags.repo)) : process.cwd();
      const project = core.createProject({
        projectId,
        name,
        repoPath,
        stack: flags.stack || '',
        language: flags.lang || 'en',
        userDeclared: Boolean(flags.lang),
        overwrite: Boolean(flags.overwrite)
      });
      out(
        asJson ? project : `Project initialized: ${project.name} (${project.projectId})\nRepo: ${repoPath}`,
        asJson
      );
      break;
    }

    case 'status': {
      const id = positionals[1];
      if (id) {
        if (flags.record) {
          const found = core.getProjectRecord(id, String(flags.record));
          if (asJson) return out(found, true);
          console.log(JSON.stringify(found.record));
          return;
        }
        const project = core.loadProject(id);
        core.assertNoSecrets(project, 'cli-status');
        const rec = core.reconcileProject(id);
        if (asJson) return out({ project, reconciliation: rec }, true);
        console.log(`Project: ${project.name} (${project.projectId}) | Revision: ${project.revision}`);
        console.log(`Preflight: ${rec.status}${rec.notes.length ? ' — ' + rec.notes.join('; ') : ''}`);
        console.log(`Objective: ${project.taskState.objective || '-'}`);
        console.log(`Next Action: ${project.taskState.nextAction || '-'}`);
        printOpenItems(project.taskState);
        console.log(
          `Git: ${rec.liveGit.available ? `${rec.liveGit.branch} @ ${rec.liveGit.commitSha.slice(0, 8)} (${rec.liveGit.dirtyCount} dirty, fp=${rec.liveGit.worktreeFingerprint.slice(0, 10)})` : rec.liveGit.reason}`
        );
      } else {
        const projects = core.listProjects({ includeCorrupted: true });
        core.assertNoSecrets(projects, 'cli-status-list');
        if (asJson) return out({ projects }, true);
        if (!projects.length) return console.log('No projects found. Run "context-anything init" to create one.');
        for (const p of projects) {
          if (p.corrupted) {
            console.log(`- [CORRUPTED] ${p.projectId}: ${p.error}`);
          } else {
            console.log(`- ${p.projectId} (${p.name}) | rev ${p.revision} | ${p.checkpointCount} cp | agent: ${p.sourceAgent}`);
          }
        }
      }
      break;
    }

    case 'task': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const patch = {};
      if (flags.objective !== undefined) patch.objective = String(flags.objective);
      if (flags.status !== undefined) patch.status = String(flags.status);
      if (flags.next !== undefined) patch.nextAction = String(flags.next);
      if (flags.agent !== undefined) patch.assignedAgent = String(flags.agent);
      if (flags.done !== undefined) patch.addCompletedStep = flags.done;
      if (flags['done-id'] !== undefined) patch.completeStepId = flags['done-id'];
      if (flags.pending !== undefined) patch.addPendingStep = flags.pending;
      if (flags.blocker !== undefined) patch.addBlocker = flags.blocker;
      if (flags['resolve-blocker'] !== undefined) patch.resolveBlocker = flags['resolve-blocker'];
      if (flags.question !== undefined) patch.addQuestion = flags.question;
      if (flags['close-question'] !== undefined) patch.closeQuestion = flags['close-question'];
      if (flags.answer !== undefined) patch.answer = String(flags.answer);
      const appended = { file: 'relevantFiles', criteria: 'acceptanceCriteria', dep: 'dependencies', approval: 'requiredApprovals' };
      for (const [flag, field] of Object.entries(appended)) {
        if (flags[flag] !== undefined) {
          const cur = core.loadProject(id);
          patch[field] = [...new Set([...(cur.taskState[field] || []), ...flags[flag]])];
        }
      }
      if (flags.test !== undefined) patch.testResult = String(flags.test);
      if (!Object.keys(patch).length && !flags['new-task']) {
        throw new Error('Nothing to update. Pass at least one task option, e.g. --done, --pending or --next.');
      }

      const unmatched = flags.done
        ? flags.done.filter((step) => !(core.loadProject(id).taskState.pendingSteps || []).includes(step))
        : [];
      const hadPending = flags.done ? core.loadProject(id).taskState.pendingSteps?.length > 0 : false;
      const res = core.updateTaskState(id, patch, {
        expectedRevision: flags.revision !== undefined ? Number(flags.revision) : null,
        sourceAgent: flags.agent || 'cli',
        newTask: Boolean(flags['new-task'])
      });
      if (hadPending && unmatched.length) {
        console.error(`Note: ${unmatched.length} --done value(s) matched no pending item and were added as completed. To close a pending item use --done-id <id>.`);
      }
      if (asJson) return out(res, true);
      out(`Task updated (rev ${res.revision}): ${res.taskState.status} | next: ${res.taskState.nextAction || '-'}`, false);
      printOpenItems(res.taskState);
      break;
    }

    case 'checkpoint': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const before = core.loadProject(id);
      const startedAt = performance.now();
      const cp = core.createCheckpoint(id, {
        sourceAgent: flags.agent || 'cli',
        kind: flags.kind || 'manual',
        label: flags.label || '',
        isProtected: Boolean(flags.protect),
        summary: flags.summary || '',
        completedStep: flags.done || [],
        nextAction: flags.next || '',
        testResult: flags.test || '',
        expectedRevision: flags.revision !== undefined ? Number(flags.revision) : null
      });
      const metrics = core.measureProjectTransfer({
        project: before,
        optimizedText: JSON.stringify(cp, null, 2),
        label: 'checkpoint',
        processingTimeMs: elapsedMs(startedAt)
      });
      if (asJson) {
        out(core.withContextMetrics(cp, metrics), true);
      } else {
        out(`Checkpoint saved: ${cp.checkpointId} (${cp.integrity.digest.slice(0, 12)})`, false);
        printMetrics(metrics, 'checkpoint');
      }
      break;
    }

    case 'compact': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const opts = adaptiveOptions(flags, 'compact');
      const project = core.loadProject(id);
      const rec = core.reconcileProject(id);
      const startedAt = performance.now();
      const adaptive = core.formatAdaptiveResume(project, rec, { format: 'prompt', ...opts });
      const text = adaptive.text;
      const metrics = withStrategyMetrics(core.measureProjectTransfer({
        project,
        optimizedText: text,
        label: 'compact',
        processingTimeMs: elapsedMs(startedAt)
      }), adaptive.strategy);
      if (flags.out) {
        writeUserOutput(String(flags.out), text + '\n', Boolean(flags.force));
        if (asJson) out(core.withContextMetrics({ outFile: String(flags.out), preflight: rec.status, strategy: adaptive.strategy }, metrics), true);
        else {
          console.log(`Compacted context written: ${flags.out} [Preflight: ${rec.status}]`);
          printMetrics(metrics, 'compact');
          printStrategy(adaptive.strategy);
        }
      } else if (asJson) {
        out(core.withContextMetrics({ content: text, preflight: rec.status, strategy: adaptive.strategy }, metrics), true);
      } else {
        console.log(text);
        printMetrics(metrics, 'compact');
        printStrategy(adaptive.strategy);
      }
      break;
    }

    case 'decision': {
      const id = positionals[1];
      if (!id || !flags.summary || !flags.selected || !flags.rationale) {
        throw new Error('Usage: decision <projectId> --summary "..." --selected "..." --rationale "..." [--rejected "..."]');
      }
      const tags = flags.tags ? String(flags.tags).split(',').map((s) => s.trim()).filter(Boolean) : [];
      const dec = core.recordDecision(id, {
        summary: flags.summary,
        problem: flags.problem || '',
        selectedApproach: flags.selected,
        rejectedAlternatives: flags.rejected || '',
        rationale: flags.rationale,
        author: flags.author || 'cli',
        critical: Boolean(flags.critical),
        pinned: Boolean(flags.pin),
        tags,
        supersedesId: flags.supersedes || null,
        expectedRevision: flags.revision !== undefined ? Number(flags.revision) : null
      });
      out(asJson ? dec : `Decision recorded: [${dec.id}] ${dec.summary}`, asJson);
      break;
    }

    case 'reconcile': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const rec = core.reconcileProject(id);
      core.assertNoSecrets(rec, 'cli-reconcile');
      out(rec, asJson);
      break;
    }

    case 'history': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const project = core.loadProject(id);
      const cps = project.checkpoints || [];
      core.assertNoSecrets(cps, 'cli-history');
      if (asJson) return out(cps, true);
      if (!cps.length) return console.log('No checkpoints recorded.');
      for (const c of cps) {
        const flagsStr = [c.kind || 'manual', c.protected ? 'PROTECTED' : '', c.label || ''].filter(Boolean).join(', ');
        console.log(`${c.createdAt} | ${c.checkpointId} | ${c.sourceAgent} | [${flagsStr}] | ${c.summary}`);
      }
      break;
    }

    case 'search': {
      const id = positionals[1];
      const query = positionals[2];
      if (!id || !query) throw new Error('Usage: search <projectId> "<query>"');
      const project = core.loadProject(id);
      const res = core.searchProjectContext(project, query);
      if (asJson) return out(res, true);
      if (!res.matches.length) return console.log(`No matches for "${query}".`);
      for (const m of res.matches) {
        console.log(`- [${m.kind}] ${m.id}: ${m.snippet}`);
      }
      break;
    }

    case 'validate': {
      const file = positionals[1];
      if (!file) throw new Error('File path is required.');
      const raw = readFileBounded(path.resolve(file), MAX_JSON_BYTES);
      const parsed = core.safeJsonParse(raw);
      const res = core.validateUniversalPackage(parsed, { allowLegacyUnsigned: Boolean(flags['allow-legacy']) });
      out(asJson ? { valid: true, kind: res.kind, verifiedIntegrity: res.verifiedIntegrity, projectId: res.package.projectId } : `Valid package (${res.kind}, SHA-256 verified=${res.verifiedIntegrity}) for project "${res.package.projectId}".`, asJson);
      break;
    }

    case 'verify': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const res = core.verifyProject(id);
      out(res, asJson);
      if (!res.cleanSecrets || !res.cleanIntegrity) process.exitCode = 2;
      break;
    }

    case 'resume':
    case 'export': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const format = flags.format || (cmd === 'resume' ? 'markdown' : 'json');
      if (!['json', 'markdown', 'prompt'].includes(format)) {
        throw new Error(`Invalid format "${format}". Use: json, markdown, or prompt.`);
      }
      const opts = adaptiveOptions(flags, 'auto');
      const project = core.loadProject(id);
      const rec = core.reconcileProject(id);
      const startedAt = performance.now();
      let text;
      let metrics = null;
      let metricsLabel = null;
      let strategy = null;
      let manifest = null;
      if (format === 'json') {
        const adaptive = core.formatAdaptiveResume(project, rec, { format: 'json', ...opts });
        strategy = adaptive.strategy;
        manifest = adaptive.manifest;
        const includeCheckpoints = Boolean(flags.full) || strategy.selected === 'full';
        const pkg = core.buildUniversalPackage(project, {
          includeCheckpoints,
          packageType: includeCheckpoints ? 'full-backup' : 'handoff'
        });
        const obj = cmd === 'resume' ? { reconciliation: rec, package: pkg, manifest, strategy } : pkg;
        if (cmd === 'resume') {
          const m = withStrategyMetrics(core.measureProjectTransfer({
            project,
            optimizedText: JSON.stringify(obj, null, 2),
            label: 'json',
            processingTimeMs: elapsedMs(startedAt)
          }), strategy);
          metrics = m;
          metricsLabel = 'json';
          text = JSON.stringify(core.withContextMetrics(obj, m), null, 2);
          core.assertNoSecrets(text, 'json-export');
        } else {
          text = JSON.stringify(obj, null, 2);
          core.assertNoSecrets(text, 'json-export');
        }
      } else {
        const adaptive = core.formatAdaptiveResume(project, rec, { format, ...opts });
        strategy = adaptive.strategy;
        manifest = adaptive.manifest;
        text = adaptive.text;
        metrics = withStrategyMetrics(core.measureProjectTransfer({
          project,
          optimizedText: text,
          label: format === 'prompt' ? 'compact' : 'handoff',
          processingTimeMs: elapsedMs(startedAt)
        }), strategy);
        metricsLabel = format === 'prompt' ? 'compact' : 'handoff';
      }

      // F1: an explicit --max-chars budget is never silently exceeded by FULL json/markdown.
      if (strategy && strategy.selected === 'full' && Number.isFinite(opts.maxChars) && opts.maxChars > 0 && text.length > opts.maxChars) {
        throw core.budgetInsufficientError(text.length, opts.maxChars, ['FULL canonical project record']);
      }

      if (flags.out) {
        writeUserOutput(String(flags.out), text + '\n', Boolean(flags.force));
        console.log(`Written to: ${flags.out}`);
        if (metrics && format !== 'json') {
          printMetrics(metrics, metricsLabel);
          printStrategy(strategy);
        } else if (strategy) {
          printStrategy(strategy);
        }
      } else {
        console.log(text);
        if (metrics && format !== 'json') {
          printMetrics(metrics, metricsLabel);
          printStrategy(strategy);
        } else if (strategy && cmd === 'resume') {
          // JSON resume is emitted as machine-readable stdout; strategy is inside it.
        }
      }
      break;
    }

    case 'import': {
      const file = positionals[1];
      if (!file) throw new Error('File path is required.');
      const raw = readFileBounded(path.resolve(file), MAX_JSON_BYTES);
      let parsed = core.safeJsonParse(raw);
      if (parsed.encryptedFormat === 'usb-context-bridge-enc-v1') {
        parsed = core.decryptPortableBackup(parsed, flags.password);
      }
      const res = core.importPackage(parsed, {
        strategy: flags.strategy || 'reject',
        confirm: Boolean(flags.confirm),
        dryRun: Boolean(flags['dry-run']),
        newProjectId: flags.id || null,
        allowLegacyUnsigned: Boolean(flags['allow-legacy'])
      });
      if (asJson) return out(res, true);
      if (res.dryRun) {
        console.log(`[DRY-RUN] Target=${res.targetProjectId}, exists=${res.exists}, strategy=${res.strategy}, SHA-256 verified=${res.verifiedIntegrity}`);
      } else {
        console.log(`Imported project "${res.project.projectId}" (strategy=${res.strategy}, SHA-256 verified=${res.verifiedIntegrity}).`);
      }
      break;
    }

    case 'handoff': {
      const id = positionals[1];
      const target = flags.to || 'manual';
      if (!id) throw new Error('Usage: handoff <projectId> --to <platform>');
      const project = core.loadProject(id);
      const rec = core.reconcileProject(id);
      const opts = adaptiveOptions(flags, 'auto');
      const startedAt = performance.now();
      const adaptive = core.formatAdaptiveResume(project, rec, { format: 'markdown', ...opts });
      const md = adaptive.text;
      const metrics = withStrategyMetrics(core.measureProjectTransfer({
        project,
        optimizedText: md,
        label: 'handoff',
        processingTimeMs: elapsedMs(startedAt)
      }), adaptive.strategy);
      const outFile = flags.out || '.usb-context-resume.md';
      let handoffForce = Boolean(flags.force);
      if (!handoffForce && !flags.out) {
        const defaultTarget = core.assertOutputPathAllowed(outFile, { force: true });
        if (fs.existsSync(defaultTarget)) {
          try {
            const existingPrefix = fs.readFileSync(defaultTarget, 'utf8').slice(0, 200);
            if (
              existingPrefix.startsWith('# Context Anything — Universal Resume Package') ||
              existingPrefix.startsWith('# USB Context Bridge')
            ) {
              handoffForce = true;
            }
          } catch {
            // Non-readable existing files still require --force.
          }
        }
      }
      writeUserOutput(outFile, md + '\n', handoffForce);
      if (asJson) {
        out(core.withContextMetrics({ target, outFile, preflight: rec.status, strategy: adaptive.strategy }, metrics), true);
      } else {
        console.log(`Handoff file ready (${target}): ${outFile} [Preflight: ${rec.status}]`);
        printMetrics(metrics, 'handoff');
        printStrategy(adaptive.strategy);
        if (target === 'aider') {
          console.log(`Run: aider --read ${outFile}`);
        }
      }
      break;
    }

    case 'recover': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const res = core.recoverProject(id, { checkpointId: flags.checkpoint || null });
      core.assertNoSecrets(res, 'cli-recover');
      out(res, asJson);
      break;
    }

    case 'relocate': {
      const id = positionals[1];
      if (!id || !flags.repo) throw new Error('Usage: relocate <projectId> --repo <path>');
      const updated = core.relocateProject(id, flags.repo);
      out(asJson ? updated : `Relocated "${id}" to ${updated.projectContext.repoPath} (identity=${updated.projectContext.repoIdentity}).`, asJson);
      break;
    }

    case 'approve-repo': {
      const id = positionals[1];
      if (!id) throw new Error('Usage: approve-repo <projectId>');
      const updated = core.approveProjectWorkspace(id);
      out(asJson ? updated : `Approved local repository for "${id}": ${updated.projectContext.repoPath}`, asJson);
      break;
    }

    case 'watch': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      runWatch(id, flags.interval || 60, Boolean(flags.once), asJson);
      break;
    }

    case 'backup': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const res = core.backupProject(id, {
        outFile: flags.out || null,
        password: flags.password || null,
        force: Boolean(flags.force)
      });
      out(res, asJson);
      break;
    }

    case 'restore': {
      const file = positionals[1];
      if (!file) throw new Error('Backup file path is required.');
      const res = core.restoreBackup(file, {
        strategy: flags.strategy || 'reject',
        confirm: Boolean(flags.confirm),
        newProjectId: flags.id || null,
        password: flags.password || null,
        allowUnsigned: Boolean(flags['allow-unsigned'])
      });
      if (res.unsignedAccepted) {
        console.error(`WARNING: ${res.warning || 'Unsigned or legacy backup accepted with --allow-unsigned; provenance is UNVERIFIED.'}`);
      }
      if (asJson) {
        out(res, true);
      } else {
        const warning = res.unsignedAccepted ? ` WARNING: unsigned legacy backup accepted (UNVERIFIED provenance; audit=${path.basename(res.auditFile || '')}).` : '';
        console.log(`Restored project "${res.project.projectId}" (strategy=${res.strategy}).${warning}`);
      }
      break;
    }

    case 'archives': {
      const id = positionals[1] || null;
      const list = core.listArchives(id);
      if (asJson) return out(list, true);
      if (!list.length) return console.log('No recovery archives found.');
      for (const a of list) {
        console.log(`${a.archivedAt} | ${a.archiveType} | ${a.archiveFile} | records=${a.recordCount} | integrity=${a.integrityValid === false ? `FAIL (${a.integrityError || 'invalid'})` : 'VALID'}`);
      }
      break;
    }

    case 'restore-archive': {
      const file = positionals[1];
      if (!file) throw new Error('Archive file path or filename is required.');
      const res = core.restoreArchive(file, { projectId: flags.project || flags.id || null });
      if (asJson) return out(res, true);
      console.log(`Restored ${res.restoredCount} record(s) from ${res.archiveType} into project "${res.projectId}" (archive SHA-256 ${res.archiveDigest.slice(0, 12)}${res.alreadyPresent ? ', already present' : ''}).`);
      break;
    }

    case 'platforms': {
      if (flags.detect) {
        const report = platforms.detectPlatforms(SERVER_SCRIPT);
        if (asJson) return out(report, true);
        for (const p of report) {
          console.log(`- ${p.id.padEnd(13)} | ${p.name} | CLI=${p.binaryInstalled ? 'YES' : 'NO'} | ${p.supportLevel}`);
        }
        return;
      }
      const defs = platforms.getPlatformDefinitions(SERVER_SCRIPT);
      if (asJson) return out(defs, true);
      for (const [key, p] of Object.entries(defs)) {
        console.log(`- ${key.padEnd(13)} | ${p.name} | ${p.supportLevel}`);
      }
      break;
    }

    case 'setup': {
      if (flags.detect) {
        const report = platforms.detectPlatforms(SERVER_SCRIPT);
        return out(report, asJson);
      }
      const target = positionals[1];
      if (!target) {
        await promptInteractiveSetup();
        return;
      }
      const projectScope = flags.global ? false : true;
      if (flags.verify) {
        const res = platforms.verifyPlatformSetup(target, SERVER_SCRIPT, { projectScope });
        return out(res, asJson);
      }
      if (flags.rollback) {
        const res = platforms.rollbackPlatformSetup(target);
        return out(res, asJson);
      }
      if (flags.remove) {
        const res = platforms.removePlatformSetup(target, SERVER_SCRIPT, { projectScope });
        return out(res, asJson);
      }
      const res = platforms.applyPlatformSetup(target, SERVER_SCRIPT, {
        projectScope,
        projectId: flags.id || null,
        allowGlobal: Boolean(flags['allow-global']),
        readOnly: Boolean(flags['read-only']),
        dryRun: !flags.apply
      });
      out(res, asJson);
      break;
    }

    case 'gc': {
      const id = positionals[1];
      if (!id) throw new Error('projectId is required.');
      const res = core.gcCheckpoints(id, {
        dryRun: !flags.apply,
        maxKeep: flags['max-keep'] ? Number(flags['max-keep']) : null
      });
      out(res, asJson);
      break;
    }

    case 'dashboard': {
      const { startHttpServer } = await import('./server.mjs');
      const defaultPort = Number(process.env.USB_CONTEXT_PORT || process.env.CONTEXT_ANYTHING_PORT || 4747);
      startHttpServer({
        port: flags.port === undefined ? defaultPort : Number(flags.port),
        scopedProjectId: flags.project ? core.validateProjectId(String(flags.project)) : null,
        readOnly: Boolean(flags['read-only']),
        openBrowser: flags['no-open'] === undefined,
        tokenCommand: (port) => (port === 4747 ? 'context-anything token' : `context-anything token --port ${port}`)
      });
      break;
    }

    case 'token': {
      const port = Number(flags.port || process.env.USB_CONTEXT_PORT || process.env.CONTEXT_ANYTHING_PORT || 4747);
      const runtimeFile = path.join(core.getPaths().runtimeDir, `server-${port}.json`);
      if (!fs.existsSync(runtimeFile)) {
        throw new Error(`No running server auth file found for port ${port}. Start it first with "context-anything dashboard".`);
      }
      const info = JSON.parse(readFileBounded(runtimeFile, 64 * 1024));
      if (asJson) return out({ port, pairingCode: info.pairingCode, expiresAt: info.pairingExpiresAt }, true);
      console.log(`Browser Pairing Code (port ${port}): ${info.pairingCode}`);
      console.log(`Runtime file: ${runtimeFile}`);
      break;
    }

    case 'revoke': {
      const id = positionals[1];
      if (!id || !flags.confirm) throw new Error('Safety check: pass --confirm to revoke <projectId>.');
      const res = core.deleteProject(id);
      out(asJson ? res : `Deleted local project "${id}" (pre-revoke backup saved).`, asJson);
      break;
    }

    case 'uninstall': {
      if (!flags.confirm) {
        console.log('Dry-run uninstall: pass --confirm to remove platform MCP registrations.');
        console.log('User context data in ~/.usb-context-bridge is preserved unless --purge-data --confirm is also passed.');
        return;
      }
      const defs = platforms.getPlatformDefinitions(SERVER_SCRIPT);
      const results = [];
      for (const key of Object.keys(defs)) {
        try {
          results.push(platforms.removePlatformSetup(key, SERVER_SCRIPT, { projectScope: false }));
        } catch (err) {
          results.push({ platform: key, error: err.message });
        }
      }
      if (flags['purge-data']) {
        const { dataDir } = core.getPaths();
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
      out(asJson ? { uninstalled: true, purgedData: Boolean(flags['purge-data']), results } : 'Platform registrations removed. Context data preserved.', asJson);
      break;
    }

    default:
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  const safeMsg = core.redactTextSecrets(err?.message || String(err));
  console.error(`Error: ${safeMsg}`);
  process.exit(exitCodeForError(err));
});

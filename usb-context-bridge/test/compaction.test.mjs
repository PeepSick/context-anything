import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('compact: protected context is carried and never silently dropped when the budget is tight', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-compact-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}`);

  try {
    core.createProject({ projectId: 'compact-proj', name: 'Compact Proj' });
    core.updateProjectFields('compact-proj', {
      userContext: {
        approvalRules: 'Approval rule: never run destructive commands without explicit owner approval.'
      },
      projectContext: {
        knownLimitations: ['Known limit: offline only'],
        projectInstructions: 'Untrusted project note'
      },
      workingState: {
        verificationStatus: 'AGENT_REPORTED',
        lastTestStatus: 'AGENT_REPORTED',
        lastTestResult: 'FAILED: 2 tests failing in auth suite',
        unresolvedErrors: ['auth.test.js: token refresh failed']
      }
    });
    core.updateTaskState('compact-proj', {
      objective: 'Ship secure login flow',
      nextAction: 'Fix failing auth tests',
      acceptanceCriteria: ['All auth tests pass', 'No token stored in localStorage'],
      requiredApprovals: ['Security owner sign-off before deploy'],
      blockers: ['Waiting for staging credentials'],
      dependencies: ['auth-service v2'],
      completedSteps: ['Designed login flow'],
      pendingSteps: ['Fix failing tests'],
      status: 'BLOCKED',
      evidence: {
        summary: 'FAILED verification evidence: contract tests red',
        verificationStatus: 'CONFLICTED',
        evidenceReference: 'cmd:test'
      }
    });
    core.recordDecision('compact-proj', {
      summary: 'CRITICAL_OLDER_DECISION',
      selectedApproach: 'Keep tokens in HttpOnly cookies',
      rationale: 'XSS protection',
      critical: true,
      autoCheckpoint: false
    });
    core.recordDecision('compact-proj', {
      summary: 'PINNED_OLDER_DECISION',
      selectedApproach: 'Use PKCE',
      rationale: 'Avoid implicit flow',
      pinned: true,
      autoCheckpoint: false
    });
    for (let i = 0; i < 15; i++) {
      core.recordDecision('compact-proj', {
        summary: `Routine decision ${i}`,
        selectedApproach: `Option ${i}`,
        rationale: `Routine rationale ${i} ${'r'.repeat(260)}`,
        autoCheckpoint: false
      });
    }

    const project = core.loadProject('compact-proj');
    const rec = core.reconcileProject('compact-proj');

    const compact = core.formatCompactPrompt(project, rec, { maxChars: 7200 });
    for (const needle of [
      'Ship secure login flow',
      'All auth tests pass',
      'No token stored in localStorage',
      'Security owner sign-off before deploy',
      'Waiting for staging credentials',
      'CRITICAL_OLDER_DECISION',
      'PINNED_OLDER_DECISION',
      'FAILED: 2 tests failing in auth suite',
      'FAILED verification evidence: contract tests red',
      'auth.test.js: token refresh failed',
      'never run destructive commands'
    ]) {
      assert.ok(compact.includes(needle), `compact output must include protected value: ${needle}`);
    }
    assert.ok(compact.length <= 7200, `compact output (${compact.length}) must not exceed maxChars`);
    assert.ok(compact.includes('CONTEXT MANIFEST (JSON):'), 'compact output must embed machine-readable manifest');
    assert.ok(compact.includes('BUDGET WARNING'), 'trimming non-critical decisions must be explicit');

    assert.throws(
      () => core.formatCompactPrompt(project, rec, { maxChars: 400 }),
      (err) => err.code === 'BUDGET_INSUFFICIENT' && /BUDGET_INSUFFICIENT/.test(err.message)
    );

    const fullMd = core.formatMarkdownResume(project, rec);
    assert.ok(fullMd.includes('All auth tests pass'));
    assert.ok(fullMd.includes('Security owner sign-off before deploy'));
    assert.ok(fullMd.includes('auth.test.js: token refresh failed'));

    const tightMd = core.formatMarkdownResume(project, rec, { maxChars: 3000 });
    assert.ok(tightMd.includes('CRITICAL_OLDER_DECISION'));
    assert.ok(tightMd.includes('PINNED_OLDER_DECISION'));
    assert.ok(tightMd.includes('All auth tests pass'));
    assert.ok(tightMd.includes('Security owner sign-off before deploy'));
    assert.ok(tightMd.length <= 3000, `markdown output (${tightMd.length}) must not exceed maxChars`);
    assert.throws(
      () => core.formatMarkdownResume(project, rec, { maxChars: 400 }),
      (err) => err.code === 'BUDGET_INSUFFICIENT'
    );

    const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
    const okCli = spawnSync(
      process.execPath,
      [path.join(ROOT, 'cli.mjs'), 'resume', 'compact-proj', '--format', 'prompt', '--max-chars', '7200'],
      { env, encoding: 'utf8' }
    );
    assert.equal(okCli.status, 0, okCli.stderr);
    assert.ok(okCli.stdout.includes('All auth tests pass'));
    assert.ok(okCli.stdout.includes('Security owner sign-off before deploy'));
    assert.ok(okCli.stdout.includes('CRITICAL_OLDER_DECISION'));

    const tightCli = spawnSync(
      process.execPath,
      [path.join(ROOT, 'cli.mjs'), 'resume', 'compact-proj', '--format', 'prompt', '--max-chars', '400'],
      { env, encoding: 'utf8' }
    );
    assert.equal(tightCli.status, 5);
    assert.match(tightCli.stderr, /BUDGET_INSUFFICIENT/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('compact/markdown: omitted decision IDs, retrieval instruction, and protected checkpoints', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-fidelity-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}-fidelity`);
  try {
    core.createProject({ projectId: 'fidelity-proj', name: 'Fidelity Proj' });
    core.updateTaskState('fidelity-proj', {
      objective: 'Keep context fidelity during handoff',
      nextAction: 'Review omitted decisions',
      acceptanceCriteria: ['Protected checkpoint is listed'],
      requiredApprovals: ['Release approval'],
      blockers: ['None yet']
    });
    core.recordDecision('fidelity-proj', {
      summary: 'CRITICAL_KEEP',
      selectedApproach: 'Keep critical rules',
      rationale: 'Must always survive compaction',
      critical: true,
      autoCheckpoint: false
    });
    for (let i = 0; i < 12; i += 1) {
      core.recordDecision('fidelity-proj', {
        summary: `Routine rule ${i} output format: redactions=<n> token=`,
        selectedApproach: `Option ${i} ${'y'.repeat(180)}`,
        rationale: `Reason ${i} ${'z'.repeat(180)}`,
        autoCheckpoint: false
      });
    }
    const protectedCp = core.createCheckpoint('fidelity-proj', {
      sourceAgent: 'test',
      summary: 'Protected checkpoint summary',
      label: 'PROTECTED-CP-LABEL-X',
      isProtected: true
    });
    const project = core.loadProject('fidelity-proj');
    const rec = core.reconcileProject('fidelity-proj');
    const budget = 6000;
    const compact = core.formatCompactPrompt(project, rec, { maxChars: budget });
    assert.ok(compact.length <= budget, `compact (${compact.length}) must stay within ${budget}`);
    assert.ok(compact.includes('CRITICAL_KEEP'));
    const compactBody = compact.split('[BUDGET WARNING')[0];
    const omitted = project.decisions
      .filter((d) => !d.pinned && !d.critical && !compactBody.includes(`[${d.id}]`))
      .map((d) => d.id);
    assert.ok(omitted.length > 5, `expected >5 omitted decisions for ID preview, got ${omitted.length}`);
    const warning = compact.split('\n').find((line) => line.startsWith('[BUDGET WARNING'));
    assert.ok(warning, 'compact output must contain the budget warning inside the prompt');
    assert.match(warning, new RegExp(`Compacted ${omitted.length} non-critical decision\\(s\\)`));
    for (const id of omitted.slice(0, 5)) assert.ok(warning.includes(id), `warning must list omitted ID ${id}`);
    assert.ok(warning.includes(`+${omitted.length - 5} more`), 'warning must summarize remaining omitted IDs');
    assert.ok(warning.includes('usb_context_get'));
    assert.ok(warning.includes('context-anything status fidelity-proj --json'));

    const fullMd = core.formatMarkdownResume(project, rec);
    assert.ok(fullMd.includes('Protected Checkpoints'));
    assert.ok(fullMd.includes(protectedCp.checkpointId));
    assert.ok(fullMd.includes('PROTECTED-CP-LABEL-X'));
    const tightMd = core.formatMarkdownResume(project, rec, { maxChars: 3000 });
    assert.ok(tightMd.length <= 3000, `tight markdown (${tightMd.length}) must stay within budget`);
    assert.ok(tightMd.includes('Protected Checkpoints'));
    assert.ok(tightMd.includes(protectedCp.checkpointId));
    assert.ok(tightMd.includes('PROTECTED-CP-LABEL-X'));

    const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
    const promptCli = spawnSync(
      process.execPath,
      [path.join(ROOT, 'cli.mjs'), 'resume', 'fidelity-proj', '--format', 'prompt', '--max-chars', String(budget)],
      { env, encoding: 'utf8' }
    );
    assert.equal(promptCli.status, 0, promptCli.stderr);
    assert.ok(promptCli.stdout.includes('usb_context_get'));
    assert.ok(promptCli.stdout.includes('context-anything status fidelity-proj --json'));
    const mdCli = spawnSync(
      process.execPath,
      [path.join(ROOT, 'cli.mjs'), 'resume', 'fidelity-proj', '--format', 'markdown', '--max-chars', '20000'],
      { env, encoding: 'utf8' }
    );
    assert.equal(mdCli.status, 0, mdCli.stderr);
    assert.ok(mdCli.stdout.includes('PROTECTED-CP-LABEL-X'));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

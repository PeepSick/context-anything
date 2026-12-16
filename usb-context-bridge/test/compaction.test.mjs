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
        rationale: `Routine rationale ${i}`,
        autoCheckpoint: false
      });
    }

    const project = core.loadProject('compact-proj');
    const rec = core.reconcileProject('compact-proj');

    const compact = core.formatCompactPrompt(project, rec, { maxChars: 2500 });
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
    assert.ok(compact.length <= 2500, `compact output (${compact.length}) must not exceed maxChars`);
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
      [path.join(ROOT, 'cli.mjs'), 'resume', 'compact-proj', '--format', 'prompt', '--max-chars', '4000'],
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

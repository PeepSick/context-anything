import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseEmbeddedManifest(prompt) {
  const marker = 'CONTEXT MANIFEST (JSON):\n';
  const index = prompt.indexOf(marker);
  assert.notEqual(index, -1, 'prompt must contain CONTEXT MANIFEST (JSON) block');
  const jsonLine = prompt.slice(index + marker.length).split('\n')[0];
  return JSON.parse(jsonLine);
}

test('context manifest: skipped records carry id, title, relevance, and MCP+CLI retrieval', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-manifest-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}-manifest`);

  try {
    core.createProject({ projectId: 'manifest-app', name: 'Manifest App' });
    core.updateProjectFields('manifest-app', {
      userContext: { approvalRules: 'RULE: Never deploy without owner sign-off' },
      projectContext: {
        knownLimitations: [`Known limitation ${'l'.repeat(700)}`],
        projectInstructions: `Project instruction ${'i'.repeat(900)}`
      },
      workingState: {
        verificationStatus: 'AGENT_REPORTED',
        lastTestStatus: 'AGENT_REPORTED',
        lastTestResult: 'FAILED: manifest suite failing',
        unresolvedErrors: ['manifest.test.js: failing assertion']
      }
    });
    core.updateTaskState('manifest-app', {
      objective: 'Preserve all protected context and expose skipped record topics',
      nextAction: 'Resolve skipped records when needed',
      acceptanceCriteria: ['Protected context always included'],
      requiredApprovals: ['Owner sign-off'],
      blockers: ['None yet'],
      completedSteps: Array.from({ length: 5 }, (_, i) => `Completed step ${i} ${'c'.repeat(500)}`),
      pendingSteps: ['Finish manifest verification'],
      dependencies: Array.from({ length: 4 }, (_, i) => `dependency-${i}-${'d'.repeat(500)}`),
      relevantFiles: Array.from({ length: 4 }, (_, i) => `src/feature-${i}-${'f'.repeat(500)}.js`),
      evidence: {
        summary: 'FAILED verification evidence: parity checks red',
        verificationStatus: 'CONFLICTED',
        evidenceReference: 'cmd:test'
      }
    });
    core.recordDecision('manifest-app', {
      summary: 'PROTECTED_CRITICAL_DECISION',
      selectedApproach: 'Always keep protected context inline',
      rationale: 'Critical information must never be retrieval-only',
      critical: true,
      autoCheckpoint: false
    });
    for (let i = 0; i < 10; i += 1) {
      core.recordDecision('manifest-app', {
        summary: i === 0
          ? 'Output format contract: redactions=<n> and token= query key'
          : `Routine topic ${i}: preference summary`,
        selectedApproach: `Chosen approach ${i} ${'a'.repeat(420)}`,
        rationale: `Reason ${i} ${'b'.repeat(420)}`,
        autoCheckpoint: false
      });
    }
    const protectedCp = core.createCheckpoint('manifest-app', {
      sourceAgent: 'test',
      summary: 'Protected milestone summary',
      label: 'MANIFEST-PROTECTED-CP',
      isProtected: true
    });

    const project = core.loadProject('manifest-app');
    const rec = core.reconcileProject('manifest-app');
    const budget = 9500;
    const prompt = core.formatCompactPrompt(project, rec, { maxChars: budget });
    assert.ok(prompt.length <= budget, `prompt (${prompt.length}) must fit ${budget}`);
    const manifest = parseEmbeddedManifest(prompt);

    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.manifestType, 'context-manifest');
    assert.equal(manifest.projectId, 'manifest-app');
    assert.equal(manifest.budgetChars, budget);
    assert.equal(manifest.protectedIncluded, true);
    assert.match(manifest.protectedPolicy, /always included.*never retrieval-only/i);
    assert.equal(manifest.retrieval.mcp, 'usb_context_get');
    assert.equal(manifest.retrieval.primary, 'mcp');
    assert.equal(manifest.retrieval.entry, 'usb_context_get');
    assert.match(manifest.retrieval.toolDiscovery, /ToolSearch.*usb_context_get/);
    assert.match(manifest.retrieval.cliRole, /optional fallback.*may not be installed/i);
    assert.equal(manifest.retrieval.cli, 'context-anything status manifest-app --json');
    assert.ok(Array.isArray(manifest.skipped));
    assert.ok(manifest.skipped.some((entry) => entry.kind === 'decision'), 'manifest must list skipped decisions');
    assert.ok(manifest.skipped.some((entry) => entry.kind === 'detail'), 'manifest must list skipped historical details');
    assert.ok(manifest.skipped.length >= 5, `expected several skipped records, got ${manifest.skipped.length}`);

    assert.equal(manifest.retrieval.mcp, 'usb_context_get');
    assert.ok(manifest.retrieval.cli.includes('context-anything status manifest-app --json'));
    assert.match(manifest.relevancePolicy['normal:budget'], /omitted for budget.*priority normal/i);
    assert.match(manifest.relevancePolicy['low:budget'], /omitted for budget.*priority low/i);
    for (const entry of manifest.skipped) {
      assert.ok(entry.id, 'skipped entry needs an id');
      assert.ok(entry.title && entry.title.length > 0 && entry.title.length <= 72, `skipped entry ${entry.id} needs a compact topic/title`);
      assert.ok(['normal:budget', 'low:budget'].includes(entry.relevance), `entry ${entry.id} relevance code`);
      assert.ok(entry.retrieval === 'usb_context_get', `entry ${entry.id} needs MCP retrieval reference`);
    }
    // Contract-signal decisions are always inline; routine decisions remain discoverable via the manifest.
    assert.ok(prompt.includes('[DEC-002]') && prompt.includes('Output format contract: redactions=<n> and token= query key'), 'contract decision must be inline');
    assert.ok(!manifest.skipped.some((entry) => entry.id === 'DEC-002'), 'contract decision must not be skipped');
    assert.ok(manifest.skipped.some((entry) => entry.kind === 'decision' && entry.title.includes('Routine topic')));
    assert.ok(!manifest.skipped.some((entry) => entry.id === 'DEC-001' || entry.title.includes('PROTECTED_CRITICAL_DECISION')), 'critical decisions must never be retrieval-only');

    const warning = prompt.split('\n').find((line) => line.startsWith('[BUDGET WARNING'));
    assert.ok(warning, 'prompt must keep the compaction warning');
    assert.ok(warning.includes('usb_context_get'));
    assert.ok(warning.includes('context-anything status manifest-app --json'));

    for (const needle of [
      'PROTECTED_CRITICAL_DECISION',
      protectedCp.checkpointId,
      'MANIFEST-PROTECTED-CP',
      'RULE: Never deploy without owner sign-off',
      'Preserve all protected context and expose skipped record topics',
      'Protected context always included',
      'Owner sign-off',
      'None yet'
    ]) {
      assert.ok(prompt.includes(needle), `protected value must stay in prompt: ${needle}`);
    }

    // Same manifest object is available programmatically and matches the embedded block.
    assert.deepEqual(core.buildContextManifest(project, rec, { maxChars: budget }), manifest);

    // If protected context + required manifest cannot fit, existing BUDGET_INSUFFICIENT behavior remains.
    assert.throws(
      () => core.formatCompactPrompt(project, rec, { maxChars: 2000 }),
      (err) => err.code === 'BUDGET_INSUFFICIENT' && err.message.includes('Context Manifest')
    );

    // JSON resume output carries the manifest field.
    const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
    const resumeJson = spawnSync(
      process.execPath,
      [path.join(ROOT, 'cli.mjs'), 'resume', 'manifest-app', '--format', 'json'],
      { env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
    );
    assert.equal(resumeJson.status, 0, resumeJson.stderr);
    const parsed = JSON.parse(resumeJson.stdout);
    assert.ok(parsed.manifest, 'resume --format json must include manifest field');
    assert.equal(parsed.manifest.manifestType, 'context-manifest');
    assert.equal(parsed.manifest.projectId, 'manifest-app');
    assert.equal(parsed.manifest.retrieval.mcp, 'usb_context_get');
    assert.ok(Array.isArray(parsed.manifest.skipped));
    for (const entry of parsed.manifest.skipped) {
      assert.ok(entry.id && entry.title && entry.relevance && entry.retrieval);
      assert.ok(['normal:budget', 'low:budget'].includes(entry.relevance));
      assert.equal(entry.retrieval, 'usb_context_get');
    }
    assert.ok(parsed.package.checkpoints.some((cp) => cp.checkpointId === protectedCp.checkpointId));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

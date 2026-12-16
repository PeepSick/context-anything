import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function assertAllProtected(haystack, needles, label) {
  const text = typeof haystack === 'string' ? haystack : JSON.stringify(haystack);
  for (const needle of needles) {
    assert.ok(text.includes(needle), `${label} must preserve protected context: ${needle}`);
  }
}

test('format parity: markdown, JSON, prompt, handoff, MCP and HTTP keep the same protected context', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-parity-'));
  const handoffDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-parity-out-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}-parity`);
  const { createMcpExecutor, createHttpServer } = await import(`../server.mjs?t=${Date.now()}-parity`);
  let server = null;

  try {
    core.createProject({ projectId: 'parity-app', name: 'Parity App' });
    core.updateProjectFields('parity-app', {
      userContext: { approvalRules: 'PARITY_RULE: Owner approval required before production changes' },
      workingState: {
        verificationStatus: 'AGENT_REPORTED',
        lastTestStatus: 'AGENT_REPORTED',
        lastTestResult: 'FAILED: parity suite failing',
        unresolvedErrors: ['PARITY_UNRESOLVED_ERROR: parity.test.js failed']
      }
    });
    core.updateTaskState('parity-app', {
      objective: 'PARITY_OBJECTIVE: Keep protected context identical across formats',
      nextAction: 'Verify parity',
      acceptanceCriteria: ['PARITY_ACCEPTANCE: all formats include protected context'],
      requiredApprovals: ['PARITY_APPROVAL: security review before release'],
      blockers: ['PARITY_BLOCKER: staging environment unavailable'],
      pendingSteps: ['Run parity checks'],
      evidence: {
        summary: 'PARITY_FAILED_EVIDENCE: contract checks failed',
        verificationStatus: 'CONFLICTED',
        evidenceReference: 'cmd:parity'
      }
    });
    core.recordDecision('parity-app', {
      summary: 'PARITY_CRITICAL_DECISION: never drop protected context',
      selectedApproach: 'Always inline critical decisions',
      rationale: 'Retrieval-only protected context violates parity',
      critical: true,
      autoCheckpoint: false
    });
    core.recordDecision('parity-app', {
      summary: 'PARITY_PINNED_DECISION: keep stable schema',
      selectedApproach: 'Preserve schema compatibility',
      rationale: 'Pinned decisions are mandatory in every format',
      pinned: true,
      autoCheckpoint: false
    });
    core.recordDecision('parity-app', {
      summary: 'Routine parity preference with long details',
      selectedApproach: `Option ${'p'.repeat(300)}`,
      rationale: `Reason ${'q'.repeat(300)}`,
      autoCheckpoint: false
    });
    const protectedCp = core.createCheckpoint('parity-app', {
      sourceAgent: 'test',
      summary: 'Protected parity checkpoint',
      label: 'PARITY_PROTECTED_CHECKPOINT',
      isProtected: true
    });

    const project = core.loadProject('parity-app');
    const rec = core.reconcileProject('parity-app');
    const needles = [
      'PARITY_OBJECTIVE: Keep protected context identical across formats',
      'PARITY_RULE: Owner approval required before production changes',
      'PARITY_ACCEPTANCE: all formats include protected context',
      'PARITY_APPROVAL: security review before release',
      'PARITY_BLOCKER: staging environment unavailable',
      'PARITY_CRITICAL_DECISION: never drop protected context',
      'PARITY_PINNED_DECISION: keep stable schema',
      protectedCp.checkpointId,
      'PARITY_PROTECTED_CHECKPOINT',
      'PARITY_FAILED_EVIDENCE: contract checks failed',
      'PARITY_UNRESOLVED_ERROR: parity.test.js failed'
    ];

    const assertJsonPackageParity = (pkg, label) => {
      assertAllProtected(pkg, needles, label);
      assert.ok(Array.isArray(pkg.checkpoints), `${label} must have checkpoints array`);
      assert.ok(
        pkg.checkpoints.some((cp) => cp.checkpointId === protectedCp.checkpointId),
        `${label} must include protected checkpoint ${protectedCp.checkpointId}`
      );
      assert.ok(pkg.checkpoints.some((cp) => cp.label === 'PARITY_PROTECTED_CHECKPOINT'));
    };

    // Core prompt + markdown (full and tight)
    const prompt = core.formatCompactPrompt(project, rec, { maxChars: 12000 });
    assertAllProtected(prompt, needles, 'compact prompt');
    assert.ok(prompt.includes('CONTEXT MANIFEST (JSON):'));
    const fullMd = core.formatMarkdownResume(project, rec);
    assertAllProtected(fullMd, needles, 'markdown full');
    const tightMd = core.formatMarkdownResume(project, rec, { maxChars: 5000 });
    assertAllProtected(tightMd, needles, 'markdown tight');
    assert.ok(tightMd.length <= 5000);

    // Package builder used by JSON exports always carries protected checkpoints.
    assertJsonPackageParity(core.buildUniversalPackage(project, { packageType: 'handoff' }), 'handoff package');
    assertJsonPackageParity(core.buildUniversalPackage(project, { includeCheckpoints: true, packageType: 'full-backup' }), 'full package');

    const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
    const runCli = (args) => {
      const result = spawnSync(process.execPath, [path.join(ROOT, 'cli.mjs'), ...args], {
        env,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024
      });
      assert.equal(result.status, 0, `${args.join(' ')} failed: ${result.stderr}`);
      return result.stdout;
    };

    // CLI resume: prompt, markdown, json
    assertAllProtected(runCli(['resume', 'parity-app', '--format', 'prompt', '--max-chars', '12000']), needles, 'CLI resume prompt');
    assertAllProtected(runCli(['resume', 'parity-app', '--format', 'markdown', '--max-chars', '20000']), needles, 'CLI resume markdown');
    const resumeJson = JSON.parse(runCli(['resume', 'parity-app', '--format', 'json']));
    assertJsonPackageParity(resumeJson.package, 'CLI resume json package');
    assert.equal(resumeJson.manifest?.manifestType, 'context-manifest', 'CLI resume json must include manifest field');

    // CLI export: prompt, markdown, json
    assertAllProtected(runCli(['export', 'parity-app', '--format', 'prompt', '--max-chars', '12000']), needles, 'CLI export prompt');
    assertAllProtected(runCli(['export', 'parity-app', '--format', 'markdown']), needles, 'CLI export markdown');
    const exportJson = JSON.parse(runCli(['export', 'parity-app', '--format', 'json']));
    assertJsonPackageParity(exportJson, 'CLI export json package');

    // CLI handoff markdown file
    const handoffFile = path.join(handoffDir, 'parity-handoff.md');
    runCli(['handoff', 'parity-app', '--to', 'manual', '--out', handoffFile]);
    assertAllProtected(fs.readFileSync(handoffFile, 'utf8'), needles, 'CLI handoff markdown');

    // MCP resume + export formats
    const executor = createMcpExecutor({ scopedProjectId: 'parity-app' });
    for (const fmt of ['prompt', 'markdown']) {
      const resumed = executor.executeMcpTool('usb_context_resume', { projectId: 'parity-app', format: fmt, maxChars: 12000 });
      assertAllProtected(resumed, needles, `MCP resume ${fmt}`);
      const exported = executor.executeMcpTool('usb_context_export', { projectId: 'parity-app', format: fmt, maxChars: 12000 });
      assertAllProtected(exported, needles, `MCP export ${fmt}`);
    }
    const mcpResumeJson = executor.executeMcpTool('usb_context_resume', { projectId: 'parity-app', format: 'json' });
    assertJsonPackageParity(mcpResumeJson.package, 'MCP resume json package');
    assert.equal(mcpResumeJson.manifest?.manifestType, 'context-manifest');
    const mcpExportJson = executor.executeMcpTool('usb_context_export', { projectId: 'parity-app', format: 'json' });
    assertJsonPackageParity(mcpExportJson.package, 'MCP export json package');
    assert.equal(mcpExportJson.manifest?.manifestType, 'context-manifest');

    // HTTP export formats
    const created = createHttpServer({ port: 0 });
    server = created.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { Authorization: `Bearer ${created.apiToken}` };
    for (const fmt of ['prompt', 'markdown', 'json']) {
      const res = await fetch(`${base}/api/projects/parity-app/export?format=${fmt}&maxChars=12000`, { headers });
      assert.equal(res.status, 200, `HTTP export ${fmt} status`);
      const body = await res.json();
      assertAllProtected(body.output, needles, `HTTP export ${fmt}`);
      assert.equal(body.manifest?.manifestType, 'context-manifest', `HTTP export ${fmt} manifest field`);
      if (fmt === 'json') assertJsonPackageParity(body.output, 'HTTP export json package');
    }
  } finally {
    if (server) server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(handoffDir, { recursive: true, force: true });
  }
});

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
    env: { ...process.env, USB_CONTEXT_DIR: dataDir },
    maxBuffer: 32 * 1024 * 1024
  });
}

test('adaptive: deterministic AUTO selects FULL/COMPACT/RETRIEVAL from measured rules, preserves protected context and budget fail-closed', async () => {
  const { core, dataDir } = await withCore('ctxa-adaptive-');
  try {
    const makeBase = (id) => {
      core.createProject({ projectId: id, name: id });
      core.updateTaskState(id, {
        objective: `PROTECTED-OBJECTIVE-${id}`,
        acceptanceCriteria: [`PROTECTED-ACCEPTANCE-${id}`],
        requiredApprovals: [`PROTECTED-APPROVAL-${id}`],
        blockers: [`PROTECTED-BLOCKER-${id}`]
      }, { autoCheckpoint: false });
      core.recordDecision(id, {
        summary: `PROTECTED-CRITICAL-${id}`,
        selectedApproach: 'safe', rationale: 'never dropped', critical: true, pinned: true, autoCheckpoint: false
      });
    };

    // Non-contract ordinary project: COMPACT (fits default 12000) and protected context kept.
    makeBase('compact-proj');
    for (let i = 0; i < 8; i++) {
      core.recordDecision('compact-proj', { summary: `Implementation detail ${i}`, selectedApproach: `approach-${i}`, rationale: `reason-${i} `.repeat(30), autoCheckpoint: false });
    }
    const cpProject = core.loadProject('compact-proj');
    const cpRec = core.reconcileProject('compact-proj');
    const autoC = core.selectAdaptiveStrategy(cpProject, cpRec, { strategy: 'auto' });
    assert.equal(autoC.selected, 'compact');
    assert.equal(autoC.reasonCode, 'COMPACT_OVERHEAD_LOWER');
    const promptC = core.formatAdaptiveResume(cpProject, cpRec, { format: 'prompt', strategy: 'auto' });
    assert.ok(promptC.text.length <= 12000);
    assert.ok(promptC.text.includes('PROTECTED-OBJECTIVE-compact-proj'));
    assert.ok(promptC.text.includes('PROTECTED-CRITICAL-compact-proj'));
    assert.ok(promptC.manifest.skipped.every((e) => !String(e.id).includes('DEC-001')));

    // Contract-like omitted record in a small project: FULL avoids full-record retrieval overhead.
    makeBase('contract-proj');
    for (let i = 0; i < 8; i++) {
      core.recordDecision('contract-proj', {
        summary: i === 2 ? 'Output format contract: redactions=<n> token= query keys' : `Routine decision ${i}`,
        selectedApproach: `approach-${i}`, rationale: `reason-${i} `.repeat(40), autoCheckpoint: false
      });
    }
    const fullProject = core.loadProject('contract-proj');
    const fullRec = core.reconcileProject('contract-proj');
    const autoF = core.selectAdaptiveStrategy(fullProject, fullRec, { strategy: 'auto' });
    assert.equal(autoF.selected, 'full');
    assert.equal(autoF.reasonCode, 'FULL_AVOIDS_RETRIEVAL_OVERHEAD');
    const promptF = core.formatAdaptiveResume(fullProject, fullRec, { format: 'prompt', strategy: 'auto' });
    assert.ok(promptF.text.startsWith('[CONTEXT ANYTHING - FULL]'));
    assert.ok(promptF.text.includes('redactions=<n> token= query keys'));
    assert.ok(promptF.text.includes('STRATEGY: FULL'));
    assert.deepEqual(promptF.manifest.skipped, []);
    assert.equal(promptF.manifest.strategy, 'full');
    // Determinism: same input/flags -> identical strategy and byte-identical text.
    const promptF2 = core.formatAdaptiveResume(fullProject, fullRec, { format: 'prompt', strategy: 'auto' });
    assert.equal(promptF2.text, promptF.text);
    assert.equal(promptF2.strategy.selected, promptF.strategy.selected);
    assert.ok(promptF.text.includes('PROTECTED-APPROVAL-contract-proj'));

    // Explicit RETRIEVAL: all optional records skipped + manifest entries retained; protected full.
    const retPrompt = core.formatAdaptiveResume(fullProject, fullRec, { format: 'prompt', strategy: 'retrieval' });
    assert.ok(retPrompt.text.includes('RETRIEVAL MODE:'));
    assert.ok(retPrompt.text.includes('STRATEGY: RETRIEVAL'));
    assert.ok(retPrompt.text.includes('PROTECTED-OBJECTIVE-contract-proj'));
    assert.ok(retPrompt.text.includes('DEC-') && retPrompt.text.includes('recordId'));
    assert.ok(retPrompt.manifest.skipped.length >= 8);
    assert.ok(retPrompt.manifest.skipped.every((e) => e.id && e.title && e.relevance && e.retrieval));
    assert.ok(!retPrompt.manifest.skipped.some((e) => e.id === 'DEC-001'));

    // Explicit maxChars that cannot fit protected + manifest fails closed; no output/state change.
    assert.throws(
      () => core.formatAdaptiveResume(fullProject, fullRec, { format: 'prompt', strategy: 'retrieval', maxChars: 400 }),
      (err) => err.code === 'BUDGET_INSUFFICIENT'
    );
    const before = fs.readFileSync(core.projectFilePath('contract-proj'));
    const cliBudget = runCli(['resume', 'contract-proj', '--format', 'prompt', '--strategy', 'retrieval', '--max-chars', '400'], dataDir);
    assert.equal(cliBudget.status, 5);
    assert.equal(cliBudget.stdout, '');
    assert.deepEqual(fs.readFileSync(core.projectFilePath('contract-proj')), before);

    // Manual overrides and JSON metadata.
    const jsonRes = runCli(['resume', 'contract-proj', '--format', 'json', '--strategy', 'auto'], dataDir);
    assert.equal(jsonRes.status, 0, jsonRes.stderr);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.strategy.selected, 'full');
    assert.equal(parsed.strategy.reasonCode, 'FULL_AVOIDS_RETRIEVAL_OVERHEAD');
    assert.equal(parsed.manifest.strategy, 'full');
    assert.equal(parsed.contextMetrics.strategySelected, 'full');
    const cmd = runCli(['compact', 'contract-proj', '--strategy', 'compact', '--max-chars', '12000', '--json'], dataDir);
    assert.equal(cmd.status, 0, cmd.stderr);
    const cmdJson = JSON.parse(cmd.stdout);
    assert.equal(cmdJson.strategy.selected, 'compact');
    assert.equal(cmdJson.strategy.reasonCode, 'MANUAL_OVERRIDE');

    // Large project with contract detail: AUTO chooses targeted RETRIEVAL (manifest fit automatically, no default 12000 failure).
    core.createProject({ projectId: 'large-proj', name: 'large-proj' });
    core.updateTaskState('large-proj', { objective: 'PROTECTED-LARGE-OBJECTIVE', acceptanceCriteria: ['PROTECTED-LARGE-ACCEPTANCE'] }, { autoCheckpoint: false });
    for (let i = 0; i < 24; i++) {
      core.recordDecision('large-proj', {
        summary: i === 4 ? 'Output format contract: redactions=<n> token= query keys' : `Large filler decision ${i}`,
        selectedApproach: `filler approach ${i} `.repeat(150),
        rationale: `filler rationale ${i} `.repeat(250),
        autoCheckpoint: false
      });
    }
    const largeProject = core.loadProject('large-proj');
    const largeRec = core.reconcileProject('large-proj');
    const autoL = core.selectAdaptiveStrategy(largeProject, largeRec, { strategy: 'auto' });
    assert.equal(autoL.selected, 'retrieval');
    assert.equal(autoL.reasonCode, 'RETRIEVAL_TARGETED_LARGE');
    assert.ok(autoL.inputs.fullChars > 150000);
    const largeCli = runCli(['resume', 'large-proj', '--format', 'prompt'], dataDir);
    assert.equal(largeCli.status, 0, largeCli.stderr);
    assert.ok(largeCli.stdout.includes('STRATEGY: RETRIEVAL'));
    assert.ok(largeCli.stdout.includes('RETRIEVAL MODE:'));
    assert.ok(largeCli.stdout.length < autoL.inputs.fullChars);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('adaptive: targeted record retrieval avoids full-project payload and multi-term search finds omitted decisions without bound params', async () => {
  const { core, server, dataDir } = await withCore('ctxa-targeted-');
  try {
    core.createProject({ projectId: 'targeted', name: 'Targeted' });
    core.updateTaskState('targeted', { objective: 'Find the exact rule', completedSteps: ['step-one'] }, { autoCheckpoint: false });
    core.recordDecision('targeted', {
      summary: 'Output format detail and URL query keys (log pipeline contract).',
      selectedApproach: 'Append redactions=<n> suffix and redact token= query keys.',
      rationale: 'Security contract for log redaction.',
      autoCheckpoint: false
    });
    for (let i = 0; i < 20; i++) {
      core.recordDecision('targeted', { summary: `Noise decision ${i}`, selectedApproach: `noise ${i}`, rationale: `filler ${i} `.repeat(50), autoCheckpoint: false });
    }
    const full = core.loadProject('targeted');
    const foundByCore = core.getProjectRecord('targeted', 'DEC-001');
    assert.equal(foundByCore.kind, 'decision');
    assert.equal(foundByCore.record.summary, 'Output format detail and URL query keys (log pipeline contract).');
    const detail = core.getProjectRecord('targeted', 'projectContext.projectInstructions');
    assert.ok('record' in detail);

    // MCP targeted get returns just the record (far smaller than full project JSON).
    const mcp = server.createMcpExecutor({ scopedProjectId: 'targeted' }).executeMcpTool;
    const targeted = mcp('usb_context_get', { projectId: 'targeted', recordId: 'DEC-001' });
    assert.equal(targeted.kind, 'decision');
    assert.ok(JSON.stringify(targeted).length < JSON.stringify(full).length / 10);
    assert.throws(() => mcp('usb_context_get', { projectId: 'targeted', recordId: 'DEC-999' }), /Record not found/i);

    // CLI targeted record.
    const cliGet = runCli(['status', 'targeted', '--record', 'DEC-001', '--json'], dataDir);
    assert.equal(cliGet.status, 0, cliGet.stderr);
    assert.equal(JSON.parse(cliGet.stdout).record.summary, 'Output format detail and URL query keys (log pipeline contract).');

    // Multi-term natural search must find DEC-001 (previous baseline returned 0 matches).
    const search = core.searchProjectContext(full, 'DEC-005 output format URL query keys DEC-001');
    assert.ok(search.matches.some((m) => m.id === 'DEC-001'), 'multi-term query should find the contract decision');
    assert.ok(core.searchProjectContext(full, 'redactions').matches.some((m) => m.id === 'DEC-001'));
    assert.equal(core.searchProjectContext(full, 'zzzzunlikelytokenzzzz').count, 0);
  } finally {
    delete process.env.USB_CONTEXT_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

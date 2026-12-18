import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  measureContextTransfer,
  measureProjectTransfer,
  formatContextMetricsLine,
  withContextMetrics
} from '../lib/context-metrics.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REQUIRED_FIELDS = [
  'originalContextTokens',
  'optimizedContextTokens',
  'tokensSaved',
  'reductionPercentage',
  'originalContextSizeKb',
  'optimizedContextSizeKb',
  'processingTimeMs',
  'tokenizer',
  'targetModel',
  'measurementType'
];

test('context metrics: estimates both sides with the same approxTokens method and labels Estimated', () => {
  const original = 'a'.repeat(4000);
  const optimized = 'b'.repeat(800);
  const m = measureContextTransfer({ originalText: original, optimizedText: optimized, label: 'handoff', processingTimeMs: 12.345 });
  for (const f of REQUIRED_FIELDS) assert.ok(f in m, `missing field ${f}`);
  assert.equal(m.originalContextTokens, 1000);
  assert.equal(m.optimizedContextTokens, 200);
  assert.equal(m.tokensSaved, 800);
  assert.equal(m.reductionPercentage, 80);
  assert.equal(m.originalContextSizeKb, Math.round(4000 / 1024 * 100) / 100);
  assert.equal(m.optimizedContextSizeKb, Math.round(800 / 1024 * 100) / 100);
  assert.equal(m.processingTimeMs, 12.35);
  assert.equal(m.measurementType, 'Estimated');
  assert.match(m.tokenizer, /approxTokens/);
  assert.match(m.measurementMethod, /no model tokenizer/i);
  const line = formatContextMetricsLine(m, 'handoff');
  assert.match(line, /^Context: ~1,000 tokens → handoff ~200 tokens \(80% reduction\)/);
  assert.ok(line.includes('Estimated size reduction: ~800 tokens'));
  assert.ok(!line.includes('(context grew)'));
  assert.ok(!line.includes('(-80%)'));
  assert.ok(line.includes('reduction: ~800 tokens'));
  assert.ok(line.includes('Size: 3.9 KB → 0.8 KB'));
  assert.ok(line.includes('Estimated'));
  assert.ok(line.includes('Target model: model-agnostic'));
});

test('context metrics: empty context has zero totals and no NaN', () => {
  const m = measureContextTransfer({ originalText: '', optimizedText: '', label: 'handoff' });
  assert.equal(m.originalContextTokens, 0);
  assert.equal(m.optimizedContextTokens, 0);
  assert.equal(m.tokensSaved, 0);
  assert.equal(m.reductionPercentage, 0);
  assert.equal(m.originalContextSizeKb, 0);
  assert.equal(m.optimizedContextSizeKb, 0);
  assert.equal(Number.isFinite(m.reductionPercentage), true);
  const line = formatContextMetricsLine(m, 'handoff');
  assert.ok(line.includes('~0 tokens'));
  assert.ok(!line.includes('NaN'));
});

test('context metrics: negative savings are preserved, never hidden or clamped', () => {
  const m = measureContextTransfer({
    originalText: 'short',
    optimizedText: 'x'.repeat(4000),
    label: 'compact'
  });
  assert.ok(m.optimizedContextTokens > m.originalContextTokens);
  assert.ok(m.tokensSaved < 0);
  assert.ok(m.reductionPercentage < 0);
  const line = formatContextMetricsLine(m, 'compact');
  assert.ok(line.includes('% increase'), `negative reduction should show increase: ${line}`);
  assert.ok(line.includes('Estimated size reduction: ~-'), `negative saved tokens must stay visible: ${line}`);
  assert.ok(line.includes('(context grew)'), `negative saved tokens must match dashboard wording: ${line}`);
  assert.ok(line.includes('reduction: ~-'), `negative saved tokens must be shown: ${line}`);
  const exactLine = formatContextMetricsLine({ ...m, measurementType: 'Exact' }, 'compact');
  assert.ok(exactLine.includes('Size reduction: ~-'));
  assert.ok(exactLine.includes('(context grew)'));
  const wrapped = withContextMetrics({ format: 'prompt', content: 'x' }, m);
  assert.equal(wrapped.tokensSaved, m.tokensSaved);
  assert.equal(wrapped.reductionPercentage, m.reductionPercentage);
  assert.ok(wrapped.metricsSummary.includes('Estimated size reduction: ~-'));
  assert.ok(wrapped.metricsSummary.includes('(context grew)'));
  assert.ok(!wrapped.metricsSummary.includes('% reduction'));
});

test('context metrics: very large context is counted without overflow or truncation', () => {
  const big = 'x'.repeat(2_000_000);
  const m = measureContextTransfer({ originalText: big, optimizedText: big.slice(0, 500_000), label: 'handoff' });
  assert.equal(m.originalContextTokens, 500_000);
  assert.equal(m.optimizedContextTokens, 125_000);
  assert.equal(m.tokensSaved, 375_000);
  assert.equal(m.reductionPercentage, 75);
  assert.ok(m.originalContextSizeKb > 1900);
  const line = formatContextMetricsLine(m, 'handoff');
  assert.ok(line.includes('~500,000 tokens'));
});

test('context metrics: Windows CRLF and Unix LF estimate identical tokens for same logical text', () => {
  const lf = 'line one\nline two\nline three\n';
  const crlf = 'line one\r\nline two\r\nline three\r\n';
  const a = measureContextTransfer({ originalText: lf.repeat(100), optimizedText: lf.repeat(10), label: 'handoff' });
  const b = measureContextTransfer({ originalText: crlf.repeat(100), optimizedText: crlf.repeat(10), label: 'handoff' });
  assert.equal(a.originalContextTokens, b.originalContextTokens);
  assert.equal(a.optimizedContextTokens, b.optimizedContextTokens);
  assert.equal(a.tokensSaved, b.tokensSaved);
  assert.equal(b.measurementType, 'Estimated');
  // CRLF bytes are larger than LF bytes, sizes reflect actual text bytes
  assert.ok(b.originalContextSizeKb > a.originalContextSizeKb);
  const crOnly = measureContextTransfer({ originalText: 'a\rb\r', optimizedText: 'a\nb\n' });
  assert.equal(crOnly.tokensSaved, 0);
});

test('context metrics: project transfer uses full project JSON as original and reports all fields', () => {
  const project = { projectId: 'p1', name: 'P1', taskState: { objective: 'Ship it' }, decisions: [] };
  const optimized = 'short handoff';
  const m = measureProjectTransfer({ project, optimizedText: optimized, label: 'handoff', processingTimeMs: 1 });
  const expectedOriginal = Math.ceil(JSON.stringify(project, null, 2).length / 4);
  assert.equal(m.originalContextTokens, expectedOriginal);
  assert.equal(m.optimizedContextTokens, Math.ceil(optimized.length / 4));
  assert.equal(m.measurementType, 'Estimated');

  // Exact measurement keeps the plain 'Tokens Saved' label; JSON field names/values stay unchanged.
  const exactLine = formatContextMetricsLine({ ...m, measurementType: 'Exact' }, 'handoff');
  assert.ok(exactLine.includes('| Size reduction: ~'));
  assert.ok(!exactLine.includes('Estimated size reduction'));
  const wrapped = withContextMetrics({ format: 'prompt', content: 'x' }, m);
  assert.equal(wrapped.tokensSaved, m.tokensSaved);
  assert.equal(wrapped.reductionPercentage, m.reductionPercentage);
  assert.ok(wrapped.metricsSummary.includes(`${m.reductionPercentage}% reduction`));
  assert.ok(wrapped.metricsSummary.includes('Estimated size reduction'));
});

test('CLI: handoff, compact, and checkpoint emit metrics human line and --json fields', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-metrics-'));
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-metrics-ws-'));
  const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
  // Run from a git-less workspace so the 4000-char budget is tested in both repository and installed/non-git contexts.
  const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'cli.mjs'), ...args], { env, encoding: 'utf8', cwd: workspaceDir });
  try {
    assert.equal(run(['init', '--id', 'metrics-app', '--name', 'Metrics App']).status, 0);
    assert.equal(run(['task', 'metrics-app', '--objective', 'Measure context transfers', '--next', 'Run tests']).status, 0);
    for (let i = 0; i < 12; i++) {
      assert.equal(run(['decision', 'metrics-app', '--summary', `Decision number ${i} with a reasonably long summary`, '--selected', `Approach ${i} with detail`, '--rationale', `Because reason ${i} matters for the long run`]).status, 0);
    }

    // handoff human + json (output must live outside the data store; --force allows explicit overwrite)
    const handoffDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-metrics-out-'));
    const handoffFile = path.join(handoffDir, 'handoff.md');
    const h = run(['handoff', 'metrics-app', '--to', 'manual', '--out', handoffFile]);
    assert.equal(h.status, 0, h.stderr);
    assert.match(h.stdout, /Context: ~[\d,]+ tokens → handoff ~[\d,]+ tokens \(\d+(?:\.\d+)?% reduction\)/);
    assert.ok(h.stdout.includes('Estimated size reduction'));
    assert.ok(h.stdout.includes('Estimated'));
    assert.ok(fs.existsSync(handoffFile));
    const hj = run(['handoff', 'metrics-app', '--to', 'manual', '--out', handoffFile, '--force', '--json']);
    assert.equal(hj.status, 0, hj.stderr);
    const hJson = JSON.parse(hj.stdout);
    for (const f of REQUIRED_FIELDS) assert.ok(f in hJson, `handoff json missing ${f}`);
    for (const f of REQUIRED_FIELDS) assert.ok(f in hJson.contextMetrics, `handoff contextMetrics missing ${f}`);
    assert.equal(hJson.measurementType, 'Estimated');

    // compact command
    const c = run(['compact', 'metrics-app', '--max-chars', '4000']);
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /Context: ~[\d,]+ tokens → compact ~[\d,]+ tokens/);
    assert.ok(c.stdout.includes('Measure context transfers'));
    const cj = run(['compact', 'metrics-app', '--max-chars', '4000', '--json']);
    assert.equal(cj.status, 0, cj.stderr);
    const cJson = JSON.parse(cj.stdout);
    assert.ok(cJson.content.includes('Measure context transfers'));
    for (const f of REQUIRED_FIELDS) assert.ok(f in cJson, `compact json missing ${f}`);

    // checkpoint
    const cp = run(['checkpoint', 'metrics-app', '--agent', 'cli']);
    assert.equal(cp.status, 0, cp.stderr);
    assert.match(cp.stdout, /Context: ~[\d,]+ tokens → checkpoint ~[\d,]+ tokens/);
    assert.ok(cp.stdout.includes('Measurement') === false && cp.stdout.includes('Estimated'));
    const cpj = run(['checkpoint', 'metrics-app', '--agent', 'cli', '--json']);
    assert.equal(cpj.status, 0, cpj.stderr);
    const cpJson = JSON.parse(cpj.stdout);
    assert.ok(cpJson.checkpointId);
    for (const f of REQUIRED_FIELDS) assert.ok(f in cpJson, `checkpoint json missing ${f}`);
    assert.equal(cpJson.measurementType, 'Estimated');

    // resume prompt includes metrics line (human) and structured fields for json
    const rp = run(['resume', 'metrics-app', '--format', 'prompt', '--max-chars', '4000']);
    assert.equal(rp.status, 0, rp.stderr);
    assert.match(rp.stdout, /Context: ~[\d,]+ tokens → compact ~[\d,]+ tokens/);
    const rj = run(['resume', 'metrics-app', '--format', 'json']);
    assert.equal(rj.status, 0, rj.stderr);
    const rJson = JSON.parse(rj.stdout);
    for (const f of REQUIRED_FIELDS) assert.ok(f in rJson, `resume json missing ${f}`);
    assert.ok(rJson.package && rJson.reconciliation);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    if (typeof handoffDir !== 'undefined') fs.rmSync(handoffDir, { recursive: true, force: true });
  }
});

test('MCP and HTTP: resume/export/checkpoint/state responses carry context metrics fields', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-metrics-mcp-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}`);
  const core2 = await import(`../core.mjs?t=${Date.now()}-2`);
  void core2;
  const { createMcpExecutor, createHttpServer } = await import(`../server.mjs?t=${Date.now()}`);
  try {
    core.createProject({ projectId: 'mcp-metrics', name: 'MCP Metrics' });
    core.updateTaskState('mcp-metrics', { objective: 'Measure MCP transfer', nextAction: 'Ship' });

    const executor = createMcpExecutor({ scopedProjectId: 'mcp-metrics' });
    const resume = executor.executeMcpTool('usb_context_resume', { projectId: 'mcp-metrics', format: 'prompt', maxChars: 4000 });
    assert.equal(resume.format, 'prompt');
    assert.ok(resume.content.includes('Measure MCP transfer'));
    for (const f of REQUIRED_FIELDS) assert.ok(f in resume, `mcp resume missing ${f}`);
    for (const f of REQUIRED_FIELDS) assert.ok(f in resume.contextMetrics, `mcp resume contextMetrics missing ${f}`);
    assert.equal(resume.measurementType, 'Estimated');
    assert.ok(resume.metricsSummary.includes('Estimated size reduction'));
    assert.match(resume.metricsSummary, /\(\d+(?:\.\d+)?% reduction\)/);

    const cp = executor.executeMcpTool('usb_context_checkpoint', { projectId: 'mcp-metrics', sourceAgent: 'test', summary: 'MCP checkpoint' });
    assert.ok(cp.checkpointId);
    for (const f of REQUIRED_FIELDS) assert.ok(f in cp, `mcp checkpoint missing ${f}`);
    assert.ok(cp.metricsSummary.includes('Estimated size reduction'));

    const exp = executor.executeMcpTool('usb_context_export', { projectId: 'mcp-metrics', format: 'json' });
    assert.ok(exp.package || exp.packageId);
    for (const f of REQUIRED_FIELDS) assert.ok(f in exp, `mcp export missing ${f}`);

    const { server, apiToken } = createHttpServer({ port: 0 });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const headers = { Authorization: `Bearer ${apiToken}` };
      const stateRes = await fetch(`${base}/api/projects/mcp-metrics`, { headers });
      assert.equal(stateRes.status, 200);
      const state = await stateRes.json();
      for (const f of REQUIRED_FIELDS) assert.ok(f in state.contextMetrics, `http state missing ${f}`);

      const exportRes = await fetch(`${base}/api/projects/mcp-metrics/export?format=prompt&maxChars=4000`, { headers });
      assert.equal(exportRes.status, 200);
      const exported = await exportRes.json();
      assert.ok(exported.output.includes('Measure MCP transfer'));
      for (const f of REQUIRED_FIELDS) assert.ok(f in exported.contextMetrics, `http export missing ${f}`);

      const cpRes = await fetch(`${base}/api/projects/mcp-metrics/checkpoint`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceAgent: 'http-test', summary: 'HTTP checkpoint' })
      });
      assert.equal(cpRes.status, 201);
      const cpBody = await cpRes.json();
      assert.ok(cpBody.checkpoint?.checkpointId);
      for (const f of REQUIRED_FIELDS) assert.ok(f in cpBody.contextMetrics, `http checkpoint missing ${f}`);
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

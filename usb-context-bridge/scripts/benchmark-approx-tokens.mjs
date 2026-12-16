#!/usr/bin/env node
/* approxTokens benchmark against provider-reported token counts (Deniz / QA). Dev/test tool only — not shipped in the npm package.
 *
 * What it does
 *   Context Anything's estimated token metrics use approxTokens = ceil(normalizedChars / 4) (CRLF/CR -> LF, no model tokenizer bundled).
 *   This benchmark compares that estimate with REAL provider-reported token counts for four content types:
 *   plain English docs, JavaScript code, pretty JSON (canonical project record) and Turkish text.
 *
 * Method (no API key, no paid key: uses a signed-in local Claude Code CLI subscription)
 *   1. For each model, run a 1-character baseline prompt and each content sample through `claude -p --output-format json`.
 *   Provider-reported input tokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens.
 *   2. The prompt template, system prompt and tool definitions are identical in every run, so they cancel in the delta:
 *      realTokens(content) = providerInput(sample) - providerInput(baseline "x") + 1.
 *   3. Error % = (approxTokens - realTokens) / realTokens * 100. Negative = approxTokens UNDER-estimates real tokens.
 *
 * Requirements: Node 20+, Claude Code CLI on PATH (or CLAUDE_BIN env), local subscription; git + this repo checkout.
 * Usage:  node scripts/benchmark-approx-tokens.mjs [--out results.json]
 *         CLAUDE_BIN=/path/to/claude node scripts/benchmark-approx-tokens.mjs
 * Typical run: 12 samples on `--model haiku` plus a 4-sample cross-check on `--model sonnet` (~1-2 minutes).
 * Results from the last run (master 43d8a71, Claude Haiku 5.5, 12 samples; Sonnet 5.5 4-sample cross-check same direction):
 *   overall mean absolute error 41.4%, worst 51.9%; ALL 12 samples UNDER-estimated real tokens:
 *   English prose -35.2% avg (1.41-1.79x real), JS code -43.5% (1.72-1.84x), pretty JSON -35.8% (1.56x), Turkish -51.3% (2.03-2.08x).
 *   Real provider tokens were 1.41-2.08x the approxTokens estimate in these samples (not a guaranteed upper bound).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(SCRIPTS, '..');
const REPO = path.resolve(PKG, '..');
const IS_WIN = process.platform === 'win32';
const CLAUDE = process.env.CLAUDE_BIN || (IS_WIN ? path.join(process.env.APPDATA || '', 'npm', 'claude.cmd') : 'claude');
const OUT = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : path.join(process.cwd(), 'benchmark-approx-tokens-results.json');
const TARGET_CHARS = 10000;
const PROMPT_TEMPLATE = (content) => `Do not use any tools. Reply with exactly: OK\n\n<CONTENT>\n${content}\n</CONTENT>\n`;
const approxTokens = (text) => Math.ceil(String(text).replace(/\r\n?/g, '\n').length / 4);

function runClaude(content, model) {
  const prompt = PROMPT_TEMPLATE(content);
  const args = ['-p', '--model', model, '--output-format', 'json', '--max-turns', '1', '--allowedTools', 'Read'];
  let r;
  if (IS_WIN) {
    const line = `""${CLAUDE}" ${args.join(' ')}"`;
    r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], { cwd: PKG, input: prompt, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 300000, windowsVerbatimArguments: true });
  } else {
    r = spawnSync(CLAUDE, args, { cwd: PKG, input: prompt, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 300000 });
  }
  let d = null; try { d = JSON.parse(r.stdout); } catch { /* ignore */ }
  if (!d || d.is_error) throw new Error(`claude failed (${model}): exit=${r.status} ${String(r.stderr || '').slice(0, 300)}`);
  const u = d.usage || {};
  const totalInput = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  return { totalInput, outputTokens: u.output_tokens || 0, model: Object.keys(d.modelUsage || {}), costUsd: d.total_cost_usd ?? null };
}

function proseChunks(text, n) {
  // drop fenced code blocks and table pipes, keep headings/lists/paragraphs as plain docs text, split into n near-equal chunks at paragraph boundaries
  const t = text.replace(/```[\s\S]*?```/g, ' ').replace(/\|/g, ' ');
  const paras = t.split(/\n{2,}/).map((p) => p.replace(/[ \t]+/g, ' ').trim()).filter((p) => p.length > 60);
  const full = paras.join('\n\n');
  const chunks = []; let last = 0;
  for (let i = 1; i < n; i++) {
    const ideal = Math.round((full.length * i) / n);
    const before = full.lastIndexOf('\n\n', ideal);
    const after = full.indexOf('\n\n', ideal);
    let cut = before > last + 1000 ? before : (after > 0 ? after : ideal);
    if (after > 0 && before > last + 1000 && (after - ideal) < (ideal - before)) cut = after;
    chunks.push(full.slice(last, cut).trim());
    last = cut + 2;
  }
  chunks.push(full.slice(last).trim());
  return chunks.filter((c) => c.length > 1500);
}
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

// ---- generated JSON sample: canonical project record built with the product's own core (temp data dir) ----
async function jsonSamples() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-bench-'));
  const old = process.env.USB_CONTEXT_DIR;
  process.env.USB_CONTEXT_DIR = path.join(base, 'data');
  try {
    const core = await import(pathToFileURL(path.join(PKG, 'core.mjs')).href);
    core.createProject({ projectId: 'bench-json', name: 'Benchmark JSON', repoPath: base, stack: 'Node.js ESM', language: 'en' });
    core.updateProjectFields('bench-json', { taskState: { objective: 'Provide canonical JSON samples for the approxTokens benchmark.', status: 'IN_PROGRESS', acceptanceCriteria: ['Benchmark JSON samples stay valid JSON'] } });
    for (let i = 0; i < 45; i++) {
      core.recordDecision('bench-json', {
        autoCheckpoint: false,
        summary: `BENCH-DEC-${String(i).padStart(2, '0')}: decision number ${i} about module boundary, naming and error handling conventions in the export pipeline`,
        selectedApproach: `Option A for decision ${i}: explicit validation at the module boundary`,
        rejectedAlternatives: `Option B for decision ${i}: implicit coercion`,
        rationale: `Predictable behaviour and easier review for decision ${i}.`,
        critical: i < 3, pinned: i < 3
      });
    }
    const project = JSON.parse(fs.readFileSync(path.join(base, 'data', 'projects', 'bench-json.json'), 'utf8'));
    const out = [];
    // same shape as a real canonical record window: project header + consecutive decisions
    for (const [from, count] of [[15, 16], [15, 16], [12, 14]]) {
      const sub = { projectId: project.projectId, name: project.name, objective: project.taskState.objective, acceptanceCriteria: project.taskState.acceptanceCriteria, approvalRules: project.userContext.approvalRules, decisions: project.decisions.slice(from, from + count) };
      out.push({ type: 'json', id: `json-canonical-window-${out.length + 1}`, text: JSON.stringify(sub, null, 2) });
    }
    return out;
  } finally {
    process.env.USB_CONTEXT_DIR = old;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

const enDocs = ['README.md', 'usb-context-bridge/CONTRACT.md', 'usb-context-bridge/USAGE.md', 'usb-context-bridge/PLATFORMS.md', 'usb-context-bridge/THREAT_MODEL.md', 'usb-context-bridge/SECURITY.md', 'usb-context-bridge/RECOVERY.md'].map(read).join('\n\n');
const trDocs = read('README.tr.md');
const corpus = [
  ...proseChunks(enDocs, 3).map((t, i) => ({ type: 'plain', id: `plain-en-docs-${i + 1}`, text: t })),
  { type: 'code', id: 'code-core-mjs', text: read('usb-context-bridge/core.mjs').slice(0, TARGET_CHARS) },
  { type: 'code', id: 'code-cli-mjs', text: read('usb-context-bridge/cli.mjs').slice(0, TARGET_CHARS) },
  { type: 'code', id: 'code-compaction-mjs', text: read('usb-context-bridge/lib/compaction.mjs').slice(0, TARGET_CHARS) },
  ...(await jsonSamples()),
  ...proseChunks(trDocs, 3).map((t, i) => ({ type: 'turkish', id: `turkish-docs-${i + 1}`, text: t }))
];
for (const s of corpus.filter((x) => x.type === 'json')) JSON.parse(s.text);
console.log(`corpus: ${corpus.length} samples`, corpus.map((s) => `${s.type}:${s.id}:${s.text.length}`).join(' '));

const results = [];
const models = [{ name: 'haiku', all: true }, { name: 'sonnet', all: false }];
for (const m of models) {
  console.log(`\n== model ${m.name}: baseline`);
  const base = runClaude('x', m.name);
  console.log(`baseline totalInput=${base.totalInput} model=${base.model.join(',')}`);
  const samples = m.all ? corpus : corpus.filter((s, i) => [0, 3, 6, 9].includes(i)); // one per type for the cross-check
  for (const s of samples) {
    const r = runClaude(s.text, m.name);
    const approx = approxTokens(s.text);
    const real = r.totalInput - base.totalInput + 1; // baseline content "x" is ~1 token
    const row = { model: m.name, modelIds: r.model, type: s.type, id: s.id, chars: s.text.length, approxTokens: approx, providerTokens: real, rawTotalInput: r.totalInput, errorPct: Number((((approx - real) / real) * 100).toFixed(2)), ratioCharsPerToken: Number((s.text.length / real).toFixed(2)), outputTokens: r.outputTokens, costUsd: r.costUsd };
    results.push(row);
    console.log(JSON.stringify(row));
  }
}

const byType = {};
for (const r of results) { const k = `${r.model}:${r.type}`; (byType[k] ||= []).push(r.errorPct); }
const summary = {};
for (const [k, errs] of Object.entries(byType)) {
  const abs = errs.map(Math.abs);
  summary[k] = { n: errs.length, meanAbsErrPct: Number((abs.reduce((a, b) => a + b, 0) / abs.length).toFixed(2)), maxAbsErrPct: Number(Math.max(...abs).toFixed(2)), signedMeanErrPct: Number((errs.reduce((a, b) => a + b, 0) / errs.length).toFixed(2)), minErrPct: Math.min(...errs), maxErrPct: Math.max(...errs) };
}
const overall = {};
for (const m of ['haiku', 'sonnet']) {
  const errs = results.filter((r) => r.model === m).map((r) => r.errorPct);
  if (errs.length) { const abs = errs.map(Math.abs); overall[m] = { n: errs.length, meanAbsErrPct: Number((abs.reduce((a, b) => a + b, 0) / abs.length).toFixed(2)), maxAbsErrPct: Number(Math.max(...abs).toFixed(2)) }; }
}
fs.writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), method: 'Claude Code CLI local subscription; provider-reported usage; delta vs 1-char baseline; approx=ceil(chars/4); JSON samples are canonical project record windows', results, byType: summary, overall }, null, 2));
console.log('\n== by type (error% = (approx - provider)/provider * 100; negative = approx UNDERESTIMATES)');
for (const [k, v] of Object.entries(summary)) console.log(k.padEnd(20), JSON.stringify(v));
console.log('overall', JSON.stringify(overall));
console.log('written', OUT);

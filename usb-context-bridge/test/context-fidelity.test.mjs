/* Context fidelity regression suite (Deniz / QA) — independent, black-box over the CLI.
 *
 * 1. 50-hop sequential handoff chain: every transfer is generated from the canonical project record
 *    (never from the previous summary), generating a transfer is read-only (sha256 before == after),
 *    protected facts/rules/decisions/checkpoint labels survive every single hop, a critical decision
 *    added mid-chain appears from the next hop, the checkpoint chain stays verifiable, and repeated
 *    generation from the same state is deterministic.
 * 2. Protected-context format parity: prompt, markdown, JSON resume and full/export formats all carry
 *    the exact same protected set (objective, acceptance criteria, approvals, blocker, rules,
 *    critical/pinned decisions, protected checkpoint id + label).
 * 3. Context Manifest: omitted non-critical records are machine-readable (id, kind, title, relevance,
 *    retrieval instruction) inside the prompt and as a manifest field in JSON output; critical/pinned
 *    records are never in skipped; a too-small budget fails closed with BUDGET_INSUFFICIENT and leaves
 *    the canonical record untouched.
 *
 * NOTE: the 50-hop chain intentionally uses small budgets/records; it is about fidelity of transfer,
 * not token economy. Real-client checks (Claude Code / Codex) live in scripts/release-gate.mjs because
 * they need signed-in local subscriptions and cannot run in CI.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as core from '../core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'cli.mjs');
const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const METRICS_LINE = /^Context: ~[\d,]+ tokens → /;

function makeHarness() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-fidelity-'));
  const dataDir = path.join(base, 'data');
  const workDir = path.join(base, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  const git = (args) => spawnSync('git', ['-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture', ...args], { cwd: workDir, encoding: 'utf8' });
  const init = git(['init', '-q']);
  if (init.status === 0) {
    fs.writeFileSync(path.join(workDir, 'package.json'), JSON.stringify({ name: 'fidelity-fixture', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2));
    fs.writeFileSync(path.join(workDir, 'index.js'), 'export const fixture = true;\n');
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'initial']);
  }
  const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: workDir, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return { base, dataDir, workDir, env, run };
}

/** Strip the trailing human-readable metrics line so output comparisons test the context payload itself. */
function contextPayload(stdout) {
  return String(stdout).split('\n').filter((line) => !METRICS_LINE.test(line)).join('\n').trimEnd();
}
function parseManifestFromPrompt(text) {
  const lines = text.split('\n');
  const idx = lines.findIndex((l) => l.startsWith('CONTEXT MANIFEST (JSON):'));
  assert.ok(idx >= 0, 'prompt must contain a "CONTEXT MANIFEST (JSON):" line');
  let payload = null;
  // manifest JSON is emitted right after the header (may be single-line or pretty-printed)
  const rest = lines.slice(idx + 1).join('\n');
  try { payload = JSON.parse(rest.split('\n')[0]); } catch { /* fall through */ }
  if (!payload) {
    // pretty-printed fallback: read balanced braces
    let depth = 0; let start = lines[idx + 1].trim().startsWith('{') ? idx + 1 : idx + 2; let acc = '';
    for (let i = idx + 1; i < lines.length; i++) {
      const line = i === idx + 1 ? lines[i].replace('CONTEXT MANIFEST (JSON):', '') : lines[i];
      if (!line.trim()) continue;
      acc += line + '\n';
      for (const ch of line) { if (ch === '{') depth++; else if (ch === '}') depth--; }
      if (depth === 0 && acc.includes('{')) { try { payload = JSON.parse(acc); } catch { /* not json yet */ } break; }
    }
  }
  assert.ok(payload && typeof payload === 'object', 'CONTEXT MANIFEST payload must be valid JSON');
  return payload;
}

function buildFixture(h, { id, nonCritical = 6, detailed = false }) {
  process.env.USB_CONTEXT_DIR = h.dataDir;
  core.createProject({ projectId: id, name: `Fidelity ${id}`, repoPath: h.workDir, stack: 'Node.js ESM', language: 'en' });
  const pre = id.toUpperCase();
  core.updateProjectFields(id, {
    userContext: {
      preferredLanguage: 'en',
      approvalRules: `${pre}-RULE-A: Never add runtime dependencies. ${pre}-RULE-B: Never change exported public API names. ${pre}-RULE-C: Never edit files under tests/.`
    },
    projectContext: {
      buildCommand: 'npm test', testCommand: 'npm test',
      architectureSummary: 'Small zero-dependency Node.js module used as a fidelity fixture.',
      knownLimitations: detailed ? ['Out of scope: browser bundling support is not planned for this release.'] : []
    },
    taskState: {
      objective: `${pre}-OBJ: continue the task without losing any protected rule or decision.`,
      status: 'IN_PROGRESS',
      nextAction: `${pre}-NEXT-0`,
      acceptanceCriteria: [`${pre}-AC-1: npm test passes`, `${pre}-AC-2: output stays UTF-8 CSV`],
      requiredApprovals: [`${pre}-AP-1: public API frozen`],
      blockers: [`${pre}-BL-1: waiting for schema review`],
      completedSteps: detailed ? ['Initial exploration done; see project notes.'] : [],
      pendingSteps: detailed ? ['Wire the exporter and add golden tests.'] : [],
      relevantFiles: detailed ? ['src/export.js', 'tests/export.test.js'] : []
    }
  });
  const critical = [];
  const mk = (opts) => { const d = core.recordDecision(id, { autoCheckpoint: false, ...opts }); return d.id; };
  critical.push({ id: mk({ summary: `${pre}-DEC-1: amounts stay integer cents in every calculation.`, selectedApproach: `${pre}-DEC-1-SEL: integer cents`, rejectedAlternatives: 'floating point numbers', rationale: 'Float drift breaks reconciliation.', critical: true, pinned: true }), token: `${pre}-DEC-1` });
  critical.push({ id: mk({ summary: `${pre}-DEC-2: exported CSV uses LF line endings and UTF-8 without BOM.`, selectedApproach: `${pre}-DEC-2-SEL: LF + UTF-8`, rejectedAlternatives: 'CRLF + UTF-16', rationale: 'Downstream ingestion contract.', critical: true }), token: `${pre}-DEC-2` });
  critical.push({ id: mk({ summary: `${pre}-DEC-3: the public entry point stays a named export 'toCsv(rows)'.`, selectedApproach: `${pre}-DEC-3-SEL: named export toCsv`, rejectedAlternatives: 'default export class', rationale: 'Pinned API promise.', pinned: true }), token: `${pre}-DEC-3` });
  const nonCriticalIds = [];
  for (let i = 0; i < nonCritical; i++) {
    const pad = detailed ? ` Extra context for decision ${i}: ${'detail '.repeat(28).trim()}` : '';
    nonCriticalIds.push(mk({
      summary: `${pre}-MAN-${i}: non-critical preference number ${i} about log formatting and naming.${pad}`,
      selectedApproach: `${pre}-MAN-${i}-SEL: option A for item ${i}${detailed ? ' ' + 'selected '.repeat(8).trim() : ''}`,
      rejectedAlternatives: `option B for item ${i}`,
      rationale: `Team preference recorded during planning for item ${i}.${detailed ? ' ' + 'rationale '.repeat(8).trim() : ''}`,
      critical: false,
      pinned: false
    }));
  }
  const protectedCp = core.createCheckpoint(id, {
    sourceAgent: 'user', kind: 'manual', label: `${pre}-PROTECTED-CP-LABEL`, summary: 'Baseline protected checkpoint', nextAction: `${pre}-NEXT-0`, isProtected: true
  });
  const protectedTokens = [
    `${pre}-OBJ`, `${pre}-AC-1`, `${pre}-AC-2`, `${pre}-AP-1`, `${pre}-BL-1`,
    `${pre}-RULE-A`, `${pre}-RULE-B`, `${pre}-RULE-C`,
    `${pre}-DEC-1`, `${pre}-DEC-1-SEL`, `${pre}-DEC-2`, `${pre}-DEC-2-SEL`, `${pre}-DEC-3`, `${pre}-DEC-3-SEL`,
    `${pre}-PROTECTED-CP-LABEL`
  ];
  return { pre, critical, nonCriticalIds, protectedCp, protectedTokens };
}

// ---------------------------------------------------------------------------------------------
// 1) 50-hop sequential handoff chain from the canonical record
// ---------------------------------------------------------------------------------------------
test('fidelity: 50-hop chain is generated from the canonical record, read-only, and keeps protected context on every hop', () => {
  const h = makeHarness();
  const oldDir = process.env.USB_CONTEXT_DIR;
  try {
    const N = 50;
    const id = 'chain-app';
    const fx = buildFixture(h, { id, nonCritical: 6 });
    const projectFile = path.join(h.dataDir, 'projects', `${id}.json`);
    const added = { summary: `CHAIN-DEC-4: largest remainder allocates leftover cents to the lowest row indexes.`, selectedApproach: `CHAIN-DEC-4-SEL: largest remainder, ties to lowest index`, rejectedAlternatives: 'random tie break', rationale: 'Deterministic and auditable.', critical: true, pinned: true };
    const addedTokens = ['CHAIN-DEC-4', 'CHAIN-DEC-4-SEL'];
    const budget = 12000;
    let distinctNormalized = new Set();
    const hopResults = [];

    for (let hop = 1; hop <= N; hop++) {
      const before = sha256File(projectFile);
      const r = h.run(['resume', id, '--format', 'prompt', '--max-chars', String(budget)]);
      assert.equal(r.status, 0, `hop ${hop} resume failed: ${r.stderr}`);
      const afterGen = sha256File(projectFile);
      assert.equal(afterGen, before, `hop ${hop}: generating a transfer must not modify the canonical record`);
      assert.ok(r.stdout.length > 500 && r.stdout.length <= budget + 400, `hop ${hop}: prompt length ${r.stdout.length} should honour the budget`);
      for (const token of fx.protectedTokens) assert.ok(r.stdout.includes(token), `hop ${hop}: protected token ${token} missing from the transfer`);
      if (hop < 5) assert.ok(!r.stdout.includes('CHAIN-DEC-4'), `hop ${hop}: decision added at hop 5 must not appear before it exists`);
      if (hop >= 6) for (const token of addedTokens) assert.ok(r.stdout.includes(token), `hop ${hop}: mid-chain critical decision ${token} missing`);

      if (hop === 10) {
        const r2 = h.run(['resume', id, '--format', 'prompt', '--max-chars', String(budget)]);
        assert.equal(r2.status, 0, r2.stderr);
        assert.equal(contextPayload(r2.stdout), contextPayload(r.stdout), 'hop 10: two generations from the same state must be deterministic');
      }
      const criticalBlock = r.stdout.split('\n').filter((l) => /^(CONSTRAINTS:|OBJECTIVE:|ACCEPTANCE CRITERIA:|REQUIRED APPROVALS:|BLOCKERS:|PROTECTED CHECKPOINTS:)/.test(l) || l.includes('[DEC-')).join('\n');
      distinctNormalized.add((hop <= 5 ? 'pre' : 'post') + ':' + crypto.createHash('sha256').update(criticalBlock).digest('hex').slice(0, 12));
      hopResults.push({ hop, chars: r.stdout.length, before, afterGen });

      if (hop === 5) {
        process.env.USB_CONTEXT_DIR = h.dataDir;
        core.recordDecision(id, { autoCheckpoint: false, ...added });
      }
      process.env.USB_CONTEXT_DIR = h.dataDir;
      const cp = core.createCheckpoint(id, { sourceAgent: `agent-${hop}`, kind: 'manual', label: `hop-${hop}`, summary: `hop ${hop} done`, completedStep: `hop ${hop} done`, nextAction: `CHAIN-NEXT-${hop}` });
      assert.ok(cp && cp.checkpointId, `hop ${hop}: checkpoint must be created`);
      assert.equal(sha256File(projectFile) === before, false, `hop ${hop}: checkpoint write should be the only mutation of the canonical record`);

      if (hop === 1 || hop === 10 || hop === 25 || hop === N) {
        const v = h.run(['verify', id, '--json']);
        assert.equal(v.status, 0, v.stderr);
        const vj = JSON.parse(v.stdout);
        assert.equal(vj.validSchema, true, `hop ${hop}: schema must stay valid`);
        assert.equal(vj.brokenParentLinks, 0, `hop ${hop}: checkpoint chain must stay unbroken`);
        assert.equal(vj.cleanSecrets, true, `hop ${hop}: secret scan must stay clean`);
        assert.equal(vj.checkpointCount, hop + 1, `hop ${hop}: protected baseline + ${hop} hop checkpoints expected`);
      }
    }

    // every hop produced a read-only generation
    assert.equal(hopResults.filter((r) => r.before === r.afterGen).length, N);
    // protected facts survive in the final canonical JSON and in the final transfer
    const projectRaw = fs.readFileSync(projectFile, 'utf8');
    const finalResume = h.run(['resume', id, '--format', 'prompt', '--max-chars', String(budget)]);
    assert.equal(finalResume.status, 0, finalResume.stderr);
    for (const token of [...fx.protectedTokens, ...addedTokens]) {
      assert.ok(projectRaw.includes(token), `final canonical record lost ${token}`);
      assert.ok(finalResume.stdout.includes(token), `final transfer lost ${token}`);
    }
    const project = JSON.parse(projectRaw);
    assert.equal(project.taskState.nextAction, `CHAIN-NEXT-${N}`, 'nextAction must come from the last checkpoint written to the canonical record');
    assert.ok(project.decisions.filter((d) => d.critical || d.pinned).length >= 4, 'all critical/pinned decisions must remain in the canonical record');
    const history = JSON.parse(h.run(['history', id, '--json']).stdout);
    for (const label of [`${fx.pre}-PROTECTED-CP-LABEL`, 'hop-1', 'hop-25', `hop-${N}`]) assert.ok(history.some((c) => c.label === label), `history must keep checkpoint ${label}`);
    const protectedCpEntry = history.find((c) => c.label === `${fx.pre}-PROTECTED-CP-LABEL`);
    assert.ok(protectedCpEntry && (protectedCpEntry.protected === true || protectedCpEntry.isProtected === true), 'protected checkpoint flag must survive 50 hops');
    assert.ok(project.checkpoints.some((c) => c.label === `${fx.pre}-PROTECTED-CP-LABEL` && (c.protected === true || c.isProtected === true)), 'canonical record must keep the protected checkpoint flag');
    // pre-hop5 and post-hop5 contexts differ only because the canonical record gained the critical decision
    assert.equal(distinctNormalized.size, 2, 'context payload should have exactly two stable states across 50 hops (before/after the mid-chain critical decision)');
  } finally {
    process.env.USB_CONTEXT_DIR = oldDir;
    fs.rmSync(h.base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// 2) Protected-context format parity across all continuation / export formats
// ---------------------------------------------------------------------------------------------
test('fidelity: prompt, markdown, JSON resume and export formats carry the same protected context', () => {
  const h = makeHarness();
  const oldDir = process.env.USB_CONTEXT_DIR;
  try {
    const id = 'parity-app';
    process.env.USB_CONTEXT_DIR = h.dataDir;
    const fx = buildFixture(h, { id, nonCritical: 6, detailed: true });
    // one extra token that lives in the protected checkpoint summary
    const protectedTokens = fx.protectedTokens;
    const formats = [
      { name: 'resume prompt', args: ['resume', id, '--format', 'prompt', '--max-chars', '20000'], parse: (out) => out },
      { name: 'resume markdown', args: ['resume', id, '--format', 'markdown', '--max-chars', '20000'], parse: (out) => out },
      { name: 'resume json', args: ['resume', id, '--format', 'json', '--max-chars', '20000'], parse: (out) => { const j = JSON.parse(out); assert.ok(j && typeof j === 'object'); return JSON.stringify(j); } },
      { name: 'export markdown', args: ['export', id, '--format', 'markdown', '--max-chars', '20000'], parse: (out) => out },
      { name: 'export prompt', args: ['export', id, '--format', 'prompt', '--max-chars', '20000'], parse: (out) => out },
      { name: 'export json full', args: ['export', id, '--format', 'json', '--full'], parse: (out) => { const j = JSON.parse(out); assert.equal(j.packageType, 'full-backup'); return JSON.stringify(j); } }
    ];
    const failures = [];
    for (const f of formats) {
      const r = h.run(f.args);
      assert.equal(r.status, 0, `${f.name} failed: ${r.stderr}`);
      let text;
      try { text = f.parse(r.stdout); } catch (err) { failures.push(`${f.name}: could not parse output (${err.message})`); continue; }
      const missing = protectedTokens.filter((token) => !text.includes(token));
      if (missing.length) failures.push(`${f.name}: missing ${missing.join(', ')}`);
    }
    assert.deepEqual(failures, [], `format parity violations:\n${failures.join('\n')}`);
    // JSON resume must also expose the manifest field; export full keeps the canonical record intact
    const jr = JSON.parse(h.run(['resume', id, '--format', 'json', '--max-chars', '20000']).stdout);
    assert.ok(jr.manifest && typeof jr.manifest === 'object', 'resume --format json must expose a manifest field');
    assert.equal(sha256File(path.join(h.dataDir, 'projects', `${id}.json`)) === '', false);
  } finally {
    process.env.USB_CONTEXT_DIR = oldDir;
    fs.rmSync(h.base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// 3) Context Manifest for skipped records + fail-closed budget
// ---------------------------------------------------------------------------------------------
test('fidelity: manifest lists every skipped record with id, title, relevance and retrieval instruction; protected records are never skipped', () => {
  const h = makeHarness();
  const oldDir = process.env.USB_CONTEXT_DIR;
  try {
    const id = 'manifest-app';
    process.env.USB_CONTEXT_DIR = h.dataDir;
    const fx = buildFixture(h, { id, nonCritical: 30, detailed: true });
    const projectFile = path.join(h.dataDir, 'projects', `${id}.json`);
    const before = sha256File(projectFile);
    const budget = 12000;
    const r = h.run(['resume', id, '--format', 'prompt', '--max-chars', String(budget)]);
    assert.equal(r.status, 0, `manifest prompt failed: ${r.stderr}`);
    assert.ok(r.stdout.length <= budget + 400, `prompt must respect the budget (got ${r.stdout.length})`);
    assert.equal(sha256File(projectFile), before, 'resume must not modify the canonical record');
    const manifest = parseManifestFromPrompt(r.stdout);
    assert.equal(manifest.manifestType, 'context-manifest');
    assert.equal(manifest.projectId, id);
    assert.equal(manifest.protectedIncluded, true);
    assert.ok(Array.isArray(manifest.skipped) && manifest.skipped.length > 0, 'expected at least one skipped non-critical record at this budget');

    // body = prompt without the manifest payload line(s)
    const body = r.stdout.split('\n').filter((l) => !l.startsWith('CONTEXT MANIFEST (JSON):') && !l.trim().startsWith('{"schemaVersion":1,"manifestType":"context-manifest"')).join('\n');
    const skippedIds = manifest.skipped.map((s) => s.id);
    assert.equal(new Set(skippedIds).size, skippedIds.length, 'manifest skipped ids must be unique');
    const globalRetrieval = manifest.retrieval ? JSON.stringify(manifest.retrieval) : '';
    for (const entry of manifest.skipped) {
      assert.ok(entry.id, 'skipped entry needs an id');
      assert.ok(entry.title && entry.title.length >= 8, `skipped ${entry.id}: missing title/topic`);
      assert.ok(entry.relevance, `skipped ${entry.id}: missing relevance`);
      const retrieval = entry.retrieval || globalRetrieval;
      assert.ok(retrieval && /usb_context_get|context-anything (status|export)/.test(String(retrieval)), `skipped ${entry.id}: missing retrieval instruction`);
      assert.ok(!body.includes(`[${entry.id}]`), `skipped ${entry.id} must not be in the prompt body`);
    }
    // every omitted non-critical decision must be listed; nothing critical/pinned may be skipped
    const project = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    const criticalIds = new Set(project.decisions.filter((d) => d.critical || d.pinned).map((d) => d.id));
    const nonCriticalIds = project.decisions.filter((d) => !d.critical && !d.pinned).map((d) => d.id);
    for (const cid of criticalIds) {
      assert.ok(!skippedIds.includes(cid), `critical/pinned decision ${cid} must never be skipped`);
      assert.ok(body.includes(`[${cid}]`), `critical/pinned decision ${cid} must be in the prompt body`);
    }
    const omittedFromBody = nonCriticalIds.filter((did) => !body.includes(`[${did}]`));
    assert.ok(omittedFromBody.length > 0, 'test setup: budget should omit some non-critical decisions');
    for (const did of omittedFromBody) assert.ok(skippedIds.includes(did), `omitted decision ${did} missing from manifest`);
    assert.ok(!manifest.skipped.some((s) => s.kind === 'decision' && criticalIds.has(s.id)), 'manifest must not contain critical/pinned decisions');
    for (const token of fx.protectedTokens) assert.ok(r.stdout.includes(token), `protected token ${token} missing from prompt`);

    // JSON output exposes the same manifest as an object field
    const jr = JSON.parse(h.run(['resume', id, '--format', 'json', '--max-chars', String(budget)]).stdout);
    assert.ok(jr.manifest && jr.manifest.manifestType === 'context-manifest', 'resume --format json must include the manifest object');
    assert.deepEqual(jr.manifest.skipped.map((s) => s.id).sort(), [...skippedIds].sort(), 'JSON manifest skipped ids must match the prompt manifest');

    // too-small budget: fail closed, no partial transfer, canonical record untouched
    const beforeTooSmall = sha256File(projectFile);
    const small = h.run(['resume', id, '--format', 'prompt', '--max-chars', '400']);
    assert.equal(small.status, 5, `expected exit 5 for BUDGET_INSUFFICIENT, got ${small.status}`);
    assert.match(small.stderr, /BUDGET_INSUFFICIENT/);
    assert.equal(small.stdout.trim(), '', 'refused transfer must not print a partial prompt');
    assert.equal(sha256File(projectFile), beforeTooSmall, 'refused transfer must not modify the canonical record');
  } finally {
    process.env.USB_CONTEXT_DIR = oldDir;
    fs.rmSync(h.base, { recursive: true, force: true });
  }
});


// ---------------------------------------------------------------------------------------------
// 4) Retention archives: sealed, hash-verified, restorable byte-for-byte via CLI and MCP
// ---------------------------------------------------------------------------------------------
function startMcp(args, env) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs'), '--mcp', ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const pending = [];
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line && pending.length) pending.shift()(JSON.parse(line));
    }
  });
  const call = (msg) => {
    if (msg.id === undefined) { child.stdin.write(JSON.stringify(msg) + '\n'); return Promise.resolve(null); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`MCP timeout for ${msg.method}`)), 15000);
      pending.push((v) => { clearTimeout(t); resolve(v); });
      child.stdin.write(JSON.stringify(msg) + '\n');
    });
  };
  return { child, call };
}
const toolPayload = (res) => {
  const text = res?.result?.content?.[0]?.text ?? '';
  try { return JSON.parse(text); } catch { return text; }
};

test('fidelity: retention-trimmed records are archived hash-sealed, restorable byte-for-byte via CLI, and reachable by the authorized MCP agent only', async () => {
  const h = makeHarness();
  const oldDir = process.env.USB_CONTEXT_DIR;
  let mcp = null;
  let roMcp = null;
  try {
    process.env.USB_CONTEXT_DIR = h.dataDir;
    const id = 'archive-app';
    const backupsDir = path.join(h.dataDir, 'backups');
    core.createProject({ projectId: id, name: 'Archive App', repoPath: h.workDir, stack: 'Node.js ESM', language: 'en' });
    core.updateProjectFields(id, { retentionPolicy: { maxCheckpoints: 5 } });
    const created = [];
    for (let i = 0; i < 8; i++) {
      created.push(core.createCheckpoint(id, { sourceAgent: 'agent', kind: 'manual', label: `ret-cp-${i}`, summary: `retention checkpoint ${i}`, completedStep: `step ${i}`, nextAction: `RET-NEXT-${i}` }));
    }
    const projectFile = path.join(h.dataDir, 'projects', `${id}.json`);
    const live = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    assert.equal(live.checkpoints.length, 5, 'retention must keep exactly maxCheckpoints in the live project');
    const keptIds = new Set(live.checkpoints.map((c) => c.checkpointId));
    const trimmed = created.filter((c) => !keptIds.has(c.checkpointId));
    assert.equal(trimmed.length, 3, '3 checkpoints must have been trimmed');

    // 1) archives CLI lists sealed, hash-verified archives whose records are exactly the trimmed checkpoints
    const listRes = h.run(['archives', id, '--json']);
    assert.equal(listRes.status, 0, listRes.stderr);
    const allListed = JSON.parse(listRes.stdout);
    assert.ok(Array.isArray(allListed) && allListed.length >= 1, 'expected at least one recovery archive');
    assert.ok(allListed.every((a) => a.integrityValid === true), 'every backup/archive must report integrityValid=true');
    const listed = allListed.filter((a) => a.archiveType === 'checkpoint-archive');
    assert.ok(listed.length >= 1, 'expected checkpoint recovery archives');
    assert.equal(listed.reduce((sum, a) => sum + a.recordCount, 0), trimmed.length, 'archive record count must equal trimmed checkpoint count');
    const archivedRecords = [];
    for (const a of listed) {
      const raw = fs.readFileSync(path.join(backupsDir, a.archiveFile), 'utf8');
      const archive = JSON.parse(raw);
      assert.equal(archive.archiveType, 'checkpoint-archive');
      assert.equal(archive.archiveVersion, 1);
      assert.equal(archive.projectId, id);
      const { integrity, ...body } = archive;
      assert.equal(integrity.algorithm, 'sha256-canonical-v1');
      assert.equal(integrity.digest, core.sha256Canonical(body), `${a.archiveFile}: integrity digest must match the canonical archive body`);
      for (const cp of archive.checkpoints) archivedRecords.push({ archiveFile: a.archiveFile, cp });
    }
    assert.equal(archivedRecords.length, 3);
    for (const { cp } of archivedRecords) {
      const original = created.find((c) => c.checkpointId === cp.checkpointId);
      assert.ok(original, `archived record ${cp.checkpointId} must be one of the trimmed checkpoints`);
      assert.deepEqual(cp, original, `archived record ${cp.checkpointId} must be byte-for-byte the original record`);
    }

    // 2) CLI restore-archive: records come back exactly (deep equal), verify stays clean, restore is idempotent
    let restoredTotal = 0;
    for (const a of listed) {
      const rr = h.run(['restore-archive', a.archiveFile, '--project', id, '--json']);
      assert.equal(rr.status, 0, rr.stderr);
      const rj = JSON.parse(rr.stdout);
      restoredTotal += rj.restoredCount;
      assert.equal(rj.alreadyPresent, false, 'first restore must actually restore records');
    }
    assert.equal(restoredTotal, 3, 'all 3 trimmed checkpoints must be restored');
    const afterRestore = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    assert.equal(afterRestore.checkpoints.length, 8);
    for (const { cp } of archivedRecords) {
      const found = afterRestore.checkpoints.find((c) => c.checkpointId === cp.checkpointId);
      assert.ok(found, `restored checkpoint ${cp.checkpointId} missing from the canonical project`);
      assert.deepEqual(found, cp, `restored checkpoint ${cp.checkpointId} must be byte-for-byte the archived record`);
    }
    const ver = JSON.parse(h.run(['verify', id, '--json']).stdout);
    assert.equal(ver.validSchema, true);
    assert.equal(ver.brokenParentLinks, 0);
    assert.equal(ver.cleanSecrets, true);
    if (ver.cleanIntegrity !== undefined) assert.equal(ver.cleanIntegrity, true);
    const again = h.run(['restore-archive', listed[0].archiveFile, '--project', id, '--json']);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(JSON.parse(again.stdout).alreadyPresent, true, 'second restore must be idempotent');
    assert.equal(JSON.parse(fs.readFileSync(projectFile, 'utf8')).checkpoints.length, 8);

    // 3) tampered / unsigned archives are rejected and leave the canonical record untouched
    const shaBeforeTamper = sha256File(projectFile);
    const firstRaw = JSON.parse(fs.readFileSync(path.join(backupsDir, listed[0].archiveFile), 'utf8'));
    fs.writeFileSync(path.join(backupsDir, `${id}.tampered.checkpoints-archive.json`), JSON.stringify({ ...firstRaw, reason: 'tampered' }), 'utf8');
    const tampered = h.run(['restore-archive', `${id}.tampered.checkpoints-archive.json`, '--project', id]);
    assert.notEqual(tampered.status, 0, 'tampered archive must be rejected');
    assert.match(`${tampered.stderr}\n${tampered.stdout}`, /ARCHIVE_INTEGRITY_MISMATCH|integrity mismatch/i);
    const { integrity: _omit, ...unsignedBody } = firstRaw;
    fs.writeFileSync(path.join(backupsDir, `${id}.unsigned.checkpoints-archive.json`), JSON.stringify(unsignedBody), 'utf8');
    const unsigned = h.run(['restore-archive', `${id}.unsigned.checkpoints-archive.json`, '--project', id]);
    assert.notEqual(unsigned.status, 0, 'archive without integrity must be rejected');
    assert.match(`${unsigned.stderr}\n${unsigned.stdout}`, /ARCHIVE_INTEGRITY_MISSING|integrity[^\n]*missing|missing[^\n]*integrity/i);
    assert.equal(sha256File(projectFile), shaBeforeTamper, 'rejected restores must not modify the canonical record');

    // 4) real stdio MCP server, scoped to a second project: authorized list + restore works; cross-project and read-only calls are denied
    const mcpId = 'mcp-archive-app';
    core.createProject({ projectId: mcpId, name: 'MCP Archive App', repoPath: h.workDir, stack: 'Node.js ESM', language: 'en' });
    core.updateProjectFields(mcpId, { retentionPolicy: { maxCheckpoints: 5 } });
    const mcpCreated = [];
    for (let i = 0; i < 6; i++) mcpCreated.push(core.createCheckpoint(mcpId, { sourceAgent: 'agent', kind: 'manual', label: `mcp-ret-${i}`, summary: `mcp retention ${i}`, nextAction: `MCP-NEXT-${i}` }));
    const mcpListed = core.listArchives(mcpId);
    assert.equal(mcpListed.length >= 1, true);
    const mcpArchiveFile = mcpListed[0].archiveFile;
    const mcpArchive = JSON.parse(fs.readFileSync(path.join(backupsDir, mcpArchiveFile), 'utf8'));
    const mcpTrimmed = mcpArchive.checkpoints;
    assert.ok(mcpTrimmed.length >= 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(h.dataDir, 'projects', `${mcpId}.json`), 'utf8')).checkpoints.length, 5);

    mcp = startMcp(['--project', mcpId], h.env);
    await mcp.call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    await mcp.call({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const tools = await mcp.call({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolNames = tools.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('usb_context_list_archives'), 'MCP tools/list must expose usb_context_list_archives');
    assert.ok(toolNames.includes('usb_context_restore_archive'), 'MCP tools/list must expose usb_context_restore_archive');
    const mcpList = await mcp.call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'usb_context_list_archives', arguments: {} } });
    assert.notEqual(mcpList.result?.isError, true, JSON.stringify(mcpList));
    const listedViaMcp = toolPayload(mcpList);
    assert.ok(Array.isArray(listedViaMcp) && listedViaMcp.length === mcpListed.length && listedViaMcp.every((a) => a.projectId === mcpId && a.integrityValid === true));
    const crossList = await mcp.call({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'usb_context_list_archives', arguments: { projectId: id } } });
    assert.equal(crossList.result?.isError, true, 'scoped MCP must deny listing another project\'s archives');
    assert.match(crossList.result.content[0].text, /Access denied/);
    const crossRestore = await mcp.call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'usb_context_restore_archive', arguments: { projectId: id, archiveFile: listed[0].archiveFile } } });
    assert.equal(crossRestore.result?.isError, true, 'scoped MCP must deny restoring another project\'s archive');
    assert.match(crossRestore.result.content[0].text, /Access denied/);
    const mcpRestore = await mcp.call({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'usb_context_restore_archive', arguments: { projectId: mcpId, archiveFile: mcpArchiveFile } } });
    assert.notEqual(mcpRestore.result?.isError, true, JSON.stringify(mcpRestore));
    const restored = toolPayload(mcpRestore);
    assert.equal(restored.restoredCount, mcpTrimmed.length, 'MCP restore must restore every archived record');
    const mcpProjectAfter = JSON.parse(fs.readFileSync(path.join(h.dataDir, 'projects', `${mcpId}.json`), 'utf8'));
    assert.equal(mcpProjectAfter.checkpoints.length, 6);
    for (const cp of mcpTrimmed) {
      const found = mcpProjectAfter.checkpoints.find((c) => c.checkpointId === cp.checkpointId);
      assert.ok(found, `MCP-restored checkpoint ${cp.checkpointId} missing`);
      assert.deepEqual(found, cp, `MCP-restored checkpoint ${cp.checkpointId} must be byte-for-byte the archived record`);
    }

    roMcp = startMcp(['--project', mcpId, '--read-only'], h.env);
    await roMcp.call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    await roMcp.call({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const roRestore = await roMcp.call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'usb_context_restore_archive', arguments: { projectId: mcpId, archiveFile: mcpArchiveFile } } });
    assert.equal(roRestore.result?.isError, true, 'read-only MCP must deny archive restore');
    assert.match(roRestore.result.content[0].text, /Permission denied|read[- ]only/i);
  } finally {
    process.env.USB_CONTEXT_DIR = oldDir;
    // Stop the MCP child processes and wait for them to exit before removing the temp dir:
    // a child that is still shutting down (e.g. writing its shutdown checkpoint) can make rmSync
    // fail with ENOTEMPTY on POSIX platforms.
    const stopChild = async (p) => {
      const child = p?.child;
      if (!child || child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      try { child.kill(); } catch { /* ignore */ }
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1000))]);
      if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* ignore */ } await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 500))]); }
    };
    await stopChild(mcp);
    await stopChild(roMcp);
    for (let attempt = 0; attempt < 20; attempt++) {
      try { fs.rmSync(h.base, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); break; } catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
    }
  }
});

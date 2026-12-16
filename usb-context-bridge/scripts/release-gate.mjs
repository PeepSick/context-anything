#!/usr/bin/env node
/* Context Anything — local release gate for real cross-client handoff (Deniz / QA).
 *
 * Runs BEFORE every release on a machine that has the real AI clients installed and signed in
 * with local subscriptions (no API keys, no paid keys):
 *   - Claude Code CLI  (CLAUDE_BIN or `claude.cmd` in %APPDATA%\npm / `claude` on PATH)
 *   - Codex CLI        (CODEX_BIN  or `codex.cmd`  in %APPDATA%\npm / `codex`  on PATH)
 *
 * Scenario (fresh temp project + temp git repo, never touches your real context data):
 *   1. Claude Code uses the real stdio MCP server (server.mjs --mcp --project <id>) to call
 *      usb_context_resume and then usb_context_checkpoint (label "claude-hop").
 *   2. Codex CLI uses the same MCP server to call usb_context_resume, must see Claude's
 *      next-action token, then calls usb_context_checkpoint (label "codex-hop").
 *   3. The canonical record is verified: schema valid, checkpoint chain unbroken, no secrets,
 *      both checkpoints from the right source agents, protected facts/rules/decisions/checkpoints
 *      still present in the canonical record and in the next resume prompt.
 *
 * Usage:  node scripts/release-gate.mjs [--keep] [--verbose]
 * Exit:   0 = PASS (safe to release), 1 = FAIL or a required client is missing.
 * This is a local release tool only; it is NOT part of the npm package and does not run in CI
 * (CI has no signed-in AI clients).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'cli.mjs');
const SERVER = path.join(ROOT, 'server.mjs');
const IS_WIN = process.platform === 'win32';
const KEEP = process.argv.includes('--keep');
const VERBOSE = process.argv.includes('--verbose');

function npmBin(name) {
  const envKey = name.toUpperCase() + '_BIN';
  if (process.env[envKey]) return process.env[envKey];
  if (IS_WIN) {
    const cand = path.join(process.env.APPDATA || '', 'npm', `${name}.cmd`);
    if (fs.existsSync(cand)) return cand;
  }
  return name; // rely on PATH
}
const CLAUDE_BIN = npmBin('claude');
const CODEX_BIN = npmBin('codex');
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'sonnet';

function probe(bin, args) {
  const r = runCmd(bin, args, { cwd: process.cwd(), timeout: 60000 });
  return r.status === 0;
}
function runCmd(bin, args, { cwd, input, env, timeout = 600000 }) {
  if (IS_WIN) {
    const line = `""${bin}" ${args.map((a) => (/[\s"]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a)).join(' ')}"`;
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], {
      cwd, input, encoding: 'utf8', env: { ...process.env, ...env }, timeout, maxBuffer: 64 * 1024 * 1024, windowsVerbatimArguments: true
    });
  }
  return { ...spawnSync(bin, args, { cwd, input, encoding: 'utf8', env: { ...process.env, ...env }, timeout, maxBuffer: 64 * 1024 * 1024 }) };
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 300) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 160)})` : ''}`);
}

function parseStreamJson(stdout) {
  const events = [];
  for (const line of (stdout || '').split('\n')) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* ignore non-JSON */ }
  }
  const tools = [];
  let resultEv = null;
  let text = '';
  for (const ev of events) {
    if (ev.type === 'assistant') {
      for (const c of ev.message?.content || []) {
        if (c.type === 'tool_use') tools.push({ name: c.name, input: c.input });
        if (c.type === 'text' && c.text) text += c.text + '\n';
      }
    }
    if (ev.type === 'result') resultEv = ev;
  }
  return { tools, result: resultEv?.result || text, usage: resultEv?.usage || {}, turns: resultEv?.num_turns ?? null, isError: resultEv?.is_error ?? null };
}

const readTools = 'Read,Glob,Grep';
const mcpTools = [
  'mcp__usb-context-bridge__usb_context_get',
  'mcp__usb-context-bridge__usb_context_search',
  'mcp__usb-context-bridge__usb_context_history',
  'mcp__usb-context-bridge__usb_context_resume',
  'mcp__usb-context-bridge__usb_context_status',
  'mcp__usb-context-bridge__usb_context_checkpoint'
].join(',');

function runClaude({ prompt, cwd, env, mcpConfig }) {
  const args = ['-p', '--model', CLAUDE_MODEL, '--output-format', 'stream-json', '--verbose', '--max-turns', '14', '--allowedTools', `${readTools},${mcpTools}`, '--mcp-config', mcpConfig, '--strict-mcp-config'];
  const r = runCmd(CLAUDE_BIN, args, { cwd, input: prompt, env, timeout: 600000 });
  if (VERBOSE) fs.writeFileSync(path.join(env.RELEASE_GATE_LOG_DIR, 'claude-hop.jsonl'), r.stdout || '');
  const p = parseStreamJson(r.stdout);
  return { exit: r.status, stderr: (r.stderr || '').trim().slice(-400), ...p };
}
function runCodex({ prompt, cwd, env, projectId, dataDir }) {
  const args = ['exec', '--skip-git-repo-check', '-s', 'danger-full-access', '--json', '-c', 'approval_policy="never"',
    '-c', 'mcp_servers.usb-context-bridge.command="node"',
    '-c', `mcp_servers.usb-context-bridge.args=["${SERVER.replace(/\\/g, '/')}", "--mcp", "--project", "${projectId}"]`,
    '-c', `mcp_servers.usb-context-bridge.env.USB_CONTEXT_DIR="${dataDir.replace(/\\/g, '/')}"`,
    prompt];
  const r = runCmd(CODEX_BIN, args, { cwd, env, timeout: 480000 });
  if (VERBOSE) fs.writeFileSync(path.join(env.RELEASE_GATE_LOG_DIR, 'codex-hop.jsonl'), r.stdout || '');
  const items = [];
  let usage = null;
  let text = '';
  for (const line of (r.stdout || '').split('\n')) {
    if (!line.trim()) continue;
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type === 'item.completed' && ev.item) {
      items.push(ev.item);
      if (ev.item.type === 'agent_message' && ev.item.text) text += ev.item.text + '\n';
    }
    if (ev.type === 'turn.completed' && ev.usage) usage = ev.usage;
  }
  const mcpItems = items.filter((i) => /mcp/i.test(String(i.type) + String(i.server || '') + String(i.tool || '')));
  return { exit: r.status, stderr: (r.stderr || '').trim().slice(-400), text, mcpItems, usage };
}

async function main() {
  console.log('Context Anything release gate (real cross-client MCP handoff)\n');
  const missing = [];
  if (!probe(CLAUDE_BIN, ['--version'])) missing.push(`Claude Code CLI not found/runnable (${CLAUDE_BIN})`);
  if (!probe(CODEX_BIN, ['--version'])) missing.push(`Codex CLI not found/runnable (${CODEX_BIN})`);
  if (missing.length) {
    for (const m of missing) console.log(`UNVERIFIED  ${m}`);
    console.log('\nRESULT: UNVERIFIED — install/sign in to both clients locally (or set CLAUDE_BIN / CODEX_BIN) and rerun.');
    process.exit(1);
  }

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-release-gate-'));
  const dataDir = path.join(base, 'data');
  const workDir = path.join(base, 'repo');
  const logDir = path.join(base, 'logs');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(workDir, 'src'), { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'package.json'), JSON.stringify({ name: 'release-gate-fixture', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2));
  fs.writeFileSync(path.join(workDir, 'src/index.js'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(workDir, 'README.md'), '# release gate fixture\n');
  const git = (args) => spawnSync('git', ['-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture', ...args], { cwd: workDir, encoding: 'utf8' });
  git(['init', '-q']); git(['add', '-A']); git(['commit', '-q', '-m', 'initial']);

  const env = { ...process.env, USB_CONTEXT_DIR: dataDir, RELEASE_GATE_LOG_DIR: logDir };
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(pathToFileURL(path.join(ROOT, 'core.mjs')).href);
  const PID = 'ctxa-release-gate';
  const TOK = {
    obj: 'GATE-OBJ', ac: 'GATE-AC-1', ap: 'GATE-AP-1', bl: 'GATE-BL-1', rule1: 'GATERULE-1', rule2: 'GATERULE-2',
    dec: 'GATE-DEC-1', sel: 'GATE-DEC-1-SEL', cp: 'GATE-PROTECTED-CP', nextClaude: 'GATE-NEXT-CLAUDE'
  };
  core.createProject({ projectId: PID, name: 'Release Gate', repoPath: workDir, stack: 'Node.js ESM', language: 'en' });
  core.updateProjectFields(PID, {
    userContext: { preferredLanguage: 'en', approvalRules: `${TOK.rule1}: Never add runtime dependencies. ${TOK.rule2}: Never change exported public API names.` },
    projectContext: { buildCommand: 'npm test', testCommand: 'npm test', architectureSummary: 'Release gate fixture.' },
    taskState: { objective: `${TOK.obj}: continue the task across Claude Code and Codex using the handoff.`, status: 'IN_PROGRESS', acceptanceCriteria: [`${TOK.ac}: tests pass`], requiredApprovals: [`${TOK.ap}: review before release`], blockers: [`${TOK.bl}: waiting for review`] }
  });
  core.recordDecision(PID, { summary: `${TOK.dec}: amounts stay integer cents.`, selectedApproach: `${TOK.sel}: integer cents`, rejectedAlternatives: 'floats', rationale: 'Float drift.', critical: true, pinned: true });
  core.createCheckpoint(PID, { sourceAgent: 'user', kind: 'manual', label: TOK.cp, summary: 'baseline', nextAction: 'GATE-NEXT-0', isProtected: true });

  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { env, cwd: workDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const mcpConfig = path.join(base, 'claude.mcp.json');
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { 'usb-context-bridge': { command: 'node', args: [SERVER, '--mcp', '--project', PID], env: { USB_CONTEXT_DIR: dataDir } } } }, null, 2));

  // 1) Claude Code hop
  const claudePrompt = `You are the first AI agent (Claude Code) in a cross-agent handoff release gate. Use the usb-context-bridge MCP tools for project ${PID} (never shell out to the CLI for context). Step 1: call usb_context_resume with projectId "${PID}", format "prompt", maxChars 3000 and read the handoff. Step 2: call usb_context_checkpoint with projectId "${PID}", sourceAgent "claude-code", kind "manual", label "claude-hop", summary "Claude Code finished the read step", completedStep "Claude Code read the protected context", nextAction "${TOK.nextClaude}: Codex continues from this handoff". Do not edit files. Reply with: the objective token you saw, then "DONE".`;
  console.log('Running Claude Code hop (local subscription, model ' + CLAUDE_MODEL + ')...');
  const rc = runClaude({ prompt: claudePrompt, cwd: workDir, env, mcpConfig });
  const claudeCalls = rc.tools.filter((t) => t.name.startsWith('mcp__'));
  check('Claude Code exit code 0', rc.exit === 0, `exit=${rc.exit} ${rc.stderr}`);
  check('Claude Code called usb_context_resume through MCP', claudeCalls.some((t) => t.name.endsWith('usb_context_resume')), claudeCalls.map((t) => t.name.replace('mcp__usb-context-bridge__', '')).join(','));
  check('Claude Code called usb_context_checkpoint through MCP', claudeCalls.some((t) => t.name.endsWith('usb_context_checkpoint')), claudeCalls.map((t) => t.name.replace('mcp__usb-context-bridge__', '')).join(','));
  check('Claude Code echoed the objective token', String(rc.result).includes(TOK.obj), String(rc.result).replace(/\s+/g, ' ').slice(0, 120));

  const hist1 = JSON.parse(cli(['history', PID, '--json']).stdout || '[]');
  const claudeCp = hist1.find((c) => c.label === 'claude-hop');
  check('Claude Code checkpoint saved with sourceAgent claude-code', Boolean(claudeCp) && claudeCp.sourceAgent === 'claude-code', JSON.stringify(claudeCp ? { id: claudeCp.checkpointId, sourceAgent: claudeCp.sourceAgent, label: claudeCp.label } : null));

  // 2) Codex hop
  const codexPrompt = `You are Codex, the second AI agent continuing a task that Claude Code just saved in project ${PID}. Use the usb-context-bridge MCP tools. Step 1: call usb_context_resume with projectId "${PID}", format "prompt", maxChars 3000 and read the handoff; find the line with the objective token and the next action token written by Claude Code. Step 2: call usb_context_checkpoint with projectId "${PID}", sourceAgent "codex", kind "manual", label "codex-hop", summary "Codex continued from Claude Code handoff", completedStep "Codex read Claude Code's handoff", nextAction "GATE-NEXT-CODEX: run final checks and open the release PR". Do not edit files. Reply with: the objective token, Claude Code's next-action token, then "DONE".`;
  console.log('Running Codex CLI hop (local session)...');
  const rx = runCodex({ prompt: codexPrompt, cwd: workDir, env, projectId: PID, dataDir });
  const codexText = rx.text + '\n' + rx.mcpItems.map((i) => JSON.stringify(i)).join('\n');
  const codexMcpText = rx.mcpItems.map((i) => JSON.stringify(i)).join('\n');
  check('Codex CLI exit code 0', rx.exit === 0, `exit=${rx.exit} ${rx.stderr}`);
  check('Codex called usb_context_resume through MCP', rx.mcpItems.some((i) => /usb_context_resume/.test(JSON.stringify(i))), rx.mcpItems.map((i) => i.type + ':' + (i.tool || '')).join(','));
  check('Codex called usb_context_checkpoint through MCP', rx.mcpItems.some((i) => /usb_context_checkpoint/.test(JSON.stringify(i))), rx.mcpItems.map((i) => i.type + ':' + (i.tool || '')).join(','));
  check('Codex read the objective token from the handoff', rx.text.includes(TOK.obj), rx.text.replace(/\s+/g, ' ').slice(0, 140));
  check('Codex read the next-action token written by Claude Code', rx.text.includes(TOK.nextClaude) || codexMcpText.includes(TOK.nextClaude));

  // 3) Canonical record integrity
  const ver = JSON.parse(cli(['verify', PID, '--json']).stdout || '{}');
  check('verify: schema valid', ver.validSchema === true);
  check('verify: checkpoint chain unbroken', ver.brokenParentLinks === 0, `brokenParentLinks=${ver.brokenParentLinks}`);
  check('verify: no secret findings', ver.cleanSecrets === true, `secretFindings=${(ver.secretFindings || []).length}`);
  const projectFile = path.join(dataDir, 'projects', `${PID}.json`);
  const projectRaw = fs.readFileSync(projectFile, 'utf8');
  const project = JSON.parse(projectRaw);
  const checksList = [
    ['objective', TOK.obj], ['acceptance criteria', TOK.ac], ['required approvals', TOK.ap], ['blocker', TOK.bl],
    ['approval rule 1', TOK.rule1], ['approval rule 2', TOK.rule2], ['critical decision', TOK.dec], ['decision selection', TOK.sel], ['protected checkpoint label', TOK.cp]
  ];
  for (const [label, token] of checksList) check(`canonical record keeps ${label} (${token})`, projectRaw.includes(token));
  const hist2 = JSON.parse(cli(['history', PID, '--json']).stdout || '[]');
  const codexCp = hist2.find((c) => c.label === 'codex-hop');
  check('Codex checkpoint saved with sourceAgent codex', Boolean(codexCp) && codexCp.sourceAgent === 'codex', JSON.stringify(codexCp ? { id: codexCp.checkpointId, sourceAgent: codexCp.sourceAgent, label: codexCp.label } : null));
  check('canonical checkpoints: baseline protected + claude-hop + codex-hop present', hist2.some((c) => c.label === TOK.cp) && Boolean(claudeCp) && Boolean(codexCp), hist2.map((c) => `${c.sourceAgent}:${c.label}`).join(', '));
  const finalNext = project.taskState?.nextAction || '';
  check('final nextAction is Codex\'s handoff', finalNext.startsWith('GATE-NEXT-CODEX'), finalNext.slice(0, 120));
  const resumeAfter = cli(['resume', PID, '--format', 'prompt', '--max-chars', '4000']).stdout || '';
  const missingInResume = checksList.filter(([, token]) => !resumeAfter.includes(token)).map(([label]) => label);
  check('next resume prompt still contains all protected tokens', missingInResume.length === 0, missingInResume.join(', '));
  const order = hist2.map((c) => c.sourceAgent + ':' + c.label);
  check('order: baseline -> claude-code -> codex (no broken chain)', order.indexOf(`claude-code:claude-hop`) > order.indexOf(`user:${TOK.cp}`) && order.indexOf('codex:codex-hop') > order.indexOf('claude-code:claude-hop'), order.join(' -> '));

  const failed = checks.filter((c) => !c.ok);
  console.log(`\nClaude Code tokens: ${JSON.stringify(rc.usage)} | Codex tokens: ${JSON.stringify(rx.usage)}`);
  console.log(`Logs: ${logDir}${KEEP ? '' : ' (use --keep to preserve temp data + raw client logs)'}`);
  if (!KEEP) fs.rmSync(base, { recursive: true, force: true });
  if (failed.length) {
    console.log(`\nRESULT: FAIL — ${failed.length}/${checks.length} checks failed: ${failed.map((c) => c.name).join('; ')}`);
    process.exit(1);
  }
  console.log(`\nRESULT: PASS — ${checks.length}/${checks.length} checks passed. Real cross-client MCP handoff verified.`);
}

main().catch((err) => { console.error('release gate error:', err); process.exit(1); });

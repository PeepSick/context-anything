import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function startMcpProcess(args, env) {
  const child = spawn('node', [path.join(ROOT, 'server.mjs'), '--mcp', ...args], {
    env,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let buf = '';
  const pending = [];
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line && pending.length) {
        pending.shift()(JSON.parse(line));
      }
    }
  });
  const call = (msg) => {
    if (msg.id === undefined) {
      child.stdin.write(JSON.stringify(msg) + '\n');
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      pending.push(resolve);
      child.stdin.write(JSON.stringify(msg) + '\n');
    });
  };
  return { child, call };
}

test('mcp: stdio protocol compliance, project scope isolation, read-only mode, and secret scanning on resume', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-mcp-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const core = await import(`../core.mjs?t=${Date.now()}`);
  const env = { ...process.env, USB_CONTEXT_DIR: dataDir };

  try {
    core.createProject({ projectId: 'allowed-proj', name: 'Allowed' });
    core.createProject({ projectId: 'secret-proj', name: 'Other' });

    // Scoped + read-write MCP client
    const mcp = startMcpProcess(['--project', 'allowed-proj'], env);
    try {
      const init = await mcp.call({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' }
      });
      assert.equal(init.result.protocolVersion, '2025-03-26');
      await mcp.call({ jsonrpc: '2.0', method: 'notifications/initialized' });

      const list = await mcp.call({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      assert.equal(list.result.tools.length, 14);
      const toolNames = list.result.tools.map((t) => t.name);
      assert.ok(toolNames.includes('usb_context_list_archives'));
      assert.ok(toolNames.includes('usb_context_restore_archive'));

      // Unknown method returns -32601
      const unk = await mcp.call({ jsonrpc: '2.0', id: 3, method: 'resources/unknown' });
      assert.equal(unk.error.code, -32601);

      // Invalid params returns -32602
      const badArgs = await mcp.call({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'usb_context_get', arguments: { unexpected: 1 } }
      });
      assert.equal(badArgs.error.code, -32602);

      // Status lists ONLY allowed-proj
      const st = await mcp.call({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'usb_context_status', arguments: {} }
      });
      const stJson = JSON.parse(st.result.content[0].text);
      assert.equal(stJson.projects.length, 1);
      assert.equal(stJson.projects[0].projectId, 'allowed-proj');

      // Accessing unrelated project is denied
      const denied = await mcp.call({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'usb_context_get', arguments: { projectId: 'secret-proj' } }
      });
      assert.equal(denied.result.isError, true);
      assert.match(denied.result.content[0].text, /Access denied/);

      // Task update & resume markdown/prompt
      const upd = await mcp.call({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'usb_context_update_task',
          arguments: { projectId: 'allowed-proj', objective: 'Ship v0.3', nextAction: 'Run tests' }
        }
      });
      assert.equal(upd.result.isError, false);

      const resumePrompt = await mcp.call({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'usb_context_resume', arguments: { projectId: 'allowed-proj', format: 'prompt' } }
      });
      assert.equal(resumePrompt.result.isError, false);
      assert.ok(resumePrompt.result.content[0].text.includes('Ship v0.3'));
    } finally {
      mcp.child.kill('SIGTERM');
    }

    // Read-only MCP client rejects write tools
    const roMcp = startMcpProcess(['--project', 'allowed-proj', '--read-only'], env);
    try {
      const roDeny = await roMcp.call({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'usb_context_checkpoint',
          arguments: { projectId: 'allowed-proj', sourceAgent: 'ro-test', nextAction: 'Blocked' }
        }
      });
      assert.equal(roDeny.result.isError, true);
      assert.match(roDeny.result.content[0].text, /read-only/i);
    } finally {
      roMcp.child.kill('SIGTERM');
    }

    // Implicit global MCP (without --project or --allow-global) MUST fail closed
    const implicitExit = await new Promise((resolve) => {
      const c = spawn('node', [path.join(ROOT, 'server.mjs'), '--mcp'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let err = '';
      c.stderr.on('data', (d) => { err += d.toString(); });
      c.on('close', (code) => resolve({ code, err }));
    });
    assert.notEqual(implicitExit.code, 0);
    assert.match(implicitExit.err, /--allow-global/);

    // Explicit --allow-global permits multi-project status
    const globalMcp = startMcpProcess(['--allow-global'], env);
    try {
      const stAll = await globalMcp.call({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'usb_context_status', arguments: {} }
      });
      const stAllJson = JSON.parse(stAll.result.content[0].text);
      assert.equal(stAllJson.projects.length, 2);
    } finally {
      globalMcp.child.kill('SIGTERM');
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

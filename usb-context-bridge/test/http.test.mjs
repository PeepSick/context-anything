import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function rawHttpGet(port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c.toString(); });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('http: Host validation, Origin/CSRF protection, auth pairing, Bearer auth, CSP headers, and error safety', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-http-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const { createHttpServer } = await import(`../server.mjs?t=${Date.now()}`);
  const { server, apiToken, pairingCode } = createHttpServer({ port: 0 });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health endpoint exposes NO tokens, NO paths, NO project data
    const hRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(hRes.status, 200);
    const health = await hRes.json();
    assert.equal(health.requiresAuth, true);
    assert.equal(health.dataDir, undefined);
    assert.equal(hRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(hRes.headers.get('x-content-type-options'), 'nosniff');

    // 2. Dashboard HTML sets strict CSP nonce and never embeds secrets
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy');
    assert.ok(csp.includes("script-src 'nonce-"));
    const html = await htmlRes.text();
    assert.equal(html.includes(apiToken), false);
    assert.equal(html.includes(pairingCode), false);

    // 3. Unauthenticated API call returns 401
    const unauth = await fetch(`${baseUrl}/api/projects`);
    assert.equal(unauth.status, 401);

    // 4. DNS rebinding Host header rejected with 403
    const evilHost = await rawHttpGet(port, '/api/health', { Host: 'evil.attacker.com:4747' });
    assert.equal(evilHost.status, 403);

    // 4b. Malformed request URL must return 400 without crashing the server
    const malformedUrl = await rawHttpGet(port, '//[', { Host: `127.0.0.1:${port}` });
    assert.equal(malformedUrl.status, 400);
    const stillAlive = await fetch(`${baseUrl}/api/health`);
    assert.equal(stillAlive.status, 200);

    // 5. Cross-origin request rejected with 403
    const evilOrigin = await fetch(`${baseUrl}/api/projects`, {
      headers: { Origin: 'http://evil.com', Authorization: `Bearer ${apiToken}` }
    });
    assert.equal(evilOrigin.status, 403);

    // 6. Pairing code authenticates browser session with HttpOnly cookie + CSRF token
    const pairRes = await fetch(`${baseUrl}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairingCode })
    });
    assert.equal(pairRes.status, 200);
    const setCookie = pairRes.headers.get('set-cookie');
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Strict'));
    const cookieVal = setCookie.split(';')[0];
    const { csrfToken } = await pairRes.json();

    // Removed CSRF restore endpoint: a valid session cookie alone must not reveal the CSRF token
    const removedRestore = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: cookieVal }
    });
    assert.equal(removedRestore.status, 401);
    const removedRestoreBody = await removedRestore.json();
    assert.equal(removedRestoreBody.csrfToken, undefined);

    // Missing CSRF token rejected even with valid cookie
    const noCsrf = await fetch(`${baseUrl}/api/projects`, {
      headers: { Cookie: cookieVal }
    });
    assert.equal(noCsrf.status, 401);

    // Valid cookie + CSRF succeeds
    const createRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieVal, 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ projectId: 'http-proj', name: 'HTTP Proj' })
    });
    assert.equal(createRes.status, 201);

    // Malformed JSON handled cleanly with 400
    const badJson = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiToken}` },
      body: '{broken'
    });
    assert.equal(badJson.status, 400);

    // Non-JSON Content-Type rejected with 415
    const wrongCt = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${apiToken}` },
      body: '{}'
    });
    assert.equal(wrongCt.status, 415);

    // Logout invalidates the session cookie
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieVal, 'X-CSRF-Token': csrfToken }
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await fetch(`${baseUrl}/api/projects`, {
      headers: { Cookie: cookieVal, 'X-CSRF-Token': csrfToken }
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('cli: dashboard command serves the local dashboard and pairs with the token command', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-dash-'));
  const env = { ...process.env, USB_CONTEXT_DIR: dataDir };
  const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, 'dashboard', '--port=0', '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const output = await new Promise((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => reject(new Error('dashboard did not start: ' + text)), 15000);
      child.stdout.on('data', (c) => {
        text += c.toString();
        if (text.includes('pairing code')) { clearTimeout(timer); resolve(text); }
      });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error('dashboard exited ' + code + ': ' + text)); });
    });
    const port = Number(output.match(/127\.0\.0\.1:(\d+)/)[1]);
    assert.match(output, new RegExp('context-anything token --port ' + port));
    const health = await rawHttpGet(port, '/api/health');
    assert.equal(health.status, 200);
    const token = execFileSync(process.execPath, [cli, 'token', '--port', String(port), '--json'], { env, encoding: 'utf8' });
    assert.match(token, /pairingCode/);
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('http: dashboard launch ticket pairs exactly once', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-launch-'));
  process.env.USB_CONTEXT_DIR = dataDir;
  const { createHttpServer } = await import(`../server.mjs?t=${Date.now()}`);
  const { server, createLaunchUrl } = createHttpServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const code = new URL(createLaunchUrl(server.address().port)).hash.replace('#launch=', '');
    const pair = (value) => fetch(`${base}/api/auth/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ code: value }) });
    assert.equal((await pair('0'.repeat(48))).status, 401);
    assert.equal((await pair(code)).status, 200);
    assert.equal((await pair(code)).status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

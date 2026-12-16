import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('platforms: separate windsurf/continue, no placeholder paths, TOML/JSON backup & rollback, JSONC comment safety, managed rules', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-plat-'));
  const origCwd = process.cwd();
  process.env.USB_CONTEXT_DIR = path.join(tmp, 'data');
  const plat = await import(`../lib/platforms.mjs?t=${Date.now()}`);

  try {
    process.chdir(tmp);
    const defs = plat.getPlatformDefinitions('/abs/server.mjs');
    assert.ok(defs.windsurf);
    assert.ok(defs.continue);
    assert.notEqual(defs.windsurf.globalPath, defs.continue.globalPath);
    for (const def of Object.values(defs)) {
      if (def.globalPath) assert.equal(def.globalPath.startsWith('('), false, `Placeholder path in ${def.id}`);
      if (def.projectPath) assert.equal(def.projectPath.startsWith('('), false, `Placeholder projectPath in ${def.id}`);
    }

    // Require explicit projectId or allowGlobal when applying MCP config
    assert.throws(
      () => plat.applyPlatformSetup('codex', '/abs/server.mjs', { projectScope: true }),
      /--allow-global/
    );
    assert.equal(defs['claude-code'].hooksImplemented, false);
    assert.match(defs['claude-code'].hooksNote, /NOT installed or verified/i);

    // TOML config apply + verify + rollback preserves unrelated settings
    const codexDir = path.join(tmp, '.codex');
    fs.mkdirSync(codexDir);
    const codexToml = path.join(codexDir, 'config.toml');
    const originalToml = 'model = "gpt-5"\n# User comment\n';
    fs.writeFileSync(codexToml, originalToml, 'utf8');

    const applyRes = plat.applyPlatformSetup('codex', '/abs/server.mjs', { projectScope: true, projectId: 'demo' });
    assert.equal(applyRes.applied, true);
    const modifiedToml = fs.readFileSync(codexToml, 'utf8');
    assert.ok(modifiedToml.includes('model = "gpt-5"'));
    assert.ok(modifiedToml.includes('[mcp_servers.usb-context-bridge]'));
    assert.ok(modifiedToml.includes('"--project", "demo"'));

    const verRes = plat.verifyPlatformSetup('codex', '/abs/server.mjs', { projectScope: true });
    assert.equal(verRes.configured, true);

    plat.rollbackPlatformSetup('codex');
    assert.equal(fs.readFileSync(codexToml, 'utf8'), originalToml);

    // JSONC with comments refuses silent corruption
    const cursorDir = path.join(tmp, '.cursor');
    fs.mkdirSync(cursorDir);
    fs.writeFileSync(path.join(cursorDir, 'mcp.json'), '{\n  // user comment\n  "mcpServers": {}\n}\n', 'utf8');
    assert.throws(
      () => plat.applyPlatformSetup('cursor', '/abs/server.mjs', { projectScope: true, projectId: 'demo' }),
      /JSONC comments/
    );

    // Managed rules block idempotency & clean removal
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), '# Existing Project Rules\nKeep tests green.\n', 'utf8');
    plat.applyRulesSetup({ projectId: 'demo' });
    plat.applyRulesSetup({ projectId: 'demo' }); // Second call must not duplicate
    const agentsMd = fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8');
    assert.equal(agentsMd.match(/USB_CONTEXT_BRIDGE_MANAGED_START/g).length, 1);
    assert.ok(agentsMd.includes('# Existing Project Rules'));
    plat.removeRulesSetup();
    const cleaned = fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8');
    assert.equal(cleaned.includes('USB_CONTEXT_BRIDGE_MANAGED_START'), false);
    assert.ok(cleaned.includes('# Existing Project Rules'));
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('dashboard: enforces zero inline handlers, zero dynamic innerHTML, Web Crypto SHA-256, English default, and sessionStorage CSRF on refresh', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.equal(/\sonclick=|\sonchange=|\sonsubmit=/i.test(html), false, 'Inline event handlers must not exist');
  assert.equal(/\.innerHTML\s*=/.test(html), false, 'Dynamic innerHTML assignment must not exist');
  assert.ok(html.includes('crypto.subtle.digest'));
  assert.ok(html.includes('UNVERIFIED'));
  assert.ok(html.includes('<html lang="en">'));
  assert.ok(html.includes('sessionStorage.getItem(CSRF_STORAGE_KEY)'));
  assert.ok(html.includes('sessionStorage.setItem(CSRF_STORAGE_KEY, token)'));
  assert.equal(html.includes('/api/auth/session'), false, 'CSRF restore endpoint must not be called');
});

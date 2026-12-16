import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const PROHIBITED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const MAX_JSON_BYTES = 5 * 1024 * 1024; // 5 MB project/package ceiling
export const MAX_NESTING_DEPTH = 16;
export const MAX_STRING_LENGTH = 200_000;

export function getDataDir() {
  // USB_CONTEXT_* remains the primary legacy-compatible name; CONTEXT_ANYTHING_DIR is an alias when unset.
  return path.resolve(process.env.USB_CONTEXT_DIR || process.env.CONTEXT_ANYTHING_DIR || path.join(os.homedir(), '.usb-context-bridge'));
}

export function getPaths() {
  const dataDir = getDataDir();
  return {
    dataDir,
    projectsDir: path.join(dataDir, 'projects'),
    locksDir: path.join(dataDir, 'locks'),
    backupsDir: path.join(dataDir, 'backups'),
    configBackupsDir: path.join(dataDir, 'config-backups'),
    runtimeDir: path.join(dataDir, 'runtime'),
    securityConfigPath: path.join(dataDir, 'security.json')
  };
}

export function isPathWithinOrEqual(targetPath, baseDir) {
  const rel = path.relative(baseDir, targetPath);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function getTrustedRootFor(targetPath) {
  const roots = [];
  const addRoot = (candidate) => {
    if (!candidate) return;
    try {
      const resolved = path.resolve(candidate);
      if (!roots.includes(resolved)) roots.push(resolved);
    } catch {
      // Ignore malformed platform paths.
    }
  };
  const addWithRealPath = (candidate) => {
    if (!candidate) return;
    addRoot(candidate);
    try {
      addRoot(fs.realpathSync(candidate));
    } catch {
      // The root may not exist on this platform.
    }
  };

  addWithRealPath(os.homedir());
  addWithRealPath(os.tmpdir());
  if (process.platform !== 'win32') {
    // Common OS-level temp/system roots (notably /tmp and /var on macOS) may be symlinks owned by the OS.
    for (const candidate of ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/etc', '/private/etc']) {
      if (fs.existsSync(candidate)) addWithRealPath(candidate);
    }
  }

  let best = null;
  for (const root of roots) {
    if (!isPathWithinOrEqual(targetPath, root)) continue;
    // Pick the most specific trusted root so every component below it is still checked.
    if (!best || root.length > best.length) best = root;
  }
  if (best) return best;

  const dataDir = getDataDir();
  if (isPathWithinOrEqual(targetPath, dataDir)) {
    // Trust the configured parent, then validate the data dir itself and every descendant.
    return path.dirname(dataDir);
  }
  return null;
}

function rejectSymlinkAt(p) {
  // Windows can transiently report EPERM/EACCES while another process
  // deletes a lock file during the symlink-chain check. Retry briefly; a
  // vanished file (ENOENT) is safe because it cannot be opened later as a
  // symlink target, persistent errors still fail closed.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) {
        throw new Error(`Security error: symbolic link rejected at path "${p}".`);
      }
      return;
    } catch (err) {
      if (err.code === 'ENOENT') return;
      const transientWindows = process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES');
      if (transientWindows && attempt < 5) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        continue;
      }
      throw err;
    }
  }
}

export function assertNoSymlinkInChain(targetPath, stopAtDir = null) {
  const resolved = path.resolve(targetPath);
  const stopResolved = stopAtDir ? path.resolve(stopAtDir) : null;
  if (stopResolved) {
    const parts = [];
    let cur = resolved;
    while (true) {
      parts.unshift(cur);
      if (cur === stopResolved) break;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    for (const p of parts) rejectSymlinkAt(p);
    return;
  }

  const trustedRoot = getTrustedRootFor(resolved);
  if (!trustedRoot) {
    const parts = [];
    let cur = resolved;
    while (true) {
      parts.unshift(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    for (const p of parts) rejectSymlinkAt(p);
    return;
  }

  // Trusted OS prefixes (for example /var and /tmp on macOS) may contain symlink
  // ancestors; validate every component below the trusted root, including the target.
  let cur = trustedRoot;
  const rel = path.relative(trustedRoot, resolved);
  for (const segment of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, segment);
    rejectSymlinkAt(cur);
  }
}

export function ensurePrivateDir(dirPath) {
  assertNoSymlinkInChain(dirPath);
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // Best-effort on filesystems without POSIX permissions
    }
  }
  const st = fs.lstatSync(dirPath);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Invalid directory object at "${dirPath}".`);
  }
}

export function ensureDirs() {
  const p = getPaths();
  ensurePrivateDir(p.dataDir);
  ensurePrivateDir(p.projectsDir);
  ensurePrivateDir(p.locksDir);
  ensurePrivateDir(p.backupsDir);
  ensurePrivateDir(p.configBackupsDir);
  ensurePrivateDir(p.runtimeDir);
  return p;
}

export function validateProjectId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) {
    throw new Error('Invalid projectId. Use 1-64 alphanumeric, "-" or "_" characters starting with alphanumeric.');
  }
  if (PROHIBITED_KEYS.has(id)) {
    throw new Error('Prohibited projectId.');
  }
  return id;
}

export function slugifyId(name) {
  const slug = String(name || 'project')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug && /^[a-z0-9]/.test(slug) ? slug : `proj-${Date.now()}`;
}

export function safePathWithin(baseDir, fileName) {
  const baseResolved = path.resolve(baseDir);
  const resolved = path.resolve(baseResolved, fileName);
  if (!resolved.startsWith(baseResolved + path.sep)) {
    throw new Error('Path traversal blocked.');
  }
  assertNoSymlinkInChain(resolved, baseResolved);
  if (fs.existsSync(baseResolved)) {
    const realBase = fs.realpathSync(baseResolved);
    const parentDir = path.dirname(resolved);
    if (fs.existsSync(parentDir)) {
      const realParent = fs.realpathSync(parentDir);
      if (realParent !== realBase && !realParent.startsWith(realBase + path.sep)) {
        throw new Error('Realpath escape blocked.');
      }
    }
  }
  return resolved;
}

export function projectFilePath(projectId) {
  const safeId = validateProjectId(projectId);
  const { projectsDir } = getPaths();
  return safePathWithin(projectsDir, `${safeId}.json`);
}

export function readFileBounded(filePath, maxBytes = MAX_JSON_BYTES) {
  assertNoSymlinkInChain(filePath);
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error('Expected a regular file (symlinks and special files are rejected).');
  }
  if (st.size > maxBytes) {
    throw new Error(`File exceeds maximum allowed size (${maxBytes} bytes).`);
  }
  return fs.readFileSync(filePath, 'utf8');
}

export function safeJsonParse(rawText, { maxBytes = MAX_JSON_BYTES, maxDepth = MAX_NESTING_DEPTH } = {}) {
  if (typeof rawText !== 'string') {
    throw new Error('JSON input must be a string.');
  }
  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    throw new Error(`JSON payload exceeds maximum size (${maxBytes} bytes).`);
  }
  const parsed = JSON.parse(rawText);
  return sanitizeParsedValue(parsed, maxDepth, 0);
}

export function sanitizeParsedValue(value, maxDepth = MAX_NESTING_DEPTH, depth = 0) {
  if (depth > maxDepth) {
    throw new Error(`JSON exceeds maximum nesting depth (${maxDepth}).`);
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error('Non-finite numbers are not allowed.');
    }
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > MAX_STRING_LENGTH) {
      throw new Error(`String value exceeds maximum length (${MAX_STRING_LENGTH}).`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeParsedValue(item, maxDepth, depth + 1));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const key of Object.keys(value)) {
      if (PROHIBITED_KEYS.has(key)) {
        throw new Error(`Prohibited prototype-pollution key detected: "${key}".`);
      }
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      clean[key] = sanitizeParsedValue(value[key], maxDepth, depth + 1);
    }
    return clean;
  }
  throw new Error(`Unsupported value type: ${typeof value}`);
}

function nearestCanonicalPath(targetPath) {
  let current = path.resolve(String(targetPath));
  const tail = [];
  while (true) {
    try {
      const real = fs.realpathSync.native ? fs.realpathSync.native(current) : fs.realpathSync(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (err) {
      if (['ENOENT', 'ENOTDIR', 'EINVAL'].includes(err.code)) {
        const parent = path.dirname(current);
        if (parent === current) return path.resolve(String(targetPath));
        tail.push(path.basename(current));
        current = parent;
        continue;
      }
      return path.resolve(String(targetPath));
    }
  }
}

function containmentVariants(rawPath) {
  const resolved = path.resolve(String(rawPath));
  const variants = [resolved, nearestCanonicalPath(resolved)];
  if (process.platform === 'win32') {
    const drive = resolved.slice(0, 2);
    const rest = resolved.slice(2);
    const adsColon = rest.indexOf(':');
    if (adsColon >= 0) {
      const base = path.resolve(`${drive}${rest.slice(0, adsColon)}`);
      variants.push(base, nearestCanonicalPath(base));
    }
    const trimmedSegments = resolved.split(path.sep).map((seg, idx) => (idx === 0 ? seg : seg.replace(/[. ]+$/g, '')));
    const trimmed = path.resolve(trimmedSegments.join(path.sep));
    variants.push(trimmed, nearestCanonicalPath(trimmed));
  }
  return [...new Set(variants)];
}

function containmentWithin(targetVariant, baseVariant) {
  const t = process.platform === 'win32' ? targetVariant.toLowerCase() : targetVariant;
  const b = process.platform === 'win32' ? baseVariant.toLowerCase() : baseVariant;
  return isPathWithinOrEqual(t, b);
}

function hasHardlinkToStore(targetResolved, dataDir) {
  try {
    if (!fs.existsSync(targetResolved)) return false;
    const st = fs.statSync(targetResolved, { bigint: true });
    if (!st.isFile()) return false;
    if (st.nlink !== undefined && st.nlink !== null && Number(st.nlink) <= 1) return false;
    const stack = [dataDir];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!entry.isFile()) continue;
        try {
          const sst = fs.statSync(full, { bigint: true });
          if (sst.dev === st.dev && sst.ino === st.ino) return true;
        } catch {
          // Ignore races/vanished files while scanning for hardlinks.
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function assertOutputPathAllowed(targetPath, { force = false } = {}) {
  const rawTarget = String(targetPath);
  if (process.platform === 'win32' && (/^\\\\/.test(rawTarget) || /^\/\//.test(rawTarget))) {
    const err = new Error(`Refusing to write to a UNC/device path on Windows: ${rawTarget}. Choose a local destination path.`);
    err.code = 'OUTPUT_PATH_FORBIDDEN';
    throw err;
  }
  const resolved = path.resolve(rawTarget);
  const dataDir = getDataDir();
  const targetVariants = containmentVariants(resolved);
  const dataVariants = containmentVariants(dataDir);
  for (const tv of targetVariants) {
    for (const dv of dataVariants) {
      if (containmentWithin(tv, dv)) {
        const err = new Error(`Refusing to write output inside the Context Anything data store: ${resolved}. Choose a destination outside ${dataDir}.`);
        err.code = 'OUTPUT_PATH_FORBIDDEN';
        throw err;
      }
    }
  }
  if (hasHardlinkToStore(resolved, dataDir)) {
    const err = new Error('Refusing to overwrite a hardlink that shares storage with the Context Anything data store.');
    err.code = 'OUTPUT_PATH_FORBIDDEN';
    throw err;
  }
  if (fs.existsSync(resolved)) {
    const lst = fs.lstatSync(resolved);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      const err = new Error(`Refusing to overwrite non-regular file or symlink: ${resolved}`);
      err.code = 'OUTPUT_PATH_FORBIDDEN';
      throw err;
    }
    if (!force) {
      const err = new Error(`Refusing to overwrite existing file without --force: ${resolved}`);
      err.code = 'OUTPUT_EXISTS';
      throw err;
    }
  }
  return resolved;
}

export function writeGuardedOutput(targetPath, content, { force = false, mode = 0o600 } = {}) {
  const target = assertOutputPathAllowed(targetPath, { force });
  atomicWriteFile(target, content, mode, {
    beforeRename: () => {
      assertOutputPathAllowed(target, { force });
    }
  });
  return target;
}

export function atomicWriteFile(filePath, content, mode = 0o600, { beforeRename = null } = {}) {
  const dir = path.dirname(filePath);
  ensurePrivateDir(dir);
  assertNoSymlinkInChain(filePath);
  if (fs.existsSync(filePath)) {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Refusing to overwrite non-regular file: ${filePath}`);
    }
  }
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (typeof beforeRename === 'function') {
    try {
      beforeRename();
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Best-effort temp cleanup
      }
      throw err;
    }
  }
  let renameError = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      fs.renameSync(tmp, filePath);
      renameError = null;
      break;
    } catch (err) {
      renameError = err;
      const retryable = process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(err.code);
      if (!retryable || attempt === 5) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (attempt + 1));
    }
  }
  if (renameError) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Best-effort temp cleanup
    }
    throw renameError;
  }
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // Best-effort
    }
  }
}

export function atomicWriteJson(filePath, data) {
  const serialized = JSON.stringify(data, null, 2) + '\n';
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > MAX_JSON_BYTES) {
    const err = new Error(`Refusing to write ${bytes} bytes: JSON size limit is ${MAX_JSON_BYTES} bytes (5 MB). Existing data was not modified.`);
    err.code = 'PAYLOAD_TOO_LARGE';
    throw err;
  }
  atomicWriteFile(filePath, serialized, 0o600);
}

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

export function sha256Canonical(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalize(obj)), 'utf8').digest('hex');
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export const SECRET_RULES = [
  { name: 'OpenAI Key', regex: /\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: 'Anthropic Key', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'GitHub Token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'GitLab Token', regex: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'AWS Access Key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'AWS Secret Key Assignment', regex: /\bAWS_SECRET_ACCESS_KEY\s*[:=]\s*["']?[A-Za-z0-9/+=]{30,}["']?/i },
  { name: 'Slack Token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Stripe Secret Key', regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { name: 'npm Token', regex: /\bnpm_[A-Za-z0-9]{30,}\b/ },
  { name: 'Private Key Block', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: 'Database URI Password', regex: /\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/[^:\s/@]+:[^@\s]+@/i },
  { name: 'URL Embedded Credentials', regex: /\bhttps?:\/\/[^:\s/@]+:[^@\s]{4,}@[^\s/]+/i },
  { name: 'Bearer Token / JWT', regex: /\bBearer\s+[A-Za-z0-9\-_]{12,}(?:\.[A-Za-z0-9\-_]+){0,2}\b/i },
  { name: 'Standalone JWT', regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
  { name: 'Basic Auth Header', regex: /\bAuthorization\s*:\s*Basic\s+[A-Za-z0-9+/=]{8,}\b/i },
  { name: 'Session Cookie Header', regex: /\b(?:Cookie|Set-Cookie)\s*:\s*[^;\n]*(?:session|sid|token|auth|jwt)=[A-Za-z0-9%._-]{12,}/i },
  { name: 'Env Secret Assignment', regex: /\b(?:API_KEY|SECRET_KEY|CLIENT_SECRET|OAUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|DB_PASSWORD|DATABASE_PASSWORD|PASSWORD|AUTH_TOKEN|SESSION_SECRET|WEBHOOK_SECRET)\s*[:=]\s*["']?[A-Za-z0-9_/+=-]{8,}["']?/i },
  { name: 'Recovery Seed Phrase', regex: /\b(?:seed\s+phrase|mnemonic|recovery\s+phrase)\s*[:=]\s*(?:[a-z]{3,12}\s+){11,23}[a-z]{3,12}\b/i }
];

const SENSITIVE_KEY_NAME_REGEX = /^(?:password|passwd|secret|api_?key|access_?token|refresh_?token|auth_?token|private_?key|client_?secret|session_?cookie|cookie|credentials|recovery_?phrase|mnemonic)$/i;

export function loadUserSecurityConfig() {
  const { securityConfigPath } = getPaths();
  if (!fs.existsSync(securityConfigPath)) {
    return { extraPatterns: [], excludedFields: [] };
  }
  try {
    const raw = readFileBounded(securityConfigPath, 256 * 1024);
    const parsed = safeJsonParse(raw, { maxBytes: 256 * 1024, maxDepth: 6 });
    const extraPatterns = Array.isArray(parsed.extraPatterns)
      ? parsed.extraPatterns
          .filter((p) => p && typeof p.name === 'string' && typeof p.pattern === 'string')
          .map((p) => ({ name: p.name, regex: new RegExp(p.pattern, p.flags || '') }))
      : [];
    const excludedFields = Array.isArray(parsed.excludedFields)
      ? parsed.excludedFields.filter((f) => typeof f === 'string')
      : [];
    return { extraPatterns, excludedFields };
  } catch {
    return { extraPatterns: [], excludedFields: [] };
  }
}

export function scanForSecrets(value, fieldPath = 'root', findings = [], options = null) {
  const cfg = options || loadUserSecurityConfig();
  const excluded = new Set(cfg.excludedFields || []);
  if (excluded.has(fieldPath)) return findings;

  const rules = cfg.extraPatterns?.length ? [...SECRET_RULES, ...cfg.extraPatterns] : SECRET_RULES;

  if (typeof value === 'string') {
    for (const rule of rules) {
      if (rule.regex.test(value)) {
        findings.push({ field: fieldPath, rule: rule.name });
      }
    }
  } else if (Array.isArray(value)) {
    for (let idx = 0; idx < value.length; idx++) {
      scanForSecrets(value[idx], `${fieldPath}[${idx}]`, findings, cfg);
    }
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = `${fieldPath}.${k}`;
      if (excluded.has(nextPath) || excluded.has(k)) continue;
      if (SENSITIVE_KEY_NAME_REGEX.test(k) && typeof v === 'string' && v.trim().length >= 4) {
        findings.push({ field: nextPath, rule: 'Sensitive Object Key' });
      }
      scanForSecrets(v, nextPath, findings, cfg);
    }
  }
  return findings;
}

export function formatSecretBlockError(contextLabel, findings) {
  const summary = findings.map((f) => `${f.rule}@${f.field}`).join(', ');
  const err = new Error(
    `Secret protection blocked ${contextLabel}: detected ${findings.length} potential secret(s) (${summary}). ` +
    `Remove credentials or replace with environment variable placeholders before saving or exporting. Note: pattern detection reduces risk but does not guarantee detection of all secret formats.`
  );
  err.code = 'SECRET_DETECTED';
  err.findings = findings.map((f) => ({ field: f.field, rule: f.rule }));
  return err;
}

export function assertNoSecrets(value, contextLabel = 'operation', options = null) {
  const findings = scanForSecrets(value, 'root', [], options);
  if (findings.length > 0) {
    throw formatSecretBlockError(contextLabel, findings);
  }
}

export function redactTextSecrets(text) {
  if (typeof text !== 'string') return '';
  let out = text;
  for (const rule of SECRET_RULES) {
    const g = new RegExp(rule.regex.source, rule.regex.flags.includes('g') ? rule.regex.flags : rule.regex.flags + 'g');
    out = out.replace(g, `[REDACTED:${rule.name}]`);
  }
  return out;
}

export function sanitizeRemoteUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    if (u.username || u.password) {
      u.username = '';
      u.password = '';
    }
    return u.toString();
  } catch {
    // Handle SCP-style git@github.com:org/repo.git safely
    return trimmed.replace(/\/\/[^:@/\s]+:[^@/\s]+@/, '//');
  }
}

export function encryptPortableBackup(payloadObj, password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Encryption password must be at least 8 characters.');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payloadObj, null, 2), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    encryptedFormat: 'usb-context-bridge-enc-v1',
    kdf: { algorithm: 'scrypt', N: 16384, r: 8, p: 1, keyLen: 32, salt: salt.toString('base64') },
    cipher: { algorithm: 'aes-256-gcm', iv: iv.toString('base64'), authTag: authTag.toString('base64') },
    createdAt: new Date().toISOString(),
    ciphertext: ciphertext.toString('base64')
  };
}

export function decryptPortableBackup(envelope, password) {
  if (!envelope || envelope.encryptedFormat !== 'usb-context-bridge-enc-v1') {
    throw new Error('Unsupported encrypted backup format.');
  }
  if (typeof password !== 'string' || !password.length) {
    throw new Error('Decryption password is required.');
  }
  const salt = Buffer.from(envelope.kdf?.salt || '', 'base64');
  const iv = Buffer.from(envelope.cipher?.iv || '', 'base64');
  const authTag = Buffer.from(envelope.cipher?.authTag || '', 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext || '', 'base64');
  const key = crypto.scryptSync(password, salt, 32, {
    N: Number(envelope.kdf?.N || 16384),
    r: Number(envelope.kdf?.r || 8),
    p: Number(envelope.kdf?.p || 1)
  });
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return safeJsonParse(plaintext);
}

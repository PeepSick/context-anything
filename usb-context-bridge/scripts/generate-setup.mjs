#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_SETUP = path.resolve(ROOT_DIR, '..', 'setup.mjs');

const BUNDLE_FILES = [
  'package.json',
  'core.mjs',
  'cli.mjs',
  'server.mjs',
  'index.html',
  'lib/security.mjs',
  'lib/lock.mjs',
  'lib/schema.mjs',
  'lib/git.mjs',
  'lib/compaction.mjs',
  'lib/items.mjs',
  'lib/context-metrics.mjs',
  'lib/platforms.mjs',
  'LICENSE',
  'README.md',
  'README.tr.md',
  'USAGE.md',
  'SECURITY.md',
  'CHANGELOG.md',
  'PLATFORMS.md',
  'THREAT_MODEL.md',
  'RECOVERY.md',
  'CONTRACT.md'
];

const INSTALLER_HEADER = `#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const START_LINE_RE = /^\\/\\*__USB_BUNDLE_START_V3__\\r?$/gm;
const END_LINE_RE = /^__USB_BUNDLE_END_V3__\\*\\/\\r?$/gm;

function parseCliArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const n = argv[i + 1];
      if (n !== undefined && !n.startsWith('--')) {
        flags[k] = n;
        i++;
      } else {
        flags[k] = true;
      }
    }
  }
  return flags;
}

function validateRelativeBundlePath(entryName) {
  if (!entryName || typeof entryName !== 'string') {
    throw new Error('Malformed bundle entry: empty filename.');
  }
  if (entryName.includes('\\0') || entryName.includes('\\\\')) {
    throw new Error(\`Invalid characters in bundle entry: "\${entryName}".\`);
  }
  if (entryName.startsWith('/') || /^[a-zA-Z]:/.test(entryName) || path.isAbsolute(entryName)) {
    throw new Error(\`Absolute path rejected in bundle: "\${entryName}".\`);
  }
  const segments = entryName.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error(\`Directory traversal or malformed path rejected: "\${entryName}".\`);
  }
  return segments.join('/');
}

function trustedOsRootFor(targetPath) {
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
      // Root may not exist on this platform.
    }
  };
  addWithRealPath(os.homedir());
  addWithRealPath(os.tmpdir());
  if (process.platform !== 'win32') {
    for (const candidate of ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/etc', '/private/etc']) {
      if (fs.existsSync(candidate)) addWithRealPath(candidate);
    }
  }
  let best = null;
  for (const root of roots) {
    const rel = path.relative(root, targetPath);
    if (rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))) {
      if (!best || root.length > best.length) best = root;
    }
  }
  return best;
}

function assertNoSymlinkTarget(targetPath) {
  const resolved = path.resolve(targetPath);
  const trustedRoot = trustedOsRootFor(resolved);
  if (trustedRoot) {
    // OS-owned symlink ancestors (for example /var and /tmp on macOS) are trusted;
    // validate every component below the trusted root, including the destination.
    let cur = trustedRoot;
    const rel = path.relative(trustedRoot, resolved);
    for (const segment of rel.split(path.sep).filter(Boolean)) {
      cur = path.join(cur, segment);
      if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
        throw new Error(\`Symlink rejected along path: "\${cur}".\`);
      }
    }
    return;
  }
  let cur = resolved;
  while (true) {
    if (fs.existsSync(cur)) {
      if (fs.lstatSync(cur).isSymbolicLink()) {
        throw new Error(\`Symlink rejected along path: "\${cur}".\`);
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
}

export function parseAndValidateBundle(sourceText) {
  const startMatches = [...sourceText.matchAll(START_LINE_RE)];
  const endMatches = [...sourceText.matchAll(END_LINE_RE)];
  if (startMatches.length === 0 || endMatches.length === 0) {
    throw new Error('Bundle markers missing. Ensure the complete setup.mjs file was downloaded.');
  }
  if (startMatches.length > 1 || endMatches.length > 1) {
    throw new Error('Duplicate bundle markers detected. Refusing to extract ambiguous bundle.');
  }
  const startPos = startMatches[0].index + startMatches[0][0].length;
  const endPos = endMatches[0].index;
  if (endPos <= startPos) {
    throw new Error('Malformed bundle marker order.');
  }

  const bundle = sourceText.slice(startPos, endPos);
  const parts = bundle.split(/\\r?\\n===FILE: ([^\\r\\n=]+)===(?:\\r?\\n)/);
  if (parts.length < 3) {
    throw new Error('Bundle contains no valid file entries.');
  }

  const seen = new Set();
  const entries = [];
  let manifest = null;

  for (let i = 1; i < parts.length; i += 2) {
    const rawName = parts[i].trim();
    const body = parts[i + 1];
    if (body === undefined) {
      throw new Error(\`Malformed entry for "\${rawName}".\`);
    }
    const content = body.replace(/^\\r?\\n/, '').trimEnd() + '\\n';
    if (rawName === '__MANIFEST__.json') {
      manifest = JSON.parse(content);
      continue;
    }
    const safeRel = validateRelativeBundlePath(rawName);
    if (seen.has(safeRel)) {
      throw new Error(\`Duplicate file entry in bundle: "\${safeRel}".\`);
    }
    seen.add(safeRel);
    entries.push({ filename: safeRel, content });
  }

  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Bundle integrity manifest (__MANIFEST__.json) is missing.');
  }
  for (const entry of entries) {
    const expectedHash = manifest[entry.filename];
    if (!expectedHash) {
      throw new Error(\`File "\${entry.filename}" missing from bundle manifest.\`);
    }
    const actualHash = crypto.createHash('sha256').update(entry.content, 'utf8').digest('hex');
    if (actualHash !== expectedHash) {
      throw new Error(\`SHA-256 mismatch for "\${entry.filename}".\`);
    }
  }
  return { entries, manifest };
}

export function extractBundle(sourceText, {
  targetDir = path.resolve('context-anything'),
  force = false,
  upgrade = false,
  dryRun = false,
  createZip = true,
  zipCommand = null
} = {}) {
  const { entries } = parseAndValidateBundle(sourceText);
  const destDir = path.resolve(targetDir);
  assertNoSymlinkTarget(destDir);

  const exists = fs.existsSync(destDir);
  if (exists) {
    const st = fs.lstatSync(destDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(\`Target path is not a regular directory: \${destDir}\`);
    }
    const existingFiles = fs.readdirSync(destDir);
    if (existingFiles.length > 0 && !force && !upgrade) {
      const err = new Error(
        \`Destination directory "\${destDir}" already exists and is not empty. Pass --upgrade or --force to overwrite.\`
      );
      err.code = 'DEST_EXISTS';
      throw err;
    }
  }

  if (dryRun) {
    return { dryRun: true, destDir, fileCount: entries.length, files: entries.map((e) => e.filename) };
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxa-stage-'));
  try {
    for (const entry of entries) {
      const stagedFile = path.resolve(stageDir, entry.filename);
      if (!stagedFile.startsWith(stageDir + path.sep)) {
        throw new Error(\`Staging path escape blocked for "\${entry.filename}".\`);
      }
      fs.mkdirSync(path.dirname(stagedFile), { recursive: true });
      fs.writeFileSync(stagedFile, entry.content, 'utf8');
    }

    fs.mkdirSync(destDir, { recursive: true });
    for (const entry of entries) {
      const src = path.join(stageDir, entry.filename);
      const dst = path.resolve(destDir, entry.filename);
      if (!dst.startsWith(destDir + path.sep)) {
        throw new Error(\`Destination path escape blocked for "\${entry.filename}".\`);
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (fs.existsSync(dst) && fs.lstatSync(dst).isSymbolicLink()) {
        throw new Error(\`Refusing to overwrite symlink at "\${dst}".\`);
      }
      fs.copyFileSync(src, dst);
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  let zipResult = { created: false, path: null, reason: 'skipped' };
  if (createZip) {
    const zipPath = \`\${destDir}.zip\`;
    try {
      if (process.platform === 'win32' && !zipCommand) {
        const psScript = \`Compress-Archive -LiteralPath '\${destDir.replace(/'/g, "''")}' -DestinationPath '\${zipPath.replace(/'/g, "''")}' -Force\`;
        const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
        execFileSync('powershell', ['-NoProfile', '-EncodedCommand', encoded], { stdio: 'ignore' });
      } else {
        const bin = zipCommand || 'zip';
        execFileSync(bin, ['-rq', zipPath, path.basename(destDir)], {
          cwd: path.dirname(destDir),
          stdio: 'ignore'
        });
      }
      if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0) {
        zipResult = { created: true, path: zipPath };
      } else {
        zipResult = { created: false, path: null, reason: 'Archive verification failed' };
      }
    } catch {
      zipResult = { created: false, path: null, reason: 'zip utility unavailable' };
    }
  }

  return { dryRun: false, destDir, fileCount: entries.length, zip: zipResult };
}

async function runCli() {
  const flags = parseCliArgs(process.argv.slice(2));
  const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const targetDir = path.resolve(flags.dir || 'context-anything');
  let force = Boolean(flags.force);
  let upgrade = Boolean(flags.upgrade);

  if (!force && !upgrade && !flags['dry-run'] && fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0 && process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ans = await new Promise((r) => rl.question(\`Directory "\${targetDir}" already exists. Upgrade/overwrite files? (y/N): \`, r));
    rl.close();
    if (/^y(es)?$/i.test(ans.trim())) upgrade = true;
  }

  const res = extractBundle(self, {
    targetDir,
    force,
    upgrade,
    dryRun: Boolean(flags['dry-run']),
    createZip: !flags['no-zip']
  });

  if (res.dryRun) {
    console.log(\`[DRY-RUN] Verified \${res.fileCount} files for extraction to: \${res.destDir}\`);
    return;
  }
  console.log(\`Extracted \${res.fileCount} verified files to: \${res.destDir}\`);
  if (res.zip.created) console.log(\`ZIP archive verified: \${res.zip.path}\`);
  else console.log(\`ZIP not created (\${res.zip.reason}); directory is ready to use.\`);
  console.log(\`\\nNext steps:\\n  cd "\${res.destDir}"\\n  node cli.mjs doctor\\n  node server.mjs\`);
}

// Compare real paths: argv[1] keeps symlinks (e.g. /tmp on macOS) while import.meta.url resolves them.
function realPathOrSelf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}
const isDirect = process.argv[1] && realPathOrSelf(process.argv[1]) === realPathOrSelf(fileURLToPath(import.meta.url));
if (isDirect) {
  runCli().catch((err) => {
    console.error(\`Setup error: \${err.message}\`);
    process.exit(1);
  });
}
`;

function generateSetup() {
  const manifest = {};
  const chunks = [];
  for (const rel of BUNDLE_FILES) {
    const full = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing bundle source file: ${rel}`);
    }
    const content = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n').trimEnd() + '\n';
    manifest[rel] = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
    chunks.push(`===FILE: ${rel}===\n${content}`);
  }
  const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
  chunks.unshift(`===FILE: __MANIFEST__.json===\n${manifestJson}`);

  const fullOutput =
    INSTALLER_HEADER +
    '\n/*__USB_BUNDLE_START_V3__\n' +
    chunks.join('\n') +
    '\n__USB_BUNDLE_END_V3__*/\n';

  fs.writeFileSync(OUT_SETUP, fullOutput, 'utf8');
  const setupHash = crypto.createHash('sha256').update(fullOutput, 'utf8').digest('hex');
  console.log(`Generated ${OUT_SETUP} (${BUNDLE_FILES.length} files, sha256=${setupHash})`);
}

generateSetup();

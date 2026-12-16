#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

async function measure() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-ctx-bench-'));
  process.env.USB_CONTEXT_DIR = tempDir;
  const core = await import('../core.mjs');

  const results = {
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus().length
    },
    timingsMs: {},
    sizesBytes: {}
  };

  try {
    // 1. Cold CLI startup
    const tCli0 = performance.now();
    execFileSync('node', [path.join(ROOT_DIR, 'cli.mjs'), '--version'], {
      env: { ...process.env, USB_CONTEXT_DIR: tempDir },
      stdio: 'ignore'
    });
    results.timingsMs.coldCliVersion = Number((performance.now() - tCli0).toFixed(2));

    // 2. Single project create, 50 decisions, 50 checkpoints, export, import
    const tCreate0 = performance.now();
    core.createProject({ projectId: 'bench-main', name: 'Bench Main', stack: 'Node.js' });
    results.timingsMs.createProject = Number((performance.now() - tCreate0).toFixed(2));

    for (let i = 0; i < 50; i++) {
      core.recordDecision('bench-main', {
        summary: `Decision ${i}`,
        selectedApproach: `Approach ${i}`,
        rationale: `Rationale ${i}`,
        critical: i < 3,
        autoCheckpoint: false
      });
    }

    const tCp0 = performance.now();
    for (let i = 0; i < 50; i++) {
      core.createCheckpoint('bench-main', { sourceAgent: 'bench', summary: `Step ${i}`, refreshGit: false });
    }
    results.timingsMs.fiftyCheckpointsAvg = Number(((performance.now() - tCp0) / 50).toFixed(2));

    const proj = core.loadProject('bench-main');
    const rec = core.reconcileProject('bench-main');

    const tExp0 = performance.now();
    const pkg = core.buildUniversalPackage(proj, { includeCheckpoints: true });
    const promptText = core.formatCompactPrompt(proj, rec, { maxChars: 12000 });
    results.timingsMs.exportFullAndCompact = Number((performance.now() - tExp0).toFixed(2));
    results.sizesBytes.fullPackageJson = Buffer.byteLength(JSON.stringify(pkg), 'utf8');
    results.sizesBytes.compactPrompt = Buffer.byteLength(promptText, 'utf8');

    const tImp0 = performance.now();
    core.importPackage(pkg, { strategy: 'new-project' });
    results.timingsMs.importVerifiedPackage = Number((performance.now() - tImp0).toFixed(2));

    // 3. Portfolio scale: 25 projects vs 250 projects listing
    for (let i = 0; i < 23; i++) {
      core.createProject({ projectId: `scale-${String(i).padStart(3, '0')}`, name: `Scale ${i}` });
    }
    const tList25 = performance.now();
    const list25 = core.listProjects();
    results.timingsMs.list25Projects = Number((performance.now() - tList25).toFixed(2));
    results.sizesBytes.count25 = list25.length;

    for (let i = 23; i < 248; i++) {
      core.createProject({ projectId: `scale-${String(i).padStart(3, '0')}`, name: `Scale ${i}` });
    }
    const tList250 = performance.now();
    const list250 = core.listProjects();
    results.timingsMs.list250Projects = Number((performance.now() - tList250).toFixed(2));
    results.sizesBytes.count250 = list250.length;

    results.memoryRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

    console.log(JSON.stringify(results, null, 2));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

measure();

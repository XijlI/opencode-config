#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

function openBrowser(url) {
  if (process.env.OC_NO_OPEN === '1') return;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true, windowsHide: true, shell: false }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
  } catch {}
}

// Install dependencies on first run if node_modules is missing.
if (!fs.existsSync(path.join(root, 'node_modules', 'jsonc-parser'))) {
  console.log('Installing dependencies...');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, ['install', '--no-audit', '--no-fund'], {
    cwd: root, stdio: 'inherit', shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    console.error('npm install failed. Run "npm install" in this folder, then try again.');
    process.exit(result.status || 1);
  }
}

const startPort = Number(process.env.PORT) || 4310;
let existing = null;
for (let i = 0; i < 21; i++) {
  const port = startPort + i;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(700) });
    if (!response.ok) continue;
    const data = await response.json();
    if (data?.name === 'opencode-config') { existing = `http://127.0.0.1:${port}`; break; }
  } catch {}
}

if (existing) {
  console.log(`OpenCode Config is already running at ${existing}`);
  openBrowser(existing);
  process.exit(0);
}

const { startServer } = await import('../server.mjs');
const { url } = await startServer();
console.log(`\n  OpenCode Config is running at ${url}`);
console.log('  Keep this window open. Press Ctrl+C to stop.\n');
openBrowser(url);

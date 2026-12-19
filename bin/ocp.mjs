#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (!args.length || args[0] === '--help' || args[0] === '-h') {
  console.log(`Usage: ocp <profile> [opencode args...]

Switches OpenCode Desktop's local background service to <profile> (through the
OpenCode Config GUI, which must be running) and then launches the OpenCode CLI.

Examples:
  ocp default
  ocp work
  ocp research --continue
  ocp work run --standalone "summarize this repo"`);
  process.exit(0);
}

const profile = args[0];
const rest = args.slice(1);
if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(profile) || profile.includes('..')) {
  console.error(`Invalid profile name: ${profile}`);
  process.exit(2);
}

async function findGui() {
  for (let port = 4310; port < 4331; port++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(600) });
      if (!response.ok) continue;
      const data = await response.json();
      if (data?.name === 'opencode-config') return `http://127.0.0.1:${port}`;
    } catch {}
  }
  return null;
}

const gui = await findGui();
if (!gui) {
  console.error('OpenCode Config is not running. Start it first (double-click "OpenCode Config.cmd"), then run this command again.');
  process.exit(2);
}

try {
  const response = await fetch(`${gui}/api/profiles/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: profile }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(data.error || `Could not activate profile "${profile}"`);
    process.exit(1);
  }
  console.log(`Active profile for OpenCode Desktop: ${profile}${data.service?.url ? ` (${data.service.url})` : ''}`);
} catch (error) {
  console.error(`Could not reach OpenCode Config at ${gui}: ${error.message}`);
  process.exit(1);
}

function findOpencode() {
  if (process.env.OPENCODE_BIN) return process.env.OPENCODE_BIN;
  if (process.platform === 'win32') {
    const exe = path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe');
    if (fs.existsSync(exe)) return exe;
    return 'opencode.cmd';
  }
  return 'opencode';
}

const env = { ...process.env };

const child = spawn(findOpencode(), rest, {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32' && findOpencode().endsWith('.cmd'),
  windowsHide: false,
});

child.on('error', (error) => {
  console.error(`Failed to launch OpenCode: ${error.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});

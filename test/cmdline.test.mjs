import './isolate-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildCmdLine, escapeCmdArgument } from '../src/cmdline.mjs';

test('escapeCmdArgument wraps and escapes an argument', () => {
  const arg = escapeCmdArgument('fix a & b');
  assert.match(arg, /^\^".*\^"$/);
  assert.ok(arg.includes('^&'));
  assert.ok(arg.includes('^ '));
});

test('buildCmdLine round-trips metacharacter arguments through a cmd shim', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-cmdline-'));
  try {
    const echo = path.join(dir, 'echo.mjs');
    fs.writeFileSync(echo, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
    const shim = path.join(dir, 'shim with space.cmd');
    fs.writeFileSync(shim, `@ECHO off\r\nnode "%~dp0echo.mjs" %*\r\n`);
    const args = [
      'fix a & b | c > d < e ^ f',
      'say "hi"',
      '%PATH%',
      'trail\\',
      '',
      'two words',
      '100%',
      'a(b)[c];d,e!f',
      "single'quote",
    ];
    const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', buildCmdLine(shim, args)], {
      windowsVerbatimArguments: true,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), args);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

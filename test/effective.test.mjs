import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildEffectiveConfig, listConfigSources } from '../src/effective.mjs';

let home;
let originalHome;
let originalUserProfile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-effective-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

test('precedence: global < project direct < project .opencode; later arrays append', () => {
  const globalDir = path.join(home, '.config', 'opencode');
  const project = path.join(home, 'code', 'demo');
  const parent = path.join(home, 'code');
  write(path.join(globalDir, 'opencode.jsonc'), {
    shell: '/bin/bash',
    theme: 'dark',
    permissions: [{ action: 'shell', resource: '*', effect: 'ask' }],
  });
  write(path.join(project, 'opencode.jsonc'), {
    shell: '/bin/zsh',
    model: 'provider/direct',
    permissions: [{ action: 'read', resource: '*.secret', effect: 'deny' }],
  });
  write(path.join(project, '.opencode', 'opencode.jsonc'), {
    model: 'provider/opencode-dir',
  });
  write(path.join(parent, 'opencode.json'), { username: 'parent-user' });

  const sources = listConfigSources({ configDir: globalDir, projectDir: project });
  assert.deepEqual(sources.map((s) => s.label), ['Global', `Project ${parent}`, `Project ${project}`, `Project ${path.join(project, '.opencode')}`]);

  const result = buildEffectiveConfig({ profile: 'default', projectDir: project });
  assert.equal(result.effective.shell, '/bin/zsh');
  assert.equal(result.effective.model, 'provider/opencode-dir');
  assert.equal(result.effective.username, 'parent-user');
  assert.equal(result.effective.permissions.length, 2);
  assert.equal(result.effective.permissions[0].action, 'shell');
  assert.equal(result.effective.permissions[1].action, 'read');
  assert.equal(result.keySources.shell, `Project ${project}`);
  assert.equal(result.overriddenKeys.some((item) => item.key === 'shell'), true);
  assert.equal(result.warnings.some((warning) => warning.includes('theme')), true);
});

test('legacy keys produce actionable warnings', () => {
  const globalDir = path.join(home, '.config', 'opencode');
  write(path.join(globalDir, 'opencode.jsonc'), {
    permission: { shell: 'ask' },
    snapshot: false,
    autoupdate: true,
    plugin: ['x'],
    agent: { a: {} },
    mcp: { server1: { type: 'local', command: ['x'] } },
    small_model: 'a/b',
  });
  const result = buildEffectiveConfig({ profile: 'default' });
  const text = result.warnings.join('\n');
  for (const needle of ['"permission"', '"snapshot"', '"autoupdate"', '"plugin"', '"agent"', 'MCP', '"small_model"']) {
    assert.equal(text.includes(needle), true, `expected warning for ${needle}`);
  }
});

test('parse errors are reported instead of silently dropping the file', () => {
  const globalDir = path.join(home, '.config', 'opencode');
  write(path.join(globalDir, 'opencode.jsonc'), '{ broken');
  const result = buildEffectiveConfig({ profile: 'default' });
  assert.equal(result.sources[0].error !== null, true);
  assert.equal(result.warnings.some((warning) => warning.includes('opencode.jsonc')), true);
});

test('both opencode.json and opencode.jsonc trigger a duplicate warning', () => {
  const globalDir = path.join(home, '.config', 'opencode');
  write(path.join(globalDir, 'opencode.json'), { shell: 'a' });
  write(path.join(globalDir, 'opencode.jsonc'), { shell: 'b' });
  const result = buildEffectiveConfig({ profile: 'default' });
  assert.ok(result.warnings.some((warning) => warning.includes('Both opencode.json and opencode.jsonc')));
});

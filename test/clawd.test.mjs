import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readConfig } from '../src/config.mjs';
import { createProfile } from '../src/profiles.mjs';
import { profilePaths } from '../src/paths.mjs';
import { isClawdOpencodePlugin, syncClawdPlugin } from '../src/clawd.mjs';

const OLD_PLUGIN = 'C:/Users/demo/.clawd/integrations/opencode-family/opencode/homes/home1/generations/old/opencode-plugin-v2';
const CURRENT_PLUGIN = 'C:/Users/demo/.clawd/integrations/opencode-family/opencode/homes/home1/generations/new/opencode-plugin-v2';

let home;
let originalHome;
let originalUserProfile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-clawd-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

function writeProfileConfig(profile, content) {
  const dir = profilePaths(profile).configDir;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'opencode.jsonc'), content, 'utf8');
}

function writeDefaultWithClawd(plugin = CURRENT_PLUGIN) {
  writeProfileConfig('default', `{\n  "plugins": [\n    "-rtk",\n    ${JSON.stringify(plugin)}\n  ]\n}\n`);
}

test('recognizes Clawd opencode-plugin-v2 entries with either slash style', () => {
  assert.equal(isClawdOpencodePlugin(CURRENT_PLUGIN), true);
  assert.equal(isClawdOpencodePlugin(CURRENT_PLUGIN.replace(/\//g, '\\')), true);
  assert.equal(isClawdOpencodePlugin('C:/Users/demo/.clawd/integrations/opencode-family/opencode/homes/x/generations/y/opencode-plugin'), false);
  assert.equal(isClawdOpencodePlugin('-rtk'), false);
  assert.equal(isClawdOpencodePlugin(null), false);
});

test('sync copies the Clawd plugin from default and preserves comments/other plugins', () => {
  writeDefaultWithClawd();
  writeProfileConfig('work', '{\n  // keep this comment\n  "shell": "/bin/bash",\n  "plugins": ["-rtk"]\n}\n');
  const result = syncClawdPlugin('work');
  assert.equal(result.changed, true);
  assert.equal(result.plugin, CURRENT_PLUGIN);
  const cfg = readConfig('work');
  assert.equal(cfg.parseError, null);
  assert.match(cfg.content, /\/\/ keep this comment/);
  assert.deepEqual(cfg.config.plugins, ['-rtk', CURRENT_PLUGIN]);
  assert.equal(cfg.config.shell, '/bin/bash');

  const again = syncClawdPlugin('work');
  assert.equal(again.changed, false);
  assert.equal(readConfig('work').revision, cfg.revision);
});

test('sync creates a plugins array when the profile has none', () => {
  writeDefaultWithClawd();
  writeProfileConfig('work', '{"shell":"zsh"}\n');
  const result = syncClawdPlugin('work');
  assert.equal(result.changed, true);
  assert.deepEqual(readConfig('work').config.plugins, [CURRENT_PLUGIN]);
});

test('sync replaces stale generation paths in place and removes duplicates', () => {
  writeDefaultWithClawd();
  writeProfileConfig('work', JSON.stringify({
    plugins: ['-rtk', OLD_PLUGIN, 'demo-plugin', OLD_PLUGIN.replace('old', 'older')],
  }, null, 2));
  const result = syncClawdPlugin('work');
  assert.equal(result.changed, true);
  assert.deepEqual(readConfig('work').config.plugins, ['-rtk', CURRENT_PLUGIN, 'demo-plugin']);
});

test('sync is a no-op without a Clawd entry in default or with non-array plugins', () => {
  writeProfileConfig('default', '{"plugins":["-rtk"]}\n');
  writeProfileConfig('work', '{"plugins":["-rtk"]}\n');
  const before = readConfig('work').revision;
  const skipped = syncClawdPlugin('work');
  assert.equal(skipped.changed, false);
  assert.equal(skipped.reason, 'not registered in default profile');
  assert.equal(readConfig('work').revision, before);

  writeDefaultWithClawd();
  writeProfileConfig('legacy', '{"plugins":"-rtk"}\n');
  const legacy = syncClawdPlugin('legacy');
  assert.equal(legacy.changed, false);
  assert.equal(legacy.reason, 'plugins is not an array');
});

test('createProfile syncs the Clawd plugin into new profiles', () => {
  writeDefaultWithClawd();
  createProfile('fresh');
  assert.deepEqual(readConfig('fresh').config.plugins, [CURRENT_PLUGIN]);
});

test('createProfile still succeeds when the default config cannot be read', () => {
  writeProfileConfig('default', '{ not valid jsonc\n');
  createProfile('fresh');
  assert.equal(readConfig('fresh').config.$schema, 'https://opencode.ai/config.json');
});

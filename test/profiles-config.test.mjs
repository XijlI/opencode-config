import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readConfig, applyConfigOps, writeRawConfig, ensureConfigFile, isNativeConfig } from '../src/config.mjs';
import { createProfile, deleteProfile, listProfiles, profileExists } from '../src/profiles.mjs';
import { profilePaths } from '../src/paths.mjs';

let home;
let originalHome;
let originalUserProfile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-profiles-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

test('creating a profile seeds a valid opencode.jsonc so it is never empty', () => {
  createProfile('work');
  const paths = profilePaths('work');
  const file = path.join(paths.configDir, 'opencode.jsonc');
  assert.equal(fs.existsSync(file), true);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(parsed.$schema, 'https://opencode.ai/config.json');
  const cfg = readConfig('work');
  assert.equal(cfg.exists, true);
  assert.equal(cfg.parseError, null);
  assert.ok(cfg.revision);
});

test('cloning a profile copies config/skills but not node_modules', () => {
  const defaultDir = profilePaths('default').configDir;
  fs.mkdirSync(path.join(defaultDir, 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(defaultDir, 'skills', 'demo', 'SKILL.md'), '---\ndescription: demo\n---\n');
  fs.writeFileSync(path.join(defaultDir, 'opencode.jsonc'), '{\n  // comment\n  "shell": "/bin/bash",\n}\n');
  fs.mkdirSync(path.join(defaultDir, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(defaultDir, 'node_modules', 'pkg', 'index.js'), 'x');
  createProfile('copy', { cloneFrom: 'default' });
  const copied = profilePaths('copy').configDir;
  assert.equal(fs.readFileSync(path.join(copied, 'opencode.jsonc'), 'utf8').includes('// comment'), true);
  assert.equal(fs.existsSync(path.join(copied, 'skills', 'demo', 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(copied, 'node_modules')), false);
});

test('profile listing, deletion and default protection', () => {
  assert.equal(profileExists('default'), true);
  createProfile('one');
  createProfile('two');
  assert.deepEqual(listProfiles().map((p) => p.name), ['default', 'one', 'two']);
  assert.throws(() => createProfile('one'), /already exists/);
  assert.throws(() => deleteProfile('default'), /default/);
  assert.throws(() => deleteProfile('one', { activeProfile: 'one' }), /active/);
  deleteProfile('two');
  assert.deepEqual(listProfiles().map((p) => p.name), ['default', 'one']);
  assert.throws(() => createProfile('bad/name'), /Invalid profile name/);
});

test('failed clone does not leave a ghost profile behind', () => {
  assert.throws(() => createProfile('ghost', { cloneFrom: 'missing' }), /Source profile not found/);
  assert.equal(profileExists('ghost'), false);
  assert.equal(fs.existsSync(path.join(home, '.config', 'opencode-config', 'profiles', 'ghost')), false);
  assert.equal(listProfiles().some((profile) => profile.name === 'ghost'), false);
  // The name is still usable for a clean create afterwards.
  createProfile('ghost');
  assert.equal(profileExists('ghost'), true);
});

test('comment-preserving edits, revisions, validation and backups', () => {
  const defaultDir = profilePaths('default').configDir;
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.writeFileSync(path.join(defaultDir, 'opencode.jsonc'), '{\n  // keep this comment\n  "shell": "/bin/bash",\n  "agents": { "title": { "model": "a/b" } },\n}\n');
  const before = readConfig('default');
  assert.equal(before.parseError, null);
  const after = applyConfigOps('default', [
    { op: 'set', path: ['shell'], value: 'C:/Program Files/Git/bin/bash.exe' },
    { op: 'set', path: ['update'], value: 'notify' },
  ], before.revision);
  assert.match(after.content, /\/\/ keep this comment/);
  assert.equal(after.config.shell, 'C:/Program Files/Git/bin/bash.exe');
  assert.equal(after.config.update, 'notify');
  assert.equal(after.config.agents.title.model, 'a/b');
  assert.notEqual(after.revision, before.revision);
  assert.throws(() => applyConfigOps('default', [{ op: 'set', path: ['shell'], value: 'x' }], before.revision), (error) => error.statusCode === 409);
  assert.equal(isNativeConfig({ agents: {} }), true);
  assert.equal(isNativeConfig({ permission: 'ask' }), false);
  const backups = fs.readdirSync(path.join(home, '.config', 'opencode-config', 'backups', 'default'));
  assert.ok(backups.length >= 1);
});

test('raw save rejects invalid JSONC and non-object values', () => {
  const defaultDir = profilePaths('default').configDir;
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.writeFileSync(path.join(defaultDir, 'opencode.jsonc'), '{"shell":"bash"}\n');
  const current = readConfig('default');
  assert.throws(() => writeRawConfig('default', '{ bad json', current.revision), /Invalid JSONC/);
  assert.throws(() => writeRawConfig('default', '[]', current.revision), /JSON object/);
  const ok = writeRawConfig('default', '{\n  // note\n  "shell": "zsh",\n}\n', current.revision);
  assert.equal(ok.config.shell, 'zsh');
  assert.match(ok.content, /\/\/ note/);
  assert.throws(() => writeRawConfig('default', '{}', current.revision), (error) => error.statusCode === 409);
});

test('ensureConfigFile creates a default file only when missing', () => {
  const dir = path.join(home, 'fresh');
  const file = ensureConfigFile(dir);
  assert.equal(fs.existsSync(file), true);
  fs.writeFileSync(file, '{"shell":"x"}');
  assert.equal(ensureConfigFile(dir), file);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).shell, 'x');
});

import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { profilePaths } from '../src/paths.mjs';
import { defaultServiceConfigFile } from '../src/desktop.mjs';
import { readServerEnv, replaceServerEnv, setServerEnvValue } from '../src/server-env.mjs';

let home;
let originalHome;
let originalUserProfile;
let serviceFile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-server-env-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const dir = profilePaths('default').configDir;
  fs.mkdirSync(dir, { recursive: true });
  serviceFile = defaultServiceConfigFile();
  fs.writeFileSync(serviceFile, JSON.stringify({
    password: 'pw-123',
    env: {
      XDG_CONFIG_HOME: path.join(home, 'xdg-config'),
      ACME_API_KEY: 'old-secret',
      KEEP_ME: 'keep',
    },
  }, null, 2) + '\n');
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

test('readServerEnv marks managed XDG keys and reports custom entries', () => {
  const info = readServerEnv();
  assert.equal(info.file, serviceFile);
  assert.equal(info.exists, true);
  const managed = info.entries.filter((entry) => entry.managed).map((entry) => entry.name);
  assert.deepEqual(managed, ['XDG_CONFIG_HOME']);
  const custom = Object.fromEntries(info.entries.filter((entry) => !entry.managed).map((entry) => [entry.name, entry.value]));
  assert.deepEqual(custom, { ACME_API_KEY: 'old-secret', KEEP_ME: 'keep' });
});

test('readServerEnv reports missing file and tolerates missing env', () => {
  fs.rmSync(serviceFile);
  assert.deepEqual(readServerEnv(), { file: serviceFile, exists: false, entries: [] });
  fs.writeFileSync(serviceFile, '{"password":"pw-123"}\n');
  assert.deepEqual(readServerEnv().entries, []);
});

test('replaceServerEnv replaces custom entries, preserves password and managed XDG keys', () => {
  const info = replaceServerEnv([{ name: 'ACME_API_KEY', value: 'new-secret' }, { name: 'OTHER', value: '' }]);
  assert.equal(info.exists, true);
  const saved = JSON.parse(fs.readFileSync(serviceFile, 'utf8'));
  assert.equal(saved.password, 'pw-123');
  assert.deepEqual(saved.env, {
    XDG_CONFIG_HOME: path.join(home, 'xdg-config'),
    ACME_API_KEY: 'new-secret',
    OTHER: '',
  });
  // Values are returned by readServerEnv so the editor can prefill masked inputs.
  assert.equal(info.entries.find((entry) => entry.name === 'ACME_API_KEY').value, 'new-secret');

  const cleared = replaceServerEnv([]);
  const afterClear = JSON.parse(fs.readFileSync(serviceFile, 'utf8'));
  assert.equal(afterClear.password, 'pw-123');
  assert.deepEqual(afterClear.env, { XDG_CONFIG_HOME: path.join(home, 'xdg-config') });
  assert.deepEqual(cleared.entries.map((entry) => entry.name), ['XDG_CONFIG_HOME']);
});

test('replaceServerEnv removes the env block when no keys remain', () => {
  fs.writeFileSync(serviceFile, JSON.stringify({ password: 'pw-123', env: { OLD: '1' } }, null, 2) + '\n');
  replaceServerEnv([]);
  const saved = JSON.parse(fs.readFileSync(serviceFile, 'utf8'));
  assert.equal(saved.password, 'pw-123');
  assert.equal('env' in saved, false);
});

test('setServerEnvValue upserts one key and keeps others', () => {
  let info = setServerEnvValue('ACME_KEY', 'v1');
  assert.equal(info.entries.find((entry) => entry.name === 'ACME_KEY').value, 'v1');
  info = setServerEnvValue('acme_key', 'v2');
  const saved = JSON.parse(fs.readFileSync(serviceFile, 'utf8'));
  assert.equal(saved.env.acme_key, 'v2');
  assert.equal('ACME_KEY' in saved.env, false);
  assert.equal(saved.env.ACME_API_KEY, 'old-secret');
  assert.equal(saved.password, 'pw-123');
  assert.equal(info.entries.filter((entry) => entry.name.toLowerCase() === 'acme_key').length, 1);
});

test('server env validation rejects bad names, managed keys, duplicates and bad values', () => {
  assert.throws(() => replaceServerEnv('nope'), (error) => error.statusCode === 400);
  assert.throws(() => replaceServerEnv([{ name: '1BAD', value: 'x' }]), (error) => error.statusCode === 400);
  assert.throws(() => replaceServerEnv([{ name: 'BAD-NAME', value: 'x' }]), (error) => error.statusCode === 400);
  assert.throws(() => replaceServerEnv([{ name: 'XDG_DATA_HOME', value: '/tmp' }]), (error) => error.statusCode === 400);
  assert.throws(() => replaceServerEnv([{ name: 'xdg_config_home', value: '/tmp' }]), (error) => error.statusCode === 400);
  assert.throws(() => replaceServerEnv([{ name: 'DUP', value: 'a' }, { name: 'dup', value: 'b' }]), (error) => error.statusCode === 400 && /Duplicate/.test(error.message));
  assert.throws(() => replaceServerEnv([{ name: 'OK', value: 5 }]), (error) => error.statusCode === 400);
  assert.throws(() => replaceServerEnv([null]), (error) => error.statusCode === 400);
  assert.throws(() => setServerEnvValue('BAD NAME', 'x'), (error) => error.statusCode === 400);
  assert.throws(() => setServerEnvValue('XDG_CONFIG_HOME', 'x'), (error) => error.statusCode === 400);
  assert.throws(() => setServerEnvValue('OK', null), (error) => error.statusCode === 400);
  // Failed validation must not touch the file.
  const saved = JSON.parse(fs.readFileSync(serviceFile, 'utf8'));
  assert.equal(saved.env.ACME_API_KEY, 'old-secret');
});

test('server env refuses to overwrite an invalid service.json', () => {
  fs.writeFileSync(serviceFile, '{ broken json\n');
  assert.throws(() => readServerEnv(), (error) => error.statusCode === 500 && /Invalid JSON/.test(error.message));
  assert.throws(() => replaceServerEnv([{ name: 'ACME_API_KEY', value: 'x' }]), (error) => error.statusCode === 500);
  assert.equal(fs.readFileSync(serviceFile, 'utf8'), '{ broken json\n');
});

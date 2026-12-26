import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfile } from '../src/profiles.mjs';
import { profilePaths } from '../src/paths.mjs';
import {
  detectDesktopProfile, setDesktopProfileEnv, activateDesktopProfile, getDesktopStatus, defaultServiceConfigFile,
} from '../src/desktop.mjs';

let home;
let originalHome;
let originalUserProfile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-desktop-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const defaultDir = profilePaths('default').configDir;
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.writeFileSync(path.join(defaultDir, 'opencode.jsonc'), '{"$schema":"https://opencode.ai/config.json"}\n');
  fs.writeFileSync(path.join(defaultDir, 'service.json'), JSON.stringify({ password: 'pw-123', env: { MY_KEY: 'keep-me' } }, null, 2) + '\n');
  createProfile('work');
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

test('detectDesktopProfile reports default when no XDG env is saved', () => {
  const detected = detectDesktopProfile();
  assert.equal(detected.profile, 'default');
  assert.equal(detected.custom, false);
});

test('setDesktopProfileEnv writes XDG env, preserves other env/password, and syncs password', () => {
  const file = defaultServiceConfigFile();
  const result = setDesktopProfileEnv('work');
  const workPaths = profilePaths('work');
  assert.equal(result.profile, 'work');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(cfg.password, 'pw-123');
  assert.equal(cfg.env.MY_KEY, 'keep-me');
  assert.equal(cfg.env.XDG_CONFIG_HOME, workPaths.configHome);
  assert.equal(cfg.env.XDG_DATA_HOME, workPaths.dataHome);

  const workService = JSON.parse(fs.readFileSync(path.join(workPaths.configDir, 'service.json'), 'utf8'));
  assert.equal(workService.password, 'pw-123');

  const detected = detectDesktopProfile();
  assert.equal(detected.profile, 'work');
  assert.equal(detected.custom, false);

  setDesktopProfileEnv('default');
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(back.env, { MY_KEY: 'keep-me' });
  assert.equal(detectDesktopProfile().profile, 'default');
});

test('unknown XDG env is reported as custom', () => {
  const file = defaultServiceConfigFile();
  fs.writeFileSync(file, JSON.stringify({ env: { XDG_CONFIG_HOME: path.join(home, 'elsewhere') } }));
  const detected = detectDesktopProfile();
  assert.equal(detected.profile, null);
  assert.equal(detected.custom, true);
});

test('getDesktopStatus reports config env and stopped service when no registration exists', async () => {
  setDesktopProfileEnv('work');
  const status = await getDesktopStatus();
  assert.equal(status.profile, 'work');
  assert.equal(status.service.registered, false);
  assert.equal(status.service.reachable, false);
});

test('activateDesktopProfile restarts the service and polls health', async () => {
  const calls = [];
  const runner = async (args) => {
    calls.push(args);
    if (args[0] === 'service' && args[1] === 'start') return { ok: true, stdout: 'http://127.0.0.1:28894\n', stderr: '' };
    return { ok: true, stdout: '', stderr: '' };
  };
  let probes = 0;
  const probe = async () => {
    probes += 1;
    if (probes < 2) return { ok: false, error: 'starting' };
    return { ok: true, url: 'http://127.0.0.1:28894', pid: 1234, version: '2.6.4' };
  };
  const result = await activateDesktopProfile('work', { runner, probe, pollIntervalMs: 5 });
  assert.equal(result.ok, true);
  assert.equal(result.alreadyActive, false);
  assert.equal(result.profile, 'work');
  assert.equal(result.previous, 'default');
  assert.equal(result.service.url, 'http://127.0.0.1:28894');
  assert.deepEqual(calls, [['service', 'stop'], ['service', 'start']]);
  assert.equal(probes >= 2, true);
  assert.equal(detectDesktopProfile().profile, 'work');

  // Activating the already-active profile restarts it so env edits are picked up, without stopping first.
  calls.length = 0;
  const second = await activateDesktopProfile('work', { runner, probe: async () => ({ ok: true, url: 'http://127.0.0.1:28894' }), pollIntervalMs: 5 });
  assert.equal(second.alreadyActive, true);
  assert.deepEqual(calls, [['service', 'restart'], ['reload']]);
});

test('activateDesktopProfile reports a failed restart for the already-active profile', async () => {
  setDesktopProfileEnv('work');
  const runner = async (args) => {
    if (args[0] === 'service' && args[1] === 'restart') return { ok: false, stdout: '', stderr: 'fatal: cannot restart' };
    return { ok: true, stdout: '', stderr: '' };
  };
  await assert.rejects(
    () => activateDesktopProfile('work', { runner, probe: async () => ({ ok: true }), pollIntervalMs: 5 }),
    /Could not restart the OpenCode background service/,
  );
});

test('activateDesktopProfile rolls back service.json if the new service fails to start', async () => {
  const file = defaultServiceConfigFile();
  const before = fs.readFileSync(file, 'utf8');
  const calls = [];
  const runner = async (args) => {
    calls.push(args);
    if (args[0] === 'service' && args[1] === 'start') {
      return { ok: false, stdout: '', stderr: 'fatal: cannot bind port' };
    }
    return { ok: true, stdout: '', stderr: '' };
  };
  await assert.rejects(
    () => activateDesktopProfile('work', { runner, probe: async () => ({ ok: true }), pollIntervalMs: 5 }),
    /Could not start the OpenCode background service/,
  );
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(detectDesktopProfile().profile, 'default');
  // It attempted a rollback start after restoring the previous environment.
  assert.ok(calls.filter((args) => args[1] === 'start').length >= 2);
});

test('activateDesktopProfile rejects unknown profiles', async () => {
  await assert.rejects(() => activateDesktopProfile('missing', { runner: async () => ({ ok: true }), probe: async () => ({ ok: true }) }), /Profile not found/);
});

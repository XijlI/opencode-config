import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfile } from '../src/profiles.mjs';
import { profilePaths } from '../src/paths.mjs';
import {
  startProfileServer, stopProfileServer, getProfileServerStatuses,
  readProfileServers, readProfileServerHosts, setProfileServerHost,
  forgetProfileServer, profileServersFile, resolveProfileServerBin,
  PROFILE_SERVER_PORT_BASE, PROFILE_SERVER_PORT_SPAN,
} from '../src/profile-servers.mjs';

let home;
let originalHome;
let originalUserProfile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-pserver-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  createProfile('work');
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

function harness(pid = 4300, version = '2.6.6') {
  const state = { running: false, spawns: [], kills: [] };
  const spawn = (bin, args, env) => {
    state.spawns.push({ bin, args, env });
    state.running = true;
    return { pid };
  };
  const probe = async () => (state.running
    ? { ok: true, info: { pid, version } }
    : { ok: false, error: 'connection refused' });
  const kill = (target) => {
    state.kills.push(target);
    state.running = false;
  };
  return { state, spawn, probe, kill, isPortFree: async () => true };
}

function options(h, extra = {}) {
  return {
    env: process.env,
    spawn: h.spawn,
    probe: h.probe,
    kill: h.kill,
    isPortFree: h.isPortFree,
    pollIntervalMs: 1,
    probeTimeoutMs: 200,
    ...extra,
  };
}

test('startProfileServer serves the profile on a fixed-range port with profile XDG env and a saved password', async () => {
  const h = harness();
  const result = await startProfileServer('work', options(h));
  assert.equal(result.ok, true);
  assert.equal(result.alreadyRunning, false);
  assert.equal(result.profile, 'work');
  assert.ok(result.port >= PROFILE_SERVER_PORT_BASE && result.port < PROFILE_SERVER_PORT_BASE + PROFILE_SERVER_PORT_SPAN);
  assert.equal(result.url, `http://127.0.0.1:${result.port}`);
  assert.ok(result.password.length >= 32);
  assert.equal(result.pid, 4300);
  assert.equal(result.version, '2.6.6');

  assert.equal(h.state.spawns.length, 1);
  const [{ args, env }] = h.state.spawns;
  assert.deepEqual(args, ['serve', '--hostname', '127.0.0.1', '--port', String(result.port)]);
  const workPaths = profilePaths('work');
  assert.equal(env.XDG_CONFIG_HOME, workPaths.configHome);
  assert.equal(env.XDG_DATA_HOME, workPaths.dataHome);
  assert.equal(env.XDG_STATE_HOME, workPaths.stateHome);
  assert.equal(env.XDG_CACHE_HOME, workPaths.cacheHome);
  assert.equal(env.OPENCODE_SERVER_PASSWORD, result.password);

  const saved = readProfileServers();
  assert.equal(saved.work.port, result.port);
  assert.equal(saved.work.password, result.password);
  assert.equal(saved.work.pid, 4300);
  assert.equal(fs.existsSync(profileServersFile()), true);

  const again = await startProfileServer('work', options(h));
  assert.equal(again.alreadyRunning, true);
  assert.equal(again.port, result.port);
  assert.equal(again.password, result.password);
  assert.equal(again.url, result.url);
  assert.equal(h.state.spawns.length, 1);

  const statuses = await getProfileServerStatuses(process.env, { probe: h.probe });
  assert.equal(statuses.work.running, true);
  assert.equal(statuses.work.url, result.url);
  assert.equal(statuses.work.password, result.password);
  assert.equal(statuses.work.version, '2.6.6');
  assert.equal(statuses.work.pid, 4300);
});

test('stopProfileServer kills the server and a later start reuses its saved port and password', async () => {
  const h = harness();
  const first = await startProfileServer('work', options(h));
  const stopped = await stopProfileServer('work', { env: process.env, probe: h.probe, kill: h.kill });
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.wasRunning, true);
  assert.deepEqual(h.state.kills, [4300]);
  assert.equal(readProfileServers().work.pid, null);
  assert.equal(readProfileServers().work.port, first.port);
  assert.equal(readProfileServers().work.password, first.password);

  const statuses = await getProfileServerStatuses(process.env, { probe: h.probe });
  assert.equal(statuses.work.running, false);

  const second = await startProfileServer('work', options(h));
  assert.equal(second.alreadyRunning, false);
  assert.equal(second.port, first.port);
  assert.equal(second.password, first.password);

  const missing = await stopProfileServer('other', { env: process.env, probe: h.probe, kill: h.kill });
  assert.equal(missing.stopped, false);
  assert.equal(missing.wasRunning, false);
});

test('startProfileServer kills the spawned process and clears pid when the server never answers', async () => {
  const spawns = [];
  const kills = [];
  await assert.rejects(
    () => startProfileServer('work', {
      env: process.env,
      spawn: (bin, args) => { spawns.push(args); return { pid: 5150 }; },
      probe: async () => ({ ok: false, error: 'connection refused' }),
      kill: (pid) => kills.push(pid),
      isPortFree: async () => true,
      pollIntervalMs: 1,
      probeTimeoutMs: 10,
    }),
    /did not answer/,
  );
  assert.equal(spawns.length, 1);
  assert.deepEqual(kills, [5150]);
  const saved = readProfileServers();
  assert.equal(saved.work.pid, null);
  assert.ok(saved.work.port >= PROFILE_SERVER_PORT_BASE);
});

test('ports stay in range and avoid occupied ports and other profiles', async () => {
  const h = harness();
  const first = await startProfileServer('work', options(h));
  await stopProfileServer('work', { env: process.env, probe: h.probe, kill: h.kill });
  const moved = await startProfileServer('work', options(h, {
    isPortFree: async (port) => port !== first.port,
  }));
  assert.notEqual(moved.port, first.port);
  assert.equal(moved.password, first.password);
  assert.ok(moved.port >= PROFILE_SERVER_PORT_BASE && moved.port < PROFILE_SERVER_PORT_BASE + PROFILE_SERVER_PORT_SPAN);

  const ports = new Set([moved.port]);
  for (const name of ['alpha', 'beta', 'gamma']) {
    createProfile(name);
    const pid = 5000 + ports.size;
    const result = await startProfileServer(name, {
      env: process.env,
      spawn: () => ({ pid }),
      probe: async () => ({ ok: true, info: { pid, version: '2.6.6' } }),
      kill: () => {},
      isPortFree: async () => true,
      pollIntervalMs: 1,
      probeTimeoutMs: 50,
    });
    assert.ok(result.port >= PROFILE_SERVER_PORT_BASE && result.port < PROFILE_SERVER_PORT_BASE + PROFILE_SERVER_PORT_SPAN);
    assert.equal(ports.has(result.port), false);
    ports.add(result.port);
  }
});

test('startProfileServer rejects unknown profiles and the active local Desktop profile', async () => {
  const h = harness();
  await assert.rejects(
    () => startProfileServer('missing', options(h)),
    (error) => error.statusCode === 404 && /Profile not found/.test(error.message),
  );
  await assert.rejects(
    () => startProfileServer('default', options(h)),
    (error) => error.statusCode === 409 && /already the local OpenCode Desktop service/.test(error.message),
  );
  assert.equal(h.state.spawns.length, 0);
});

test('startProfileServer can opt into listening on 0.0.0.0 and saves the host per profile', async () => {
  const h = harness();
  const result = await startProfileServer('work', options(h, { host: '0.0.0.0' }));
  assert.equal(result.host, '0.0.0.0');
  assert.equal(result.lan, true);
  assert.equal(result.url, `http://127.0.0.1:${result.port}`);
  assert.equal(result.bindUrl, `http://0.0.0.0:${result.port}`);
  assert.ok(Array.isArray(result.lanUrls));
  assert.deepEqual(h.state.spawns[0].args, ['serve', '--hostname', '0.0.0.0', '--port', String(result.port)]);
  assert.equal(readProfileServers().work.host, '0.0.0.0');
  assert.equal(readProfileServerHosts().work, '0.0.0.0');

  const again = await startProfileServer('work', options(h));
  assert.equal(again.alreadyRunning, true);
  assert.equal(again.host, '0.0.0.0');
  assert.equal(h.state.spawns.length, 1);

  await assert.rejects(
    () => startProfileServer('work', options(h, { host: '127.0.0.1' })),
    (error) => error.statusCode === 409 && /already running on 0\.0\.0\.0/.test(error.message),
  );

  await stopProfileServer('work', { env: process.env, probe: h.probe, kill: h.kill });
  const local = await startProfileServer('work', options(h, { host: '127.0.0.1' }));
  assert.equal(local.host, '127.0.0.1');
  assert.equal(local.lan, false);
  assert.deepEqual(local.lanUrls, []);
  assert.deepEqual(h.state.spawns[1].args, ['serve', '--hostname', '127.0.0.1', '--port', String(local.port)]);
});

test('setProfileServerHost persists preferences before the first start and rejects changes while running', async () => {
  const h = harness();
  await assert.rejects(
    () => setProfileServerHost('work', '10.0.0.1', { env: process.env, probe: h.probe }),
    (error) => error.statusCode === 400,
  );
  await assert.rejects(
    () => setProfileServerHost('missing', '0.0.0.0', { env: process.env, probe: h.probe }),
    (error) => error.statusCode === 404,
  );

  const saved = await setProfileServerHost('work', '0.0.0.0', { env: process.env, probe: h.probe });
  assert.equal(saved.host, '0.0.0.0');
  assert.equal(Object.keys(readProfileServers()).length, 0);
  assert.equal(readProfileServerHosts().work, '0.0.0.0');

  const started = await startProfileServer('work', options(h));
  assert.equal(started.host, '0.0.0.0');
  assert.deepEqual(h.state.spawns[0].args, ['serve', '--hostname', '0.0.0.0', '--port', String(started.port)]);

  await assert.rejects(
    () => setProfileServerHost('work', '127.0.0.1', { env: process.env, probe: h.probe }),
    (error) => error.statusCode === 409 && /Stop the server/.test(error.message),
  );

  await stopProfileServer('work', { env: process.env, probe: h.probe, kill: h.kill });
  const changed = await setProfileServerHost('work', '127.0.0.1', { env: process.env, probe: h.probe });
  assert.equal(changed.host, '127.0.0.1');
  assert.equal(readProfileServers().work.host, '127.0.0.1');
});

test('forgetProfileServer removes saved settings and resolveProfileServerBin honours OPENCODE_SERVER_BIN', async () => {
  const h = harness();
  await startProfileServer('work', options(h));
  assert.equal(forgetProfileServer('work'), true);
  assert.equal(readProfileServers().work, undefined);
  assert.equal(readProfileServerHosts().work, undefined);
  assert.equal(forgetProfileServer('work'), false);
  assert.equal(resolveProfileServerBin({ ...process.env, OPENCODE_SERVER_BIN: '/custom/opencode' }), '/custom/opencode');
});

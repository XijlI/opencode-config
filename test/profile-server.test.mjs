import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createProfile } from '../src/profiles.mjs';
import { profilePaths } from '../src/paths.mjs';
import {
  startProfileServer, stopProfileServer, getProfileServerStatuses,
  readProfileServers, readProfileServerHosts, setProfileServerHost,
  forgetProfileServer, profileServersFile, resolveProfileServerBin,
  setProfileServerAddressEnabled, resumeProfileServerProxies,
  PROFILE_SERVER_PORT_BASE, PROFILE_SERVER_PORT_SPAN,
  PROFILE_SERVER_INTERNAL_PORT_BASE, PROFILE_SERVER_INTERNAL_PORT_SPAN,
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

function freePort(host) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, host, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startUpstream() {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization || null,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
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

test('startProfileServer passes the shared Server environment from service.json to the extra server', async () => {
  const defaultConfigDir = profilePaths('default').configDir;
  fs.mkdirSync(defaultConfigDir, { recursive: true });
  fs.writeFileSync(path.join(defaultConfigDir, 'service.json'), JSON.stringify({
    password: 'pw-default',
    env: {
      XDG_CONFIG_HOME: path.join(home, 'other-profile', 'config'),
      XDG_DATA_HOME: path.join(home, 'other-profile', 'data'),
      WB_API_KEY: 'secret-wb-key',
      EXTRA_FLAG: '',
    },
  }, null, 2) + '\n');

  const h = harness();
  const result = await startProfileServer('work', options(h));
  const [{ env }] = h.state.spawns;
  assert.equal(env.WB_API_KEY, 'secret-wb-key');
  assert.equal(env.EXTRA_FLAG, '');
  const workPaths = profilePaths('work');
  assert.equal(env.XDG_CONFIG_HOME, workPaths.configHome);
  assert.equal(env.XDG_DATA_HOME, workPaths.dataHome);
  assert.equal(env.XDG_STATE_HOME, workPaths.stateHome);
  assert.equal(env.XDG_CACHE_HOME, workPaths.cacheHome);
  assert.equal(env.OPENCODE_SERVER_PASSWORD, result.password);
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
  assert.equal(result.proxyRunning, true);
  assert.ok(Array.isArray(result.lanUrls));
  const savedLan = readProfileServers().work;
  assert.equal(savedLan.host, '0.0.0.0');
  assert.ok(savedLan.internalPort >= PROFILE_SERVER_INTERNAL_PORT_BASE && savedLan.internalPort < PROFILE_SERVER_INTERNAL_PORT_BASE + PROFILE_SERVER_INTERNAL_PORT_SPAN);
  assert.notEqual(savedLan.internalPort, result.port);
  assert.deepEqual(h.state.spawns[0].args, ['serve', '--hostname', '127.0.0.1', '--port', String(savedLan.internalPort)]);
  assert.equal(readProfileServerHosts().work, '0.0.0.0');

  const again = await startProfileServer('work', options(h));
  assert.equal(again.alreadyRunning, true);
  assert.equal(again.host, '0.0.0.0');
  assert.equal(again.proxyRunning, true);
  assert.equal(h.state.spawns.length, 1);

  await assert.rejects(
    () => startProfileServer('work', options(h, { host: '127.0.0.1' })),
    (error) => error.statusCode === 409 && /already running on 0\.0\.0\.0/.test(error.message),
  );

  await stopProfileServer('work', { env: process.env, probe: h.probe, kill: h.kill });
  const local = await startProfileServer('work', options(h, { host: '127.0.0.1' }));
  assert.equal(local.host, '127.0.0.1');
  assert.equal(local.lan, false);
  assert.equal(local.proxyRunning, null);
  assert.deepEqual(local.lanUrls, []);
  assert.equal(readProfileServers().work.internalPort, null);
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
  assert.equal(started.proxyRunning, true);
  const lanSaved = readProfileServers().work;
  assert.ok(lanSaved.internalPort >= PROFILE_SERVER_INTERNAL_PORT_BASE);
  assert.deepEqual(h.state.spawns[0].args, ['serve', '--hostname', '127.0.0.1', '--port', String(lanSaved.internalPort)]);

  await assert.rejects(
    () => setProfileServerHost('work', '127.0.0.1', { env: process.env, probe: h.probe }),
    (error) => error.statusCode === 409 && /Stop the server/.test(error.message),
  );

  await stopProfileServer('work', { env: process.env, probe: h.probe, kill: h.kill });
  const changed = await setProfileServerHost('work', '127.0.0.1', { env: process.env, probe: h.probe });
  assert.equal(changed.host, '127.0.0.1');
  assert.equal(readProfileServers().work.host, '127.0.0.1');
});

test('LAN profile server listener proxies to loopback, persists per-address blocking, and resumes after GUI restart', async () => {
  const upstream = await startUpstream();
  try {
    const publicPort = await freePort('0.0.0.0');
    fs.mkdirSync(path.dirname(profileServersFile()), { recursive: true });
    fs.writeFileSync(profileServersFile(), JSON.stringify({
      version: 1,
      profiles: {
        work: {
          port: publicPort,
          password: 'pw-1234567890123456',
          host: '0.0.0.0',
          internalPort: upstream.port,
          pid: process.pid,
          disabledAddresses: ['203.0.113.9'],
        },
      },
      hosts: { work: '0.0.0.0' },
    }));
    const probe = async () => ({ ok: true, info: { pid: process.pid, version: '2.6.6' } });

    const resumed = await resumeProfileServerProxies(process.env, { probe });
    assert.deepEqual(resumed.restored, [{ name: 'work', port: publicPort }]);

    const response = await fetch(`http://127.0.0.1:${publicPort}/api/info`, {
      method: 'POST',
      headers: { Authorization: 'Basic abc' },
      body: 'ping',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      method: 'POST',
      url: '/api/info',
      authorization: 'Basic abc',
      body: 'ping',
    });

    const statuses = await getProfileServerStatuses(process.env, { probe });
    assert.equal(statuses.work.running, true);
    assert.equal(statuses.work.proxyRunning, true);
    assert.deepEqual(statuses.work.disabledAddresses, ['203.0.113.9']);

    const allowed = await setProfileServerAddressEnabled('work', '203.0.113.9', true, { env: process.env, probe });
    assert.deepEqual(allowed.disabledAddresses, []);
    assert.equal(allowed.proxyRunning, true);
    const blocked = await setProfileServerAddressEnabled('work', '203.0.113.9', false, { env: process.env, probe });
    assert.deepEqual(blocked.disabledAddresses, ['203.0.113.9']);
    assert.deepEqual(readProfileServers().work.disabledAddresses, ['203.0.113.9']);

    await assert.rejects(
      () => setProfileServerAddressEnabled('work', '127.0.0.1', false, { env: process.env, probe }),
      (error) => error.statusCode === 400 && /loopback/.test(error.message),
    );
    await assert.rejects(
      () => setProfileServerAddressEnabled('work', 'not-an-ip', false, { env: process.env, probe }),
      (error) => error.statusCode === 400 && /IPv4/.test(error.message),
    );
    await assert.rejects(
      () => setProfileServerAddressEnabled('missing', '203.0.113.9', false, { env: process.env, probe }),
      (error) => error.statusCode === 404,
    );
    const target = statuses.work.lanAddresses[0];
    if (target) {
      const off = await setProfileServerAddressEnabled('work', target.address, false, { env: process.env, probe });
      const row = off.lanAddresses.find((item) => item.address === target.address);
      assert.equal(row.enabled, false);
      assert.equal(off.lanUrls.includes(row.url), false);
      const on = await setProfileServerAddressEnabled('work', target.address, true, { env: process.env, probe });
      assert.equal(on.lanAddresses.find((item) => item.address === target.address).enabled, true);
    }

    const stopped = await stopProfileServer('work', { env: process.env, probe, kill: () => {} });
    assert.equal(stopped.stopped, true);
    await assert.rejects(() => fetch(`http://127.0.0.1:${publicPort}/api/info`));
  } finally {
    await upstream.close();
  }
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

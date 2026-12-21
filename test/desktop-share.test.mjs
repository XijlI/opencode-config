import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { defaultServiceRegistrationFile } from '../src/desktop.mjs';
import {
  startDesktopShare, stopDesktopShare, getDesktopShareStatus, readDesktopShareSettings,
  resumeDesktopShare, desktopShareFile, createDesktopShareProxy, setDesktopShareAddressEnabled,
} from '../src/desktop-share.mjs';

let home;
let originalHome;
let originalUserProfile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-dshare-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(async () => {
  await stopDesktopShare({ env: process.env });
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

function writeRegistration(url, password = 'test-password') {
  const file = defaultServiceRegistrationFile(process.env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    url, password, pid: process.pid, version: '2.6.6',
  }));
}

async function startUpstream() {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const payload = JSON.stringify({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization || null,
        body,
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Upstream': 'yes' });
      res.end(payload);
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (_req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (chunk) => socket.write(chunk));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

test('Desktop LAN share proxies HTTP to the registered service, persists settings, and stops cleanly', async () => {
  const upstream = await startUpstream();
  try {
    writeRegistration(`http://127.0.0.1:${upstream.port}`);

    const started = await startDesktopShare({ env: process.env, port: 0 });
    assert.equal(started.ok, true);
    assert.equal(started.enabled, true);
    assert.equal(started.running, true);
    assert.equal(started.host, '0.0.0.0');
    assert.ok(started.port > 0);
    assert.equal(started.url, `http://127.0.0.1:${started.port}`);
    assert.equal(started.bindUrl, `http://0.0.0.0:${started.port}`);
    assert.equal(started.targetUrl, `http://127.0.0.1:${upstream.port}`);
    assert.equal(started.password, 'test-password');
    assert.ok(Array.isArray(started.lanUrls));
    assert.ok(Array.isArray(started.addresses));
    assert.deepEqual(readDesktopShareSettings(), { enabled: true, port: started.port, disabledAddresses: [] });
    assert.equal(fs.existsSync(desktopShareFile()), true);

    const response = await fetch(`http://127.0.0.1:${started.port}/hello?x=1`, {
      method: 'POST',
      headers: { Authorization: 'Basic abc', 'Content-Type': 'text/plain' },
      body: 'ping',
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-upstream'), 'yes');
    assert.deepEqual(await response.json(), {
      method: 'POST',
      url: '/hello?x=1',
      authorization: 'Basic abc',
      body: 'ping',
    });

    const unauthenticated = await fetch(`http://127.0.0.1:${started.port}/hello`);
    assert.equal(unauthenticated.status, 200);

    await stopDesktopShare({ env: process.env, disable: false });
    const pending = getDesktopShareStatus();
    assert.equal(pending.enabled, true);
    assert.equal(pending.running, false);
    assert.ok(pending.error);
    const resumed = await resumeDesktopShare();
    assert.equal(resumed.running, true);
    assert.equal(resumed.port, started.port);

    const stopped = await stopDesktopShare({ env: process.env });
    assert.equal(stopped.enabled, false);
    assert.equal(stopped.running, false);
    assert.equal(stopped.port, started.port);
    assert.deepEqual(readDesktopShareSettings(), { enabled: false, port: started.port, disabledAddresses: [] });
    const disabledResume = await resumeDesktopShare();
    assert.equal(disabledResume.running, false);

    const restarted = await startDesktopShare({ env: process.env });
    assert.equal(restarted.running, true);
    assert.equal(restarted.port, started.port);
  } finally {
    await upstream.close();
  }
});

test('Desktop LAN share returns 502 when no valid loopback Desktop service is registered', async () => {
  const started = await startDesktopShare({ env: process.env, port: 0 });
  assert.equal(started.targetUrl, null);
  const missing = await fetch(`http://127.0.0.1:${started.port}/api/info`);
  assert.equal(missing.status, 502);
  assert.match((await missing.json()).error, /not registered/);

  writeRegistration('http://192.168.1.5:28894');
  const nonLoopback = await fetch(`http://127.0.0.1:${started.port}/api/info`);
  assert.equal(nonLoopback.status, 502);
  assert.match((await nonLoopback.json()).error, /not registered/);
});

test('Desktop LAN share drops blocked local addresses and persists per-address switches', async () => {
  const upstream = await startUpstream();
  try {
    let blockLoopback = true;
    const proxy = createDesktopShareProxy({
      env: process.env,
      resolve: () => ({ host: '127.0.0.1', port: upstream.port }),
      isAddressDisabled: (address) => blockLoopback && address === '127.0.0.1',
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const proxyPort = proxy.address().port;
    await assert.rejects(() => fetch(`http://127.0.0.1:${proxyPort}/blocked`));
    blockLoopback = false;
    const allowed = await fetch(`http://127.0.0.1:${proxyPort}/allowed`);
    assert.equal(allowed.status, 200);
    proxy.destroyConnections();
    await new Promise((resolve) => proxy.close(() => resolve()));

    writeRegistration(`http://127.0.0.1:${upstream.port}`);
    const started = await startDesktopShare({ env: process.env, port: 0 });
    const disabled = await setDesktopShareAddressEnabled('203.0.113.9', false, { env: process.env });
    assert.deepEqual(disabled.disabledAddresses, ['203.0.113.9']);
    assert.deepEqual(readDesktopShareSettings().disabledAddresses, ['203.0.113.9']);
    const enabled = await setDesktopShareAddressEnabled('203.0.113.9', true, { env: process.env });
    assert.deepEqual(enabled.disabledAddresses, []);
    await assert.rejects(
      () => setDesktopShareAddressEnabled('127.0.0.1', false, { env: process.env }),
      (error) => error.statusCode === 400 && /loopback/.test(error.message),
    );
    await assert.rejects(
      () => setDesktopShareAddressEnabled('not-an-ip', false, { env: process.env }),
      (error) => error.statusCode === 400 && /IPv4/.test(error.message),
    );
    if (started.addresses.length) {
      const target = started.addresses[0].address;
      const off = await setDesktopShareAddressEnabled(target, false, { env: process.env });
      const row = off.addresses.find((item) => item.address === target);
      assert.equal(row.enabled, false);
      assert.equal(off.lanUrls.includes(row.url), false);
      const on = await setDesktopShareAddressEnabled(target, true, { env: process.env });
      assert.equal(on.addresses.find((item) => item.address === target).enabled, true);
    }
  } finally {
    await upstream.close();
  }
});

test('Desktop LAN share tunnels WebSocket upgrades to the Desktop service', async () => {
  const upstream = await startUpstream();
  try {
    writeRegistration(`http://127.0.0.1:${upstream.port}`);
    const started = await startDesktopShare({ env: process.env, port: 0 });

    const client = net.connect(started.port, '127.0.0.1');
    client.setNoDelay(true);
    let buffer = Buffer.alloc(0);
    const responseHeaders = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('upgrade timed out')), 2000);
      const onData = (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        const text = buffer.toString('utf8');
        const index = text.indexOf('\r\n\r\n');
        if (index === -1) return;
        clearTimeout(timer);
        client.off('data', onData);
        buffer = buffer.subarray(Buffer.byteLength(text.slice(0, index + 4)));
        resolve(text.slice(0, index));
      };
      client.on('data', onData);
      client.on('error', reject);
    });
    client.write('GET /ws HTTP/1.1\r\nHost: example.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nAuthorization: Basic abc\r\n\r\n');
    const headers = await responseHeaders;
    assert.match(headers, /^HTTP\/1\.1 101/);

    const echoed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('echo timed out')), 2000);
      const check = () => {
        if (buffer.length < 4) return;
        clearTimeout(timer);
        client.off('data', check);
        resolve(buffer.subarray(0, 4).toString('utf8'));
      };
      client.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        check();
      });
      client.on('error', reject);
    });
    client.write('ping');
    assert.equal(await echoed, 'ping');
    client.destroy();
  } finally {
    await upstream.close();
  }
});

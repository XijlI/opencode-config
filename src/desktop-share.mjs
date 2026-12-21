import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readRegistration } from './desktop.mjs';
import { listLanAddresses } from './profile-servers.mjs';

export const DESKTOP_SHARE_HOST = '0.0.0.0';
export const DESKTOP_SHARE_PORT_BASE = 4340;
export const DESKTOP_SHARE_PORT_SPAN = 10;

let active = null;

function homeOf(env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDisabledAddresses(value) {
  if (!Array.isArray(value)) return [];
  const addresses = new Set();
  for (const entry of value) {
    if (typeof entry === 'string' && net.isIP(entry) === 4) addresses.add(entry);
  }
  return [...addresses];
}

export function desktopShareFile(env = process.env) {
  return path.join(homeOf(env), '.config', 'opencode-config', 'desktop-share.json');
}

export function readDesktopShareSettings(env = process.env) {
  let parsed = null;
  try { parsed = JSON.parse(fs.readFileSync(desktopShareFile(env), 'utf8')); } catch { parsed = null; }
  const port = Number(parsed?.port);
  return {
    enabled: parsed?.enabled === true,
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DESKTOP_SHARE_PORT_BASE,
    disabledAddresses: normalizeDisabledAddresses(parsed?.disabledAddresses),
  };
}

function writeDesktopShareSettings(settings, env = process.env) {
  const file = desktopShareFile(env);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.desktop-share.${process.pid}.tmp`);
  const output = {
    version: 1,
    enabled: Boolean(settings.enabled),
    port: settings.port,
    disabledAddresses: normalizeDisabledAddresses(settings.disabledAddresses),
  };
  fs.writeFileSync(tmp, JSON.stringify(output, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function loopbackTarget(registration) {
  if (!registration?.url) return null;
  let url;
  try { url = new URL(registration.url); } catch { return null; }
  if (url.protocol !== 'http:') return null;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
  const port = Number(url.port) || 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host = url.hostname === 'localhost' ? '127.0.0.1' : url.hostname.replace(/^\[|\]$/g, '');
  return { host, port };
}

export function resolveDesktopShareTarget(env = process.env) {
  return loopbackTarget(readRegistration(env));
}

function sendProxyError(res, status, message) {
  if (res.headersSent) { res.destroy(); return; }
  const body = JSON.stringify({ error: message });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** Reverse proxy from LAN to the live registered OpenCode Desktop background service. */
export function createDesktopShareProxy({ env = process.env, resolve, isAddressDisabled } = {}) {
  const getTarget = resolve || (() => resolveDesktopShareTarget(env));
  const sockets = new Map();
  const blocked = (address) => Boolean(isAddressDisabled?.(address));
  const server = http.createServer((req, res) => {
    if (blocked(req.socket.localAddress)) {
      req.socket.destroy();
      return;
    }
    const target = getTarget();
    if (!target) {
      sendProxyError(res, 502, 'OpenCode Desktop background service is not registered');
      return;
    }
    const proxyReq = http.request({
      host: target.host,
      port: target.port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers },
    });
    proxyReq.on('response', (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', (error) => {
      sendProxyError(res, 502, `OpenCode Desktop service is unreachable: ${error.message}`);
    });
    res.on('close', () => {
      if (!res.writableEnded) proxyReq.destroy();
    });
    req.on('error', () => proxyReq.destroy());
    req.pipe(proxyReq);
  });

  server.on('connection', (socket) => {
    if (blocked(socket.localAddress)) {
      socket.destroy();
      return;
    }
    sockets.set(socket, socket.localAddress);
    socket.on('close', () => sockets.delete(socket));
  });

  server.on('upgrade', (req, socket, head) => {
    if (blocked(socket.localAddress)) {
      socket.destroy();
      return;
    }
    const target = getTarget();
    if (!target) {
      try { socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); } catch {}
      socket.destroy();
      return;
    }
    const upstream = net.connect({ host: target.host, port: target.port });
    upstream.setNoDelay(true);
    socket.setNoDelay(true);
    upstream.on('connect', () => {
      let raw = `${req.method || 'GET'} ${req.url || '/'} HTTP/1.1\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      }
      raw += '\r\n';
      upstream.write(raw);
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const tearDown = () => { socket.destroy(); upstream.destroy(); };
    upstream.on('error', tearDown);
    socket.on('error', tearDown);
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
  });

  server.on('clientError', (_error, socket) => {
    try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {}
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  server.destroyConnections = () => {
    for (const socket of [...sockets.keys()]) socket.destroy();
    sockets.clear();
  };
  server.destroyConnectionsForAddress = (address) => {
    for (const [socket, localAddress] of [...sockets.entries()]) {
      if (localAddress === address) socket.destroy();
    }
  };
  return server;
}

function listenOnce(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function listenWithFallback(server, startPort, host, tries) {
  if (startPort === 0) {
    await listenOnce(server, 0, host);
    return server.address().port;
  }
  for (let i = 0; i < tries; i++) {
    const port = startPort + i;
    try {
      await listenOnce(server, port, host);
      return port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
    }
  }
  throw new Error(`No free port in ${startPort}-${startPort + tries - 1}`);
}

export function getDesktopShareStatus(env = process.env) {
  const settings = readDesktopShareSettings(env);
  const registration = readRegistration(env);
  const running = Boolean(active?.server?.listening);
  const port = running ? active.port : settings.port;
  const disabled = active?.state?.disabled || new Set(settings.disabledAddresses);
  const addresses = running
    ? listLanAddresses(port).map((item) => ({ ...item, enabled: !disabled.has(item.address) }))
    : [];
  return {
    ok: true,
    enabled: settings.enabled,
    running,
    host: DESKTOP_SHARE_HOST,
    port,
    url: running ? `http://127.0.0.1:${port}` : null,
    bindUrl: running ? `http://${DESKTOP_SHARE_HOST}:${port}` : null,
    lanUrls: addresses.filter((item) => item.enabled).map((item) => item.url),
    addresses,
    disabledAddresses: [...disabled],
    targetUrl: registration?.url || null,
    password: registration?.password || '',
    error: running || !settings.enabled ? null : 'Saved as enabled, but the LAN share listener is not running',
  };
}

export async function startDesktopShare(options = {}) {
  const env = options.env || process.env;
  const settings = readDesktopShareSettings(env);
  const requestedPort = options.port !== undefined ? options.port : settings.port;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw Object.assign(new Error('Port must be between 1 and 65535'), { statusCode: 400 });
  }
  if (active?.server?.listening) {
    if (requestedPort === 0 || requestedPort === active.port) {
      if (!settings.enabled || settings.port !== active.port) {
        writeDesktopShareSettings({
          enabled: true,
          port: active.port,
          disabledAddresses: [...active.state.disabled],
        }, env);
      }
      return getDesktopShareStatus(env);
    }
    await stopDesktopShare({ env, disable: false });
  }

  const state = { disabled: new Set(settings.disabledAddresses) };
  const server = createDesktopShareProxy({
    env,
    resolve: options.resolve,
    isAddressDisabled: (address) => state.disabled.has(address),
  });
  let port;
  try {
    port = await listenWithFallback(
      server,
      requestedPort,
      DESKTOP_SHARE_HOST,
      options.tries ?? DESKTOP_SHARE_PORT_SPAN,
    );
  } catch (error) {
    throw Object.assign(new Error(`Could not start the Desktop LAN share listener: ${error.message}`), {
      statusCode: error.statusCode || 500,
    });
  }
  active = { server, port, state };
  writeDesktopShareSettings({
    enabled: true,
    port,
    disabledAddresses: settings.disabledAddresses,
  }, env);
  return getDesktopShareStatus(env);
}

/** Enable or disable LAN access on one local IPv4 address (saved and enforced immediately). */
export async function setDesktopShareAddressEnabled(address, enabled, options = {}) {
  const env = options.env || process.env;
  if (typeof address !== 'string' || net.isIP(address) !== 4) {
    throw Object.assign(new Error('A valid IPv4 address is required'), { statusCode: 400 });
  }
  if (address.startsWith('127.')) {
    throw Object.assign(new Error('The loopback address cannot be disabled'), { statusCode: 400 });
  }
  if (typeof enabled !== 'boolean') {
    throw Object.assign(new Error('enabled must be true or false'), { statusCode: 400 });
  }
  const settings = readDesktopShareSettings(env);
  const disabled = new Set(settings.disabledAddresses);
  const wasDisabled = disabled.has(address);
  if (enabled) disabled.delete(address); else disabled.add(address);
  writeDesktopShareSettings({ ...settings, disabledAddresses: [...disabled] }, env);
  if (active) {
    active.state.disabled = new Set(disabled);
    if (!enabled && !wasDisabled) active.server.destroyConnectionsForAddress?.(address);
  }
  return getDesktopShareStatus(env);
}

export async function stopDesktopShare(options = {}) {
  const env = options.env || process.env;
  const current = active;
  active = null;
  if (current) {
    const { server } = current;
    await new Promise((resolve) => {
      try { server.destroyConnections?.(); } catch {}
      try { server.close(() => resolve()); } catch { resolve(); }
    });
  }
  const settings = readDesktopShareSettings(env);
  const port = current?.port || settings.port;
  const disabledAddresses = current ? [...current.state.disabled] : settings.disabledAddresses;
  if (options.disable !== false) writeDesktopShareSettings({ enabled: false, port, disabledAddresses }, env);
  return getDesktopShareStatus(env);
}

/** Restart the LAN share listener at GUI startup when it was left enabled. */
export async function resumeDesktopShare(env = process.env) {
  const settings = readDesktopShareSettings(env);
  if (!settings.enabled) return getDesktopShareStatus(env);
  return startDesktopShare({ env });
}

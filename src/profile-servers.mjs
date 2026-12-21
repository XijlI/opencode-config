import { spawn as spawnChild, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PROFILE, homeDir, profileEnv, profileNameOk, profilePaths } from './paths.mjs';
import { resolveOpencodeBin } from './opencode.mjs';
import { detectDesktopProfile, probeService } from './desktop.mjs';

export const PROFILE_SERVER_HOST = '127.0.0.1';
export const PROFILE_SERVER_LAN_HOST = '0.0.0.0';
const SERVER_HOST = PROFILE_SERVER_HOST;
export const PROFILE_SERVER_PORT_BASE = 4200;
export const PROFILE_SERVER_PORT_SPAN = 100;

export function normalizeServerHost(host) {
  if (host === undefined || host === null || host === '') return PROFILE_SERVER_HOST;
  if (host === PROFILE_SERVER_HOST || host === PROFILE_SERVER_LAN_HOST) return host;
  throw Object.assign(new Error('Server host must be 127.0.0.1 or 0.0.0.0'), { statusCode: 400 });
}

function storedHost(value) {
  return value === PROFILE_SERVER_HOST || value === PROFILE_SERVER_LAN_HOST ? value : null;
}

function interfaceKind(name) {
  const value = String(name || '').toLowerCase();
  if (/wi-?fi|wlan|wireless/.test(value)) return 'wifi';
  if (/ethernet|local area connection|^eth\d|^en\d|^enp/.test(value)) return 'ethernet';
  if (/radmin|atrust|vnic|vpn|wireguard|tailscale|zerotier|wintun|openvpn|anyconnect|globalprotect|fortinet|softether|hamachi|nordlynx|warp|^tun\d|^tap\d|^wg\d/.test(value)) return 'vpn';
  if (/vmware|vmnet|virtualbox|vbox|hyper-v|vethernet|docker|wsl|loopback|br-|veth/.test(value)) return 'virtual';
  return 'other';
}

const INTERFACE_KIND_ORDER = { wifi: 0, ethernet: 1, other: 2, vpn: 3, virtual: 4 };

/** Non-loopback IPv4 addresses on this machine, labelled and sorted with physical adapters first. */
export function listLanAddresses(port) {
  const entries = [];
  const seen = new Set();
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const info of list || []) {
      if (!((info?.family === 'IPv4' || info?.family === 4) && !info.internal && info.address)) continue;
      if (seen.has(info.address)) continue;
      seen.add(info.address);
      entries.push({
        interface: name,
        address: info.address,
        url: `http://${info.address}:${port}`,
        kind: interfaceKind(name),
      });
    }
  }
  return entries.sort((a, b) => (
    INTERFACE_KIND_ORDER[a.kind] - INTERFACE_KIND_ORDER[b.kind]
    || a.interface.localeCompare(b.interface)
    || a.address.localeCompare(b.address)
  ));
}

export function lanServerUrls(port) {
  return listLanAddresses(port).map((entry) => entry.url);
}

function homeOf(env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Saved extra-server settings per profile (port + password survive stops, restarts and GUI reloads). */
export function profileServersFile(env = process.env) {
  return path.join(homeOf(env), '.config', 'opencode-config', 'servers.json');
}

function readServersDoc(env = process.env) {
  let parsed = null;
  try { parsed = JSON.parse(fs.readFileSync(profileServersFile(env), 'utf8')); } catch { parsed = null; }
  const hosts = {};
  if (isObject(parsed?.hosts)) {
    for (const [name, value] of Object.entries(parsed.hosts)) {
      const host = storedHost(value);
      if (profileNameOk(name) && host) hosts[name] = host;
    }
  }
  const profiles = {};
  if (isObject(parsed?.profiles)) {
    for (const [name, entry] of Object.entries(parsed.profiles)) {
      if (!profileNameOk(name) || !isObject(entry)) continue;
      const port = Number(entry.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      if (typeof entry.password !== 'string' || !entry.password) continue;
      profiles[name] = {
        port,
        password: entry.password,
        host: storedHost(entry.host) || hosts[name] || SERVER_HOST,
        pid: Number.isInteger(entry.pid) && entry.pid > 0 ? entry.pid : null,
        startedAt: typeof entry.startedAt === 'string' ? entry.startedAt : null,
        version: typeof entry.version === 'string' ? entry.version : null,
      };
    }
  }
  return { profiles, hosts };
}

function writeServersDoc(doc, env = process.env) {
  const file = profileServersFile(env);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.servers.${process.pid}.tmp`);
  const output = { version: 1, profiles: doc.profiles };
  if (Object.keys(doc.hosts).length) output.hosts = doc.hosts;
  fs.writeFileSync(tmp, JSON.stringify(output, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readProfileServers(env = process.env) {
  return readServersDoc(env).profiles;
}

/** Saved per-profile bind host preferences, including profiles not started yet. */
export function readProfileServerHosts(env = process.env) {
  return readServersDoc(env).hosts;
}

function profileExistsIn(name, env = process.env) {
  if (!profileNameOk(name)) return false;
  if (name === DEFAULT_PROFILE) return true;
  try { return fs.statSync(profilePaths(name, env).root).isDirectory(); } catch { return false; }
}

/**
 * Prefer the CLI bundled with OpenCode Desktop so the extra server matches the Desktop version
 * (Desktop refuses servers on a different version). Falls back to the regular CLI.
 */
export function resolveProfileServerBin(env = process.env) {
  if (env.OPENCODE_SERVER_BIN) return env.OPENCODE_SERVER_BIN;
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(homeOf(env), 'AppData', 'Local');
    const bundled = path.join(local, 'Programs', 'ai.opencode.desktop', 'opencode-cli.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  return resolveOpencodeBin();
}

function preferredPort(name) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PROFILE_SERVER_PORT_BASE + (hash % PROFILE_SERVER_PORT_SPAN);
}

export function isPortFree(port, host = SERVER_HOST) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, host);
  });
}

async function allocatePort(name, entry, entries, isFree) {
  if (
    entry?.port
    && !Object.entries(entries).some(([other, value]) => other !== name && value.port === entry.port)
    && await isFree(entry.port)
  ) {
    return entry.port;
  }
  const reserved = new Set(Object.entries(entries).filter(([other]) => other !== name).map(([, value]) => value.port));
  const offset = preferredPort(name) - PROFILE_SERVER_PORT_BASE;
  for (let i = 0; i < PROFILE_SERVER_PORT_SPAN; i++) {
    const port = PROFILE_SERVER_PORT_BASE + ((offset + i) % PROFILE_SERVER_PORT_SPAN);
    if (reserved.has(port)) continue;
    if (await isFree(port)) return port;
  }
  throw Object.assign(
    new Error(`No free port for a profile server in ${PROFILE_SERVER_PORT_BASE}-${PROFILE_SERVER_PORT_BASE + PROFILE_SERVER_PORT_SPAN - 1}`),
    { statusCode: 503 },
  );
}

function serverEnv(name, password, env) {
  return { ...env, ...profileEnv(name, env), OPENCODE_SERVER_PASSWORD: password };
}

export async function probeProfileServer(port, password, timeoutMs = 1200) {
  const url = `http://${SERVER_HOST}:${port}`;
  const result = await probeService(url, password, timeoutMs);
  return result.ok
    ? { ok: true, url, info: result.info || {} }
    : { ok: false, url, error: result.error || 'Unreachable' };
}

export function defaultKillPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    } catch {}
    return;
  }
  try { process.kill(pid); } catch {}
}

function spawnDetached(bin, args, env, options = {}) {
  if (options.spawn) return options.spawn(bin, args, env);
  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  const child = spawnChild(bin, args, {
    env,
    cwd: homeDir(),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    shell: useShell,
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve(child);
    });
  });
}

function publicInfo(name, entry, { running, pid, version, error, alreadyRunning } = {}) {
  const host = entry.host || SERVER_HOST;
  const lanAddresses = host === PROFILE_SERVER_LAN_HOST ? listLanAddresses(entry.port) : [];
  return {
    ok: true,
    profile: name,
    port: entry.port,
    host,
    url: `http://${SERVER_HOST}:${entry.port}`,
    bindUrl: `http://${host}:${entry.port}`,
    lanUrls: lanAddresses.map((item) => item.url),
    lanAddresses,
    lan: host === PROFILE_SERVER_LAN_HOST,
    password: entry.password,
    running: Boolean(running),
    pid: running && Number.isInteger(pid) ? pid : null,
    version: running ? version || null : null,
    error: running ? null : (error || null),
    ...(alreadyRunning === undefined ? {} : { alreadyRunning }),
  };
}

/** Save a profile's bind host for future starts, or update it while its server is stopped. */
export async function setProfileServerHost(name, host, options = {}) {
  const env = options.env || process.env;
  if (!profileNameOk(name) || !profileExistsIn(name, env)) {
    throw Object.assign(new Error('Profile not found'), { statusCode: 404 });
  }
  const nextHost = normalizeServerHost(host);
  const doc = readServersDoc(env);
  const entry = doc.profiles[name];
  if (entry) {
    const probe = options.probe || ((item) => probeProfileServer(item.port, item.password, options.probeTimeoutMs ?? 1200));
    let current = null;
    try { current = await probe({ ...entry }); } catch { current = null; }
    if (current?.ok && entry.host !== nextHost) {
      throw Object.assign(new Error('Stop the server before changing its bind address.'), { statusCode: 409 });
    }
    if (entry.host !== nextHost) doc.profiles[name] = { ...entry, host: nextHost };
  }
  doc.hosts[name] = nextHost;
  writeServersDoc(doc, env);
  return { ok: true, profile: name, host: nextHost };
}

/** Status of every profile that has extra-server settings, probed in parallel. */
export async function getProfileServerStatuses(env = process.env, options = {}) {
  const entries = readProfileServers(env);
  const timeoutMs = options.probeTimeoutMs ?? 800;
  const probe = options.probe || ((item) => probeProfileServer(item.port, item.password, timeoutMs));
  const statuses = {};
  await Promise.all(Object.entries(entries).map(async ([name, entry]) => {
    let result;
    try { result = await probe({ ...entry }); } catch (error) { result = { ok: false, error: error?.message || 'Unreachable' }; }
    const running = Boolean(result?.ok);
    statuses[name] = publicInfo(name, entry, {
      running,
      pid: result?.info?.pid ?? entry.pid,
      version: result?.info?.version,
      error: result?.error,
    });
    delete statuses[name].alreadyRunning;
  }));
  return statuses;
}

/**
 * Start a profile as its own foreground-style `opencode serve` on a fixed local port, detached from
 * this GUI. The local Desktop service is untouched, so this profile can be used alongside it.
 */
export async function startProfileServer(name, options = {}) {
  const env = options.env || process.env;
  if (!profileExistsIn(name, env)) {
    throw Object.assign(new Error('Profile not found'), { statusCode: 404 });
  }
  const desktopProfile = options.desktopProfile !== undefined ? options.desktopProfile : detectDesktopProfile(env).profile;
  if (desktopProfile === name) {
    throw Object.assign(
      new Error('This profile is already the local OpenCode Desktop service. Activate another profile for the local service to run this one alongside it.'),
      { statusCode: 409 },
    );
  }

  const doc = readServersDoc(env);
  const entries = doc.profiles;
  const existing = entries[name];
  const requestedHost = options.host !== undefined ? normalizeServerHost(options.host) : null;
  const desiredHost = requestedHost || existing?.host || doc.hosts[name] || SERVER_HOST;
  const probe = options.probe || ((item) => probeProfileServer(item.port, item.password, item.timeoutMs ?? 1200));
  const kill = options.kill || defaultKillPid;
  const timeoutMs = options.probeTimeoutMs ?? 15_000;
  const pollIntervalMs = options.pollIntervalMs ?? 250;
  const isFree = options.isPortFree
    ? (port) => options.isPortFree(port, desiredHost)
    : (port) => isPortFree(port, desiredHost);

  if (existing) {
    let current;
    try { current = await probe({ ...existing, timeoutMs: 1200 }); } catch { current = null; }
    if (current?.ok) {
      if (existing.host !== desiredHost) {
        throw Object.assign(
          new Error(`The server for profile "${name}" is already running on ${existing.host}. Stop it before changing its bind address to ${desiredHost}.`),
          { statusCode: 409 },
        );
      }
      const info = current.info || {};
      entries[name] = {
        ...existing,
        pid: Number.isInteger(info.pid) ? info.pid : existing.pid,
        version: typeof info.version === 'string' ? info.version : existing.version,
      };
      doc.hosts[name] = desiredHost;
      writeServersDoc(doc, env);
      return publicInfo(name, entries[name], {
        running: true,
        pid: entries[name].pid,
        version: entries[name].version,
        alreadyRunning: true,
      });
    }
  }

  const paths = profilePaths(name, env);
  fs.mkdirSync(paths.configDir, { recursive: true });
  fs.mkdirSync(paths.dataDir, { recursive: true });

  const port = options.port || await allocatePort(name, existing, entries, isFree);
  const password = existing?.password && existing.password.length >= 16
    ? existing.password
    : crypto.randomBytes(32).toString('base64url');

  entries[name] = {
    ...(existing || {}),
    port,
    password,
    host: desiredHost,
    pid: null,
    startedAt: existing?.startedAt || null,
    version: existing?.version || null,
  };
  doc.hosts[name] = desiredHost;
  writeServersDoc(doc, env);

  const bin = options.bin || resolveProfileServerBin(env);
  const args = ['serve', '--hostname', desiredHost, '--port', String(port)];
  let child;
  try {
    child = await spawnDetached(bin, args, serverEnv(name, password, env), { spawn: options.spawn });
  } catch (error) {
    throw Object.assign(new Error(`Could not start the OpenCode server for profile "${name}": ${error?.message || 'spawn failed'}`), { statusCode: 500 });
  }

  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await probe({ port, password, timeoutMs: 1000 }); } catch (error) { last = { ok: false, error: error?.message }; }
    if (last?.ok) break;
    await wait(pollIntervalMs);
  }

  if (!last?.ok) {
    if (child?.pid) kill(child.pid);
    entries[name] = { ...entries[name], pid: null };
    writeServersDoc(doc, env);
    throw Object.assign(
      new Error(`The server for profile "${name}" did not answer on http://${SERVER_HOST}:${port}${last?.error ? ` (${last.error})` : ''}`),
      { statusCode: 502 },
    );
  }

  const info = last.info || {};
  entries[name] = {
    ...entries[name],
    pid: Number.isInteger(info.pid) ? info.pid : (Number.isInteger(child?.pid) ? child.pid : null),
    startedAt: new Date().toISOString(),
    version: typeof info.version === 'string' ? info.version : entries[name].version,
  };
  writeServersDoc(doc, env);
  return publicInfo(name, entries[name], {
    running: true,
    pid: entries[name].pid,
    version: entries[name].version,
    alreadyRunning: false,
  });
}

/** Stop a running extra profile server. Its saved port and password stay for the next start. */
export async function stopProfileServer(name, options = {}) {
  const env = options.env || process.env;
  if (!profileNameOk(name)) throw Object.assign(new Error('Invalid profile name'), { statusCode: 400 });
  const doc = readServersDoc(env);
  const entries = doc.profiles;
  const entry = entries[name];
  if (!entry) {
    return {
      ok: true,
      profile: name,
      stopped: false,
      wasRunning: false,
      host: doc.hosts[name] || SERVER_HOST,
    };
  }
  const probe = options.probe || ((item) => probeProfileServer(item.port, item.password, 1200));
  const kill = options.kill || defaultKillPid;
  let current;
  try { current = await probe({ ...entry }); } catch { current = null; }
  const running = Boolean(current?.ok);
  const pid = running ? (Number.isInteger(current.info?.pid) ? current.info.pid : entry.pid) : null;
  let stopped = false;
  if (Number.isInteger(pid) && pid > 0) {
    kill(pid);
    stopped = true;
  }
  entries[name] = { ...entry, pid: null };
  writeServersDoc(doc, env);
  const lanAddresses = entry.host === PROFILE_SERVER_LAN_HOST ? listLanAddresses(entry.port) : [];
  return {
    ok: true,
    profile: name,
    stopped,
    wasRunning: running,
    port: entry.port,
    host: entry.host || SERVER_HOST,
    url: `http://${SERVER_HOST}:${entry.port}`,
    bindUrl: `http://${entry.host || SERVER_HOST}:${entry.port}`,
    lanUrls: lanAddresses.map((item) => item.url),
    lanAddresses,
  };
}

/** Remove a profile's extra-server settings (used when the profile is deleted). */
export function forgetProfileServer(name, env = process.env) {
  const doc = readServersDoc(env);
  const hadProfile = Object.hasOwn(doc.profiles, name);
  const hadHost = Object.hasOwn(doc.hosts, name);
  if (!hadProfile && !hadHost) return false;
  delete doc.profiles[name];
  delete doc.hosts[name];
  writeServersDoc(doc, env);
  return true;
}

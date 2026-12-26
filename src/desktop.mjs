import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { atomicWrite } from './config.mjs';
import { parseJsonc } from './jsonc.mjs';
import { DEFAULT_PROFILE, profileNameOk, profilePaths } from './paths.mjs';
import { runOpencode } from './opencode.mjs';

export const CONFIG_ENV_KEYS = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME'];

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function homeOf(env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

function getEnvCi(obj, key) {
  if (!isObject(obj)) return undefined;
  if (Object.hasOwn(obj, key)) return obj[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function setEnvCi(obj, key, value) {
  for (const existing of Object.keys(obj)) {
    if (existing.toLowerCase() === key.toLowerCase()) delete obj[existing];
  }
  if (value !== null && value !== undefined) obj[key] = value;
}

function normalizeDir(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const resolved = path.resolve(value.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function profileExistsIn(name, env) {
  if (!profileNameOk(name)) return false;
  if (name === DEFAULT_PROFILE) return true;
  const dir = path.join(homeOf(env), '.config', 'opencode-config', 'profiles', name);
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

function readJsonObject(file, { strict = true } = {}) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  const parsed = parseJsonc(text, undefined);
  if (parsed.error) {
    if (!strict) return {};
    throw Object.assign(new Error(`Invalid JSON in ${file}: ${parsed.error}`), { statusCode: 500 });
  }
  return isObject(parsed.value) ? parsed.value : {};
}

export function defaultServiceConfigFile(env = process.env) {
  return path.join(profilePaths(DEFAULT_PROFILE, env).configDir, 'service.json');
}

export function defaultServiceRegistrationFile(env = process.env) {
  return path.join(profilePaths(DEFAULT_PROFILE, env).stateDir, 'service.json');
}

export function readDesktopEnvMap(env = process.env) {
  const file = defaultServiceConfigFile(env);
  const config = readJsonObject(file, { strict: false });
  return { file, config, env: isObject(config.env) ? { ...config.env } : {} };
}

/**
 * Which profile is the OpenCode background service configured to serve?
 * Derived from the XDG env saved in the default config's service.json, so it survives restarts and
 * also reflects manual edits made with `opencode service set env`.
 */
export function detectDesktopProfile(env = process.env) {
  const { file, env: envMap } = readDesktopEnvMap(env);
  const configHome = normalizeDir(getEnvCi(envMap, 'XDG_CONFIG_HOME'));
  const dataHome = normalizeDir(getEnvCi(envMap, 'XDG_DATA_HOME'));
  if (!configHome && !dataHome) {
    return { profile: DEFAULT_PROFILE, custom: false, env: envMap, configFile: file };
  }

  const names = [DEFAULT_PROFILE];
  const profilesRoot = path.join(homeOf(env), '.config', 'opencode-config', 'profiles');
  if (fs.existsSync(profilesRoot)) {
    for (const entry of fs.readdirSync(profilesRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && profileNameOk(entry.name) && entry.name !== DEFAULT_PROFILE) names.push(entry.name);
    }
  }
  for (const name of names) {
    let paths;
    try { paths = profilePaths(name, env); } catch { continue; }
    const matchConfig = normalizeDir(paths.configHome) === configHome;
    const matchData = !dataHome || normalizeDir(paths.dataHome) === dataHome;
    if (matchConfig && matchData) {
      return { profile: name, custom: false, env: envMap, configFile: file };
    }
  }
  return { profile: null, custom: true, env: envMap, configFile: file };
}

/**
 * Point the background service at a profile by saving XDG_CONFIG_HOME / XDG_DATA_HOME into the
 * default config's service.json `env` block. The service inherits it when it is (re)started by
 * either this app or OpenCode Desktop. `default` simply removes those two overrides.
 */
export function setDesktopProfileEnv(name, env = process.env) {
  if (!profileNameOk(name) || !profileExistsIn(name, env)) {
    throw Object.assign(new Error('Profile not found'), { statusCode: 404 });
  }
  const file = defaultServiceConfigFile(env);
  const config = readJsonObject(file);
  const defaultPassword = typeof config.password === 'string' && config.password ? config.password : null;

  const nextEnv = isObject(config.env) ? { ...config.env } : {};
  for (const key of CONFIG_ENV_KEYS) setEnvCi(nextEnv, key, null);
  let targetPaths = null;
  if (name !== DEFAULT_PROFILE) {
    targetPaths = profilePaths(name, env);
    nextEnv.XDG_CONFIG_HOME = targetPaths.configHome;
    nextEnv.XDG_DATA_HOME = targetPaths.dataHome;
  }
  if (Object.keys(nextEnv).length) config.env = nextEnv; else delete config.env;
  atomicWrite(file, JSON.stringify(config, null, 2) + '\n');

  // Keep the service password stable across profile switches by copying the default one.
  if (name !== DEFAULT_PROFILE && targetPaths && defaultPassword) {
    const targetFile = path.join(targetPaths.configDir, 'service.json');
    const targetConfig = readJsonObject(targetFile);
    if (targetConfig.password !== defaultPassword) {
      targetConfig.password = defaultPassword;
      atomicWrite(targetFile, JSON.stringify(targetConfig, null, 2) + '\n');
    }
  }
  return { profile: name, env: nextEnv, file };
}

export function readRegistration(env = process.env) {
  const file = defaultServiceRegistrationFile(env);
  const config = readJsonObject(file, { strict: false });
  if (!config || typeof config.url !== 'string') return null;
  return {
    file,
    url: config.url,
    password: typeof config.password === 'string' ? config.password : '',
    pid: config.pid,
    version: config.version,
    id: config.id,
  };
}

export async function probeService(url, password, timeoutMs = 1200) {
  try {
    const response = await fetch(new URL('/api/info', url), {
      headers: { Authorization: 'Basic ' + Buffer.from(`opencode:${password || ''}`).toString('base64') },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, status: response.status, error: `HTTP ${response.status}` };
    const info = await response.json();
    return { ok: true, info };
  } catch (error) {
    return { ok: false, error: error?.name === 'TimeoutError' ? 'Timed out' : (error?.message || 'Unreachable') };
  }
}

export async function probeDesktopService(env = process.env) {
  const registration = readRegistration(env);
  if (!registration) return { ok: false, registered: false, error: 'No background service is registered' };
  const result = await probeService(registration.url, registration.password);
  return {
    ok: result.ok,
    registered: true,
    url: registration.url,
    pid: result.info?.pid ?? registration.pid,
    version: result.info?.version ?? registration.version,
    info: result.info,
    error: result.ok ? null : result.error,
  };
}

export async function getDesktopStatus(env = process.env) {
  const detection = detectDesktopProfile(env);
  const probe = await probeDesktopService(env);
  return {
    profile: detection.profile,
    custom: detection.custom,
    env: detection.env,
    configFile: detection.configFile,
    registrationFile: defaultServiceRegistrationFile(env),
    service: {
      registered: probe.registered !== false && Boolean(readRegistration(env)),
      reachable: Boolean(probe.ok),
      url: probe.url || null,
      pid: probe.pid ?? null,
      version: probe.version ?? null,
      error: probe.error || null,
    },
  };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReady(probe, env, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  let last = { ok: false, error: 'Service did not answer' };
  while (Date.now() < deadline) {
    try { last = await probe(env); } catch (error) { last = { ok: false, error: error.message }; }
    if (last?.ok) return last;
    await wait(pollMs);
  }
  return last;
}

function defaultRunner(env) {
  return (args) => runOpencode(args, {
    env: { ...env },
    timeout: args[0] === 'service' && (args[1] === 'start' || args[1] === 'restart') ? 60_000 : 25_000,
  });
}

function cleanError(result) {
  const text = (result?.stderr || result?.stdout || 'Unknown error').trim();
  return text.split(/\r?\n/).slice(-6).join('\n');
}

/**
 * Switch the local OpenCode background service to a profile: save its XDG env, stop the old
 * service, start a new one, and wait until /api/info answers. OpenCode Desktop reconnects to the
 * restarted service on its own; if it still shows the previous profile, reload its window.
 */
export async function activateDesktopProfile(name, options = {}) {
  const env = options.env || process.env;
  const run = options.runner || defaultRunner(env);
  const probe = options.probe || ((targetEnv) => probeDesktopService(targetEnv));
  const timeoutMs = options.healthTimeoutMs ?? 20_000;
  const pollMs = options.pollIntervalMs ?? 300;

  if (!profileNameOk(name) || !profileExistsIn(name, env)) {
    throw Object.assign(new Error('Profile not found'), { statusCode: 404 });
  }
  const before = detectDesktopProfile(env);
  const alreadyActive = before.profile === name;

  if (alreadyActive) {
    // Reloading config is not enough to pick up env edits from service.json: the service only
    // reads its environment when the process starts, so restart the background service itself.
    const restart = await run(['service', 'restart']);
    if (!restart.ok) {
      throw Object.assign(new Error(`Could not restart the OpenCode background service.\n${cleanError(restart)}`), { statusCode: 500 });
    }
    await run(['reload']);
    const health = await waitForReady(probe, env, timeoutMs, pollMs);
    if (!health.ok) {
      throw Object.assign(new Error(`Background service did not become ready: ${health.error || 'unknown error'}`), { statusCode: 503 });
    }
    return {
      ok: true,
      alreadyActive: true,
      profile: name,
      previous: name,
      service: { url: health.url || null, pid: health.pid ?? null, version: health.version ?? null },
      env: detectDesktopProfile(env).env,
    };
  }

  const configFile = defaultServiceConfigFile(env);
  const previousRaw = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : null;
  setDesktopProfileEnv(name, env);

  await run(['service', 'stop']);
  const started = await run(['service', 'start']);
  if (!started.ok) {
    // Roll back the saved environment and try to restore the previous service.
    try {
      if (previousRaw === null) { if (fs.existsSync(configFile)) fs.rmSync(configFile, { force: true }); }
      else atomicWrite(configFile, previousRaw);
      await run(['service', 'start']);
    } catch {}
    throw Object.assign(new Error(`Could not start the OpenCode background service for profile "${name}".\n${cleanError(started)}`), { statusCode: 500 });
  }

  const health = await waitForReady(probe, env, timeoutMs, pollMs);
  if (!health?.ok) {
    try {
      await run(['service', 'stop']);
      if (previousRaw === null) { if (fs.existsSync(configFile)) fs.rmSync(configFile, { force: true }); }
      else atomicWrite(configFile, previousRaw);
      await run(['service', 'start']);
    } catch {}
    throw Object.assign(new Error(`Background service did not become ready for profile "${name}": ${health?.error || 'timed out'}`), { statusCode: 503 });
  }

  return {
    ok: true,
    alreadyActive: false,
    profile: name,
    previous: before.profile,
    service: { url: health.url || null, pid: health.pid ?? null, version: health.version ?? null },
    env: detectDesktopProfile(env).env,
  };
}

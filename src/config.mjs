import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { applyJsoncOps, parseJsonc, parseJsoncStrict, stringifyJsonc, JsoncError } from './jsonc.mjs';
import { backupsDir, profilePaths } from './paths.mjs';

export const CONFIG_BASENAMES = ['opencode.jsonc', 'opencode.json'];
export const DEFAULT_CONFIG = { $schema: 'https://opencode.ai/config.json' };

export function revisionOf(text) {
  return crypto.createHash('sha256').update(text ?? '').digest('hex');
}

export function configFilesIn(dir) {
  const files = [];
  for (const name of ['opencode.json', 'opencode.jsonc']) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) files.push(file);
  }
  return files;
}

export function findConfigFile(configDir) {
  for (const name of CONFIG_BASENAMES) {
    const file = path.join(configDir, name);
    if (fs.existsSync(file)) return file;
  }
  return path.join(configDir, 'opencode.jsonc');
}

export function ensureConfigFile(configDir) {
  const existing = configFilesIn(configDir)[0];
  if (existing) return existing;
  fs.mkdirSync(configDir, { recursive: true });
  const file = path.join(configDir, 'opencode.jsonc');
  fs.writeFileSync(file, stringifyJsonc(DEFAULT_CONFIG), 'utf8');
  return file;
}

function backupFile(profileName, file) {
  if (!fs.existsSync(file)) return null;
  try {
    const dir = path.join(backupsDir(), profileName);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(dir, `${stamp}-${path.basename(file)}`);
    fs.copyFileSync(file, target);
    const entries = fs.readdirSync(dir).sort();
    for (const old of entries.slice(0, Math.max(0, entries.length - 30))) {
      try { fs.rmSync(path.join(dir, old), { force: true }); } catch {}
    }
    return target;
  } catch {
    return null;
  }
}

export function atomicWrite(file, content) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

/** Read the active global OpenCode config for a profile. */
export function readConfig(profile = 'default', env = process.env) {
  const paths = profilePaths(profile, env);
  const file = findConfigFile(paths.configDir);
  const exists = fs.existsSync(file);
  const content = exists ? fs.readFileSync(file, 'utf8') : stringifyJsonc(DEFAULT_CONFIG);
  const parsed = parseJsonc(content);
  let config = parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value) ? parsed.value : {};
  if (parsed.error) config = {};
  return {
    profile,
    file,
    dir: paths.configDir,
    exists,
    content,
    revision: exists ? revisionOf(content) : null,
    config,
    parseError: parsed.error,
  };
}

export function readConfigAt(file) {
  const content = fs.readFileSync(file, 'utf8');
  const parsed = parseJsonc(content);
  return {
    file,
    content,
    revision: revisionOf(content),
    config: parsed.error ? {} : (parsed.value ?? {}),
    parseError: parsed.error,
  };
}

function assertObjectConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('Configuration must be a JSON object'), { statusCode: 400 });
  }
}

/** Apply comment-preserving operations to the active global config. */
export function applyConfigOps(profile, ops, expectedRevision, env = process.env) {
  const current = readConfig(profile, env);
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    throw Object.assign(new Error('Configuration changed on disk. Reload before saving.'), { statusCode: 409 });
  }
  if (current.parseError) {
    throw Object.assign(new Error(`Configuration has invalid JSONC: ${current.parseError}`), { statusCode: 400 });
  }
  if (!Array.isArray(ops) || ops.length === 0) {
    throw Object.assign(new Error('No edit operations supplied'), { statusCode: 400 });
  }
  let next;
  try {
    next = applyJsoncOps(current.content, ops);
  } catch (error) {
    throw Object.assign(new Error(error.message), { statusCode: 400 });
  }
  const parsed = parseJsonc(next);
  if (parsed.error) throw Object.assign(new Error(`Invalid configuration: ${parsed.error}`), { statusCode: 400 });
  assertObjectConfig(parsed.value);
  backupFile(profile, current.file);
  atomicWrite(current.file, next);
  return readConfig(profile, env);
}

export function writeRawConfig(profile, content, expectedRevision, env = process.env) {
  if (typeof content !== 'string') throw Object.assign(new Error('Content must be a string'), { statusCode: 400 });
  const current = readConfig(profile, env);
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    throw Object.assign(new Error('Configuration changed on disk. Reload before saving.'), { statusCode: 409 });
  }
  let parsed;
  try {
    parsed = parseJsoncStrict(content);
  } catch (error) {
    const message = error instanceof JsoncError ? error.message : 'Invalid JSONC';
    throw Object.assign(new Error(message), { statusCode: 400 });
  }
  assertObjectConfig(parsed);
  backupFile(profile, current.file);
  atomicWrite(current.file, content.endsWith('\n') ? content : content + '\n');
  return readConfig(profile, env);
}

export function isNativeConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return false;
  const mcp = config.mcp;
  const nativeMcp = mcp && typeof mcp === 'object' && !Array.isArray(mcp)
    && ((mcp.servers && typeof mcp.servers === 'object' && !Array.isArray(mcp.servers) && !('type' in mcp.servers))
      || (mcp.timeout && typeof mcp.timeout === 'object' && !Array.isArray(mcp.timeout) && !('type' in mcp.timeout)));
  return Array.isArray(config.permissions)
    || Array.isArray(config.plugins)
    || Object.hasOwn(config, 'agents')
    || Object.hasOwn(config, 'snapshots')
    || Object.hasOwn(config, 'update')
    || Boolean(nativeMcp);
}

import fs from 'node:fs';
import { atomicWrite } from './config.mjs';
import { parseJsonc } from './jsonc.mjs';
import { CONFIG_ENV_KEYS, defaultServiceConfigFile } from './desktop.mjs';

export const SERVER_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_ENV_ENTRIES = 200;
const MAX_ENV_VALUE_LENGTH = 64 * 1024;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bad(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function isManagedName(name) {
  const lower = String(name || '').toLowerCase();
  return CONFIG_ENV_KEYS.some((key) => key.toLowerCase() === lower);
}

function readServiceFile(file) {
  if (!fs.existsSync(file)) return { exists: false, config: {} };
  const text = fs.readFileSync(file, 'utf8');
  const parsed = parseJsonc(text, undefined);
  if (parsed.error) {
    throw Object.assign(new Error(`Invalid JSON in ${file}: ${parsed.error}`), { statusCode: 500 });
  }
  if (parsed.value !== undefined && !isObject(parsed.value)) {
    throw Object.assign(new Error(`Service config in ${file} must be a JSON object`), { statusCode: 500 });
  }
  return { exists: true, config: isObject(parsed.value) ? parsed.value : {} };
}

function writeServiceFile(file, config) {
  atomicWrite(file, `${JSON.stringify(config, null, 2)}\n`);
}

function toEntries(envObject) {
  return Object.entries(isObject(envObject) ? envObject : {}).map(([name, value]) => ({
    name,
    value: typeof value === 'string' ? value : value == null ? '' : String(value),
    managed: isManagedName(name),
  }));
}

function validateName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 128 || !SERVER_ENV_NAME_RE.test(name)) {
    throw bad('Environment variable names must start with a letter or underscore, contain only letters, digits and underscores, and be at most 128 characters');
  }
  if (isManagedName(name)) {
    throw bad(`${name} is managed by profile activation and cannot be edited here`);
  }
  return name;
}

function validateValue(raw) {
  if (typeof raw !== 'string') throw bad('Environment variable values must be strings');
  if (raw.length > MAX_ENV_VALUE_LENGTH) throw bad('Environment variable value is too long');
  return raw;
}

function normalizeEntries(rawEntries) {
  if (!Array.isArray(rawEntries)) throw bad('entries must be an array');
  if (rawEntries.length > MAX_ENV_ENTRIES) throw bad(`At most ${MAX_ENV_ENTRIES} environment variables are supported`);
  const seen = new Set();
  return rawEntries.map((entry) => {
    if (!isObject(entry)) throw bad('Each environment entry must be an object with name and value');
    const name = validateName(entry.name);
    const value = validateValue(entry.value);
    const key = name.toLowerCase();
    if (seen.has(key)) throw bad(`Duplicate environment variable "${name}"`);
    seen.add(key);
    return { name, value };
  });
}

/** Read the env block of the default profile's service.json (the background service config). */
export function readServerEnv(env = process.env) {
  const file = defaultServiceConfigFile(env);
  const { exists, config } = readServiceFile(file);
  return { file, exists, entries: toEntries(config.env) };
}

/** Replace all non-managed env entries; managed XDG keys, password and other fields are preserved. */
export function replaceServerEnv(entries, env = process.env) {
  const nextEntries = normalizeEntries(entries);
  const file = defaultServiceConfigFile(env);
  const { config } = readServiceFile(file);
  const existingEnv = isObject(config.env) ? config.env : {};
  const nextEnv = {};
  for (const [name, value] of Object.entries(existingEnv)) {
    if (isManagedName(name)) nextEnv[name] = value;
  }
  for (const { name, value } of nextEntries) nextEnv[name] = value;
  const nextConfig = { ...config };
  if (Object.keys(nextEnv).length) nextConfig.env = nextEnv; else delete nextConfig.env;
  writeServiceFile(file, nextConfig);
  return readServerEnv(env);
}

/** Set one non-managed env variable, replacing an existing key with the same name (case-insensitive). */
export function setServerEnvValue(rawName, rawValue, env = process.env) {
  const name = validateName(rawName);
  const value = validateValue(rawValue);
  const file = defaultServiceConfigFile(env);
  const { config } = readServiceFile(file);
  const existingEnv = isObject(config.env) ? config.env : {};
  const nextEnv = {};
  let placed = false;
  for (const [key, existingValue] of Object.entries(existingEnv)) {
    if (key.toLowerCase() === name.toLowerCase()) {
      if (!placed) { nextEnv[name] = value; placed = true; }
      continue;
    }
    nextEnv[key] = existingValue;
  }
  if (!placed) nextEnv[name] = value;
  const nextConfig = { ...config, env: nextEnv };
  writeServiceFile(file, nextConfig);
  return readServerEnv(env);
}

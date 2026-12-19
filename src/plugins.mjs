import fs from 'node:fs';
import path from 'node:path';
import { wildcardMatch } from './permissions.mjs';

export const PLUGIN_ID_RE = /^[a-zA-Z0-9@][a-zA-Z0-9@._/-]{0,127}$/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function pluginEntryId(entry) {
  if (typeof entry === 'string') return entry;
  if (Array.isArray(entry)) return typeof entry[0] === 'string' ? entry[0] : null;
  if (isObject(entry)) return entry.package || entry.name || entry.npm || null;
  return null;
}

function isDirective(entry) {
  if (typeof entry !== 'string') return false;
  const text = entry.trim();
  return text.startsWith('-') || text === '*' || text.includes('*') || text.endsWith('.*');
}

function directiveMatches(pattern, id) {
  if (pattern === id) return true;
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) {
    const prefix = pattern.slice(0, -1);
    if (id.startsWith(prefix)) return true;
  }
  return wildcardMatch(pattern, id);
}

/** Evaluate v2 plugin directives in order (last match wins). */
export function pluginEnabled(pluginsArray, id) {
  let enabled = true;
  if (!Array.isArray(pluginsArray)) return enabled;
  for (const entry of pluginsArray) {
    if (typeof entry !== 'string') continue;
    const text = entry.trim();
    if (!text) continue;
    const turnOff = text.startsWith('-');
    const pattern = turnOff ? text.slice(1) : text;
    if (pattern === '*' || pattern.includes('*') || pattern === id) {
      if (directiveMatches(pattern, id)) enabled = !turnOff;
    }
  }
  return enabled;
}

function pluginFilesIn(dir, scope) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    let id = null;
    let kind = 'file';
    if (entry.isFile() && /\.(js|ts|mjs|cjs)$/i.test(entry.name)) {
      id = entry.name.replace(/\.(js|ts|mjs|cjs)$/i, '');
    } else if (entry.isDirectory()) {
      kind = 'dir';
      const pkgFile = path.join(full, 'package.json');
      if (fs.existsSync(pkgFile)) {
        try { id = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).name || entry.name; } catch { id = entry.name; }
      } else if (fs.existsSync(path.join(full, 'index.ts')) || fs.existsSync(path.join(full, 'index.js'))) {
        id = entry.name;
      } else {
        continue;
      }
    } else {
      continue;
    }
    if (!id) continue;
    found.push({ id, scope, path: full, kind });
  }
  return found;
}

/** List configured plugins and discovered plugin files/directories with directive-based status. */
export function listPlugins({ configDir, projectDir = null, config = {} }) {
  const nativeArray = Array.isArray(config.plugins) ? config.plugins : null;
  const legacyArray = Array.isArray(config.plugin) ? config.plugin : null;
  const directiveList = nativeArray || legacyArray || [];
  const map = new Map();

  for (const entry of directiveList) {
    if (entry === null || typeof entry !== 'string' && !Array.isArray(entry) && !isObject(entry)) continue;
    if (typeof entry === 'string' && (isDirective(entry))) continue;
    const id = pluginEntryId(entry);
    if (!id) continue;
    const options = Array.isArray(entry) ? entry[1] : (isObject(entry) ? entry.options : undefined);
    map.set(id, {
      id,
      source: 'config',
      scope: 'global',
      package: id,
      options: options ?? null,
      path: null,
      enabled: nativeArray ? pluginEnabled(nativeArray, id) : true,
    });
  }

  const dirs = [
    { dir: path.join(configDir, 'plugins'), scope: 'global' },
    { dir: path.join(configDir, 'plugin'), scope: 'global' },
  ];
  if (projectDir) dirs.push({ dir: path.join(projectDir, '.opencode', 'plugins'), scope: 'project' });
  for (const { dir, scope } of dirs) {
    for (const found of pluginFilesIn(dir, scope)) {
      if (map.has(found.id)) continue;
      map.set(found.id, {
        id: found.id,
        source: 'file',
        scope,
        package: null,
        options: null,
        path: found.path,
        kind: found.kind,
        enabled: nativeArray ? pluginEnabled(nativeArray, found.id) : true,
      });
    }
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Toggle a plugin using v2 `plugins` disable directives (`-id` / re-enable by ID).
 * Returns { ops, enabled }.
 */
export function pluginToggleOps(config, id, currentlyEnabled) {
  if (!PLUGIN_ID_RE.test(id) || id.includes('..')) {
    throw Object.assign(new Error('Invalid plugin id'), { statusCode: 400 });
  }
  if (!Array.isArray(config.plugins) && Array.isArray(config.plugin)) {
    throw Object.assign(new Error('Legacy v1 plugins cannot be toggled safely. Add a v2 "plugins" list in Raw Config first.'), { statusCode: 409 });
  }
  const current = Array.isArray(config.plugins) ? [...config.plugins] : [];
  const wantEnabled = !currentlyEnabled;
  if (wantEnabled) {
    // Remove direct disable directives, then re-enable by ID only if a wildcard still disables it.
    const next = current.filter((entry) => !(typeof entry === 'string' && entry.trim() === `-${id}`));
    if (!pluginEnabled(next, id)) next.push(id);
    return { ops: [{ op: 'set', path: ['plugins'], value: next }], enabled: pluginEnabled(next, id) };
  }
  const next = [...current, `-${id}`];
  return { ops: [{ op: 'set', path: ['plugins'], value: next }], enabled: pluginEnabled(next, id) };
}

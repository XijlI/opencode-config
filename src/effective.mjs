import fs from 'node:fs';
import path from 'node:path';
import { parseJsonc } from './jsonc.mjs';
import { homeDir, profilePaths } from './paths.mjs';
import { isNativeConfig } from './config.mjs';

const CONCAT_ARRAY_KEYS = new Set(['permissions', 'plugins', 'plugin', 'skills', 'instructions', 'policies']);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ancestorsFarthestFirst(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const dirs = [];
  let current = path.resolve(dir);
  let last = null;
  while (current && current !== last) {
    dirs.push(current);
    last = current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs.reverse();
}

function systemConfigDir() {
  if (process.platform === 'win32') {
    return process.env.ProgramData ? path.join(process.env.ProgramData, 'opencode') : null;
  }
  if (process.platform === 'darwin') return '/Library/Application Support/opencode';
  return '/etc/opencode';
}

/** List every opencode.json(c) source from lowest to highest precedence. */
export function listConfigSources({ configDir, projectDir = null, env = process.env }) {
  const sources = [];
  const base = (dir, label, kind) => ({ dir, label, kind, path: null });

  // 1. Global config files
  for (const name of ['opencode.json', 'opencode.jsonc']) {
    const file = path.join(configDir, name);
    if (fs.existsSync(file)) sources.push({ ...base(configDir, 'Global', 'global'), path: file, label: 'Global' });
  }

  // 2. Project direct files, farthest -> closest
  const ancestors = ancestorsFarthestFirst(projectDir);
  for (const dir of ancestors) {
    for (const name of ['opencode.json', 'opencode.jsonc']) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) {
        sources.push({ dir, label: `Project ${dir}`, kind: 'project', path: file });
      }
    }
  }

  // 3. Project .opencode files, farthest -> closest (override all direct project configs)
  for (const dir of ancestors) {
    const ocDir = path.join(dir, '.opencode');
    for (const name of ['opencode.json', 'opencode.jsonc']) {
      const file = path.join(ocDir, name);
      if (fs.existsSync(file)) {
        sources.push({ dir: ocDir, label: `Project ${path.join(dir, '.opencode')}`, kind: 'project-opencode', path: file });
      }
    }
  }

  // 4. System / managed
  const sysDir = systemConfigDir();
  if (sysDir) {
    for (const name of ['opencode.json', 'opencode.jsonc']) {
      const file = path.join(sysDir, name);
      if (fs.existsSync(file)) sources.push({ dir: sysDir, label: 'System', kind: 'system', path: file });
    }
  }

  return sources.map((source) => {
    if (!source.path) return { ...source, exists: false, error: null };
    try {
      const content = fs.readFileSync(source.path, 'utf8');
      const parsed = parseJsonc(content);
      return {
        ...source,
        exists: true,
        content,
        config: parsed.error ? {} : (isObject(parsed.value) ? parsed.value : {}),
        error: parsed.error || null,
      };
    } catch (error) {
      return { ...source, exists: true, config: {}, error: error.message };
    }
  });
}

function deepMerge(base, next, key = null) {
  if (key && CONCAT_ARRAY_KEYS.has(key) && Array.isArray(base) && Array.isArray(next)) {
    return [...base, ...next];
  }
  if (Array.isArray(base) && Array.isArray(next) && key === null) return [...base, ...next];
  if (!isObject(base) || !isObject(next)) return next === undefined ? base : next;
  const result = { ...base };
  for (const [k, v] of Object.entries(next)) {
    result[k] = Object.hasOwn(result, k) ? deepMerge(result[k], v, k) : v;
  }
  return result;
}

function registerKeySources(doc, source, keySources) {
  if (!isObject(doc)) return;
  for (const [key, value] of Object.entries(doc)) {
    keySources[key] = source.label;
    if (key === 'mcp' && isObject(value)) {
      const servers = isObject(value.servers) ? value.servers : value;
      if (isObject(servers)) {
        for (const name of Object.keys(servers)) {
          if (name === 'timeout') continue;
          keySources[`mcp.${name}`] = source.label;
        }
      }
    }
  }
}

export function buildEffectiveConfig({ profile = 'default', projectDir = null, env = process.env } = {}) {
  const paths = profilePaths(profile, env);
  const sources = listConfigSources({ configDir: paths.configDir, projectDir, env });
  let effective = {};
  const keySources = {};
  for (const source of sources) {
    if (source.error) continue;
    registerKeySources(source.config, source, keySources);
    effective = deepMerge(effective, source.config);
  }

  const warnings = [];
  const globalFileCount = sources.filter((source) => source.kind === 'global').length;
  if (globalFileCount > 1) warnings.push('Both opencode.json and opencode.jsonc exist in the global config directory. Prefer one to avoid ambiguity.');

  for (const source of sources) {
    if (source.error) warnings.push(`${source.path}: ${source.error}`);
  }

  const has = (key) => Object.hasOwn(effective, key);
  if (has('theme')) warnings.push('"theme" in opencode.jsonc is ignored by OpenCode v2. Terminal themes live in cli.json (v2 CLI tab).');
  if (has('permission')) warnings.push('"permission" is the legacy v1 key. OpenCode v2 uses the ordered "permissions" array; edit it on the Tools & Permissions page.');
  if (has('snapshot')) warnings.push('"snapshot" is deprecated. OpenCode v2 uses "snapshots" (boolean).');
  if (has('autoupdate')) warnings.push('"autoupdate" is deprecated. OpenCode v2 uses "update": "notify" | "auto" | "disable".');
  if (has('plugin')) warnings.push('"plugin" is the legacy v1 key. OpenCode v2 uses "plugins".');
  if (has('agent')) warnings.push('"agent" is the legacy v1 key. OpenCode v2 uses "agents".');
  if (has('small_model')) warnings.push('"small_model" is deprecated in OpenCode v2.');
  if (has('mcp') && !isNativeConfig({ mcp: effective.mcp })) {
    if (isObject(effective.mcp) && Object.keys(effective.mcp).length > 0 && !isObject(effective.mcp.servers)) {
      warnings.push('MCP servers are using the legacy top-level map. OpenCode v2 expects mcp.servers with "disabled".');
    }
  }

  const overriddenKeys = [];
  const globalSource = sources.find((source) => source.kind === 'global' && !source.error);
  if (globalSource) {
    for (const key of Object.keys(globalSource.config || {})) {
      if (keySources[key] && keySources[key] !== 'Global' && keySources[key] !== 'System') {
        overriddenKeys.push({ key, by: keySources[key] });
      }
    }
  }

  const cliFile = path.join(paths.configDir, 'cli.json');
  const tuiFile = path.join(paths.configDir, 'tui.json');
  const serviceFile = path.join(paths.configDir, 'service.json');

  return {
    profile,
    configDir: paths.configDir,
    projectDir,
    cliJson: { path: cliFile, exists: fs.existsSync(cliFile) },
    tuiJson: { path: tuiFile, exists: fs.existsSync(tuiFile) },
    serviceJson: { path: serviceFile, exists: fs.existsSync(serviceFile) },
    sources: sources.map(({ content, config, ...meta }) => ({ ...meta, keys: Object.keys(config || {}).length })),
    effective,
    keySources,
    overriddenKeys,
    warnings,
  };
}

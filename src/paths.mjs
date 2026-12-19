import path from 'node:path';
import os from 'node:os';

export const DEFAULT_PROFILE = 'default';

export function homeDir() {
  return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

export function appDir() {
  return path.join(homeDir(), '.config', 'opencode-config');
}

export function profilesDir() {
  return path.join(appDir(), 'profiles');
}

export function backupsDir() {
  return path.join(appDir(), 'backups');
}

export function stateFile() {
  return path.join(appDir(), 'state.json');
}

export function profileNameOk(name) {
  return typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name) && name !== '..' && !name.includes('..');
}

export function safeJoin(root, ...parts) {
  const target = path.resolve(root, ...parts);
  const resolvedRoot = path.resolve(root);
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Path escapes its root');
  }
  return target;
}

function xdgHome(env, key, fallback) {
  return env[key] || fallback;
}

/**
 * Resolve OpenCode directories for a profile.
 * - "default" uses the machine's real OpenCode paths (including any XDG env).
 * - named profiles isolate config/data/state/cache under ~/.config/opencode-config/profiles/<name>.
 */
export function profilePaths(name, env = process.env) {
  if (!profileNameOk(name)) throw new Error('Invalid profile name');
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (name === DEFAULT_PROFILE) {
    const configHome = xdgHome(env, 'XDG_CONFIG_HOME', path.join(home, '.config'));
    const dataHome = xdgHome(env, 'XDG_DATA_HOME', path.join(home, '.local', 'share'));
    const stateHome = xdgHome(env, 'XDG_STATE_HOME', path.join(home, '.local', 'state'));
    const cacheHome = xdgHome(env, 'XDG_CACHE_HOME', path.join(home, '.cache'));
    return {
      name,
      isolated: false,
      root: null,
      configHome,
      dataHome,
      stateHome,
      cacheHome,
      configDir: path.join(configHome, 'opencode'),
      dataDir: path.join(dataHome, 'opencode'),
      stateDir: path.join(stateHome, 'opencode'),
      cacheDir: path.join(cacheHome, 'opencode'),
    };
  }
  const root = path.join(home, '.config', 'opencode-config', 'profiles', name);
  const configHome = path.join(root, 'config');
  const dataHome = path.join(root, 'data');
  const stateHome = path.join(root, 'state');
  const cacheHome = path.join(root, 'cache');
  return {
    name,
    isolated: true,
    root,
    configHome,
    dataHome,
    stateHome,
    cacheHome,
    configDir: path.join(configHome, 'opencode'),
    dataDir: path.join(dataHome, 'opencode'),
    stateDir: path.join(stateHome, 'opencode'),
    cacheDir: path.join(cacheHome, 'opencode'),
  };
}

/** Environment overrides used when launching OpenCode for an isolated profile. */
export function profileEnv(name, env = process.env) {
  const p = profilePaths(name, env);
  if (!p.isolated) return {};
  return {
    XDG_CONFIG_HOME: p.configHome,
    XDG_DATA_HOME: p.dataHome,
    XDG_STATE_HOME: p.stateHome,
    XDG_CACHE_HOME: p.cacheHome,
  };
}

/** Normalize a user-supplied project directory. Empty means no project selected. */
export function normalizeProjectDir(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim().replace(/^"(.*)"$/, '$1');
  if (!trimmed) return null;
  return path.resolve(trimmed);
}

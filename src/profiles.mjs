import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PROFILE, profileNameOk, profilePaths, profilesDir } from './paths.mjs';
import { ensureConfigFile, configFilesIn } from './config.mjs';
import { syncClawdPlugin } from './clawd.mjs';

const SKIP_COPY = new Set(['node_modules', '.git', 'cache', 'data', 'state']);

function copyDirFiltered(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_COPY.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirFiltered(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

export function profileExists(name) {
  if (!profileNameOk(name)) return false;
  if (name === DEFAULT_PROFILE) return true;
  try {
    return fs.statSync(path.join(profilesDir(), name)).isDirectory();
  } catch {
    return false;
  }
}

export function listProfiles(env = process.env) {
  fs.mkdirSync(profilesDir(), { recursive: true });
  const names = [DEFAULT_PROFILE, ...fs.readdirSync(profilesDir(), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== DEFAULT_PROFILE && profileNameOk(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))];
  return names.map((name) => {
    const paths = profilePaths(name, env);
    const configFiles = fs.existsSync(paths.configDir) ? configFilesIn(paths.configDir) : [];
    return {
      name,
      isolated: paths.isolated,
      configDir: paths.configDir,
      dataDir: paths.dataDir,
      stateDir: paths.stateDir,
      root: paths.root,
      hasConfig: configFiles.length > 0,
      configFiles,
    };
  });
}

export function createProfile(name, { cloneFrom = null } = {}, env = process.env) {
  if (!profileNameOk(name)) throw Object.assign(new Error('Invalid profile name'), { statusCode: 400 });
  if (name === DEFAULT_PROFILE) throw Object.assign(new Error('"default" already exists'), { statusCode: 409 });
  if (profileExists(name)) throw Object.assign(new Error('Profile already exists'), { statusCode: 409 });
  if (cloneFrom && (!profileNameOk(cloneFrom) || !profileExists(cloneFrom))) {
    throw Object.assign(new Error('Source profile not found'), { statusCode: 404 });
  }
  const source = cloneFrom ? profilePaths(cloneFrom, env) : null;
  const target = profilePaths(name, env);
  fs.mkdirSync(target.configDir, { recursive: true });
  try {
    if (source) copyDirFiltered(source.configDir, target.configDir);
    ensureConfigFile(target.configDir);
  } catch (error) {
    try { fs.rmSync(target.root, { recursive: true, force: true }); } catch {}
    throw error;
  }
  let clawdSync = null;
  try { clawdSync = syncClawdPlugin(name, env); } catch (error) {
    clawdSync = { changed: false, profile: name, plugin: null, reason: error.message };
  }
  return { name, ...target, clawdSync };
}

export function deleteProfile(name, { activeProfile = DEFAULT_PROFILE } = {}, env = process.env) {
  if (!profileNameOk(name)) throw Object.assign(new Error('Invalid profile name'), { statusCode: 400 });
  if (name === DEFAULT_PROFILE) throw Object.assign(new Error('Cannot delete the default profile'), { statusCode: 400 });
  if (name === activeProfile) throw Object.assign(new Error('Cannot delete the active profile'), { statusCode: 400 });
  if (!profileExists(name)) throw Object.assign(new Error('Profile not found'), { statusCode: 404 });
  const target = profilePaths(name, env);
  fs.rmSync(path.join(profilesDir(), name), { recursive: true, force: true });
  return { success: true };
}

export function ensureProfile(name, env = process.env) {
  if (!profileNameOk(name) || !profileExists(name)) {
    throw Object.assign(new Error('Profile not found'), { statusCode: 404 });
  }
  const paths = profilePaths(name, env);
  if (name !== DEFAULT_PROFILE) ensureConfigFile(paths.configDir);
  return paths;
}

export function launcherCommand(name) {
  if (name === DEFAULT_PROFILE) return 'opencode';
  return `ocp ${name}`;
}

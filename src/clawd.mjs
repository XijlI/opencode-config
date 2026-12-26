import { readConfig, applyConfigOps } from './config.mjs';
import { DEFAULT_PROFILE } from './paths.mjs';

function normalizeEntry(entry) {
  if (typeof entry !== 'string') return null;
  return entry.trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

/** True for Clawd on Desk's OpenCode v2 plugin path under ~/.clawd/integrations. */
export function isClawdOpencodePlugin(entry) {
  const normalized = normalizeEntry(entry);
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  return lower.includes('/.clawd/integrations/opencode-family/opencode/')
    && lower.endsWith('/opencode-plugin-v2');
}

/** Read the current Clawd v2 plugin path from the default profile's config. */
export function clawdPluginEntryFromDefault(env = process.env) {
  const cfg = readConfig(DEFAULT_PROFILE, env);
  if (cfg.parseError || !Array.isArray(cfg.config.plugins)) return null;
  const entry = cfg.config.plugins.find(isClawdOpencodePlugin);
  return typeof entry === 'string' ? entry.trim() : null;
}

/**
 * Ensure a named profile's `plugins` array contains the same Clawd v2 plugin entry as the
 * default profile. Replaces stale generation paths in place and dedupes duplicates. No-op
 * when the default profile has no Clawd integration or the target is already up to date.
 */
export function syncClawdPlugin(profile, env = process.env) {
  if (profile === DEFAULT_PROFILE) {
    return { changed: false, profile, plugin: null, reason: 'default profile' };
  }
  const desired = clawdPluginEntryFromDefault(env);
  if (!desired) {
    return { changed: false, profile, plugin: null, reason: 'not registered in default profile' };
  }
  const current = readConfig(profile, env);
  if (current.parseError) {
    return { changed: false, profile, plugin: desired, reason: 'profile config has invalid JSONC' };
  }
  if (Object.hasOwn(current.config, 'plugins') && !Array.isArray(current.config.plugins)) {
    return { changed: false, profile, plugin: desired, reason: 'plugins is not an array' };
  }
  const plugins = Array.isArray(current.config.plugins) ? current.config.plugins : [];
  const next = [];
  let placed = false;
  for (const entry of plugins) {
    if (isClawdOpencodePlugin(entry)) {
      if (!placed) {
        next.push(desired);
        placed = true;
      }
    } else {
      next.push(entry);
    }
  }
  if (!placed) next.push(desired);
  if (Array.isArray(current.config.plugins) && JSON.stringify(next) === JSON.stringify(plugins)) {
    return { changed: false, profile, plugin: desired };
  }
  const updated = applyConfigOps(profile, [{ op: 'set', path: ['plugins'], value: next }], current.revision, env);
  return { changed: true, profile, plugin: desired, file: updated.file };
}

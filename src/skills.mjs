import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './config.mjs';
import { descriptionFromMarkdown, parseFrontmatter, setFrontmatterHidden } from './frontmatter.mjs';
import { homeDir } from './paths.mjs';
import { isSkillAdvertised, isSkillEnabled } from './permissions.mjs';

export const SKILL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function isSafeSkillId(id) {
  return typeof id === 'string' && SKILL_ID_RE.test(id) && !id.includes('..');
}

function isHidden(name) {
  return name.startsWith('.');
}

function ancestorsFarthestFirst(projectDir) {
  if (!projectDir || !fs.existsSync(projectDir)) return [];
  const dirs = [];
  let dir = path.resolve(projectDir);
  let last = null;
  while (dir && dir !== last) {
    dirs.push(dir);
    last = dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dirs.reverse();
}

/**
 * Build skill source roots in OpenCode v2 precedence order (lowest -> highest).
 * Explicit `skills` entries from config come last.
 */
export function skillSourceRoots({ configDir, projectDir, config }) {
  const home = homeDir();
  const roots = [];
  const add = (dir, label, scope) => {
    if (!dir) return;
    roots.push({ dir: path.resolve(dir), label, scope });
  };

  add(path.join(home, '.claude', 'skills'), '~/.claude/skills', 'compat');
  add(path.join(home, '.agents', 'skills'), '~/.agents/skills', 'compat');

  const projectAncestors = ancestorsFarthestFirst(projectDir);
  for (const ancestor of projectAncestors) add(path.join(ancestor, '.claude', 'skills'), ancestor, 'project');
  for (const ancestor of projectAncestors) add(path.join(ancestor, '.agents', 'skills'), ancestor, 'project');

  add(path.join(configDir, 'skills'), 'global skills', 'global');

  for (const ancestor of projectAncestors) add(path.join(ancestor, '.opencode', 'skills'), ancestor, 'project');

  const extra = Array.isArray(config?.skills) ? config.skills : [];
  for (const entry of extra) {
    if (typeof entry !== 'string' || /^https?:\/\//i.test(entry)) continue;
    let resolved = entry;
    if (entry.startsWith('~/') || entry === '~') resolved = path.join(home, entry.slice(1));
    else if (!path.isAbsolute(entry)) resolved = path.resolve(projectDir || configDir, entry);
    add(resolved, 'skills config', 'extra');
  }

  const seen = new Set();
  return roots.filter((root) => {
    const key = process.platform === 'win32' ? root.dir.toLowerCase() : root.dir;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function readSkillFile(file, meta) {
  let content = '';
  try { content = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const parsed = parseFrontmatter(content);
  const data = parsed.data || {};
  const autoinvokeMeta = data.metadata && typeof data.metadata === 'object' ? data.metadata['opencode/autoinvoke'] : undefined;
  const autoinvoke = !(autoinvokeMeta === false
    || autoinvokeMeta === 'false'
    || data['disable-model-invocation'] === true
    || data['disable-model-invocation'] === 'true');
  const description = typeof data.description === 'string' && data.description.trim()
    ? data.description.trim()
    : descriptionFromMarkdown(parsed.body);
  let modified = 0;
  try { modified = fs.statSync(file).mtimeMs; } catch {}
  return {
    id: meta.id,
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : meta.id,
    description,
    autoinvoke,
    path: file,
    dir: meta.kind === 'dir' ? path.dirname(file) : meta.root,
    kind: meta.kind,
    scope: meta.scope,
    source: meta.label,
    modified,
  };
}

function scanRoot(root) {
  const found = [];
  if (!fs.existsSync(root.dir)) return found;
  let entries;
  try { entries = fs.readdirSync(root.dir, { withFileTypes: true }); } catch { return found; }

  // Flat markdown files at the source root: skills/review.md
  for (const entry of entries) {
    if (!entry.isFile() || isHidden(entry.name) || !entry.name.toLowerCase().endsWith('.md')) continue;
    const id = entry.name.replace(/\.md$/i, '');
    if (!isSafeSkillId(id)) continue;
    const file = path.join(root.dir, entry.name);
    const skill = readSkillFile(file, { id, kind: 'file', root: root.dir, scope: root.scope, label: root.label });
    if (skill) found.push(skill);
  }

  const walk = (dir, depth) => {
    if (depth > 6) return;
    let children;
    try { children = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of children) {
      if (!entry.isDirectory() || isHidden(entry.name) || entry.name === 'node_modules') continue;
      const child = path.join(dir, entry.name);
      if (fs.existsSync(path.join(child, 'SKILL.md'))) {
        const id = path.basename(child);
        if (isSafeSkillId(id)) {
          const skill = readSkillFile(path.join(child, 'SKILL.md'), {
            id, kind: 'dir', root: root.dir, scope: root.scope, label: root.label,
          });
          if (skill) found.push(skill);
        }
        continue; // A skill directory is not searched for more skills
      }
      walk(child, depth + 1);
    }
  };
  walk(root.dir, 0);
  return found;
}

/** Discover skills from every OpenCode v2 location, resolving ID precedence and native permissions. */
export function discoverSkills({ configDir, projectDir = null, config = {} }) {
  const roots = skillSourceRoots({ configDir, projectDir, config });
  const byId = new Map();
  for (const root of roots) {
    for (const skill of scanRoot(root)) {
      byId.set(skill.id, skill);
    }
  }
  const permissions = config?.permissions;
  return [...byId.values()]
    .map((skill) => {
      const enabled = isSkillEnabled(permissions, skill.id);
      const advertised = enabled && isSkillAdvertised(permissions, skill.id) && skill.autoinvoke;
      return { ...skill, enabled, advertised };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** All directories a skill may be deleted from (safety guard). */
export function allowedSkillRoots({ configDir, projectDir, config }) {
  return skillSourceRoots({ configDir, projectDir, config }).map((root) => root.dir);
}

function isInside(root, target) {
  const a = path.resolve(root);
  const b = path.resolve(target);
  if (process.platform === 'win32') {
    return b.toLowerCase().startsWith(a.toLowerCase() + path.sep);
  }
  return b.startsWith(a + path.sep);
}

export function readSkill({ configDir, projectDir, config, id }) {
  if (!isSafeSkillId(id)) throw Object.assign(new Error('Invalid skill id'), { statusCode: 400 });
  const skill = discoverSkills({ configDir, projectDir, config }).find((entry) => entry.id === id);
  if (!skill) throw Object.assign(new Error('Skill not found'), { statusCode: 404 });
  return { ...skill, content: fs.readFileSync(skill.path, 'utf8') };
}

export function writeSkill({ configDir, projectDir, config, id, content }) {
  if (!isSafeSkillId(id)) throw Object.assign(new Error('Invalid skill id'), { statusCode: 400 });
  if (typeof content !== 'string' || !content.trim()) {
    throw Object.assign(new Error('Skill content cannot be empty'), { statusCode: 400 });
  }
  if (content.length > 2_000_000) throw Object.assign(new Error('Skill content is too large'), { statusCode: 400 });
  const existing = discoverSkills({ configDir, projectDir, config }).find((entry) => entry.id === id);
  let target;
  if (existing) {
    target = existing.path;
  } else {
    target = path.join(configDir, 'skills', id, 'SKILL.md');
  }
  atomicWrite(target, content.endsWith('\n') ? content : content + '\n');
  return { id, path: target, created: !existing };
}

export function setSkillHidden({ configDir, projectDir = null, config = {}, id, hidden }) {
  if (!isSafeSkillId(id)) throw Object.assign(new Error('Invalid skill id'), { statusCode: 400 });
  if (typeof hidden !== 'boolean') throw Object.assign(new Error('hidden must be true or false'), { statusCode: 400 });
  const skill = discoverSkills({ configDir, projectDir, config }).find((entry) => entry.id === id);
  if (!skill) throw Object.assign(new Error('Skill not found'), { statusCode: 404 });
  const current = fs.readFileSync(skill.path, 'utf8');
  atomicWrite(skill.path, setFrontmatterHidden(current, hidden));
  return { id, path: skill.path, hidden, autoinvoke: !hidden };
}

export function deleteSkill({ configDir, projectDir, config, id }) {
  if (!isSafeSkillId(id)) throw Object.assign(new Error('Invalid skill id'), { statusCode: 400 });
  const skill = discoverSkills({ configDir, projectDir, config }).find((entry) => entry.id === id);
  if (!skill) throw Object.assign(new Error('Skill not found'), { statusCode: 404 });
  const roots = allowedSkillRoots({ configDir, projectDir, config });
  if (!roots.some((root) => isInside(root, skill.path))) {
    throw Object.assign(new Error('Skill is outside managed discovery roots'), { statusCode: 400 });
  }
  if (skill.kind === 'dir') fs.rmSync(path.dirname(skill.path), { recursive: true, force: true });
  else fs.rmSync(skill.path, { force: true });
  return { success: true };
}

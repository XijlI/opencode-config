import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './config.mjs';
import { homeDir } from './paths.mjs';

function existingOr(dir, primary, fallback) {
  const primaryPath = path.join(dir, primary);
  if (fs.existsSync(primaryPath)) return primaryPath;
  const fallbackPath = path.join(dir, fallback);
  if (fs.existsSync(fallbackPath)) return fallbackPath;
  return primaryPath;
}

function readIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function walkAncestors(projectDir) {
  const dirs = [];
  if (!projectDir || !fs.existsSync(projectDir)) return dirs;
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

export function memoryInfo({ configDir, projectDir = null }) {
  const globalPath = existingOr(configDir, 'AGENTS.md', 'CLAUDE.md');
  const global = {
    scope: 'global',
    path: globalPath,
    exists: fs.existsSync(globalPath),
    content: readIfExists(globalPath),
    fallback: path.join(configDir, 'CLAUDE.md'),
    homeClaudeFallback: path.join(homeDir(), '.claude', 'CLAUDE.md'),
  };
  global.homeClaudeFallbackExists = fs.existsSync(global.homeClaudeFallback);

  let project = null;
  if (projectDir) {
    const projectPath = existingOr(projectDir, 'AGENTS.md', 'CLAUDE.md');
    project = {
      scope: 'project',
      dir: projectDir,
      path: projectPath,
      exists: fs.existsSync(projectPath),
      content: readIfExists(projectPath),
      fallback: path.join(projectDir, 'CLAUDE.md'),
    };
  }

  const files = [];
  if (fs.existsSync(global.path)) files.push({ path: global.path, scope: 'global', bytes: Buffer.byteLength(global.content) });
  for (const dir of walkAncestors(projectDir)) {
    const agents = path.join(dir, 'AGENTS.md');
    const claude = path.join(dir, 'CLAUDE.md');
    if (fs.existsSync(agents)) {
      const content = readIfExists(agents);
      files.push({ path: agents, scope: 'project', bytes: Buffer.byteLength(content) });
    } else if (fs.existsSync(claude)) {
      const content = readIfExists(claude);
      files.push({ path: claude, scope: 'project', bytes: Buffer.byteLength(content) });
    }
  }
  return { global, project, files };
}

export function saveMemory({ configDir, projectDir = null, scope, content }) {
  if (typeof content !== 'string') throw Object.assign(new Error('Content must be a string'), { statusCode: 400 });
  if (content.length > 2_000_000) throw Object.assign(new Error('Content is too large'), { statusCode: 400 });
  let target;
  if (scope === 'project') {
    if (!projectDir) throw Object.assign(new Error('Select a project directory first'), { statusCode: 400 });
    if (!fs.existsSync(projectDir)) throw Object.assign(new Error('Project directory does not exist'), { statusCode: 400 });
    target = existingOr(projectDir, 'AGENTS.md', 'CLAUDE.md');
  } else {
    target = existingOr(configDir, 'AGENTS.md', 'CLAUDE.md');
  }
  atomicWrite(target, content.endsWith('\n') || content === '' ? content : content + '\n');
  return memoryInfo({ configDir, projectDir });
}

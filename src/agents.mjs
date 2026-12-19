import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './config.mjs';
import { parseFrontmatter, setFrontmatterField } from './frontmatter.mjs';

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function modelLabel(model) {
  if (typeof model === 'string') return model;
  if (isObject(model) && typeof model.providerID === 'string' && typeof model.model === 'string') {
    return `${model.providerID}/${model.model}${model.variant ? `#${model.variant}` : ''}`;
  }
  if (isObject(model) && typeof model.id === 'string') return model.id;
  return null;
}

function markdownAgentsIn(dir, scope) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const full = path.join(dir, entry.name);
    let content = '';
    try { content = fs.readFileSync(full, 'utf8'); } catch { continue; }
    const parsed = parseFrontmatter(content);
    const data = parsed.data || {};
    found.push({
      id: entry.name.replace(/\.md$/i, ''),
      name: typeof data.name === 'string' ? data.name : entry.name.replace(/\.md$/i, ''),
      description: typeof data.description === 'string' ? data.description : '',
      mode: typeof data.mode === 'string' ? data.mode : null,
      model: modelLabel(data.model),
      source: 'markdown',
      scope,
      path: full,
      disabled: data.disabled === true || data.disabled === 'true',
      content,
    });
  }
  return found;
}

/** List agents from native/legacy config plus markdown agent files. */
export function listAgents({ configDir, projectDir = null, config = {} }) {
  const map = new Map();
  const nativeAgents = isObject(config.agents) ? config.agents : {};
  for (const [id, agent] of Object.entries(nativeAgents)) {
    if (!isObject(agent)) continue;
    map.set(id, {
      id,
      name: typeof agent.name === 'string' ? agent.name : id,
      description: typeof agent.description === 'string' ? agent.description : '',
      mode: agent.mode ?? null,
      model: modelLabel(agent.model),
      source: 'config',
      scope: 'global',
      formats: ['agents'],
      path: null,
      disabled: agent.disabled === true,
    });
  }
  const legacyAgents = isObject(config.agent) ? config.agent : {};
  for (const [id, agent] of Object.entries(legacyAgents)) {
    if (!isObject(agent) || map.has(id)) continue;
    map.set(id, {
      id,
      name: id,
      description: typeof agent.description === 'string' ? agent.description : '',
      mode: agent.mode ?? null,
      model: modelLabel(agent.model),
      source: 'config',
      scope: 'global',
      formats: ['agent'],
      path: null,
      disabled: agent.disable === true || agent.disabled === true,
    });
  }
  for (const agent of markdownAgentsIn(path.join(configDir, 'agents'), 'global')) {
    if (!map.has(agent.id)) map.set(agent.id, agent);
  }
  if (projectDir) {
    for (const agent of markdownAgentsIn(path.join(projectDir, '.opencode', 'agents'), 'project')) {
      if (!map.has(agent.id)) map.set(agent.id, agent);
    }
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function agentToggleOps(config, id, disable) {
  if (isObject(config.agents) && Object.hasOwn(config.agents, id)) {
    return disable
      ? [{ op: 'set', path: ['agents', id, 'disabled'], value: true }]
      : [{ op: 'remove', path: ['agents', id, 'disabled'] }];
  }
  if (isObject(config.agent) && Object.hasOwn(config.agent, id)) {
    return disable
      ? [{ op: 'set', path: ['agent', id, 'disable'], value: true }]
      : [{ op: 'remove', path: ['agent', id, 'disable'] }];
  }
  return null;
}

export function toggleMarkdownAgent(agent, disable) {
  if (!agent?.path) throw Object.assign(new Error('Agent file not found'), { statusCode: 404 });
  const content = fs.readFileSync(agent.path, 'utf8');
  atomicWrite(agent.path, setFrontmatterField(content, 'disabled', disable));
  return { disabled: disable };
}

export function readMarkdownAgent(agent) {
  if (!agent?.path) throw Object.assign(new Error('Only markdown agents can be edited here'), { statusCode: 400 });
  return { path: agent.path, content: fs.readFileSync(agent.path, 'utf8') };
}

export function writeMarkdownAgent(agent, content) {
  if (!agent?.path) throw Object.assign(new Error('Only markdown agents can be edited here'), { statusCode: 400 });
  if (typeof content !== 'string' || !content.trim()) throw Object.assign(new Error('Content cannot be empty'), { statusCode: 400 });
  atomicWrite(agent.path, content.endsWith('\n') ? content : content + '\n');
  return { success: true, path: agent.path };
}

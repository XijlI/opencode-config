export const EFFECTS = ['allow', 'ask', 'deny'];

/** Simple whole-value wildcard match: * = any run, ? = one character. */
export function wildcardMatch(pattern, value) {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false;
  if (pattern === '*') return true;
  // OpenCode: a shell pattern ending in " *" also matches the command without arguments.
  if (pattern.endsWith(' *') && value === pattern.slice(0, -2)) return true;
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern === value;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 's').test(value);
}

/** Base policy every OpenCode v2 agent starts with. */
export const BASE_RULES = [
  { action: '*', resource: '*', effect: 'allow' },
  { action: 'read', resource: '*.env', effect: 'ask' },
  { action: 'read', resource: '*.env.*', effect: 'ask' },
  { action: 'read', resource: '*.env.example', effect: 'allow' },
];

export function normalizeRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules
    .filter((rule) => rule && typeof rule === 'object' && !Array.isArray(rule)
      && typeof rule.action === 'string' && typeof rule.resource === 'string'
      && EFFECTS.includes(rule.effect))
    .map((rule) => ({ ...rule }));
}

/** Last matching rule wins; base policy is lowest priority. */
export function evaluateRules(rules, action, resource) {
  let effect = null;
  for (const rule of [...BASE_RULES, ...normalizeRules(rules)]) {
    if ((rule.action === action || rule.action === '*') && wildcardMatch(rule.resource, resource)) {
      effect = rule.effect;
    }
  }
  return effect ?? 'ask';
}

export function toolEffect(config, action) {
  return evaluateRules(config?.permissions, action, '*');
}

/** Set/clear the wildcard rule for one action. Keeps all other rules intact. */
export function withToolEffect(rules, action, effect) {
  const current = normalizeRules(rules);
  const withoutWildcard = current.filter((rule) => !(rule.action === action && rule.resource === '*'));
  if (effect === 'default' || !EFFECTS.includes(effect)) return withoutWildcard;
  return [...withoutWildcard, { action, resource: '*', effect }];
}

/** Evaluate the effective of a rule explicitly configured for a resource (no base policy noise). */
export function configuredWildcardEffect(rules, action) {
  let effect = null;
  for (const rule of normalizeRules(rules)) {
    if (rule.action === action && rule.resource === '*') effect = rule.effect;
  }
  return effect;
}

/** Toggle a skill via v2 ordered permissions. Returns the new rules array. */
export function withSkillEnabled(rules, skillId, enabled) {
  const current = normalizeRules(rules);
  const withoutExact = current.filter((rule) => !(rule.action === 'skill' && rule.resource === skillId));
  return [...withoutExact, { action: 'skill', resource: skillId, effect: enabled ? 'allow' : 'deny' }];
}

export function isSkillEnabled(rules, skillId) {
  return evaluateRules(rules, 'skill', skillId) !== 'deny';
}

export function isSkillAdvertised(rules, skillId) {
  return evaluateRules(rules, 'skill', skillId) === 'allow';
}

/** Tools exposed in the GUI. Actions follow the OpenCode v2 permission table. */
export const BUILTIN_TOOLS = [
  { action: 'read', label: 'Read', description: 'Read files and directory listings.' },
  { action: 'edit', label: 'Edit / Write / Patch', description: 'Create and modify files.' },
  { action: 'glob', label: 'Glob', description: 'Find files by path pattern.' },
  { action: 'grep', label: 'Grep', description: 'Search file contents.' },
  { action: 'shell', label: 'Shell', description: 'Run commands in the configured shell.' },
  { action: 'webfetch', label: 'Webfetch', description: 'Fetch a URL as markdown, text, or HTML.' },
  { action: 'websearch', label: 'Websearch', description: 'Search the web.' },
  { action: 'skill', label: 'Skill', description: 'Load agent skill instructions (global default; per-skill rules below).' },
  { action: 'subagent', label: 'Subagent', description: 'Start child sessions with configured agents.' },
  { action: 'question', label: 'Question', description: 'Ask you interactive questions.' },
  { action: 'execute', label: 'Execute (Code Mode)', description: 'Run JavaScript in Code Mode to compose tool calls.' },
  { action: 'generate_image', label: 'Generate image', description: 'Generate or edit images.' },
  { action: 'external_directory', label: 'External directory', description: 'Read or edit paths outside the active project.' },
];

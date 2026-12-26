import { PROVIDER_ENV_VAR_RE, findManagedBearerHeader, readManagedQueryKey, removeManagedQueryKey, setQueryKeyParam } from './provider-auth.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  boot: null,
  profile: 'default',
  project: '',
  page: 'overview',
  verifyResult: null,
  desktop: null,
  activating: null,
  skillsFilter: 'all',
  skillsVisibility: 'all',
  skillsQuery: '',
};

let routeSeq = 0;
let renderedPage = null;

const ICONS = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  general: '<line x1="4" y1="7" x2="20" y2="7"/><circle cx="9" cy="7" r="2"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="15" cy="17" r="2"/>',
  tools: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  mcp: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a6 6 0 0 1-12 0V8Z"/>',
  providers: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/>',
  skills: '<path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/>',
  memory: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M4 19.5V5a2 2 0 0 1 2-2h14v14H6.5A2.5 2.5 0 0 0 4 19.5Z"/>',
  agents: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 4v4"/><circle cx="12" cy="3" r="1"/><path d="M9 14h.01M15 14h.01"/>',
  plugins: '<path d="M9 3v5H4v4h5v5h4v-5h5V8h-5V3z"/>',
  raw: '<path d="m8 9-3 3 3 3"/><path d="m16 9 3 3-3 3"/><path d="m13 6-2 12"/>',
  cli: '<path d="m4 17 6-5-6-5"/><path d="M12 19h8"/>',
  profiles: '<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
};

const TOOLS = [
  { action: 'read', label: 'Read', description: 'Read files and directory listings.' },
  { action: 'edit', label: 'Edit / Write / Patch', description: 'Create and modify files.' },
  { action: 'glob', label: 'Glob', description: 'Find files by path pattern.' },
  { action: 'grep', label: 'Grep', description: 'Search file contents.' },
  { action: 'shell', label: 'Shell', description: 'Run commands in the configured shell.' },
  { action: 'webfetch', label: 'Webfetch', description: 'Fetch a URL as markdown, text, or HTML.' },
  { action: 'websearch', label: 'Websearch', description: 'Search the web.' },
  { action: 'skill', label: 'Skill', description: 'Load agent skills (default wildcard; per-skill rules override it).' },
  { action: 'subagent', label: 'Subagent', description: 'Start child sessions with configured agents.' },
  { action: 'question', label: 'Question', description: 'Ask you interactive questions.' },
  { action: 'execute', label: 'Execute (Code Mode)', description: 'Run JavaScript in Code Mode to compose tool calls.' },
  { action: 'generate_image', label: 'Generate image', description: 'Generate or edit images.' },
  { action: 'external_directory', label: 'External directory', description: 'Read or edit paths outside the active project.' },
];

const BASE_RULES = [
  { action: '*', resource: '*', effect: 'allow' },
  { action: 'read', resource: '*.env', effect: 'ask' },
  { action: 'read', resource: '*.env.*', effect: 'ask' },
  { action: 'read', resource: '*.env.example', effect: 'allow' },
];

function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function fmtBytes(n) {
  const value = Number(n) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function truncate(text, max = 96) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function wildcardMatch(pattern, value) {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false;
  if (pattern === '*') return true;
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern === value;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 's').test(value);
}

function normalizeRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules
    .filter((rule) => rule && typeof rule === 'object' && !Array.isArray(rule)
      && typeof rule.action === 'string' && typeof rule.resource === 'string'
      && ['allow', 'ask', 'deny'].includes(rule.effect))
    .map((rule) => ({ ...rule }));
}

function evaluateRules(rules, action, resource) {
  let effect = null;
  for (const rule of [...BASE_RULES, ...normalizeRules(rules)]) {
    if ((rule.action === action || rule.action === '*') && wildcardMatch(rule.resource, resource)) effect = rule.effect;
  }
  return effect ?? 'ask';
}

function configuredWildcardEffect(rules, action) {
  let effect = null;
  for (const rule of normalizeRules(rules)) {
    if (rule.action === action && rule.resource === '*') effect = rule.effect;
  }
  return effect;
}

function withToolEffect(rules, action, effect) {
  const current = normalizeRules(rules);
  const withoutWildcard = current.filter((rule) => !(rule.action === action && rule.resource === '*'));
  if (effect === 'default') return withoutWildcard;
  return [...withoutWildcard, { action, resource: '*', effect }];
}

function effectPill(effect) {
  const label = effect === 'allow' ? 'Allowed' : effect === 'ask' ? 'Ask' : effect === 'deny' ? 'Denied' : effect;
  return `<span class="pill ${esc(effect)}">${esc(label)}</span>`;
}

function statusPill(enabled, enabledLabel = 'Enabled', disabledLabel = 'Disabled') {
  return `<span class="pill ${enabled ? 'allow' : ''}">${esc(enabled ? enabledLabel : disabledLabel)}</span>`;
}

function switchHtml(checked, attrs = '', disabled = false) {
  return `<button class="switch" type="button" role="switch" aria-checked="${checked ? 'true' : 'false'}" ${disabled ? 'disabled' : ''} ${attrs}></button>`;
}

/* ---------- API ---------- */

function ctxQuery(extra = {}) {
  const params = new URLSearchParams({ profile: state.profile, project: state.project || '' });
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  return params.toString();
}

function withCtx(path, extra = {}) {
  return `${path}${path.includes('?') ? '&' : '?'}${ctxQuery(extra)}`;
}

async function api(path, options = {}) {
  const init = { method: options.method || 'GET', headers: {} };
  if (options.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(path, init);
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const message = data?.error || `Request failed (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

/* ---------- UI primitives ---------- */

function toast(message, kind = 'ok') {
  const root = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind === 'error' ? 'error' : ''}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function openModal({ title, subtitle = '', body = '', footer = '', wide = false, onMount }) {
  const dialog = document.createElement('dialog');
  dialog.className = `modal ${wide ? 'wide' : ''}`;
  dialog.innerHTML = `
    <div class="modal-wrap">
      <div class="modal-head">
        <div>
          <h2>${esc(title)}</h2>
          ${subtitle ? `<p>${esc(subtitle)}</p>` : ''}
        </div>
        <button class="btn ghost icon sm" type="button" data-close aria-label="Close">✕</button>
      </div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot">${footer}</div>
    </div>`;
  document.body.appendChild(dialog);
  const close = () => { if (dialog.open) dialog.close(); };
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target.closest('[data-close]')) close();
  });
  dialog.showModal();
  onMount?.(dialog, close);
  return dialog;
}

function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const dialog = openModal({
      title,
      body: `<p style="margin:0">${esc(message)}</p>`,
      footer: `<button class="btn" type="button" data-cancel>Cancel</button>
               <button class="btn ${danger ? 'danger' : 'primary'}" type="button" data-confirm>${esc(confirmLabel)}</button>`,
      onMount: (dlg, close) => {
        dlg.addEventListener('close', () => { if (!answered) resolve(false); });
        $('[data-cancel]', dlg).addEventListener('click', close);
        $('[data-confirm]', dlg).addEventListener('click', () => {
          answered = true;
          resolve(true);
          close();
        });
      },
    });
    void dialog;
  });
}

function applyStoredTheme() {
  const stored = localStorage.getItem('oc-theme');
  if (stored === 'light' || stored === 'dark') document.documentElement.dataset.theme = stored;
}

function currentTheme() {
  return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

function pageHead(title, subtitle, actions = '') {
  return `<div class="page-head">
    <div>
      <h1>${esc(title)}</h1>
      ${subtitle ? `<p>${subtitle}</p>` : ''}
    </div>
    ${actions ? `<div class="actions">${actions}</div>` : ''}
  </div>`;
}

function skeleton() {
  return `<div class="stack"><div class="skeleton" style="height:52px"></div><div class="skeleton"></div><div class="skeleton"></div></div>`;
}

/* ---------- Shell ---------- */

const NAV_GROUPS = [
  { label: 'Manage', items: [
    ['overview', 'Overview'], ['general', 'General'], ['tools', 'Tools & permissions'], ['mcp', 'MCP'],
    ['providers', 'Providers'], ['skills', 'Skills'], ['memory', 'Memory'],
  ] },
  { label: 'Configure', items: [
    ['agents', 'Agents'], ['plugins', 'Plugins'], ['raw', 'Raw config'], ['cli', 'v2 CLI'],
  ] },
  { label: 'System', items: [['profiles', 'Profiles']] },
];

function desktopControlsHtml() {
  const desktop = state.desktop;
  const activeProfile = desktop?.profile || null;
  const isActive = activeProfile === state.profile;
  const reachable = desktop?.service?.reachable;
  const title = desktop?.service?.url
    ? `Background service ${desktop.service.url}${reachable ? ' (running)' : ' (not answering)'}`
    : 'OpenCode background service is not registered';
  if (desktop?.custom) {
    return `<span class="pill ask" title="${esc(title)}">Desktop: custom env</span>
      <button class="btn sm primary" type="button" data-activate-desktop="${esc(state.profile)}" data-label="Use for Desktop" title="Restart the OpenCode background service with this profile">Use for Desktop</button>`;
  }
  if (isActive) {
    return `<span class="pill allow" title="${esc(title)}">Desktop active</span>`;
  }
  return `<span class="pill" title="${esc(title)}">Desktop: ${esc(activeProfile || 'unknown')}${reachable ? ' · up' : ''}</span>
    <button class="btn sm primary" type="button" data-activate-desktop="${esc(state.profile)}" data-label="Use for Desktop" title="Restart the OpenCode background service with this profile">Use for Desktop</button>`;
}

async function activateDesktopProfile(name, clickedButton) {
  if (state.activating) return;
  state.activating = name;
  const buttons = $$('[data-activate-desktop]');
  const labels = new Map(buttons.map((button) => [button, button.dataset.label || button.textContent]));
  for (const button of buttons) {
    button.disabled = true;
    if (button === clickedButton) button.textContent = 'Activating…';
  }
  try {
    const result = await api('/api/profiles/activate', { method: 'POST', body: { name } });
    state.profile = name;
    state.desktop = result.desktop;
    toast(result.alreadyActive
      ? `Reloaded OpenCode service for profile "${name}"`
      : `Activated "${name}" for OpenCode Desktop. If Desktop still shows the old profile, reload its window (Ctrl+R).`);
    await reloadShell();
    await route();
  } catch (error) {
    toast(error.message, 'error');
    for (const [button, label] of labels) {
      button.disabled = false;
      button.textContent = label;
    }
  } finally {
    state.activating = null;
  }
}

function renderShell() {
  const boot = state.boot || {};
  const profiles = boot.profiles || [];
  state.desktop = boot.desktop || state.desktop;
  const nav = NAV_GROUPS.map((group) => `
    <div class="nav-group">
      <div class="nav-label">${esc(group.label)}</div>
      ${group.items.map(([page, label]) => `
        <a class="nav-item ${state.page === page ? 'active' : ''}" href="#/${page}" data-page="${page}">
          ${icon(page)}<span>${esc(label)}</span>
        </a>`).join('')}
    </div>`).join('');

  const profileOptions = profiles.map((profile) => `
    <option value="${esc(profile.name)}" ${profile.name === state.profile ? 'selected' : ''}>
      ${esc(profile.name)}${profile.isolated ? '' : ' (real paths)'}
    </option>`).join('');

  $('#app').innerHTML = `
    <div class="app">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">oc</div>
          <div>
            <div class="brand-name">OpenCode Config</div>
            <div class="brand-sub">local workbench</div>
          </div>
        </div>
        <nav class="nav">${nav}</nav>
        <div class="sidebar-foot">
          OpenCode <span class="mono">${esc(boot.opencodeVersion || 'not found')}</span><br>
          App v${esc(boot.appVersion || '0.1.0')} · localhost only
        </div>
      </aside>
      <div class="main-col">
        <header class="topbar">
          <label class="topbar-label" for="profile-select" title="The profile this GUI is editing">Editing</label>
          <select id="profile-select" class="profile-select">${profileOptions}</select>
          <span class="gap-row">${desktopControlsHtml()}</span>
          <label class="topbar-label" for="project-input">Project</label>
          <input id="project-input" class="project-input" type="text" spellcheck="false"
            placeholder="C:\\path\\to\\project (optional)" value="${esc(state.project)}" />
          <button id="project-set" class="btn sm" type="button">Set</button>
          <span class="grow"></span>
          <button id="theme-toggle" class="btn ghost icon" type="button" title="Toggle light / dark" aria-label="Toggle theme">${icon('sun')}</button>
        </header>
        <main class="content" id="content"></main>
      </div>
    </div>`;

  $('#profile-select').addEventListener('change', async (event) => {
    const name = event.target.value;
    try {
      await api('/api/profiles/active', { method: 'POST', body: { name } });
      state.profile = name;
      await reloadShell();
      await route();
      toast(`Editing profile "${name}"`);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  const applyProject = async () => {
    const value = $('#project-input').value.trim();
    try {
      const result = await api('/api/project', { method: 'POST', body: { projectDir: value } });
      state.project = result.projectDir || '';
      $('#project-input').value = state.project;
      toast(state.project ? 'Project path set' : 'Project path cleared');
      route();
    } catch (error) {
      toast(error.message, 'error');
    }
  };
  $('#project-set').addEventListener('click', applyProject);
  $('#project-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); applyProject(); }
  });
  $('#theme-toggle').addEventListener('click', () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('oc-theme', next);
  });
}

async function reloadShell() {
  const boot = await api(`/api/bootstrap?project=${encodeURIComponent(state.project)}`);
  state.boot = boot;
  state.profile = boot.activeProfile;
  state.project = boot.projectDir || '';
  state.desktop = boot.desktop || null;
  renderShell();
}

async function route() {
  const page = (location.hash.replace(/^#\/?/, '') || 'overview').split('?')[0];
  const target = PAGES[page] ? page : 'overview';
  const samePage = renderedPage === target;
  const savedScroll = samePage ? window.scrollY : 0;
  state.page = target;
  $$('.nav-item').forEach((link) => link.classList.toggle('active', link.dataset.page === target));
  const content = $('#content');
  if (!content) return;
  const seq = ++routeSeq;
  // Keep the current page visible while refreshing in place so scroll position never jumps.
  if (!samePage) content.innerHTML = skeleton();
  try {
    const data = await PAGES[target].load();
    if (seq !== routeSeq) return;
    content.innerHTML = PAGES[target].render(data);
    PAGES[target].bind?.(data);
    renderedPage = target;
    if (samePage) {
      window.scrollTo(0, savedScroll);
      requestAnimationFrame(() => {
        if (seq === routeSeq) window.scrollTo(0, savedScroll);
      });
    } else {
      window.scrollTo(0, 0);
    }
  } catch (error) {
    if (seq !== routeSeq) return;
    content.innerHTML = `<div class="note danger"><strong>Could not load this page.</strong><br>${esc(error.message)}</div>`;
  }
}

/* ---------- Pages ---------- */

const PAGES = {};

/* Overview */
PAGES.overview = {
  async load() {
    return api(withCtx('/api/overview'));
  },
  render(data) {
    const c = data.counts;
    const stat = (num, sub, label) => `<div class="card stat"><div class="num">${num}${sub ? `<small> / ${sub}</small>` : ''}</div><div class="lbl">${esc(label)}</div></div>`;
    const sources = data.effective.sources || [];
    const stack = sources.length ? sources.map((source, index) => {
      const isTop = index === sources.length - 1;
      return `<div class="stack-item ${isTop ? 'top' : ''}">
        <div class="stack-num">${index + 1}</div>
        <div>
          <div class="stack-title">${esc(source.label)}
            <span class="pill outline">${esc(source.kind)}</span>
            ${source.exists ? `<span class="pill">${source.keys ?? 0} keys</span>` : '<span class="pill">not present</span>'}
          </div>
          <div class="path muted">${esc(source.path || '')}</div>
          ${source.error ? `<div class="tiny splash-warn">${esc(source.error)}</div>` : ''}
        </div>
        <div class="tiny muted">${isTop ? 'highest' : index === 0 ? 'lowest' : ''}</div>
      </div>`;
    }).join('') : `<div class="empty"><strong>No config files yet</strong>Use General or Raw config to create the global file.</div>`;

    const otherFiles = [
      ['cli.json', data.effective.cliJson],
      ['tui.json', data.effective.tuiJson],
      ['service.json', data.effective.serviceJson],
    ].map(([name, info]) => `<div class="stack-item">
        <div class="stack-num">·</div>
        <div><div class="stack-title">${esc(name)} ${info?.exists ? '<span class="pill allow">present</span>' : '<span class="pill">not present</span>'}</div>
        <div class="path muted">${esc(info?.path || '')}</div></div><div></div>
      </div>`).join('');

    const warnings = data.effective.warnings || [];
    const warningBlock = warnings.length
      ? `<div class="note warn"><strong>Things OpenCode v2 ignores or warns about</strong><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`
      : `<div class="note"><strong>Config looks clean.</strong> No legacy keys or parse errors detected in the merged config.</div>`;

    const overridden = data.effective.overriddenKeys || [];
    const overriddenBlock = overridden.length ? `
      <div class="card">
        <div class="card-head"><div><h2>Overridden global keys</h2><p>Project or system config is winning over your global file.</p></div></div>
        <div class="card-body stack" style="gap:6px">
          ${overridden.map((item) => `<div class="gap-row"><span class="path-chip">${esc(item.key)}</span><span class="tiny muted">overridden by ${esc(item.by)}</span></div>`).join('')}
        </div>
      </div>` : '';

    const desktop = data.desktop || state.desktop || {};
    const desktopName = desktop.custom ? 'custom env' : (desktop.profile || 'default');
    const servicePill = desktop.service?.reachable
      ? `<span class="pill allow">running</span>`
      : `<span class="pill">stopped</span>`;
    const desktopMismatch = !desktop.custom && desktop.profile && desktop.profile !== data.profile
      ? `<div class="note warn"><strong>OpenCode Desktop is using profile "${esc(desktop.profile)}".</strong> You are editing "${esc(data.profile)}".
          <button class="btn sm primary" type="button" data-activate-desktop="${esc(data.profile)}" data-label="Activate for Desktop" style="margin-left:8px">Activate for Desktop</button></div>`
      : '';

    return `
      ${pageHead('Overview', `What OpenCode v2 reads for profile <strong>${esc(data.profile)}</strong>${data.paths.isolated ? ' (isolated XDG root)' : ' (real user paths)'}.`, `
        <a class="btn" href="#/raw">Edit raw config</a>
        <button class="btn primary" id="verify-btn" type="button">Verify with OpenCode</button>`)}
      <div class="grid cols-5 mb">
        ${stat(c.skillsEnabled, c.skills, 'Skills enabled')}
        ${stat(c.mcpEnabled, c.mcp, 'MCP servers enabled')}
        ${stat(c.providers ?? 0, '', 'Providers configured')}
        ${stat(c.agentsEnabled, c.agents, 'Agents enabled')}
        ${stat(c.pluginsEnabled, c.plugins, 'Plugins enabled')}
      </div>
      <div class="grid main-side">
        <div class="stack">
          <div class="card">
            <div class="card-head"><div><h2>Config stack</h2><p>Lowest to highest precedence. Later files override earlier ones for conflicting keys.</p></div></div>
            <div class="card-body" style="padding-top:8px">${stack}</div>
          </div>
          <div class="card">
            <div class="card-head"><div><h2>Other files in the config directory</h2><p>v2 keeps terminal and service settings separate from opencode.json(c).</p></div></div>
            <div class="card-body" style="padding-top:8px">${otherFiles}</div>
          </div>
        </div>
        <div class="stack">
          ${desktopMismatch}
          ${warningBlock}
          ${overriddenBlock}
          <div class="card">
            <div class="card-head"><div><h2>Editing target</h2><p>The file GUI controls modify.</p></div></div>
            <div class="card-body">
              <dl class="kv">
                <dt>Global config</dt><dd class="path">${esc(data.config.file)}</dd>
                <dt>Config dir</dt><dd class="path">${esc(data.paths.configDir)}</dd>
                <dt>Data dir</dt><dd class="path">${esc(data.paths.dataDir)}</dd>
                <dt>OpenCode</dt><dd>${esc(data.opencodeVersion || 'not found on PATH')}</dd>
                <dt>Desktop profile</dt><dd>${esc(desktopName)} ${servicePill}</dd>
                <dt>Project</dt><dd class="path">${esc(state.project || 'not set')}</dd>
              </dl>
            </div>
          </div>
          <div id="verify-result"></div>
        </div>
      </div>`;
  },
  bind(data) {
    const btn = $('#verify-btn');
    btn?.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Verifying…';
      const box = $('#verify-result');
      try {
        const result = await api('/api/verify', { method: 'POST', body: { profile: state.profile, project: state.project } });
        if (!result.ok) {
          box.innerHTML = `<div class="note danger"><strong>OpenCode check failed</strong><pre class="path" style="white-space:pre-wrap;margin:6px 0 0">${esc(result.error)}</pre></div>`;
        } else {
          const rows = result.sources.map((source) => `<div class="stack-item">
            <div class="stack-num">${source.isDirectory ? '·' : '✓'}</div>
            <div><div class="stack-title">${source.isDirectory ? 'Directory' : 'Document'} ${source.keys.length ? `<span class="pill">${source.keys.length} keys</span>` : ''}</div>
            <div class="path muted">${esc(source.path)}</div>
            ${source.keys.length ? `<div class="tiny muted">${esc(source.keys.join(', '))}</div>` : ''}</div><div></div>
          </div>`).join('');
          box.innerHTML = `<div class="card">
            <div class="card-head"><div><h2>OpenCode resolved</h2><p>Reported by <span class="mono">opencode --standalone debug config</span>.</p></div></div>
            <div class="card-body" style="padding-top:8px">${rows || '<div class="muted small">No config documents reported.</div>'}</div>
          </div>`;
        }
      } catch (error) {
        box.innerHTML = `<div class="note danger"><strong>Check failed</strong><br>${esc(error.message)}</div>`;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Verify with OpenCode';
      }
    });
  },
};

/* General */
PAGES.general = {
  async load() { return api(withCtx('/api/config')); },
  render(data) {
    const c = data.parsed || {};
    const input = (name, label, value, placeholder = '', hint = '', mono = true) => `
      <div class="field">
        <label for="f-${name}">${esc(label)}</label>
        <input id="f-${name}" data-field="${name}" class="${mono ? 'mono' : ''}" type="text" spellcheck="false"
          value="${esc(value ?? '')}" placeholder="${esc(placeholder)}" />
        ${hint ? `<span class="hint">${hint}</span>` : ''}
      </div>`;
    const select = (name, label, value, options, hint = '') => `
      <div class="field">
        <label for="f-${name}">${esc(label)}</label>
        <select id="f-${name}" data-field="${name}">
          ${options.map(([val, text]) => `<option value="${esc(val)}" ${String(value ?? '') === String(val) ? 'selected' : ''}>${esc(text)}</option>`).join('')}
        </select>
        ${hint ? `<span class="hint">${hint}</span>` : ''}
      </div>`;

    return `
      ${pageHead('General', `Core behavior in <span class="path">${esc(data.file)}</span>.`, '<a class="btn" href="#/raw">Open raw config</a>')}
      <form id="general-form" class="stack">
        <div class="card">
          <div class="card-head"><div><h2>General settings</h2><p>Empty fields remove the key so OpenCode falls back to its default.</p></div></div>
          <div class="card-body">
            <div class="field-row">
              ${input('shell', 'Default shell', c.shell, 'C:/Program Files/Git/bin/bash.exe', 'Used by the terminal and the <span class="mono">shell</span> tool.', true)}
              ${input('default_agent', 'Default agent', c.default_agent, 'e.g. build', '', true)}
              ${input('model', 'Default model', c.model, 'provider/model', '', true)}
              ${input('small_model', 'Small model', c.small_model, 'provider/model', 'Deprecated in OpenCode v2.', true)}
              ${input('username', 'Username', c.username, 'Your name', '', false)}
              ${select('share', 'Share mode', c.share, [['', 'Not set (manual)'], ['manual', 'manual'], ['auto', 'auto'], ['disabled', 'disabled']])}
              ${select('update', 'Update checks', c.update, [['', 'Not set (notify default)'], ['notify', 'notify — show a notice'], ['auto', 'auto — install automatically'], ['disable', 'disable — never check']], 'Replaces legacy <span class="mono">autoupdate</span>.')}
              ${select('snapshots', 'Snapshots', c.snapshots === undefined ? '' : String(c.snapshots), [['', 'Not set (enabled by default)'], ['true', 'Enabled'], ['false', 'Disabled']], 'Replaces legacy <span class="mono">snapshot</span>.')}
            </div>
            <div class="note mt">Terminal theme, keybinds and TUI plugins live in <span class="mono">cli.json</span> for OpenCode v2. Edit them in <a href="#/cli">v2 CLI</a>; a <span class="mono">theme</span> key in opencode.json is ignored.</div>
          </div>
          <div class="card-foot">
            <button class="btn" type="button" id="general-reset">Reset</button>
            <button class="btn primary" type="submit">Save changes</button>
          </div>
        </div>
      </form>`;
  },
  bind(data) {
    const c = data.parsed || {};
    $('#general-reset')?.addEventListener('click', () => route());
    $('#general-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const ops = [];
      const textFields = ['shell', 'default_agent', 'model', 'small_model', 'username'];
      for (const key of textFields) {
        const el = $(`#f-${key}`);
        if (!el) continue;
        const value = el.value.trim();
        const current = typeof c[key] === 'string' ? c[key] : undefined;
        if (value === (current ?? '')) continue;
        ops.push(value ? { op: 'set', path: [key], value } : { op: 'remove', path: [key] });
      }
      for (const key of ['share', 'update']) {
        const el = $(`#f-${key}`);
        const value = el.value;
        const current = typeof c[key] === 'string' ? c[key] : '';
        if (value === current) continue;
        ops.push(value ? { op: 'set', path: [key], value } : { op: 'remove', path: [key] });
      }
      const snapEl = $('#f-snapshots');
      if (snapEl) {
        const value = snapEl.value;
        const current = c.snapshots === undefined ? '' : String(c.snapshots);
        if (value !== current) {
          ops.push(value === '' ? { op: 'remove', path: ['snapshots'] } : { op: 'set', path: ['snapshots'], value: value === 'true' });
        }
      }
      if (!ops.length) { toast('Nothing changed'); return; }
      const submit = $('button[type="submit"]', $('#general-form'));
      submit.disabled = true;
      try {
        await api('/api/config', { method: 'PATCH', body: { profile: state.profile, expectedRevision: data.revision, ops } });
        toast('Settings saved');
        await route();
      } catch (error) {
        toast(error.message, 'error');
      } finally {
        submit.disabled = false;
      }
    });
  },
};

/* Tools & permissions */
PAGES.tools = {
  async load() { return api(withCtx('/api/config')); },
  render(data) {
    const rules = normalizeRules(data.parsed?.permissions);
    const legacyNote = data.parsed?.permission !== undefined
      ? `<div class="note warn mb"><strong>Legacy <span class="mono">permission</span> key detected.</strong> OpenCode v2 ignores it and uses the ordered <span class="mono">permissions</span> array edited below. Remove the old key in Raw config when you are done.</div>`
      : '';
    const toolRows = TOOLS.map((tool) => {
      const explicit = configuredWildcardEffect(rules, tool.action) || 'default';
      const effective = evaluateRules(rules, tool.action, '*');
      const seg = ['default', 'allow', 'ask', 'deny'].map((choice) => {
        const label = choice === 'default' ? 'Default' : choice[0].toUpperCase() + choice.slice(1);
        return `<button type="button" class="${choice === explicit ? `sel-${choice}` : ''}" data-tool-effect="${esc(tool.action)}" data-effect="${choice}" title="${choice === 'default' ? 'Remove wildcard rule; use OpenCode defaults' : `Set wildcard rule to ${choice}`}">${label}</button>`;
      }).join('');
      return `<div class="row">
        <div class="row-main">
          <div class="row-title">${esc(tool.label)} <span class="path-chip">${esc(tool.action)}</span> ${effectPill(effective)}</div>
          <div class="row-desc">${esc(tool.description)}</div>
        </div>
        <div class="row-side"><div class="segmented" role="group" aria-label="${esc(tool.label)} access">${seg}</div></div>
      </div>`;
    }).join('');
    return `
      ${pageHead('Tools & permissions', 'Control which tools agents may use. Changes write ordered OpenCode v2 <span class="mono">permissions</span> rules — the last matching rule wins.', '<a class="btn" href="#/raw">Open raw config</a>')}
      ${legacyNote}
      <div class="stack">
        <div class="card">
          <div class="card-head"><div><h2>Tool access</h2><p>Allow runs without prompting, Ask asks you first, Deny blocks the tool. Default removes the wildcard rule and uses OpenCode defaults (normally allow; <span class="mono">*.env</span> reads ask).</p></div></div>
          <div class="rows" style="margin-top:10px">${toolRows}</div>
        </div>
        <div class="card">
          <div class="card-head">
            <div><h2>Ordered permission rules</h2><p>Rules run top to bottom; the last matching rule wins. Use <span class="mono">*</span> and <span class="mono">?</span> wildcards in resources.</p></div>
            <button class="btn sm" type="button" id="add-rule">${icon('plus')} Add rule</button>
          </div>
          <div id="rules-editor"></div>
        </div>
      </div>`;
  },
  bind(data) {
    let rules = normalizeRules(data.parsed?.permissions);

    const saveRules = async (nextRules, successMessage = 'Permissions saved') => {
      try {
        await api('/api/config', {
          method: 'PATCH',
          body: { profile: state.profile, expectedRevision: data.revision, ops: [{ op: 'set', path: ['permissions'], value: nextRules }] },
        });
        rules = nextRules;
        data.revision = (await api(withCtx('/api/config'))).revision;
        toast(successMessage);
        renderRules();
        renderToolStates();
      } catch (error) {
        toast(error.message, 'error');
      }
    };

    const renderToolStates = () => {
      for (const tool of TOOLS) {
        const explicit = configuredWildcardEffect(rules, tool.action) || 'default';
        const effective = evaluateRules(rules, tool.action, '*');
        const row = $(`[data-tool-effect="${tool.action}"]`)?.closest('.row');
        if (!row) continue;
        $$('.segmented button', row).forEach((button) => {
          button.className = button.dataset.effect === explicit ? `sel-${button.dataset.effect}` : '';
        });
        const pill = $('.row-title .pill', row);
        if (pill) {
          pill.className = `pill ${effective}`;
          pill.textContent = effective === 'allow' ? 'Allowed' : effective === 'ask' ? 'Ask' : 'Denied';
        }
      }
    };

    const renderRules = () => {
      const host = $('#rules-editor');
      if (!host) return;
      const rows = rules.map((rule, index) => `
        <div class="rule-row" data-rule-index="${index}">
          <div class="ord">${index + 1}</div>
          <input type="text" list="tool-actions" data-rule-field="action" value="${esc(rule.action)}" aria-label="Action ${index + 1}" spellcheck="false" />
          <input type="text" data-rule-field="resource" value="${esc(rule.resource)}" aria-label="Resource ${index + 1}" spellcheck="false" />
          <select data-rule-field="effect" aria-label="Effect ${index + 1}">
            ${['allow', 'ask', 'deny'].map((effect) => `<option value="${effect}" ${rule.effect === effect ? 'selected' : ''}>${effect}</option>`).join('')}
          </select>
          <div class="rule-actions">
            <button class="btn ghost icon sm" type="button" data-rule-move="-1" data-index="${index}" title="Move up" aria-label="Move rule ${index + 1} up" ${index === 0 ? 'disabled' : ''}>${icon('up')}</button>
            <button class="btn ghost icon sm" type="button" data-rule-move="1" data-index="${index}" title="Move down" aria-label="Move rule ${index + 1} down" ${index === rules.length - 1 ? 'disabled' : ''}>${icon('down')}</button>
            <button class="btn ghost icon sm" type="button" data-rule-remove="${index}" title="Remove" aria-label="Remove rule ${index + 1}">${icon('trash')}</button>
          </div>
        </div>`).join('');
      host.innerHTML = `
        <div class="rule-row head">
          <div class="ord">#</div><div>Action</div><div>Resource</div><div>Effect</div><div></div>
        </div>
        <datalist id="tool-actions">${TOOLS.map((tool) => `<option value="${tool.action}"></option>`).join('')}</datalist>
        ${rules.length ? rows : '<div class="empty"><strong>No rules yet</strong>OpenCode defaults apply. Add a rule to override a tool, skill, or MCP action.</div>'}
        <div class="card-foot" style="border-top:1px solid var(--line)">
          <span class="tiny muted" style="margin-right:auto">Unsaved edits are local until you save.</span>
          <button class="btn" type="button" id="rules-reload">Reload</button>
          <button class="btn primary" type="button" id="rules-save">Save rules</button>
        </div>`;

      $$('.rule-row[data-rule-index]', host).forEach((row) => {
        const index = Number(row.dataset.ruleIndex);
        $$('[data-rule-field]', row).forEach((input) => {
          input.addEventListener('input', () => {
            rules[index] = { ...rules[index], [input.dataset.ruleField]: input.value };
          });
          input.addEventListener('change', () => {
            rules[index] = { ...rules[index], [input.dataset.ruleField]: input.value };
          });
        });
      });
      $$('[data-rule-move]', host).forEach((button) => {
        button.addEventListener('click', () => {
          const index = Number(button.dataset.index);
          const swap = index + Number(button.dataset.ruleMove);
          if (swap < 0 || swap >= rules.length) return;
          [rules[index], rules[swap]] = [rules[swap], rules[index]];
          renderRules();
        });
      });
      $$('[data-rule-remove]', host).forEach((button) => {
        button.addEventListener('click', () => {
          rules.splice(Number(button.dataset.ruleRemove), 1);
          renderRules();
        });
      });
      $('#rules-save', host)?.addEventListener('click', () => {
        const cleaned = normalizeRules(rules);
        rules = cleaned;
        saveRules(cleaned, 'Permission rules saved');
      });
      $('#rules-reload', host)?.addEventListener('click', () => route());
    };

    renderRules();

    $$('[data-tool-effect]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.toolEffect;
        const effect = button.dataset.effect;
        const next = withToolEffect(rules, action, effect);
        saveRules(next, effect === 'default' ? `Cleared wildcard rule for ${action}` : `${action}: ${effect}`);
      });
    });

    $('#add-rule')?.addEventListener('click', () => {
      rules = [...rules, { action: 'read', resource: '*', effect: 'ask' }];
      renderRules();
    });
  },
};

/* MCP */
PAGES.mcp = {
  async load() { return api(withCtx('/api/mcp')); },
  render(data) {
    const servers = data.servers || [];
    const legacyNote = !data.native && servers.length
      ? `<div class="note warn mb"><strong>Legacy MCP map detected.</strong> Toggling will write the v1 <span class="mono">enabled</span> field. OpenCode v2 expects <span class="mono">mcp.servers</span> with <span class="mono">disabled</span>.</div>` : '';
    const cards = servers.map((server) => {
      const cfg = server.config || {};
      const summary = Array.isArray(cfg.command) ? cfg.command.join(' ') : (cfg.url || '');
      const envCount = cfg.environment ? Object.keys(cfg.environment).length : (cfg.env ? Object.keys(cfg.env).length : 0);
      return `<div class="card">
        <div class="card-head">
          <div><h2>${esc(server.name)}</h2>
            <p class="gap-row" style="margin-top:6px">
              ${statusPill(server.enabled)}
              <span class="pill outline">${esc(cfg.type || 'unknown')}</span>
              ${cfg.codemode === false ? '<span class="pill">direct tools</span>' : ''}
            </p>
          </div>
          ${switchHtml(server.enabled, `data-toggle-mcp="${esc(server.name)}"`)}
        </div>
        <div class="card-body">
          <div class="path" title="${esc(summary)}" style="overflow-wrap:anywhere">${esc(truncate(summary, 160) || 'No command or URL')}</div>
          <div class="tiny muted mt">
            ${cfg.timeout ? `timeout ${esc(cfg.timeout)} ms · ` : ''}${envCount ? `${envCount} env var${envCount === 1 ? '' : 's'} · ` : ''}${Object.hasOwn(cfg, 'disabled') ? 'disabled field' : 'enabled field'}
          </div>
        </div>
        <div class="card-foot">
          <button class="btn sm" type="button" data-edit-mcp="${esc(server.name)}">${icon('edit')} Edit</button>
          <button class="btn sm danger" type="button" data-delete-mcp="${esc(server.name)}">${icon('trash')} Delete</button>
        </div>
      </div>`;
    }).join('');

    return `
      ${pageHead('MCP servers', `Edit <span class="mono">mcp.servers</span> in the active global config. Toggling writes <span class="mono">disabled</span>.`, `<button class="btn primary" type="button" id="add-mcp">${icon('plus')} Add server</button>`)}
      ${legacyNote}
      ${servers.length ? `<div class="grid cards">${cards}</div>` : `<div class="card"><div class="empty"><strong>No MCP servers configured</strong>Add a local command or a remote URL. Project-level MCP servers still apply when you launch OpenCode in a project.</div></div>`}`;
  },
  bind(data) {
    const byName = Object.fromEntries((data.servers || []).map((server) => [server.name, server]));
    const openEditor = (existing) => {
      const cfg = existing?.config || {};
      const exe = Array.isArray(cfg.command) ? cfg.command[0] || '' : '';
      const args = Array.isArray(cfg.command) ? cfg.command.slice(1).join(' ') : '';
      const envText = cfg.environment ? Object.entries(cfg.environment).map(([k, v]) => `${k}=${v}`).join('\n')
        : cfg.env ? Object.entries(cfg.env).map(([k, v]) => `${k}=${v}`).join('\n') : '';
      openModal({
        title: existing ? `Edit ${existing.name}` : 'Add MCP server',
        subtitle: 'Local servers run a command. Remote servers connect to a URL.',
        body: `
          <div class="field-row">
            <div class="field"><label for="mcp-name">Name</label>
              <input id="mcp-name" class="mono" type="text" spellcheck="false" value="${esc(existing?.name || '')}" ${existing ? 'disabled' : ''} placeholder="playwright" /></div>
            <div class="field"><label for="mcp-type">Type</label>
              <select id="mcp-type">
                <option value="local" ${cfg.type !== 'remote' ? 'selected' : ''}>local (command)</option>
                <option value="remote" ${cfg.type === 'remote' ? 'selected' : ''}>remote (url)</option>
              </select></div>
          </div>
          <div id="mcp-local-fields" class="stack" style="gap:12px">
            <div class="field"><label for="mcp-exe">Command executable</label>
              <input id="mcp-exe" class="mono" type="text" spellcheck="false" value="${esc(exe)}" placeholder="npx" /></div>
            <div class="field"><label for="mcp-args">Arguments</label>
              <input id="mcp-args" class="mono" type="text" spellcheck="false" value="${esc(args)}" placeholder="-y @playwright/mcp@latest" />
              <span class="hint">Space separated. Use quotes for arguments containing spaces.</span></div>
            <div class="field"><label for="mcp-env">Environment variables</label>
              <textarea id="mcp-env" class="mono" rows="3" spellcheck="false" placeholder="KEY=value">${esc(envText)}</textarea>
              <span class="hint">One KEY=value per line.</span></div>
          </div>
          <div id="mcp-remote-fields" class="stack" style="gap:12px">
            <div class="field"><label for="mcp-url">URL</label>
              <input id="mcp-url" class="mono" type="text" spellcheck="false" value="${esc(cfg.url || '')}" placeholder="https://example.com/mcp" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label for="mcp-timeout">Timeout (ms)</label>
              <input id="mcp-timeout" class="mono" type="number" min="1" value="${esc(cfg.timeout ?? '')}" placeholder="optional" /></div>
            <div class="field" style="justify-content:end"><label class="gap-row" style="font-weight:600;font-size:12.5px">
              <input id="mcp-disabled" type="checkbox" style="width:auto;min-height:auto" ${cfg.disabled ? 'checked' : ''} /> Disabled</label></div>
          </div>`,
        footer: `<button class="btn" type="button" data-close>Cancel</button>
                 <button class="btn primary" type="button" id="mcp-save">${existing ? 'Save changes' : 'Add server'}</button>`,
        onMount: (dialog, close) => {
          const syncType = () => {
            const type = $('#mcp-type', dialog).value;
            $('#mcp-local-fields', dialog).style.display = type === 'local' ? '' : 'none';
            $('#mcp-remote-fields', dialog).style.display = type === 'remote' ? '' : 'none';
          };
          $('#mcp-type', dialog).addEventListener('change', syncType);
          syncType();
          $('#mcp-save', dialog).addEventListener('click', async (event) => {
            const name = ($('#mcp-name', dialog).value || '').trim();
            const type = $('#mcp-type', dialog).value;
            if (!name) { toast('Server name is required', 'error'); return; }
            const next = { ...(cfg || {}), type };
            delete next.enabled;
            if (type === 'local') {
              const exe = ($('#mcp-exe', dialog).value || '').trim();
              if (!exe) { toast('Command executable is required', 'error'); return; }
              const tokenize = (text) => {
                const out = [];
                const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
                let m;
                while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? m[3]);
                return out;
              };
              next.command = [exe, ...tokenize($('#mcp-args', dialog).value || '')];
              next.environment = {};
              for (const line of ($('#mcp-env', dialog).value || '').split(/\r?\n/)) {
                if (!line.trim()) continue;
                const idx = line.indexOf('=');
                if (idx > 0) next.environment[line.slice(0, idx).trim()] = line.slice(idx + 1);
              }
              if (!Object.keys(next.environment).length) delete next.environment;
              delete next.env;
              delete next.url;
            } else {
              const url = ($('#mcp-url', dialog).value || '').trim();
              if (!url) { toast('URL is required', 'error'); return; }
              next.url = url;
              delete next.command;
              delete next.environment;
              delete next.env;
            }
            const timeoutRaw = ($('#mcp-timeout', dialog).value || '').trim();
            if (timeoutRaw) next.timeout = Number(timeoutRaw); else delete next.timeout;
            if ($('#mcp-disabled', dialog).checked) next.disabled = true; else delete next.disabled;
            event.target.disabled = true;
            try {
              if (existing) {
                await api(`/api/mcp/${encodeURIComponent(existing.name)}`, { method: 'PUT', body: { profile: state.profile, config: next } });
                toast(`Updated ${existing.name}`);
              } else {
                await api('/api/mcp', { method: 'POST', body: { profile: state.profile, name, config: next } });
                toast(`Added ${name}`);
              }
              close();
              await route();
            } catch (error) {
              toast(error.message, 'error');
              event.target.disabled = false;
            }
          });
        },
      });
    };

    $('#add-mcp')?.addEventListener('click', () => openEditor(null));
    $$('[data-edit-mcp]').forEach((button) => button.addEventListener('click', () => openEditor(byName[button.dataset.editMcp])));
    $$('[data-toggle-mcp]').forEach((button) => button.addEventListener('click', async () => {
      const name = button.dataset.toggleMcp;
      button.disabled = true;
      try {
        const result = await api(`/api/mcp/${encodeURIComponent(name)}/toggle`, { method: 'POST', body: { profile: state.profile } });
        toast(`${name} ${result.enabled ? 'enabled' : 'disabled'}`);
        await route();
      } catch (error) { toast(error.message, 'error'); button.disabled = false; }
    }));
    $$('[data-delete-mcp]').forEach((button) => button.addEventListener('click', async () => {
      const name = button.dataset.deleteMcp;
      const ok = await confirmDialog({ title: 'Delete MCP server?', message: `Remove "${name}" from the active global config?`, confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      try {
        await api(`/api/mcp/${encodeURIComponent(name)}?${ctxQuery()}`, { method: 'DELETE' });
        toast(`Deleted ${name}`);
        await route();
      } catch (error) { toast(error.message, 'error'); }
    }));
  },
};

/* Providers */
const PROVIDER_PACKAGES = [
  ['', 'Default — OpenAI-compatible (or canonical provider package)'],
  ['@opencode/ai/providers/openai-compatible', 'OpenAI-compatible (chat completions)'],
  ['@opencode/ai/providers/openai-compatible/responses', 'OpenAI-compatible (Responses)'],
  ['@opencode/ai/providers/openai', 'OpenAI (native)'],
  ['@opencode/ai/providers/openai/chat', 'OpenAI Chat'],
  ['@opencode/ai/providers/openai/responses', 'OpenAI Responses'],
  ['@opencode/ai/providers/anthropic', 'Anthropic'],
  ['@opencode/ai/providers/anthropic-compatible', 'Anthropic-compatible'],
  ['@opencode/ai/providers/google', 'Google'],
  ['@opencode/ai/providers/google-vertex', 'Google Vertex'],
  ['@opencode/ai/providers/azure', 'Azure'],
  ['@opencode/ai/providers/amazon-bedrock', 'Amazon Bedrock'],
  ['@opencode/ai/providers/openrouter', 'OpenRouter (native)'],
  ['@opencode/ai/providers/xai', 'xAI'],
];

PAGES.providers = {
  async load() { return api(withCtx('/api/providers')); },
  render(data) {
    const providers = data.providers || [];
    const cards = providers.map((provider) => {
      const models = provider.models || [];
      const shortPackage = provider.package
        ? provider.package.replace('@opencode/ai/providers/', '')
        : provider.canonical
          ? `canonical: ${provider.canonical}`
          : 'openai-compatible (default)';
      const discovery = provider.discovery?.format
        ? `<span class="pill accent" title="Gateway model discovery">discovery: ${esc(provider.discovery.format)}${provider.discovery.path ? ` · ${esc(provider.discovery.path)}` : ''}</span>`
        : '';
      const envPills = provider.env.length
        ? provider.env.map((name) => `<span class="pill">env: ${esc(name)}</span>`).join('')
        : '<span class="pill">no env var</span>';
      const managedBearer = findManagedBearerHeader(provider.config?.headers);
      const managedQueryVar = readManagedQueryKey(provider.baseURL);
      const authPills = [
        managedBearer ? `<span class="pill ask" title="Credential sent in Authorization: Bearer using ${esc(managedBearer.variable)}">auth: Bearer header</span>` : '',
        managedQueryVar ? `<span class="pill ask" title="Credential sent in ?key= query parameter using ${esc(managedQueryVar)}">auth: ?key= query</span>` : '',
      ].join('');
      const modelPills = models.length
        ? models.map((model) => {
          const limitNote = [
            model.limit?.context ? `context ${model.limit.context}` : '',
            model.limit?.output ? `output ${model.limit.output}` : '',
          ].filter(Boolean).join(', ');
          return `<span class="pill ${model.disabled ? 'deny' : 'outline'}" title="${esc(model.name || model.id)}${model.modelID ? ` — upstream modelID ${esc(model.modelID)}` : ''}${limitNote ? ` — ${esc(limitNote)}` : ''}">${esc(model.id)}${model.modelID && model.modelID !== model.id ? ` → ${esc(model.modelID)}` : ''}</span>`;
        }).join('')
        : '<span class="tiny muted">No models listed in config.</span>';
      return `<div class="card">
        <div class="card-head">
          <div style="min-width:0">
            <h2>${esc(provider.name || provider.id)} ${provider.name ? `<span class="path-chip">${esc(provider.id)}</span>` : ''}</h2>
            <p class="gap-row" style="margin-top:6px">
              <span class="pill outline" title="${esc(provider.package || '@opencode/ai/providers/openai-compatible')}">${esc(shortPackage)}</span>
              ${provider.package && provider.canonical ? `<span class="pill">canonical: ${esc(provider.canonical)}</span>` : ''}
              ${discovery}
              ${authPills}
            </p>
          </div>
        </div>
        <div class="card-body">
          <div class="path">${esc(provider.baseURL || 'No baseURL set — uses the package or catalog default')}</div>
          <div class="gap-row mt">${envPills}</div>
          <div class="gap-row mt">${modelPills}</div>
        </div>
        <div class="card-foot">
          <button class="btn sm" type="button" data-edit-provider="${esc(provider.id)}">${icon('edit')} Edit</button>
          <button class="btn sm danger" type="button" data-delete-provider="${esc(provider.id)}">${icon('trash')} Delete</button>
        </div>
      </div>`;
    }).join('');

    return `
      ${pageHead('Providers', 'Custom and gateway providers under <span class="mono">providers</span> in the active global config. Reference their models as <span class="mono">id/model-id</span> in <span class="mono">model</span> or an agent.', `<a class="btn" href="#/raw">Edit in raw config</a><button class="btn primary" type="button" id="add-provider">${icon('plus')} Add provider</button>`)}
      <div class="note mb">
        <strong>Credentials stay out of the config.</strong> List environment variable names in <span class="mono">env</span>, then set their values in <a href="#/profiles">Profiles → Server environment</a> (or <span class="mono">opencode service set env ACME_API_KEY …</span>), or authenticate through <span class="mono">/connect</span>. The edit dialog can also save the value for the Bearer / <span class="mono">?key=</span> variable directly to the server environment. A custom provider with no <span class="mono">package</span> defaults to <span class="mono">@opencode/ai/providers/openai-compatible</span>. Reusing a catalog ID such as <span class="mono">openai</span> overrides that built-in provider's settings, models and requests.
      </div>
      ${providers.length ? `<div class="grid cards">${cards}</div>` : `<div class="card"><div class="empty"><strong>No custom providers configured</strong>Add an OpenAI-compatible endpoint, a gateway, or override a catalog provider. Example: base URL <span class="mono">https://llm.acme.example/v1</span>, env <span class="mono">ACME_API_KEY</span>, model <span class="mono">qwen3-coder</span>.</div></div>`}`;
  },
  bind(data) {
    const byId = Object.fromEntries((data.providers || []).map((provider) => [provider.id, provider]));

    const parseObjectJson = (text, label) => {
      const trimmed = String(text ?? '').trim();
      if (!trimmed) return null;
      let value;
      try { value = JSON.parse(trimmed); } catch { throw new Error(`${label} must be valid JSON`); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a JSON object`);
      return value;
    };

    const openEditor = (existing) => {
      const cfg = existing?.config || {};
      const settings = cfg.settings && typeof cfg.settings === 'object' && !Array.isArray(cfg.settings) ? cfg.settings : {};
      const currentPackage = existing && typeof cfg.package === 'string' ? cfg.package : '';
      const packageChoice = currentPackage && !PROVIDER_PACKAGES.some(([value]) => value === currentPackage) ? '__custom__' : currentPackage;
      const customPackage = packageChoice === '__custom__' ? currentPackage : '';
      const modelRows = (existing?.models || []).map((model) => ({
        id: model.id,
        modelID: model.modelID,
        name: model.name,
        context: model.limit?.context ?? '',
        output: model.limit?.output ?? '',
      }));
      if (!existing && !modelRows.length) modelRows.push({ id: '', modelID: '', name: '', context: '', output: '' });
      const discovery = existing?.discovery || null;
      const envText = (existing?.env || []).join('\n');
      const rawBaseURL = typeof settings.baseURL === 'string' ? settings.baseURL : '';
      const managedBearer = findManagedBearerHeader(cfg.headers);
      const managedQueryVar = readManagedQueryKey(rawBaseURL);
      const initialAuthMode = managedBearer ? 'bearer' : managedQueryVar ? 'query' : '';
      const initialAuthVar = managedBearer?.variable || managedQueryVar || (existing?.env?.[0] || '');
      const baseURLDisplay = initialAuthMode === 'query' ? removeManagedQueryKey(rawBaseURL) : rawBaseURL;
      let editorHeaders = cfg.headers;
      if (managedBearer && cfg.headers && typeof cfg.headers === 'object' && !Array.isArray(cfg.headers)) {
        editorHeaders = { ...cfg.headers };
        delete editorHeaders[managedBearer.key];
      }
      const headersText = editorHeaders ? JSON.stringify(editorHeaders, null, 2) : '';
      const bodyText = cfg.body ? JSON.stringify(cfg.body, null, 2) : '';

      const modelRowHtml = (row = {}) => `
        <div class="provider-model-row" data-model-row>
          <input class="mono" type="text" data-model="id" spellcheck="false" value="${esc(row.id || '')}" placeholder="qwen3-coder" aria-label="Model ID" />
          <input class="mono" type="text" data-model="modelID" spellcheck="false" value="${esc(row.modelID || '')}" placeholder="optional upstream modelID" aria-label="Upstream model ID" />
          <input type="text" data-model="name" spellcheck="false" value="${esc(row.name || '')}" placeholder="optional display name" aria-label="Model display name" />
          <input class="mono" type="number" min="1" step="1" inputmode="numeric" data-model="context" value="${esc(row.context ?? '')}" placeholder="Context limit" aria-label="Context limit (tokens)" title="Model context window in tokens" />
          <input class="mono" type="number" min="1" step="1" inputmode="numeric" data-model="output" value="${esc(row.output ?? '')}" placeholder="Output limit" aria-label="Output limit (tokens)" title="Maximum output tokens" />
          <button class="btn ghost icon sm" type="button" data-remove-model title="Remove model" aria-label="Remove model">${icon('trash')}</button>
        </div>`;

      openModal({
        title: existing ? `Edit provider ${existing.name || existing.id}` : 'Add provider',
        subtitle: 'Writes to providers in the active opencode.jsonc. Comments and other config keys are preserved.',
        wide: true,
        body: `
          <div class="field-row">
            <div class="field"><label for="provider-id">Provider ID</label>
              <input id="provider-id" class="mono" type="text" spellcheck="false" value="${esc(existing?.id || '')}" ${existing ? 'disabled' : ''} placeholder="acme" />
              <span class="hint">Model references use <span class="mono">id/model-id</span>. Reusing a catalog ID overrides that built-in provider.</span></div>
            <div class="field"><label for="provider-name">Display name</label>
              <input id="provider-name" type="text" spellcheck="false" value="${esc(cfg.name || '')}" placeholder="Acme" /></div>
          </div>
          <div class="field"><label for="provider-package">Runtime package</label>
            <select id="provider-package">
              ${PROVIDER_PACKAGES.map(([value, label]) => `<option value="${esc(value)}" ${packageChoice === value ? 'selected' : ''}>${esc(label)}${value ? ` — ${esc(value)}` : ''}</option>`).join('')}
              <option value="__custom__" ${packageChoice === '__custom__' ? 'selected' : ''}>Custom package, npm package or file:// URL</option>
            </select>
            <span class="hint">OpenAI-compatible APIs use <span class="mono">@opencode/ai/providers/openai-compatible</span>.</span></div>
          <div class="field" id="provider-custom-package-field" hidden><label for="provider-custom-package">Custom package</label>
            <input id="provider-custom-package" class="mono" type="text" spellcheck="false" value="${esc(customPackage)}" placeholder="@acme/opencode-provider or @opencode/ai/providers/openai" /></div>
          <div class="field-row">
            <div class="field"><label for="provider-base-url">Base URL</label>
              <input id="provider-base-url" class="mono" type="text" spellcheck="false" value="${esc(baseURLDisplay)}" placeholder="https://llm.acme.example/v1" />
              <span class="hint">Include <span class="mono">/v1</span> when the endpoint expects it. <span class="mono">\${VAR}</span> placeholders are supported.</span></div>
            <div class="field"><label for="provider-canonical">Canonical catalog provider (optional)</label>
              <input id="provider-canonical" class="mono" type="text" spellcheck="false" value="${esc(cfg.canonical || '')}" placeholder="e.g. litellm" />
              <span class="hint">Inherits that built-in provider's catalog defaults and package.</span></div>
          </div>
          <div class="field"><label for="provider-env">Credential environment variables</label>
            <textarea id="provider-env" class="mono" rows="2" spellcheck="false" placeholder="ACME_API_KEY">${esc(envText)}</textarea>
            <span class="hint">One variable name per line, in order. Values are read from the OpenCode server process (set them on Profiles → Server environment), not stored in the config.</span></div>
          <div class="field-row">
            <div class="field"><label for="provider-auth-mode">Credential delivery</label>
              <select id="provider-auth-mode">
                <option value="" ${initialAuthMode === '' ? 'selected' : ''}>Default — let the provider runtime handle the key</option>
                <option value="bearer" ${initialAuthMode === 'bearer' ? 'selected' : ''}>Authorization: Bearer &lt;key&gt; header</option>
                <option value="query" ${initialAuthMode === 'query' ? 'selected' : ''}>?key=&lt;key&gt; query parameter</option>
              </select>
              <span class="hint">Bearer writes <span class="mono">Authorization: Bearer {env:VAR}</span> to headers. Query appends <span class="mono">?key=\${VAR}</span> to the base URL.</span></div>
            <div class="field" id="provider-auth-var-field" ${initialAuthMode ? '' : 'hidden'}><label for="provider-auth-var">API key environment variable</label>
              <input id="provider-auth-var" class="mono" type="text" spellcheck="false" value="${esc(initialAuthVar)}" placeholder="ACME_API_KEY" />
              <span class="hint">Variable name only; the value is read from the server environment (Profiles → Server environment) and added to <span class="mono">env</span> if missing.</span></div>
          </div>
          <div class="field" id="provider-auth-value-field" ${initialAuthMode ? '' : 'hidden'}>
            <label for="provider-auth-value">Value for <span class="mono" id="provider-auth-value-name">${esc(initialAuthVar || 'API key variable')}</span> <span class="muted" style="font-weight:400">(optional)</span></label>
            <input id="provider-auth-value" class="mono" type="password" spellcheck="false" autocomplete="new-password" placeholder="Leave empty to keep the current server value" />
            <span class="hint">If filled, saved to the OpenCode service environment (<span class="mono">service.json</span>), never into <span class="mono">opencode.jsonc</span>. Restart the service after saving. All server variables can be edited on Profiles → Server environment.</span>
          </div>
          <div class="field-row">
            <div class="field"><label for="provider-discovery-format">Gateway model discovery</label>
              <select id="provider-discovery-format">
                <option value="" ${!discovery ? 'selected' : ''}>Off — list models explicitly below</option>
                ${['openai', 'openrouter', 'litellm'].map((format) => `<option value="${format}" ${discovery?.format === format ? 'selected' : ''}>${format}</option>`).join('')}
              </select>
              <span class="hint">Reads the gateway's model list; configured models below win.</span></div>
            <div class="field"><label for="provider-discovery-path">Discovery path (optional)</label>
              <input id="provider-discovery-path" class="mono" type="text" spellcheck="false" value="${esc(discovery?.path || '')}" placeholder="/models" />
              <span class="hint">URL path on the base URL's host. Leave empty for the format default.</span></div>
          </div>
          <div class="field">
            <div class="gap-row" style="justify-content:space-between">
              <label style="font-size:12.5px;font-weight:600">Models</label>
              <button class="btn sm" type="button" id="provider-add-model">${icon('plus')} Add model</button>
            </div>
            <div class="provider-model-row head"><span>Model ID (used in references)</span><span>Upstream modelID</span><span>Display name</span><span>Context (tokens)</span><span>Output (tokens)</span><span></span></div>
            <div id="provider-models" class="stack" style="gap:8px">${modelRows.map(modelRowHtml).join('')}</div>
            <span class="hint">Model ID becomes <span class="mono">provider/model-id</span>. Upstream modelID is what gets sent to the provider when it differs. Context and Output limits are optional token counts stored in each model's <span class="mono">limit</span> block; leave blank to use the default.</span>
          </div>
          <details class="field">
            <summary style="cursor:pointer;font-size:12.5px;font-weight:600">Advanced: extra headers and request body (JSON)</summary>
            <div class="field-row mt">
              <div class="field"><label for="provider-headers">Headers</label>
                <textarea id="provider-headers" class="code" style="min-height:110px" spellcheck="false" placeholder="{&quot;X-Gateway-Tenant&quot;: &quot;engineering&quot;}">${esc(headersText)}</textarea>
                <span class="hint">String-valued HTTP headers added to every request.</span></div>
              <div class="field"><label for="provider-body">Body fields</label>
                <textarea id="provider-body" class="code" style="min-height:110px" spellcheck="false" placeholder="{&quot;metadata&quot;: {&quot;application&quot;: &quot;opencode&quot;}}">${esc(bodyText)}</textarea>
                <span class="hint">JSON fields merged into every request body.</span></div>
            </div>
          </details>`,
        footer: `<button class="btn" type="button" data-close>Cancel</button>
                 <button class="btn primary" type="button" id="provider-save">${existing ? 'Save changes' : 'Add provider'}</button>`,
        onMount: (dialog, close) => {
          const packageSelect = $('#provider-package', dialog);
          const customField = $('#provider-custom-package-field', dialog);
          const syncPackage = () => { customField.hidden = packageSelect.value !== '__custom__'; };
          packageSelect.addEventListener('change', syncPackage);
          syncPackage();

          const authModeSelect = $('#provider-auth-mode', dialog);
          const authVarField = $('#provider-auth-var-field', dialog);
          const authVarInput = $('#provider-auth-var', dialog);
          const authValueField = $('#provider-auth-value-field', dialog);
          const authValueInput = $('#provider-auth-value', dialog);
          const authValueName = $('#provider-auth-value-name', dialog);
          const envInput = $('#provider-env', dialog);
          let lastAuthVar = authVarInput.value.trim();
          const syncAuthValue = () => {
            authValueName.textContent = authVarInput.value.trim() || 'API key variable';
          };
          const syncAuth = () => {
            authVarField.hidden = authModeSelect.value === '';
            authValueField.hidden = authModeSelect.value === '';
            if (authModeSelect.value !== '' && !authVarInput.value.trim()) {
              const firstEnv = (envInput.value || '').split(/[\r\n,]+/).map((value) => value.trim()).filter(Boolean)[0] || '';
              if (firstEnv) {
                authVarInput.value = firstEnv;
                lastAuthVar = firstEnv;
              }
            }
            syncAuthValue();
          };
          authModeSelect.addEventListener('change', syncAuth);
          syncAuth();
          authVarInput.addEventListener('input', () => {
            const nextVar = authVarInput.value.trim();
            if (nextVar) {
              if (lastAuthVar && nextVar !== lastAuthVar) {
                const tokens = (envInput.value || '').split(/[\r\n,]+/).map((value) => value.trim()).filter(Boolean);
                if (tokens.includes(lastAuthVar)) {
                  const renamed = [];
                  for (const token of tokens) {
                    const replaced = token === lastAuthVar ? nextVar : token;
                    if (!renamed.includes(replaced)) renamed.push(replaced);
                  }
                  envInput.value = renamed.join('\n');
                }
              }
              lastAuthVar = nextVar;
            }
            syncAuthValue();
          });

          const modelsHost = $('#provider-models', dialog);
          $('#provider-add-model', dialog).addEventListener('click', () => {
            modelsHost.insertAdjacentHTML('beforeend', modelRowHtml());
            const rows = $$('[data-model-row]', modelsHost);
            $('input', rows[rows.length - 1])?.focus();
          });
          modelsHost.addEventListener('click', (event) => {
            const remove = event.target.closest('[data-remove-model]');
            if (!remove) return;
            remove.closest('[data-model-row]')?.remove();
          });

          $('#provider-save', dialog).addEventListener('click', async (event) => {
            const id = existing ? existing.id : ($('#provider-id', dialog).value || '').trim();
            if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) {
              toast('Provider ID must be letters, digits, dot, dash or underscore (1-64 characters)', 'error');
              return;
            }
            const customSelected = packageSelect.value === '__custom__';
            const packageName = customSelected
              ? ($('#provider-custom-package', dialog).value || '').trim()
              : packageSelect.value;
            if (customSelected && !packageName) { toast('Enter the custom runtime package', 'error'); return; }

            const next = { ...cfg };
            const name = ($('#provider-name', dialog).value || '').trim();
            if (name) next.name = name; else delete next.name;
            if (packageName) next.package = packageName; else delete next.package;
            const canonical = ($('#provider-canonical', dialog).value || '').trim();
            if (canonical) next.canonical = canonical; else delete next.canonical;

            const authMode = authModeSelect.value;
            const authVar = (authVarInput.value || '').trim();
            if (authMode && !PROVIDER_ENV_VAR_RE.test(authVar)) {
              toast('Enter a valid API key env variable name (letters, digits, underscore; cannot start with a digit)', 'error');
              return;
            }
            const authValue = authMode ? (authValueInput.value || '') : '';

            const env = envInput.value
              .split(/[\r\n,]+/).map((value) => value.trim()).filter(Boolean);
            if (authMode && !env.includes(authVar)) env.push(authVar);
            if (env.length) next.env = env; else delete next.env;

            const settingsNext = { ...settings };
            let baseURL = ($('#provider-base-url', dialog).value || '').trim();
            if (authMode === 'query') {
              if (!baseURL) { toast('Base URL is required for ?key= query authentication', 'error'); return; }
              baseURL = setQueryKeyParam(baseURL, `\${${authVar}}`);
            }
            if (baseURL) settingsNext.baseURL = baseURL; else delete settingsNext.baseURL;
            if (Object.keys(settingsNext).length) next.settings = settingsNext; else delete next.settings;

            const discoveryFormat = $('#provider-discovery-format', dialog).value;
            if (discoveryFormat) {
              const discoveryNext = { ...(discovery || {}), format: discoveryFormat };
              const discoveryPath = ($('#provider-discovery-path', dialog).value || '').trim();
              if (discoveryPath) discoveryNext.path = discoveryPath; else delete discoveryNext.path;
              next.discovery = discoveryNext;
            } else {
              delete next.discovery;
            }

            let headers;
            let body;
            try {
              headers = parseObjectJson($('#provider-headers', dialog).value, 'Headers');
              body = parseObjectJson($('#provider-body', dialog).value, 'Body fields');
            } catch (error) {
              toast(error.message, 'error');
              return;
            }
            if (authMode === 'bearer') {
              const bearerHeaders = { ...(headers || {}) };
              for (const key of Object.keys(bearerHeaders)) {
                if (key.toLowerCase() === 'authorization') delete bearerHeaders[key];
              }
              bearerHeaders.Authorization = `Bearer {env:${authVar}}`;
              headers = bearerHeaders;
            }
            if (headers) next.headers = headers; else delete next.headers;
            if (body) next.body = body; else delete next.body;

            const existingModels = cfg.models && typeof cfg.models === 'object' && !Array.isArray(cfg.models) ? cfg.models : {};
            const modelsNext = {};
            const parseTokenLimit = (raw) => {
              if (!raw) return null;
              if (!/^\d+$/.test(raw)) return NaN;
              const value = Number(raw);
              return Number.isSafeInteger(value) && value > 0 ? value : NaN;
            };
            for (const row of $$('[data-model-row]', modelsHost)) {
              const modelId = ($('[data-model="id"]', row).value || '').trim();
              const modelID = ($('[data-model="modelID"]', row).value || '').trim();
              const modelName = ($('[data-model="name"]', row).value || '').trim();
              const contextRaw = ($('[data-model="context"]', row).value || '').trim();
              const outputRaw = ($('[data-model="output"]', row).value || '').trim();
              if (!modelId) {
                if (modelID || modelName || contextRaw || outputRaw) {
                  toast('Enter a model ID for each model row (or remove the row)', 'error');
                  return;
                }
                continue;
              }
              if (Object.hasOwn(modelsNext, modelId)) {
                toast(`Duplicate model ID "${modelId}"`, 'error');
                return;
              }
              const contextLimit = parseTokenLimit(contextRaw);
              if (Number.isNaN(contextLimit)) {
                toast(`Context limit for "${modelId}" must be a positive whole number of tokens`, 'error');
                return;
              }
              const outputLimit = parseTokenLimit(outputRaw);
              if (Number.isNaN(outputLimit)) {
                toast(`Output limit for "${modelId}" must be a positive whole number of tokens`, 'error');
                return;
              }
              const baseModel = existingModels[modelId] && typeof existingModels[modelId] === 'object' && !Array.isArray(existingModels[modelId])
                ? { ...existingModels[modelId] }
                : {};
              if (modelID) baseModel.modelID = modelID; else delete baseModel.modelID;
              if (modelName) baseModel.name = modelName; else delete baseModel.name;
              const limitNext = baseModel.limit && typeof baseModel.limit === 'object' && !Array.isArray(baseModel.limit)
                ? { ...baseModel.limit }
                : {};
              if (contextLimit === null) delete limitNext.context; else limitNext.context = contextLimit;
              if (outputLimit === null) delete limitNext.output; else limitNext.output = outputLimit;
              if (Object.keys(limitNext).length) baseModel.limit = limitNext; else delete baseModel.limit;
              modelsNext[modelId] = baseModel;
            }
            if (Object.keys(modelsNext).length) next.models = modelsNext; else delete next.models;

            event.target.disabled = true;
            let envValueSaved = false;
            if (authMode && authValue) {
              try {
                await api('/api/server-env/set', { method: 'POST', body: { name: authVar, value: authValue } });
                envValueSaved = true;
              } catch (error) {
                toast(`Could not save ${authVar} in the server environment: ${error.message}`, 'error');
                event.target.disabled = false;
                return;
              }
            }
            try {
              const savedNote = envValueSaved ? ` and saved ${authVar} in the server environment — restart the service to apply` : '';
              if (existing) {
                await api(`/api/providers/${encodeURIComponent(existing.id)}`, { method: 'PUT', body: { profile: state.profile, config: next } });
                toast(`Updated ${name || id}${savedNote}`);
              } else {
                await api('/api/providers', { method: 'POST', body: { profile: state.profile, id, config: next } });
                toast(`Added ${name || id}${savedNote}`);
              }
              close();
              await route();
            } catch (error) {
              toast(envValueSaved
                ? `Saved ${authVar} in the server environment, but the provider could not be saved: ${error.message}`
                : error.message, 'error');
              event.target.disabled = false;
            }
          });
        },
      });
    };

    $('#add-provider')?.addEventListener('click', () => openEditor(null));
    $$('[data-edit-provider]').forEach((button) => button.addEventListener('click', () => openEditor(byId[button.dataset.editProvider])));
    $$('[data-delete-provider]').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset.deleteProvider;
      const provider = byId[id];
      const ok = await confirmDialog({
        title: 'Delete provider?',
        message: `Remove provider "${id}" from the active global config? Models referencing ${id}/... will stop resolving.`,
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      button.disabled = true;
      try {
        await api(withCtx(`/api/providers/${encodeURIComponent(id)}`), { method: 'DELETE' });
        toast(`Deleted ${provider?.name || id}`);
        await route();
      } catch (error) { toast(error.message, 'error'); button.disabled = false; }
    }));
  },
};

/* Skills */
PAGES.skills = {
  async load() { return api(withCtx('/api/skills')); },
  render(data) {
    const skills = data.skills || [];
    const sources = data.sources || [];
    const cards = skills.map((skill) => {
      const searchText = [skill.id, skill.name, skill.description, skill.source, skill.path]
        .filter(Boolean).join(' ').toLowerCase();
      return `
      <div class="card skill-card" data-skill-card data-skill-id="${esc(skill.id)}" data-skill-enabled="${skill.enabled ? '1' : '0'}" data-skill-hidden="${skill.autoinvoke ? '0' : '1'}" data-search="${esc(searchText)}">
        <div class="card-head">
          <div style="min-width:0">
            <h2>${esc(skill.name)}</h2>
            <p class="path" style="margin-top:2px">${esc(skill.id)}</p>
          </div>
          ${switchHtml(skill.enabled, `data-toggle-skill="${esc(skill.id)}" aria-label="Enabled for model" title="Allow OpenCode to advertise this skill and load it via the skill tool. Explicit @mentions still work in OpenCode V2."`)}
        </div>
        <div class="card-body">
          <div class="row-desc" style="min-height:38px">${esc(skill.description || 'No description')}</div>
          <div class="gap-row mt">
            ${statusPill(skill.enabled, 'Enabled for model', 'Disabled for model')}
            ${skill.autoinvoke ? '' : '<span class="pill ask">hidden from model</span>'}
            <span class="pill outline">${esc(skill.kind === 'file' ? 'flat .md' : 'SKILL.md')}</span>
          </div>
          <div class="path muted tiny mt" title="${esc(skill.path)}">${esc(truncate(skill.path, 72))}</div>
          <div class="toggle-row">
            <div>
              <div class="toggle-row-title">Hidden from model</div>
              <div class="toggle-row-hint">Edits <span class="mono">SKILL.md</span> frontmatter; the skill stays registered and loadable via <span class="mono">@id</span>.</div>
            </div>
            ${switchHtml(!skill.autoinvoke, `data-toggle-hidden="${esc(skill.id)}" aria-label="Hidden from model" title="Toggle whether OpenCode advertises this skill to the model"`)}
          </div>
        </div>
        <div class="card-foot">
          <button class="btn sm" type="button" data-edit-skill="${esc(skill.id)}">${icon('edit')} Open</button>
          <button class="btn sm danger" type="button" data-delete-skill="${esc(skill.id)}">${icon('trash')} Delete</button>
        </div>
      </div>`;
    }).join('');

    const filterClass = (value) => (state.skillsFilter === value
      ? ({ all: 'sel-default', enabled: 'sel-allow', disabled: 'sel-deny' }[value])
      : '');
    const filterButtons = [['all', 'All'], ['enabled', 'Enabled'], ['disabled', 'Disabled']].map(([value, label]) => `
      <button type="button" class="${filterClass(value)}" data-skills-filter="${value}" aria-pressed="${state.skillsFilter === value ? 'true' : 'false'}">${label}</button>`).join('');
    const visibilityClass = (value) => (state.skillsVisibility === value
      ? ({ all: 'sel-default', hidden: 'sel-ask', visible: 'sel-allow' }[value])
      : '');
    const visibilityButtons = [['all', 'All'], ['hidden', 'Hidden'], ['visible', 'Visible']].map(([value, label]) => `
      <button type="button" class="${visibilityClass(value)}" data-skills-visibility="${value}" aria-pressed="${state.skillsVisibility === value ? 'true' : 'false'}">${label}</button>`).join('');
    const toolbar = skills.length ? `
      <div class="skills-toolbar mb">
        <div class="filter-group">
          <span class="filter-label">Model access</span>
          <div class="segmented" role="group" aria-label="Filter skills by model access">${filterButtons}</div>
        </div>
        <div class="filter-group">
          <span class="filter-label">Model visibility</span>
          <div class="segmented" role="group" aria-label="Filter skills by whether they are hidden from the model">${visibilityButtons}</div>
        </div>
        <input id="skills-search" class="skills-search" type="search" placeholder="Search by id, name, description or source…" value="${esc(state.skillsQuery)}" aria-label="Search skills" />
        <span id="skills-count" class="skills-count"></span>
      </div>` : '';
    const grid = skills.length ? `
      <div class="grid cards" id="skills-grid">${cards}</div>
      <div class="card" id="skills-no-match" hidden><div class="empty"><strong>No matching skills</strong>Try a different search or filter.</div></div>`
      : `<div class="card"><div class="empty"><strong>No skills found</strong>Create a skill here, or add an external skill source below.</div></div>`;

    const sourceRows = sources.map((source) => {
      const isUrl = source.kind === 'url';
      const statusPillHtml = isUrl
        ? '<span class="pill outline">URL catalog</span>'
        : source.isDirectory
          ? '<span class="pill allow">Directory</span>'
          : source.exists
            ? '<span class="pill ask">Not a directory</span>'
            : '<span class="pill deny">Missing</span>';
      const summary = isUrl
        ? 'Fetched by OpenCode from the catalog\'s index.json when skills are used.'
        : source.isDirectory
          ? `${source.count} skill${source.count === 1 ? '' : 's'} discovered here`
          : (source.error || 'Path does not resolve to a directory.');
      const resolved = !isUrl && source.path && source.path !== source.entry
        ? `<div class="path muted tiny mt">${esc(source.path)}</div>` : '';
      return `<div class="row">
        <div class="row-main">
          <div class="row-title"><span class="path">${esc(source.entry)}</span>${statusPillHtml}</div>
          ${resolved}
          <div class="row-desc">${esc(summary)}</div>
        </div>
        <div class="row-side">
          <button class="btn sm danger" type="button" data-remove-skill-source="${esc(source.entry)}">${icon('trash')} Remove</button>
        </div>
      </div>`;
    }).join('');
    const sourcesCard = `
      <div class="card mb" id="skill-sources">
        <div class="card-head">
          <div>
            <h2>External skill sources</h2>
            <p>Directories or HTTP catalogs listed in <span class="mono">skills[]</span> of the active config. Point OpenCode at an existing folder (for example a Hermes profile's <span class="mono">skills/</span>) without copying files.</p>
          </div>
          <button class="btn sm primary" type="button" id="add-skill-source">${icon('plus')} Add source</button>
        </div>
        ${sources.length
          ? `<div class="rows" style="border-top:1px solid var(--line)">${sourceRows}</div>`
          : '<div class="empty" style="padding:14px 16px"><strong>No external sources</strong>Add a directory to extend skill discovery beyond the built-in OpenCode locations.</div>'}
      </div>`;

    return `
      ${pageHead('Skills', 'Discovered from OpenCode v2 skill locations and <span class="mono">skills[]</span> config entries. Toggling writes a <span class="mono">{action: "skill", resource: id, effect: ...}</span> permission rule for the model; "Hidden from model" edits the skill\'s frontmatter.', `<button class="btn primary" type="button" id="new-skill">${icon('plus')} New skill</button>`)}
      <div class="note mb">Search order (later overrides earlier): <span class="mono">~/.claude/skills</span> → <span class="mono">~/.agents/skills</span> → <span class="mono">~/.config/opencode/skills</span> → project <span class="mono">.claude/.agents/.opencode skills</span> → config <span class="mono">skills[]</span> paths. Any skill disabled for the model via <span class="mono">permissions</span> is not advertised to the model or loaded when the model calls its <span class="mono">skill</span> tool; in OpenCode V2, an explicit <span class="mono">@id</span> mention is user activation and still loads it. <strong>Hidden from model</strong> writes <span class="mono">disable-model-invocation</span> in frontmatter (updating <span class="mono">metadata.opencode/autoinvoke</span> when present) — it only omits the skill from the model's list; loading it by ID still works.</div>
      ${sourcesCard}
      ${toolbar}
      ${grid}`;
  },
  bind(data) {
    const byId = Object.fromEntries((data.skills || []).map((skill) => [skill.id, skill]));
    const template = `---\nname: my-skill\ndescription: What this skill does and when the model should use it\n---\n\n# My skill\n\n## Workflow\n1. First step\n2. Second step\n`;

    const filterClasses = { all: 'sel-default', enabled: 'sel-allow', disabled: 'sel-deny' };
    const visibilityClasses = { all: 'sel-default', hidden: 'sel-ask', visible: 'sel-allow' };
    const applySkillFilters = () => {
      const filter = Object.hasOwn(filterClasses, state.skillsFilter) ? state.skillsFilter : 'all';
      const visibility = Object.hasOwn(visibilityClasses, state.skillsVisibility) ? state.skillsVisibility : 'all';
      const query = state.skillsQuery.trim().toLowerCase();
      const cards = $$('[data-skill-card]');
      let shown = 0;
      for (const card of cards) {
        const enabled = card.dataset.skillEnabled === '1';
        const hidden = card.dataset.skillHidden === '1';
        const matchesFilter = filter === 'all'
          || (filter === 'enabled' && enabled)
          || (filter === 'disabled' && !enabled);
        const matchesVisibility = visibility === 'all'
          || (visibility === 'hidden' && hidden)
          || (visibility === 'visible' && !hidden);
        const matchesQuery = !query || card.dataset.search.includes(query);
        const show = matchesFilter && matchesVisibility && matchesQuery;
        card.hidden = !show;
        if (show) shown += 1;
      }
      $$('[data-skills-filter]').forEach((button) => {
        const selected = button.dataset.skillsFilter === filter;
        button.className = selected ? filterClasses[button.dataset.skillsFilter] || '' : '';
        button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      });
      $$('[data-skills-visibility]').forEach((button) => {
        const selected = button.dataset.skillsVisibility === visibility;
        button.className = selected ? visibilityClasses[button.dataset.skillsVisibility] || '' : '';
        button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      });
      const count = $('#skills-count');
      if (count) count.textContent = cards.length ? `${shown} of ${cards.length} shown` : '';
      const empty = $('#skills-no-match');
      if (empty) empty.hidden = shown !== 0;
    };

    const searchInput = $('#skills-search');
    searchInput?.addEventListener('input', () => {
      state.skillsQuery = searchInput.value;
      applySkillFilters();
    });
    $$('[data-skills-filter]').forEach((button) => button.addEventListener('click', () => {
      state.skillsFilter = button.dataset.skillsFilter;
      applySkillFilters();
    }));
    $$('[data-skills-visibility]').forEach((button) => button.addEventListener('click', () => {
      state.skillsVisibility = button.dataset.skillsVisibility;
      applySkillFilters();
    }));
    applySkillFilters();

    const openEditor = (existing) => {
      const initial = existing?.content ?? template;
      openModal({
        title: existing ? `Edit ${existing.name}` : 'New skill',
        subtitle: existing ? existing.path : 'Saved to the active profile as skills/<id>/SKILL.md',
        wide: true,
        body: `
          ${existing ? '' : `<div class="field"><label for="skill-id">Skill id (directory name)</label>
            <input id="skill-id" class="mono" type="text" spellcheck="false" placeholder="e.g. git-release" /></div>`}
          <div class="note">
            <strong>Draft with OpenCode</strong>
            <div class="field-row mt">
              <div class="field"><label for="skill-prompt">What should the skill do?</label>
                <textarea id="skill-prompt" rows="2" placeholder="e.g. Prepare a release: changelog, version bump, tag, GitHub release"></textarea></div>
              <div class="field"><label for="skill-model">Model (optional)</label>
                <input id="skill-model" class="mono" type="text" spellcheck="false" placeholder="provider/model" />
                <span class="hint">Runs <span class="mono">opencode run --standalone</span> and drops the result below for review.</span></div>
            </div>
            <div class="mt"><button class="btn sm" type="button" id="skill-draft">Draft skill</button></div>
          </div>
          <div class="field"><label for="skill-content">SKILL.md</label>
            <textarea id="skill-content" class="code" spellcheck="false" style="min-height:300px">${esc(initial)}</textarea></div>`,
        footer: `<button class="btn" type="button" data-close>Cancel</button>
                 <button class="btn primary" type="button" id="skill-save">Save skill</button>`,
        onMount: (dialog, close) => {
          const contentEl = $('#skill-content', dialog);
          const getId = () => (existing ? existing.id : ($('#skill-id', dialog).value || '').trim());
          $('#skill-draft', dialog).addEventListener('click', async (event) => {
            const prompt = ($('#skill-prompt', dialog).value || '').trim();
            if (!prompt) { toast('Describe what the skill should do first', 'error'); return; }
            const button = event.target.closest('button');
            button.disabled = true;
            button.textContent = 'Drafting…';
            try {
              const result = await api('/api/skills/author', {
                method: 'POST',
                body: { profile: state.profile, project: state.project, prompt, model: ($('#skill-model', dialog).value || '').trim() || undefined, id: getId() || undefined },
              });
              contentEl.value = result.content;
              toast('Draft inserted — review and save.');
            } catch (error) {
              toast(error.message, 'error');
            } finally {
              button.disabled = false;
              button.textContent = 'Draft skill';
            }
          });
          $('#skill-save', dialog).addEventListener('click', async (event) => {
            const id = getId();
            if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) { toast('Skill id must be letters, digits, dot, dash or underscore', 'error'); return; }
            const content = contentEl.value;
            if (!content.trim()) { toast('Skill content cannot be empty', 'error'); return; }
            const button = event.target;
            button.disabled = true;
            try {
              await api(`/api/skills/${encodeURIComponent(id)}`, { method: 'PUT', body: { profile: state.profile, project: state.project, content } });
              toast(existing ? `Saved ${id}` : `Created ${id}`);
              close();
              await route();
            } catch (error) {
              toast(error.message, 'error');
              button.disabled = false;
            }
          });
        },
      });
    };

    $('#new-skill')?.addEventListener('click', () => openEditor(null));
    $$('[data-edit-skill]').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset.editSkill;
      try {
        const skill = await api(withCtx(`/api/skills/${encodeURIComponent(id)}`));
        openEditor(skill);
      } catch (error) { toast(error.message, 'error'); }
    }));
    $$('[data-toggle-skill]').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset.toggleSkill;
      button.disabled = true;
      try {
        const result = await api(`/api/skills/${encodeURIComponent(id)}/toggle`, { method: 'POST', body: { profile: state.profile, project: state.project } });
        toast(`${id} ${result.enabled ? 'enabled for model' : 'disabled for model'}`);
        await route();
      } catch (error) { toast(error.message, 'error'); button.disabled = false; }
    }));
    $$('[data-toggle-hidden]').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset.toggleHidden;
      const hidden = button.getAttribute('aria-checked') !== 'true';
      button.disabled = true;
      try {
        const result = await api(`/api/skills/${encodeURIComponent(id)}/hidden`, { method: 'POST', body: { profile: state.profile, project: state.project, hidden } });
        toast(`${id} ${result.hidden ? 'hidden from model' : 'visible to model'}`);
        await route();
      } catch (error) { toast(error.message, 'error'); button.disabled = false; }
    }));
    $$('[data-delete-skill]').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset.deleteSkill;
      const skill = byId[id];
      const ok = await confirmDialog({ title: 'Delete skill?', message: `Delete "${id}" from ${skill?.path || 'disk'}? This deletes the skill file or directory.`, confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      try {
        await api(withCtx(`/api/skills/${encodeURIComponent(id)}`), { method: 'DELETE' });
        toast(`Deleted ${id}`);
        await route();
      } catch (error) { toast(error.message, 'error'); }
    }));

    $('#add-skill-source')?.addEventListener('click', () => {
      openModal({
        title: 'Add skill source',
        subtitle: 'Adds an entry to skills[] in the active opencode.json(c)',
        body: `
          <div class="field">
            <label for="skill-source-entry">Directory path or catalog URL</label>
            <input id="skill-source-entry" class="mono" type="text" spellcheck="false" placeholder="~/.hermes/profiles/default/skills" />
            <span class="hint">Use an absolute path or <span class="mono">~/</span> for a directory; relative paths resolve from the active project (or the config directory). A directory can contain flat <span class="mono">*.md</span> skills or <span class="mono">&lt;name&gt;/SKILL.md</span> folders (searched up to six levels deep). <span class="mono">http(s)://</span> skill catalog URLs are also accepted.</span>
          </div>`,
        footer: `<button class="btn" type="button" data-close>Cancel</button>
                 <button class="btn primary" type="button" id="skill-source-save">Add source</button>`,
        onMount: (dialog, close) => {
          const input = $('#skill-source-entry', dialog);
          const save = async () => {
            const entry = (input.value || '').trim();
            if (!entry) { toast('Enter a directory path or catalog URL', 'error'); return; }
            const button = $('#skill-source-save', dialog);
            button.disabled = true;
            try {
              await api('/api/skills/sources', { method: 'POST', body: { profile: state.profile, project: state.project, entry } });
              toast('Skill source added');
              close();
              await route();
            } catch (error) {
              toast(error.message, 'error');
              button.disabled = false;
            }
          };
          $('#skill-source-save', dialog).addEventListener('click', save);
          input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') { event.preventDefault(); save(); }
          });
          input.focus();
        },
      });
    });
    $$('[data-remove-skill-source]').forEach((button) => button.addEventListener('click', async () => {
      const entry = button.dataset.removeSkillSource;
      const ok = await confirmDialog({
        title: 'Remove skill source?',
        message: `Remove "${entry}" from skills[]? Files in the directory are not deleted.`,
        confirmLabel: 'Remove',
        danger: true,
      });
      if (!ok) return;
      button.disabled = true;
      try {
        await api('/api/skills/sources', { method: 'DELETE', body: { profile: state.profile, entry } });
        toast('Skill source removed');
        await route();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    }));
  },
};

/* Memory */
PAGES.memory = {
  async load() { return api(withCtx('/api/memory')); },
  render(data) {
    const files = data.files || [];
    const fileRows = files.length ? files.map((file) => `<div class="row">
        <div class="row-main"><div class="row-title"><span class="pill outline">${esc(file.scope)}</span><span class="path">${esc(file.path)}</span></div></div>
        <div class="row-side tiny muted">${fmtBytes(file.bytes)}</div>
      </div>`).join('') : '<div class="empty">No instruction files exist yet.</div>';
    const projectCard = data.project ? `
      <div class="card">
        <div class="card-head"><div><h2>Project instructions</h2><p class="path">${esc(data.project.path)}</p></div></div>
        <div class="card-body">
          ${data.project.exists ? '' : '<div class="note mb">No file exists here yet. Saving creates <span class="mono">AGENTS.md</span>.</div>'}
          <textarea id="project-memory" class="code" spellcheck="false" style="min-height:320px">${esc(data.project.content)}</textarea>
          <div class="tiny muted mt">OpenCode loads this when you work inside the selected project. <span class="mono">CLAUDE.md</span> is used only when <span class="mono">AGENTS.md</span> is absent.</div>
        </div>
        <div class="card-foot"><button class="btn primary" type="button" id="save-project-memory">Save project memory</button></div>
      </div>` : `
      <div class="card"><div class="empty"><strong>No project selected</strong>Set a project directory in the top bar to view and edit its <span class="mono">AGENTS.md</span>.</div></div>`;

    return `
      ${pageHead('Memory', 'Markdown instructions that give OpenCode persistent guidance. v2 loads global <span class="mono">AGENTS.md</span>, then project <span class="mono">AGENTS.md</span> files from the project root to your workspace.', `<a class="btn" href="#/tools">Tool permissions</a>`)}
      <div class="grid cols-2 mb">
        <div class="card">
          <div class="card-head"><div><h2>Global instructions</h2><p class="path">${esc(data.global.path)}</p></div></div>
          <div class="card-body">
            ${data.global.exists ? '' : '<div class="note mb">No global AGENTS.md exists yet. Saving creates it in the active config directory.</div>'}
            <textarea id="global-memory" class="code" spellcheck="false" style="min-height:320px">${esc(data.global.content)}</textarea>
            <div class="tiny muted mt">
              Fallback: <span class="mono">CLAUDE.md</span> in the config directory${data.global.homeClaudeFallbackExists ? `, and <span class="mono">${esc(data.global.homeClaudeFallback)}</span> exists` : ''}. An <span class="mono">AGENTS.md</span> always wins.
            </div>
          </div>
          <div class="card-foot"><button class="btn primary" type="button" id="save-global-memory">Save global memory</button></div>
        </div>
        ${projectCard}
      </div>
      <div class="card">
        <div class="card-head"><div><h2>Instruction files found</h2><p>What OpenCode will combine for this profile and project, in load order.</p></div></div>
        <div class="rows" style="margin-top:10px">${fileRows}</div>
      </div>`;
  },
  bind() {
    const save = async (scope, id) => {
      const el = $(`#${id}`);
      if (!el) return;
      const button = el.closest('.card')?.querySelector('.btn.primary');
      if (button) button.disabled = true;
      try {
        await api('/api/memory', { method: 'PUT', body: { profile: state.profile, project: state.project, scope, content: el.value } });
        toast(scope === 'global' ? 'Global memory saved' : 'Project memory saved');
        await route();
      } catch (error) {
        toast(error.message, 'error');
        if (button) button.disabled = false;
      }
    };
    $('#save-global-memory')?.addEventListener('click', () => save('global', 'global-memory'));
    $('#save-project-memory')?.addEventListener('click', () => save('project', 'project-memory'));
  },
};

/* Agents */
PAGES.agents = {
  async load() { return api(withCtx('/api/agents')); },
  render(data) {
    const agents = data.agents || [];
    const rows = agents.map((agent) => `
      <div class="row ${agent.disabled ? 'disabled' : ''}">
        <div class="row-main">
          <div class="row-title">${esc(agent.id)}
            ${statusPill(!agent.disabled, 'Enabled', 'Disabled')}
            <span class="pill outline">${esc(agent.source === 'markdown' ? 'markdown' : 'config')}</span>
            ${agent.scope ? `<span class="pill">${esc(agent.scope)}</span>` : ''}
            ${agent.mode ? `<span class="pill">${esc(agent.mode)}</span>` : ''}
            ${agent.model ? `<span class="path-chip">${esc(agent.model)}</span>` : ''}
          </div>
          <div class="row-desc">${esc(agent.description || 'No description')}</div>
          ${agent.path ? `<div class="path muted tiny mt">${esc(agent.path)}</div>` : ''}
        </div>
        <div class="row-side">
          ${agent.source === 'markdown' ? `<button class="btn sm" type="button" data-edit-agent="${esc(agent.id)}">${icon('edit')} Open</button>` : ''}
          ${switchHtml(!agent.disabled, `data-toggle-agent="${esc(agent.id)}"`)}
        </div>
      </div>`).join('');
    return `
      ${pageHead('Agents', 'Agents declared in <span class="mono">agents</span> (or legacy <span class="mono">agent</span>) plus markdown agents. Disabling writes <span class="mono">disabled: true</span>.', `<a class="btn" href="#/raw">Edit in raw config</a>`)}
      <div class="card">
        <div class="card-head"><div><h2>Configured agents</h2><p>Built-in agents live in OpenCode and are not listed here unless overridden.</p></div></div>
        <div class="rows" style="margin-top:10px">${rows || '<div class="empty"><strong>No custom agents</strong>Define agents under <span class="mono">agents</span> in config or as Markdown under <span class="mono">agents/</span>.</div>'}</div>
      </div>`;
  },
  bind() {
    $$('[data-toggle-agent]').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset.toggleAgent;
      button.disabled = true;
      try {
        const result = await api(`/api/agents/${encodeURIComponent(id)}/toggle`, { method: 'POST', body: { profile: state.profile, project: state.project } });
        toast(`${id} ${result.disabled ? 'disabled' : 'enabled'}`);
        await route();
      } catch (error) { toast(error.message, 'error'); button.disabled = false; }
    }));
    $$('[data-edit-agent]').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset.editAgent;
      try {
        const doc = await api(withCtx(`/api/agents/${encodeURIComponent(id)}`));
        openModal({
          title: `Edit agent ${id}`,
          subtitle: doc.path,
          wide: true,
          body: `<div class="field"><label for="agent-content">Markdown agent</label>
            <textarea id="agent-content" class="code" spellcheck="false" style="min-height:380px">${esc(doc.content)}</textarea></div>`,
          footer: `<button class="btn" type="button" data-close>Cancel</button>
                   <button class="btn primary" type="button" id="agent-save">Save agent</button>`,
          onMount: (dialog, close) => {
            $('#agent-save', dialog).addEventListener('click', async (event) => {
              event.target.disabled = true;
              try {
                await api(`/api/agents/${encodeURIComponent(id)}`, { method: 'PUT', body: { profile: state.profile, project: state.project, content: $('#agent-content', dialog).value } });
                toast(`Saved ${id}`);
                close();
                await route();
              } catch (error) { toast(error.message, 'error'); event.target.disabled = false; }
            });
          },
        });
      } catch (error) { toast(error.message, 'error'); }
    }));
  },
};

/* Plugins */
PAGES.plugins = {
  async load() { return api(withCtx('/api/plugins')); },
  render(data) {
    const plugins = data.plugins || [];
    const rows = plugins.map((plugin) => `
      <div class="row ${plugin.enabled ? '' : 'disabled'}">
        <div class="row-main">
          <div class="row-title"><span class="mono">${esc(plugin.id)}</span>
            ${statusPill(plugin.enabled)}
            <span class="pill outline">${esc(plugin.source === 'config' ? 'configured' : 'discovered file')}</span>
            <span class="pill">${esc(plugin.scope)}</span>
          </div>
          <div class="row-desc">${plugin.path ? `<span class="path">${esc(plugin.path)}</span>` : plugin.options ? `<span class="path">${esc(truncate(JSON.stringify(plugin.options), 140))}</span>` : 'Listed in plugins[]'}</div>
        </div>
        <div class="row-side">${switchHtml(plugin.enabled, `data-toggle-plugin="${esc(plugin.id)}"`)}</div>
      </div>`).join('');
    const legacy = !data.native && plugins.length ? `<div class="note warn mb"><strong>Legacy plugin list detected.</strong> Toggling requires v2 <span class="mono">plugins</span> directives; add a <span class="mono">plugins</span> array in Raw config first.</div>` : '';
    return `
      ${pageHead('Plugins', 'Configured and discovered plugins. Toggling writes OpenCode v2 <span class="mono">plugins</span> directives: <span class="mono">-id</span> disables, a later ID re-enables, and <span class="mono">*</span> matches everything.')}
      ${legacy}
      <div class="note mb">Add packages or local plugin directories in <a href="#/raw">Raw config</a> under <span class="mono">"plugins"</span>. Terminal-only TUI plugins live in <a href="#/cli">cli.json</a>.</div>
      <div class="card">
        <div class="card-head"><div><h2>Plugins</h2><p>Directives are evaluated in order; the last matching directive wins.</p></div></div>
        <div class="rows" style="margin-top:10px">${rows || '<div class="empty"><strong>No plugins found</strong>Add entries to <span class="mono">plugins</span> or place files under the config directory <span class="mono">plugins/</span> folder.</div>'}</div>
      </div>`;
  },
  bind() {
    $$('[data-toggle-plugin]').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset.togglePlugin;
      button.disabled = true;
      try {
        const result = await api(`/api/plugins/${encodeURIComponent(id)}/toggle`, { method: 'POST', body: { profile: state.profile, project: state.project } });
        toast(`${id} ${result.enabled ? 'enabled' : 'disabled'}`);
        await route();
      } catch (error) { toast(error.message, 'error'); button.disabled = false; }
    }));
  },
};

/* v2 CLI */
PAGES.cli = {
  async load() { return api(withCtx('/api/cli-config')); },
  render(data) {
    return `
      ${pageHead('v2 CLI settings', `Global <span class="mono">cli.json</span> controls the OpenCode v2 terminal client: theme, keybinds, terminal, scroll, diff and TUI plugins.`, `<button class="btn" type="button" id="cli-reload">Reload</button><button class="btn primary" type="button" id="cli-save">Save cli.json</button>`)}
      <div class="note mb">OpenCode v2 does not read <span class="mono">theme</span> from <span class="mono">opencode.json(c)</span>. Put TUI preferences here. Legacy <span class="mono">tui.json</span> is left untouched.</div>
      <div class="card">
        <div class="card-head"><div><h2>cli.json</h2><p class="path">${esc(data.file)} ${data.exists ? '<span class="pill allow">present</span>' : '<span class="pill">not created yet — saving creates it</span>'}</p></div></div>
        <div class="card-body">
          <textarea id="cli-content" class="code tall" spellcheck="false">${esc(data.content)}</textarea>
        </div>
      </div>`;
  },
  bind(data) {
    $('#cli-reload')?.addEventListener('click', () => route());
    $('#cli-save')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api('/api/cli-config', { method: 'PUT', body: { profile: state.profile, content: $('#cli-content').value, expectedRevision: data.revision } });
        toast('cli.json saved');
        await route();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    });
  },
};

/* Raw config */
PAGES.raw = {
  async load() { return api(withCtx('/api/config')); },
  render(data) {
    return `
      ${pageHead('Raw config', `Editing <span class="path">${esc(data.file)}</span>. This view saves exactly what you type; GUI edits elsewhere preserve comments and formatting.`, `<button class="btn" type="button" id="raw-reload">Reload</button><button class="btn primary" type="button" id="raw-save">Save config</button>`)}
      ${data.parseError ? `<div class="note danger mb"><strong>Parse error in this file:</strong> ${esc(data.parseError)}</div>` : ''}
      <div class="card"><div class="card-body">
        <textarea id="raw-content" class="code tall" spellcheck="false" aria-label="opencode.jsonc">${esc(data.content)}</textarea>
        <div class="tiny muted mt">JSONC comments and trailing commas are accepted. Saves are atomic and keep the last 30 backups per profile under <span class="mono">~/.config/opencode-config/backups/</span>.</div>
      </div></div>`;
  },
  bind(data) {
    $('#raw-reload')?.addEventListener('click', () => route());
    const save = async () => {
      const button = $('#raw-save');
      button.disabled = true;
      try {
        await api('/api/config', { method: 'PUT', body: { profile: state.profile, content: $('#raw-content').value, expectedRevision: data.revision } });
        toast('Configuration saved');
        await route();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    };
    $('#raw-save')?.addEventListener('click', save);
    $('#raw-content')?.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); save(); }
    });
  },
};

/* Profiles */
function profileServerBlock(profile) {
  const server = profile.server;
  if (!server) return '';
  const lan = server.host === '0.0.0.0';
  const lanUrls = Array.isArray(server.lanUrls) ? server.lanUrls : [];
  const lanAddresses = Array.isArray(server.lanAddresses)
    ? server.lanAddresses
    : lanUrls.map((url) => ({ url, interface: '', kind: 'other', enabled: true }));
  const addresses = lan
    ? lanAddresses.map((item) => ({ ...item, enabled: item.enabled !== false }))
    : [];
  const anyEnabled = addresses.some((item) => item.enabled !== false);
  const addressBlock = lan
    ? (addresses.length
      ? `<div class="mt">
          <div class="tiny muted">LAN addresses — turn an adapter off to block access on that address (VPN and virtual adapters included). Blocking is immediate and saved for this profile:</div>
          <div class="rows" style="border:1px solid var(--line);border-radius:7px;margin-top:6px">${adapterRowsHtml(addresses, (address) => `data-profile-server-address="${esc(profile.name)}" data-address="${esc(address)}"`)}</div>
          ${anyEnabled ? '' : '<div class="note warn mt">All LAN addresses are blocked. Turn at least one adapter back on to connect from another device.</div>'}
        </div>`
      : `<div class="note warn mt">No LAN IPv4 address detected. Allow TCP port ${esc(server.port)} through your firewall, or use this PC's LAN IP with that port.</div>`)
    : '';
  const proxyWarning = lan && server.running && server.proxyRunning === false
    ? `<div class="note warn mt">${esc(server.error || 'LAN listener is not running. Restart this GUI, or stop and run the server again.')}</div>`
    : '';
  return `<div class="note mt">
    <div class="gap-row" style="justify-content:space-between">
      <span class="tiny muted">Desktop extra server</span>
      <span class="pill ${server.running ? 'allow' : ''}">${server.running ? 'running' : 'stopped'}${server.running && server.version ? ` · ${esc(String(server.version).replace(/^v/, ''))}` : ''}</span>
    </div>
    <dl class="kv mt" style="margin-bottom:0">
      <dt>Listen</dt>
      <dd>${lan ? 'All interfaces (<span class="mono">0.0.0.0</span>) — other devices on your LAN can connect with the password while this GUI is open' : 'This PC only (<span class="mono">127.0.0.1</span>)'}</dd>
      <dt>Address</dt>
      <dd class="gap-row" style="flex-wrap:nowrap">
        <span class="mono" style="overflow-wrap:anywhere">${esc(server.url)}</span>
        <button class="btn ghost icon sm" type="button" data-copy="${esc(server.url)}" title="Copy address" aria-label="Copy server address" style="margin-left:auto">${icon('copy')}</button>
      </dd>
      <dt>Password</dt>
      <dd class="gap-row" style="flex-wrap:nowrap">
        <span class="mono" style="overflow-wrap:anywhere">${esc(server.password)}</span>
        <button class="btn ghost icon sm" type="button" data-copy="${esc(server.password)}" title="Copy password" aria-label="Copy server password" style="margin-left:auto">${icon('copy')}</button>
      </dd>
    </dl>
    ${proxyWarning}
    ${addressBlock}
    <p class="tiny muted" style="margin:8px 0 0">Open the address in your browser, select <strong>Use password</strong> (the address is auto-filled), then paste the password.${lan ? ' LAN traffic is proxied through this GUI, so keep it open while other devices connect.' : ''}</p>
  </div>`;
}

function openProfileServerDialog(profile, server) {
  const url = server?.url || '';
  const password = server?.password || '';
  const lanUrls = Array.isArray(server?.lanUrls) ? server.lanUrls : [];
  const lanAddresses = (Array.isArray(server?.lanAddresses)
    ? server.lanAddresses
    : lanUrls.map((url) => ({ url, interface: '', kind: 'other', enabled: true })))
    .filter((item) => item.enabled !== false);
  const addresses = [
    { id: 'profile-server-url', label: 'Server address (this PC)', value: url },
    ...lanAddresses.map((item, index) => ({
      id: `profile-server-lan-${index}`,
      label: `LAN address — ${ADAPTER_KIND_LABELS[item.kind] || 'Network'}${item.interface ? ` (${item.interface})` : ''}`,
      value: item.url,
    })),
  ];
  const addressFields = addresses.map(({ id, label, value }) => `
      <div class="field mt"><label for="${id}">${label}</label>
        <div class="gap-row" style="flex-wrap:nowrap">
          <input id="${id}" class="mono" style="flex:1;min-width:0" type="text" readonly value="${esc(value)}" />
          <button class="btn sm" type="button" data-modal-copy="${esc(value)}">Copy</button>
        </div>
      </div>`).join('');
  const lanWarning = server?.host === '0.0.0.0' && !lanAddresses.length
    ? '<div class="note warn mt">The server is listening on all interfaces (0.0.0.0), but no enabled LAN address is available. Turn on a LAN adapter on the profile card, or use this PC\'s LAN IP and the port above.</div>'
    : '';
  openModal({
    title: `"${profile}" is running as a server`,
    subtitle: server?.host === '0.0.0.0'
      ? 'Listening on all interfaces (0.0.0.0) with password protection for access from your LAN.'
      : 'Open it in your browser alongside the local Desktop server.',
    body: `
      <ol class="server-steps">
        <li>Open the server address below in your browser${lanUrls.length ? ' (use the LAN address from another device on your network)' : ''}.</li>
        <li>The page asks for a pairing link by default. Select <strong>Use password</strong> instead — the address is filled in automatically.</li>
        <li>Paste the password below and connect. Its sessions and config come from the <span class="mono">${esc(profile)}</span> profile.</li>
      </ol>
      ${addressFields}${lanWarning}
      <div class="field mt"><label for="profile-server-password">Password</label>
        <div class="gap-row" style="flex-wrap:nowrap">
          <input id="profile-server-password" class="mono" style="flex:1;min-width:0" type="text" readonly value="${esc(password)}" />
          <button class="btn sm" type="button" data-modal-copy="${esc(password)}">Copy</button>
        </div>
      </div>
      <p class="tiny muted" style="margin:10px 0 0">The server is a separate process and keeps running whether this GUI is open or closed. It stops when you click <strong>Stop server</strong> or reboot; running it again reuses the same address and password.</p>`,
    footer: `<button class="btn primary" type="button" data-close>Done</button>`,
    onMount: (dialog) => {
      $$('[data-modal-copy]', dialog).forEach((button) => button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(button.dataset.modalCopy);
          toast('Copied');
        } catch { toast('Could not access clipboard', 'error'); }
      }));
    },
  });
}

const ADAPTER_KIND_LABELS = {
  wifi: 'Wi-Fi',
  ethernet: 'Ethernet',
  vpn: 'VPN',
  virtual: 'Virtual',
  other: 'Network',
};

function adapterRowsHtml(addresses, switchAttrs = (address) => `data-share-address="${esc(address)}"`) {
  return addresses.map((item) => {
    const kindLabel = ADAPTER_KIND_LABELS[item.kind] || 'Network';
    const kindClass = item.kind === 'wifi' || item.kind === 'ethernet' ? 'allow' : item.kind === 'vpn' ? 'ask' : '';
    const adapterName = item.interface || 'Network adapter';
    const enabled = item.enabled !== false;
    return `<div class="row" style="padding:8px 10px;align-items:center;gap:10px">
      <div style="min-width:0">
        <div class="gap-row" style="gap:6px">
          <span class="pill ${kindClass}">${esc(kindLabel)}</span>
          <span class="small" style="font-weight:600">${esc(adapterName)}</span>
          ${enabled ? '' : '<span class="pill deny">blocked</span>'}
        </div>
        <div class="mono tiny" style="overflow-wrap:anywhere;margin-top:2px">${esc(item.url)}</div>
      </div>
      <div class="gap-row" style="flex-wrap:nowrap;gap:4px;flex:none">
        <button class="btn ghost icon sm" type="button" data-copy="${esc(item.url)}" title="Copy address" aria-label="Copy ${esc(adapterName)} address" ${enabled ? '' : 'disabled'}>${icon('copy')}</button>
        ${switchHtml(enabled, `${switchAttrs(item.address)} aria-label="Allow access on ${esc(adapterName)}" title="${enabled ? 'Block LAN access on this adapter' : 'Allow LAN access on this adapter'}"`)}
      </div>
    </div>`;
  }).join('');
}

function desktopShareCard(data) {
  const share = data.desktopShare || {};
  const desktopActive = data.desktopActive || data.desktop?.profile || null;
  const running = Boolean(share.running);
  const enabled = Boolean(share.enabled);
  const lanUrls = Array.isArray(share.lanUrls) ? share.lanUrls : [];
  const addresses = Array.isArray(share.addresses) ? share.addresses : [];
  const anyEnabled = addresses.some((item) => item.enabled !== false);
  const addressBlock = addresses.length
    ? `<div class="mt">
        <div class="tiny muted">LAN addresses — turn an adapter off to block access on that address (VPN and virtual adapters included):</div>
        <div class="rows" style="border:1px solid var(--line);border-radius:7px;margin-top:6px">${adapterRowsHtml(addresses)}</div>
        ${anyEnabled ? '' : '<div class="note warn mt">All LAN addresses are blocked. Turn at least one adapter back on to connect from another device.</div>'}
      </div>`
    : running || lanUrls.length
      ? `<div class="note warn mt">No LAN IPv4 address found. Allow TCP port ${esc(share.port)} through your firewall, or use this PC's LAN IP with that port.</div>`
      : '';
  const details = running
    ? `<dl class="kv mt" style="margin-bottom:0">
        <dt>Listening</dt>
        <dd>All interfaces (<span class="mono">0.0.0.0</span>) on port <span class="mono">${esc(share.port)}</span>${desktopActive ? ` — Desktop profile <span class="mono">${esc(desktopActive)}</span>` : ''}</dd>
        <dt>This PC</dt>
        <dd class="gap-row" style="flex-wrap:nowrap">
          <span class="mono" style="overflow-wrap:anywhere">${esc(share.url)}</span>
          <button class="btn ghost icon sm" type="button" data-copy="${esc(share.url)}" title="Copy address" aria-label="Copy share address" style="margin-left:auto">${icon('copy')}</button>
        </dd>
      </dl>
      ${addressBlock}
      <dl class="kv mt" style="margin-bottom:0">
        <dt>Password</dt>
        <dd class="gap-row" style="flex-wrap:nowrap">
          <span class="mono" style="overflow-wrap:anywhere">${esc(share.password || '(none)')}</span>
          ${share.password ? `<button class="btn ghost icon sm" type="button" data-copy="${esc(share.password)}" title="Copy password" aria-label="Copy share password" style="margin-left:auto">${icon('copy')}</button>` : ''}
        </dd>
      </dl>
      <p class="tiny muted" style="margin:8px 0 0">On another device open an enabled LAN address, choose <strong>Use password</strong>, and paste the password. Devices on the same VPN can also reach an enabled VPN address. Traffic is plain HTTP on your network, so use this only on networks you trust. Keep this GUI open while sharing; it follows whichever profile is active in Desktop.${share.targetUrl ? '' : ' The OpenCode Desktop background service is not registered yet, so requests will fail until it is running.'}</p>`
    : enabled
      ? `<div class="note warn mt">${esc(share.error || 'LAN sharing is enabled but not running. Toggle it off and on to retry.')}</div>`
      : '';
  return `<div class="card mb">
    <div class="card-body">
      <div class="gap-row" style="justify-content:space-between;align-items:flex-start">
        <div>
          <h2 style="margin:0;font-size:15.5px">Share active Desktop profile on LAN</h2>
          <p class="tiny muted" style="margin:4px 0 0">Starts a password-protected proxy on <span class="mono">0.0.0.0:${esc(share.port)}</span> that forwards to the OpenCode background service Desktop is using. Use this to open the active Desktop profile from other devices on your network.</p>
        </div>
        ${switchHtml(enabled, 'id="desktop-share-toggle" aria-label="Share active Desktop profile on LAN" title="Start or stop the LAN share listener"')}
      </div>
      ${details}
    </div>
  </div>`;
}

function serverEnvCard(info) {
  const entries = Array.isArray(info?.entries) ? info.entries : [];
  const custom = entries.filter((entry) => !entry.managed);
  const pills = custom.map((entry) => `<span class="pill" title="Value ${entry.value ? 'set' : 'empty'}">env: ${esc(entry.name)}${entry.value ? '' : ' (empty)'}</span>`).join('');
  const error = info?.error || '';
  return `<div class="card mb">
    <div class="card-body">
      <div class="gap-row" style="justify-content:space-between;align-items:flex-start">
        <div style="min-width:0">
          <h2 style="margin:0;font-size:15.5px">Server environment</h2>
          <p class="tiny muted" style="margin:4px 0 0">Environment variables the OpenCode background service inherits when it starts. Use this to give provider configs their API keys (for example <span class="mono">ACME_API_KEY</span>) without writing secrets into <span class="mono">opencode.jsonc</span>. Profile activation only manages <span class="mono">XDG_CONFIG_HOME</span> and <span class="mono">XDG_DATA_HOME</span> here; restart the service after changes.</p>
          ${error
            ? `<div class="note warn mt">Could not read the server environment: ${esc(error)}</div>`
            : `<div class="gap-row mt">${pills || '<span class="pill">no custom variables</span>'}</div>
               <div class="path tiny muted" style="margin-top:8px;overflow-wrap:anywhere">${esc(info?.file || '')}</div>`}
        </div>
        <button class="btn" type="button" id="edit-server-env" ${error ? 'disabled' : ''} title="${error ? 'Fix service.json before editing its env block' : 'Edit the env block used by the OpenCode background service'}">Edit environment</button>
      </div>
    </div>
  </div>`;
}

function openServerEnvEditor(info) {
  const entries = Array.isArray(info?.entries) ? info.entries : [];
  const managed = entries.filter((entry) => entry.managed);
  const custom = entries.filter((entry) => !entry.managed);
  const rowHtml = (entry = {}) => `
    <div class="server-env-row" data-env-row>
      <input class="mono" type="text" data-env="name" spellcheck="false" autocomplete="off" value="${esc(entry.name || '')}" placeholder="ACME_API_KEY" aria-label="Variable name" />
      <input class="mono" type="password" data-env="value" spellcheck="false" autocomplete="new-password" value="${esc(entry.value || '')}" placeholder="Value" aria-label="Variable value" />
      <button class="btn ghost icon sm" type="button" data-remove-env title="Remove variable" aria-label="Remove variable">${icon('trash')}</button>
    </div>`;
  openModal({
    title: 'Server environment',
    subtitle: 'Edits the env block the OpenCode background service reads from service.json. Changes apply after the service restarts.',
    wide: true,
    body: `
      <div class="note">Values are stored in <span class="mono">service.json</span> as plain text and inherited by the OpenCode background service, whichever profile it runs. Provider configs in <span class="mono">opencode.jsonc</span> only reference variable names. Restart with <strong>Restart service</strong> or <strong>Activate for Desktop</strong> on the Profiles page after saving.</div>
      ${managed.length ? `<div class="field"><label>Managed by profile activation</label>
        <div class="rows" style="border:1px solid var(--line);border-radius:7px">${managed.map((entry) => `
          <div class="row" style="padding:8px 12px">
            <div class="row-main"><div class="mono">${esc(entry.name)}</div><div class="path tiny muted" style="overflow-wrap:anywhere">${esc(entry.value)}</div></div>
            <span class="pill">read-only</span>
          </div>`).join('')}</div></div>` : ''}
      <div class="field">
        <div class="gap-row" style="justify-content:space-between">
          <label style="font-size:12.5px;font-weight:600">Variables</label>
          <label class="gap-row tiny muted" style="gap:6px;cursor:pointer"><input type="checkbox" id="server-env-reveal" style="width:auto;min-height:auto" /> Show values</label>
        </div>
        ${custom.length ? '' : '<div class="tiny muted" data-env-empty>No custom variables yet.</div>'}
        <div class="server-env-row head"><span>Name</span><span>Value</span><span></span></div>
        <div id="server-env-rows" class="stack" style="gap:8px">${custom.map(rowHtml).join('')}</div>
        <div><button class="btn sm" type="button" id="server-env-add">${icon('plus')} Add variable</button></div>
        <span class="hint">Names use letters, digits and underscores and cannot start with a digit. <span class="mono">XDG_CONFIG_HOME</span> / <span class="mono">XDG_DATA_HOME</span> are managed by profile activation.</span>
      </div>
      <div class="path tiny muted" style="overflow-wrap:anywhere">File: ${esc(info?.file || '')}</div>`,
    footer: `<button class="btn" type="button" data-close>Cancel</button>
             <button class="btn primary" type="button" id="server-env-save">Save environment</button>`,
    onMount: (dialog, close) => {
      const rowsHost = $('#server-env-rows', dialog);
      const reveal = $('#server-env-reveal', dialog);
      reveal?.addEventListener('change', () => {
        $$('input[data-env="value"]', rowsHost).forEach((input) => { input.type = reveal.checked ? 'text' : 'password'; });
      });
      $('#server-env-add', dialog).addEventListener('click', () => {
        $('[data-env-empty]', dialog)?.remove();
        rowsHost.insertAdjacentHTML('beforeend', rowHtml());
        const rows = $$('[data-env-row]', rowsHost);
        const added = rows[rows.length - 1];
        const addedValue = $('[data-env="value"]', added);
        if (reveal.checked && addedValue) addedValue.type = 'text';
        $('input', added)?.focus();
      });
      rowsHost.addEventListener('click', (event) => {
        const remove = event.target.closest('[data-remove-env]');
        if (!remove) return;
        remove.closest('[data-env-row]')?.remove();
      });
      $('#server-env-save', dialog).addEventListener('click', async (event) => {
        const nextEntries = [];
        const seen = new Set();
        for (const row of $$('[data-env-row]', rowsHost)) {
          const name = ($('[data-env="name"]', row).value || '').trim();
          const value = $('[data-env="value"]', row).value || '';
          if (!name && !value) continue;
          if (!name) { toast('Enter a variable name for each row, or remove the row', 'error'); return; }
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
            toast('Variable names must start with a letter or underscore and contain only letters, digits and underscores', 'error');
            return;
          }
          if (/^xdg_(config|data)_home$/i.test(name)) {
            toast(`${name} is managed by profile activation`, 'error');
            return;
          }
          const key = name.toLowerCase();
          if (seen.has(key)) { toast(`Duplicate variable name "${name}"`, 'error'); return; }
          seen.add(key);
          nextEntries.push({ name, value });
        }
        event.target.disabled = true;
        try {
          await api('/api/server-env', { method: 'PUT', body: { entries: nextEntries } });
          toast(nextEntries.length
            ? `Saved ${nextEntries.length} server environment variable${nextEntries.length === 1 ? '' : 's'} — restart the service to apply`
            : 'Cleared custom server environment variables — restart the service to apply');
          close();
          await route();
        } catch (error) {
          toast(error.message, 'error');
          event.target.disabled = false;
        }
      });
    },
  });
}

PAGES.profiles = {
  async load() {
    const [data, serverEnv] = await Promise.all([
      api('/api/profiles'),
      api('/api/server-env').catch((error) => ({ file: '', exists: false, entries: [], error: error.message })),
    ]);
    return { ...data, serverEnv };
  },
  render(data) {
    const desktopActive = data.desktopActive;
    const desktop = data.desktop || {};
    const cards = data.profiles.map((profile) => {
      const editing = profile.name === data.active;
      const activeInDesktop = profile.name === desktopActive;
      const isDefault = profile.name === 'default';
      const serverRunning = Boolean(profile.server?.running);
      const serverHost = profile.server?.host || profile.serverHost || '127.0.0.1';
      const lanEnabled = serverHost === '0.0.0.0';
      return `<div class="card" ${activeInDesktop ? 'style="border-color: var(--allow)"' : ''}>
        <div class="card-head">
          <div><h2>${esc(profile.name)}</h2>
            <p class="gap-row" style="margin-top:6px">
              ${activeInDesktop ? '<span class="pill allow">active in Desktop</span>' : ''}
              ${editing ? '<span class="pill accent">editing in GUI</span>' : ''}
              ${serverRunning ? '<span class="pill accent" title="This profile is running as an extra server you can open in your browser or add in OpenCode Desktop">extra server running</span>' : ''}
              <span class="pill ${profile.isolated ? 'allow' : ''}">${profile.isolated ? 'own config + sessions' : 'real user paths'}</span>
              ${profile.hasConfig ? '' : '<span class="pill ask">no config yet</span>'}
            </p>
          </div>
        </div>
        <div class="card-body">
          <dl class="kv">
            <dt>Config dir</dt><dd class="path">${esc(profile.configDir)}</dd>
            <dt>Data dir</dt><dd class="path">${esc(profile.dataDir)}</dd>
          </dl>
          <div class="note mt"><div class="gap-row" style="justify-content:space-between">
            <span class="tiny muted">CLI access</span>
            <button class="btn ghost icon sm" type="button" data-copy="${esc(profile.launcher)}" title="Copy command" aria-label="Copy command">${icon('copy')}</button>
          </div>
          <div class="path mt" style="overflow-wrap:anywhere">${esc(profile.launcher)}</div></div>
          ${profileServerBlock(profile)}
          ${activeInDesktop ? '' : `<label class="gap-row tiny" style="margin-top:10px;gap:6px;cursor:${serverRunning ? 'not-allowed' : 'pointer'}" title="${serverRunning ? 'Stop the extra server before changing its listen address' : 'Bind the extra server to 0.0.0.0 so other devices on your network can connect with the password'}">
            <input type="checkbox" data-profile-server-lan="${esc(profile.name)}" style="width:auto;min-height:auto" ${lanEnabled ? 'checked' : ''} ${serverRunning ? 'disabled' : ''} />
            <span>Listen on LAN (<span class="mono">0.0.0.0</span>)${serverRunning ? ' — stop server to change' : ''}</span>
          </label>`}
        </div>
        <div class="card-foot">
          ${isDefault ? '' : `<button class="btn sm danger icon" type="button" data-delete-profile="${esc(profile.name)}" ${(editing || activeInDesktop) ? 'disabled' : ''} title="${activeInDesktop ? 'Switch Desktop to another profile before deleting' : editing ? 'Editing this profile in the GUI' : 'Delete profile'}" aria-label="Delete profile ${esc(profile.name)}" style="margin-right:auto">${icon('trash')}</button>`}
          ${editing ? '' : `<button class="btn sm" type="button" data-use-profile="${esc(profile.name)}">Edit in GUI</button>`}
          ${serverRunning
            ? `<button class="btn sm" type="button" data-stop-profile-server="${esc(profile.name)}" title="Stop the extra server for this profile">Stop server</button>`
            : `<button class="btn sm" type="button" data-run-profile-server="${esc(profile.name)}" ${activeInDesktop ? 'disabled' : ''} title="${activeInDesktop ? 'This profile is already the local Desktop service; activate another profile to run it alongside' : 'Start this profile as an extra OpenCode server on a fixed local port that you can open in your browser or add in Desktop'}">Run as server</button>`}
          ${activeInDesktop
            ? `<button class="btn sm" type="button" data-activate-desktop="${esc(profile.name)}" data-label="Restart service" title="Restart the background service so it reloads this profile's config and server environment">Restart service</button>`
            : `<button class="btn sm primary" type="button" data-activate-desktop="${esc(profile.name)}" data-label="Activate for Desktop" title="Restart the OpenCode background service with this profile">Activate for Desktop</button>`}
        </div>
      </div>`;
    }).join('');
    const customNote = desktop.custom
      ? `<div class="note warn mb"><strong>OpenCode Desktop is using a custom environment.</strong> Its <span class="mono">service.json</span> env does not match any profile (${esc(JSON.stringify(desktop.env || {}))}). Activating a profile replaces <span class="mono">XDG_CONFIG_HOME</span> / <span class="mono">XDG_DATA_HOME</span> there.</div>`
      : '';
    return `
      ${pageHead('Profiles', 'Each profile has its own config, skills, MCP servers and session database. Activating a profile restarts the local OpenCode background service with that profile, so OpenCode Desktop reconnects to it.', `<button class="btn primary" type="button" id="new-profile">${icon('plus')} New profile</button>`)}
      <div class="note mb">
        <strong>How activation works.</strong> "Activate for OpenCode Desktop" saves the profile's config/data directories into <span class="mono">service.json</span>, stops the old background service, starts a new one, and waits until it answers. OpenCode Desktop reconnects automatically; if it still shows the old profile, reload its window (Ctrl+R) or run its Reload Configuration command. Sessions are stored per profile, so old sessions stay with their original profile and come back when you switch back. The top-bar <strong>Editing</strong> selector only changes which profile this GUI shows.
        <br><strong>Using two profiles at once?</strong> Click <strong>Run as server</strong> on another profile card: it starts that profile as a separate local server on a fixed port (4200–4299) with a saved password, without touching the local Desktop service. Open the address in your browser, select <strong>Use password</strong> (the address auto-fills), paste the password, and you are in that profile's server alongside the active Desktop profile. You can also add the address and password in OpenCode Desktop under Settings → Servers → Add server. To reach that server from another device on your network, tick <strong>Listen on LAN (0.0.0.0)</strong> before starting it; this GUI then proxies that port on <span class="mono">0.0.0.0</span> (keep the GUI open while LAN clients connect), and each detected adapter can be individually blocked on the profile card. The password is still required.
        <br><strong>Open the active Desktop profile from other devices?</strong> Use <strong>Share active Desktop profile on LAN</strong> above. It listens on <span class="mono">0.0.0.0:4340–4349</span> (or its saved port) and forwards to Desktop's background service; keep this GUI open while sharing, and the profile's password is still required.
        ${desktop.service?.url ? `<br><span class="tiny muted">Background service: <span class="mono">${esc(desktop.service.url)}</span> · ${desktop.service.reachable ? 'running' : 'not answering'}${desktop.profile ? ` · profile ${esc(desktop.profile)}` : ''}</span>` : ''}
      </div>
      ${customNote}
      ${serverEnvCard(data.serverEnv)}
      ${desktopShareCard(data)}
      <div class="grid cards">${cards}</div>`;
  },
  bind(data) {
    $('#edit-server-env')?.addEventListener('click', () => openServerEnvEditor(data.serverEnv || {}));
    $$('[data-use-profile]').forEach((button) => button.addEventListener('click', async () => {
      const name = button.dataset.useProfile;
      button.disabled = true;
      try {
        await api('/api/profiles/active', { method: 'POST', body: { name } });
        state.profile = name;
        await reloadShell();
        toast(`Editing profile "${name}"`);
        await route();
      } catch (error) { toast(error.message, 'error'); button.disabled = false; }
    }));
    $('#desktop-share-toggle')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const enabled = button.getAttribute('aria-checked') === 'true';
      if (enabled) {
        const ok = await confirmDialog({
          title: 'Stop sharing on LAN?',
          message: 'Other devices will no longer reach the active Desktop profile through the share address. OpenCode Desktop on this PC is unaffected.',
          confirmLabel: 'Stop sharing',
          danger: true,
        });
        if (!ok) return;
      }
      button.disabled = true;
      try {
        const result = await api(enabled ? '/api/desktop-share/stop' : '/api/desktop-share/start', { method: 'POST', body: {} });
        if (result.running) {
          const first = Array.isArray(result.lanUrls) && result.lanUrls.length ? result.lanUrls[0] : null;
          toast(first ? `Sharing Desktop profile on LAN at ${first}` : 'Sharing Desktop profile on LAN (no LAN address detected)');
        } else {
          toast('Stopped sharing Desktop profile on LAN');
        }
        await route();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    });
    $$('[data-share-address]').forEach((button) => button.addEventListener('click', async () => {
      const address = button.dataset.shareAddress;
      const currentlyEnabled = button.getAttribute('aria-checked') === 'true';
      button.disabled = true;
      try {
        await api('/api/desktop-share/addresses', {
          method: 'POST',
          body: { address, enabled: !currentlyEnabled },
        });
        toast(!currentlyEnabled
          ? `Allowed LAN access on ${address}`
          : `Blocked LAN access on ${address}`);
        await route();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    }));
    $$('[data-profile-server-address]').forEach((button) => button.addEventListener('click', async () => {
      const name = button.dataset.profileServerAddress;
      const address = button.dataset.address;
      const currentlyEnabled = button.getAttribute('aria-checked') === 'true';
      button.disabled = true;
      try {
        await api('/api/profiles/server/addresses', {
          method: 'POST',
          body: { name, address, enabled: !currentlyEnabled },
        });
        toast(!currentlyEnabled
          ? `Allowed LAN access on ${address} for "${name}"`
          : `Blocked LAN access on ${address} for "${name}"`);
        await route();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    }));
    $$('[data-profile-server-lan]').forEach((input) => input.addEventListener('change', async () => {
      const name = input.dataset.profileServerLan;
      const host = input.checked ? '0.0.0.0' : '127.0.0.1';
      input.disabled = true;
      try {
        await api('/api/profiles/server/host', { method: 'POST', body: { name, host } });
        toast(host === '0.0.0.0'
          ? `"${name}" extra server will listen on 0.0.0.0 (all interfaces) once started`
          : `"${name}" extra server will listen on 127.0.0.1 (this PC only) once started`);
        await route();
      } catch (error) {
        toast(error.message, 'error');
        input.checked = !input.checked;
        input.disabled = false;
      }
    }));
    $$('[data-run-profile-server]').forEach((button) => button.addEventListener('click', async () => {
      const name = button.dataset.runProfileServer;
      const lanInput = $(`[data-profile-server-lan="${name}"]`);
      const host = lanInput?.checked ? '0.0.0.0' : '127.0.0.1';
      const label = button.textContent;
      button.disabled = true;
      button.textContent = 'Starting…';
      try {
        const result = await api('/api/profiles/server/start', { method: 'POST', body: { name, host } });
        const lanUrl = Array.isArray(result.lanUrls) && result.lanUrls.length ? result.lanUrls[0] : null;
        toast(result.alreadyRunning
          ? `"${name}" is already running at ${result.url}`
          : host === '0.0.0.0'
            ? `Started "${name}" listening on 0.0.0.0${lanUrl ? ` — LAN address ${lanUrl}` : ''}. Choose Use password and paste the password.`
            : `Started "${name}" at ${result.url}. Open the address in your browser, choose Use password, and paste the password.`);
        await route();
        openProfileServerDialog(name, result);
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
        button.textContent = label;
      }
    }));
    $$('[data-stop-profile-server]').forEach((button) => button.addEventListener('click', async () => {
      const name = button.dataset.stopProfileServer;
      const ok = await confirmDialog({
        title: 'Stop profile server?',
        message: `Stop the extra server for "${name}"? Connections to it (browser or OpenCode Desktop) stop working until you run it as a server again.`,
        confirmLabel: 'Stop server',
        danger: true,
      });
      if (!ok) return;
      button.disabled = true;
      try {
        const result = await api('/api/profiles/server/stop', { method: 'POST', body: { name } });
        toast(result.stopped ? `Stopped server for "${name}"` : `Server for "${name}" was not running`);
        await route();
      } catch (error) { toast(error.message, 'error'); button.disabled = false; }
    }));
    $$('[data-delete-profile]').forEach((button) => button.addEventListener('click', async () => {
      const name = button.dataset.deleteProfile;
      const ok = await confirmDialog({ title: 'Delete profile?', message: `Delete profile "${name}" with its config and session database? This cannot be undone.`, confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      try {
        await api(`/api/profiles/${encodeURIComponent(name)}/delete`, { method: 'POST', body: {} });
        toast(`Deleted profile "${name}"`);
        await reloadShell();
        await route();
      } catch (error) { toast(error.message, 'error'); }
    }));
    $$('[data-copy]').forEach((button) => button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        toast('Copied');
      } catch { toast('Could not access clipboard', 'error'); }
    }));
    $('#new-profile')?.addEventListener('click', () => {
      const names = data.profiles.map((profile) => profile.name);
      openModal({
        title: 'New profile',
        subtitle: 'A named profile gets its own config and session database under ~/.config/opencode-config/profiles/.',
        body: `
          <div class="field"><label for="profile-name">Name</label>
            <input id="profile-name" class="mono" type="text" spellcheck="false" placeholder="e.g. work or research" /></div>
          <div class="field"><label for="profile-clone">Start from</label>
            <select id="profile-clone">
              <option value="">Blank (minimal opencode.jsonc)</option>
              ${names.map((name) => `<option value="${esc(name)}">Copy config from "${esc(name)}" (opencode.jsonc, skills, plugins, agents; no node_modules or sessions)</option>`).join('')}
            </select>
            <span class="hint">Stored provider credentials are copied automatically from the profile currently being edited, when available.</span></div>`,
        footer: `<button class="btn" type="button" data-close>Cancel</button>
                 <button class="btn primary" type="button" id="profile-create">Create profile</button>`,
        onMount: (dialog, close) => {
          $('#profile-create', dialog).addEventListener('click', async (event) => {
            const name = ($('#profile-name', dialog).value || '').trim();
            const cloneFrom = $('#profile-clone', dialog).value || null;
            if (!name) { toast('Profile name is required', 'error'); return; }
            event.target.disabled = true;
            try {
              const created = await api('/api/profiles', { method: 'POST', body: { profile: state.profile, name, cloneFrom } });
              const seed = created.authSeed;
              toast(seed?.seeded
                ? `Created profile "${name}" and copied ${seed.imported ?? seed.count ?? ''} stored credential(s)`
                : `Created profile "${name}"${seed?.reason && seed.reason !== 'default profile' && !seed.skipped ? ` (credentials not copied: ${seed.reason})` : ''}`);
              close();
              await reloadShell();
              await route();
            } catch (error) { toast(error.message, 'error'); event.target.disabled = false; }
          });
        },
      });
    });
  },
};

/* ---------- Boot ---------- */

async function init() {
  applyStoredTheme();
  window.addEventListener('hashchange', route);
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-activate-desktop]');
    if (!button) return;
    event.preventDefault();
    activateDesktopProfile(button.dataset.activateDesktop, button);
  });
  try {
    const boot = await api('/api/bootstrap');
    state.boot = boot;
    state.profile = boot.activeProfile;
    state.project = boot.projectDir || '';
    state.desktop = boot.desktop || null;
    renderShell();
    await route();
  } catch (error) {
    $('#app').innerHTML = `<div class="boot"><div class="note danger"><strong>Cannot reach the local backend.</strong><br>${esc(error.message)}</div></div>`;
  }
}

init();

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readConfig, applyConfigOps, writeRawConfig } from './src/config.mjs';
import { readState, writeState } from './src/store.mjs';
import { DEFAULT_PROFILE, normalizeProjectDir, profilePaths } from './src/paths.mjs';
import { listProfiles, createProfile, deleteProfile, ensureProfile, profileExists, launcherCommand } from './src/profiles.mjs';
import { discoverSkills, readSkill, writeSkill, deleteSkill, setSkillHidden, listSkillSources, addSkillSource, skillSourceAddOps, skillSourceRemoveOps } from './src/skills.mjs';
import { withSkillEnabled } from './src/permissions.mjs';
import { readMcpServers, mcpSetOps, mcpRemoveOps, mcpToggleOps, MCP_NAME_RE } from './src/mcp.mjs';
import { readProviders, providerSetOps, providerRemoveOps, PROVIDER_ID_RE } from './src/providers.mjs';
import { listPlugins, pluginToggleOps, PLUGIN_ID_RE } from './src/plugins.mjs';
import { syncClawdPlugin } from './src/clawd.mjs';
import { listAgents, agentToggleOps, readMarkdownAgent, writeMarkdownAgent, toggleMarkdownAgent } from './src/agents.mjs';
import { memoryInfo, saveMemory } from './src/memory.mjs';
import { readCliConfig, writeCliConfig } from './src/cli-config.mjs';
import { buildEffectiveConfig } from './src/effective.mjs';
import { opencodeVersion, verifyWithOpenCode, authorSkillWithOpenCode, seedProfileAuth } from './src/opencode.mjs';
import { getDesktopStatus, detectDesktopProfile, activateDesktopProfile } from './src/desktop.mjs';
import { readServerEnv, replaceServerEnv, setServerEnvValue } from './src/server-env.mjs';
import {
  startProfileServer, stopProfileServer, getProfileServerStatuses, forgetProfileServer,
  readProfileServerHosts, setProfileServerHost, normalizeServerHost, PROFILE_SERVER_HOST,
  setProfileServerAddressEnabled, resumeProfileServerProxies,
} from './src/profile-servers.mjs';
import {
  getDesktopShareStatus, startDesktopShare, stopDesktopShare, resumeDesktopShare,
  setDesktopShareAddressEnabled,
} from './src/desktop-share.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const APP_VERSION = '0.1.0';
const MAX_BODY = 4 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function fail(statusCode, message, code) {
  return Object.assign(new Error(message), { statusCode, code });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      // Reject on 'end' so the response can still be written to the client.
      if (tooLarge) return reject(fail(413, 'Request body is too large'));
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(fail(400, 'Request body must be valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function allowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1')
      && (!req.headers.host || url.host === req.headers.host || url.port === (String(req.headers.host).split(':')[1] || '80'));
  } catch {
    return false;
  }
}

function resolveProfile(url, searchParams) {
  const requested = searchParams.get('profile');
  const state = readState();
  let profile = requested || state.activeProfile || DEFAULT_PROFILE;
  if (!profileExists(profile)) {
    if (requested) throw fail(404, 'Profile not found');
    profile = DEFAULT_PROFILE;
  }
  return profile;
}

function resolveProject(url, searchParams) {
  const raw = searchParams.get('project');
  if (raw !== null) return normalizeProjectDir(raw) || '';
  return normalizeProjectDir(readState().lastProject) || '';
}

function context(searchParams) {
  const profile = resolveProfile(null, searchParams);
  const profileInfo = ensureProfile(profile);
  const projectDir = resolveProject(null, searchParams);
  const config = readConfig(profile);
  return { profile, profileInfo, projectDir, config };
}

/** Best-effort: copy stored provider credentials from the source profile into a named profile. */
async function ensureProfileAuthSeeded(name, from = DEFAULT_PROFILE) {
  if (name === 'default' || !from || from === name) return null;
  const paths = profilePaths(name);
  const marker = path.join(paths.root, '.auth-seeded');
  if (fs.existsSync(marker)) return null;
  let result = null;
  try { result = await seedProfileAuth(name, { from }); } catch (error) { return { seeded: false, from, reason: error.message }; }
  if (result?.seeded) {
    try { fs.writeFileSync(marker, `${new Date().toISOString()}\n`, 'utf8'); } catch {}
  }
  return result;
}

async function handleApi(req, res, url) {
  const method = req.method || 'GET';
  const pathname = url.pathname;
  const sp = url.searchParams;

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, name: 'opencode-config', version: APP_VERSION });
  }

  if (method === 'GET' && pathname === '/api/bootstrap') {
    const state = readState();
    let activeProfile = state.activeProfile;
    if (!profileExists(activeProfile)) {
      activeProfile = DEFAULT_PROFILE;
      writeState({ activeProfile });
    }
    const profiles = listProfiles();
    const activePaths = profilePaths(activeProfile);
    return sendJson(res, 200, {
      appVersion: APP_VERSION,
      opencodeVersion: await opencodeVersion(activeProfile),
      activeProfile,
      activePaths,
      profiles,
      projectDir: normalizeProjectDir(state.lastProject) || '',
      launcher: launcherCommand(activeProfile),
      desktop: await getDesktopStatus(),
    });
  }

  // Profiles
  if (method === 'GET' && pathname === '/api/profiles') {
    const state = readState();
    const [desktop, servers] = await Promise.all([getDesktopStatus(), getProfileServerStatuses()]);
    const hosts = readProfileServerHosts();
    return sendJson(res, 200, {
      active: state.activeProfile,
      desktopActive: desktop.profile,
      desktop,
      desktopShare: getDesktopShareStatus(),
      profiles: listProfiles().map((profile) => ({
        ...profile,
        launcher: launcherCommand(profile.name),
        server: servers[profile.name] || null,
        serverHost: servers[profile.name]?.host || hosts[profile.name] || PROFILE_SERVER_HOST,
      })),
    });
  }
  if (method === 'GET' && pathname === '/api/desktop-share') {
    return sendJson(res, 200, getDesktopShareStatus());
  }
  if (method === 'POST' && pathname === '/api/desktop-share/start') {
    const body = await readBody(req);
    let port;
    if (body.port !== undefined) {
      port = Number(body.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw fail(400, 'Port must be an integer from 1 to 65535');
      }
    }
    const result = await startDesktopShare(port === undefined ? {} : { port });
    return sendJson(res, 200, { success: true, ...result });
  }
  if (method === 'POST' && pathname === '/api/desktop-share/stop') {
    const result = await stopDesktopShare();
    return sendJson(res, 200, { success: true, ...result });
  }
  if (method === 'POST' && pathname === '/api/desktop-share/addresses') {
    const body = await readBody(req);
    if (typeof body.address !== 'string' || typeof body.enabled !== 'boolean') {
      throw fail(400, 'address and enabled are required');
    }
    const result = await setDesktopShareAddressEnabled(body.address, body.enabled);
    return sendJson(res, 200, { success: true, ...result });
  }
  if (method === 'POST' && pathname === '/api/profiles') {
    const body = await readBody(req);
    const sourceProfile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
    const created = createProfile(body.name, { cloneFrom: body.cloneFrom || null });
    const authSeed = await ensureProfileAuthSeeded(body.name, sourceProfile);
    return sendJson(res, 201, { success: true, profile: created.name, authSeed, clawdSync: created.clawdSync || null });
  }
  if (method === 'POST' && pathname === '/api/profiles/activate') {
    const body = await readBody(req);
    if (!profileExists(body.name)) throw fail(404, 'Profile not found');
    const state = readState();
    // Seed from the profile OpenCode is currently using, falling back to the profile being edited.
    const before = detectDesktopProfile();
    const sourceProfile = before.profile && profileExists(before.profile)
      ? before.profile
      : resolveProfile(null, new URLSearchParams({ profile: state.activeProfile || '' }));
    const authSeed = await ensureProfileAuthSeeded(body.name, sourceProfile);
    let clawdSync = null;
    try { clawdSync = syncClawdPlugin(body.name); } catch (error) {
      clawdSync = { changed: false, profile: body.name, plugin: null, reason: error.message };
    }
    const result = await activateDesktopProfile(body.name);
    writeState({ activeProfile: body.name });
    return sendJson(res, 200, { success: true, ...result, authSeed, clawdSync, desktop: await getDesktopStatus() });
  }
  if (method === 'POST' && pathname === '/api/profiles/server/start') {
    const body = await readBody(req);
    if (!profileExists(body.name)) throw fail(404, 'Profile not found');
    const host = body.host === undefined ? undefined : normalizeServerHost(body.host);
    const state = readState();
    const before = detectDesktopProfile();
    const sourceProfile = before.profile && profileExists(before.profile)
      ? before.profile
      : resolveProfile(null, new URLSearchParams({ profile: state.activeProfile || '' }));
    const authSeed = await ensureProfileAuthSeeded(body.name, sourceProfile);
    let clawdSync = null;
    try { clawdSync = syncClawdPlugin(body.name); } catch (error) {
      clawdSync = { changed: false, profile: body.name, plugin: null, reason: error.message };
    }
    const result = await startProfileServer(body.name, host === undefined ? {} : { host });
    return sendJson(res, 200, { success: true, ...result, authSeed, clawdSync });
  }
  if (method === 'POST' && pathname === '/api/profiles/server/host') {
    const body = await readBody(req);
    if (!profileExists(body.name)) throw fail(404, 'Profile not found');
    const result = await setProfileServerHost(body.name, body.host);
    return sendJson(res, 200, { success: true, ...result });
  }
  if (method === 'POST' && pathname === '/api/profiles/server/addresses') {
    const body = await readBody(req);
    if (typeof body.name !== 'string' || typeof body.address !== 'string' || typeof body.enabled !== 'boolean') {
      throw fail(400, 'name, address and enabled are required');
    }
    const result = await setProfileServerAddressEnabled(body.name, body.address, body.enabled);
    return sendJson(res, 200, { success: true, ...result });
  }
  if (method === 'POST' && pathname === '/api/profiles/server/stop') {
    const body = await readBody(req);
    if (!profileExists(body.name)) throw fail(404, 'Profile not found');
    const result = await stopProfileServer(body.name);
    return sendJson(res, 200, { success: true, ...result });
  }
  if (method === 'POST' && pathname === '/api/profiles/active') {
    const body = await readBody(req);
    if (!profileExists(body.name)) throw fail(404, 'Profile not found');
    const state = writeState({ activeProfile: body.name });
    return sendJson(res, 200, { success: true, activeProfile: state.activeProfile });
  }
  if (method === 'POST' && pathname === '/api/project') {
    const body = await readBody(req);
    const projectDir = normalizeProjectDir(body.projectDir) || '';
    if (projectDir && !fs.existsSync(projectDir)) throw fail(400, 'Project directory does not exist');
    writeState({ lastProject: projectDir });
    return sendJson(res, 200, { success: true, projectDir });
  }
  {
    const m = pathname.match(/^\/api\/profiles\/([^/]+)\/delete$/);
    if (method === 'POST' && m) {
      const name = decodeURIComponent(m[1]);
      const state = readState();
      const desktop = await getDesktopStatus();
      if (desktop.profile === name) throw fail(400, 'Cannot delete the profile active in OpenCode Desktop');
      if (profileExists(name)) {
        try { await stopProfileServer(name); } catch {}
        forgetProfileServer(name);
      }
      deleteProfile(name, { activeProfile: state.activeProfile });
      return sendJson(res, 200, { success: true });
    }
  }

  // Overview
  if (method === 'GET' && pathname === '/api/overview') {
    const { profile, profileInfo, projectDir, config } = context(sp);
    const effective = buildEffectiveConfig({ profile, projectDir: projectDir || null });
    const skills = discoverSkills({ configDir: profileInfo.configDir, projectDir: projectDir || null, config: config.config });
    const mcp = readMcpServers(config.config);
    const providers = readProviders(config.config).providers;
    const agents = listAgents({ configDir: profileInfo.configDir, projectDir: projectDir || null, config: config.config });
    const plugins = listPlugins({ configDir: profileInfo.configDir, projectDir: projectDir || null, config: config.config });
    const cli = readCliConfig(profileInfo.configDir);
    const memory = memoryInfo({ configDir: profileInfo.configDir, projectDir: projectDir || null });
    return sendJson(res, 200, {
      profile,
      opencodeVersion: await opencodeVersion(profile),
      desktop: await getDesktopStatus(),
      paths: {
        configDir: profileInfo.configDir,
        dataDir: profileInfo.dataDir,
        stateDir: profileInfo.stateDir,
        root: profileInfo.root,
        isolated: profileInfo.isolated,
      },
      config: {
        file: config.file,
        exists: config.exists,
        revision: config.revision,
        parseError: config.parseError,
        content: config.content,
        parsed: config.config,
      },
      effective: {
        sources: effective.sources,
        keySources: effective.keySources,
        overriddenKeys: effective.overriddenKeys,
        warnings: effective.warnings,
        cliJson: effective.cliJson,
        tuiJson: effective.tuiJson,
        serviceJson: effective.serviceJson,
      },
      counts: {
        skills: skills.length,
        skillsEnabled: skills.filter((skill) => skill.enabled).length,
        mcp: mcp.servers.length,
        mcpEnabled: mcp.servers.filter((server) => server.enabled).length,
        providers: providers.length,
        agents: agents.length,
        agentsEnabled: agents.filter((agent) => !agent.disabled).length,
        plugins: plugins.length,
        pluginsEnabled: plugins.filter((plugin) => plugin.enabled).length,
        memoryGlobalBytes: Buffer.byteLength(memory.global.content),
        memoryProjectBytes: memory.project ? Buffer.byteLength(memory.project.content) : 0,
      },
    });
  }

  // Raw config
  if (method === 'GET' && pathname === '/api/config') {
    const { profile, profileInfo, projectDir, config } = context(sp);
    return sendJson(res, 200, {
      profile,
      projectDir,
      configDir: profileInfo.configDir,
      ...config,
      parsed: config.config,
    });
  }
  if (method === 'PATCH' && pathname === '/api/config') {
    const body = await readBody(req);
    const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
    const next = applyConfigOps(profile, body.ops, body.expectedRevision);
    return sendJson(res, 200, { success: true, ...next, parsed: next.config });
  }
  if (method === 'PUT' && pathname === '/api/config') {
    const body = await readBody(req);
    const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
    const next = writeRawConfig(profile, body.content, body.expectedRevision);
    return sendJson(res, 200, { success: true, ...next, parsed: next.config });
  }

  // Effective config
  if (method === 'GET' && pathname === '/api/effective') {
    const { profile, profileInfo, projectDir } = context(sp);
    const effective = buildEffectiveConfig({ profile, projectDir: projectDir || null });
    return sendJson(res, 200, effective);
  }
  if (method === 'POST' && pathname === '/api/verify') {
    const body = await readBody(req);
    const state = readState();
    const profile = body.profile || state.activeProfile || DEFAULT_PROFILE;
    if (!profileExists(profile)) throw fail(404, 'Profile not found');
    const projectDir = normalizeProjectDir(body.project) || null;
    return sendJson(res, 200, await verifyWithOpenCode({ profile, projectDir }));
  }

  // Skills
  if (method === 'GET' && pathname === '/api/skills') {
    const { profile, profileInfo, projectDir, config } = context(sp);
    return sendJson(res, 200, {
      profile,
      projectDir,
      configDir: profileInfo.configDir,
      native: Array.isArray(config.config.permissions) || Object.hasOwn(config.config, 'agents') || Array.isArray(config.config.plugins),
      skills: discoverSkills({ configDir: profileInfo.configDir, projectDir: projectDir || null, config: config.config }),
      sources: listSkillSources({ configDir: profileInfo.configDir, projectDir: projectDir || null, config: config.config }),
    });
  }
  if (method === 'POST' && pathname === '/api/skills/sources') {
    const body = await readBody(req);
    const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || sp.get('profile') || '' }));
    const ctx = context(new URLSearchParams({
      profile,
      project: body.project ?? sp.get('project') ?? '',
    }));
    const projectDir = ctx.projectDir || null;
    const added = addSkillSource({
      configDir: ctx.profileInfo.configDir,
      projectDir,
      config: ctx.config.config,
      entry: body.entry,
    });
    const next = applyConfigOps(profile, skillSourceAddOps(ctx.config.config, added.entry), body.expectedRevision ?? ctx.config.revision);
    return sendJson(res, 200, {
      success: true,
      ...added,
      revision: next.revision,
      sources: listSkillSources({ configDir: ctx.profileInfo.configDir, projectDir, config: next.config }),
    });
  }
  if (method === 'DELETE' && pathname === '/api/skills/sources') {
    const body = await readBody(req);
    const entry = body.entry ?? sp.get('entry');
    if (typeof entry !== 'string' || !entry.trim()) throw fail(400, 'Skill source entry is required');
    const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || sp.get('profile') || '' }));
    const ctx = context(new URLSearchParams({
      profile,
      project: body.project ?? sp.get('project') ?? '',
    }));
    const next = applyConfigOps(profile, skillSourceRemoveOps(ctx.config.config, entry), body.expectedRevision ?? ctx.config.revision);
    return sendJson(res, 200, { success: true, entry, revision: next.revision });
  }
  if (method === 'POST' && pathname === '/api/skills/author') {
    const body = await readBody(req);
    const state = readState();
    const profile = body.profile || state.activeProfile || DEFAULT_PROFILE;
    if (!profileExists(profile)) throw fail(404, 'Profile not found');
    const projectDir = normalizeProjectDir(body.project) || null;
    const result = await authorSkillWithOpenCode({ profile, projectDir, prompt: body.prompt, model: body.model, id: body.id });
    return sendJson(res, 200, result);
  }
  {
    const m = pathname.match(/^\/api\/skills\/([^/]+)\/hidden$/);
    if (m && method === 'POST') {
      const body = await readBody(req);
      if (typeof body.hidden !== 'boolean') throw fail(400, 'hidden must be true or false');
      const id = decodeURIComponent(m[1]);
      const profile = body.profile || sp.get('profile') || '';
      const { profileInfo, config } = context(new URLSearchParams({ profile }));
      const projectDir = normalizeProjectDir(body.project ?? sp.get('project')) || null;
      const result = setSkillHidden({
        configDir: profileInfo.configDir,
        projectDir,
        config: config.config,
        id,
        hidden: body.hidden,
      });
      return sendJson(res, 200, { success: true, ...result });
    }
  }
  {
    const m = pathname.match(/^\/api\/skills\/([^/]+)(\/toggle)?$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const isToggle = Boolean(m[2]);
      if (isToggle && method === 'POST') {
        const body = await readBody(req);
        const { profile, profileInfo, config } = context(new URLSearchParams({ profile: body.profile || '' }));
        const skills = discoverSkills({ configDir: profileInfo.configDir, projectDir: normalizeProjectDir(body.project) || null, config: config.config });
        const skill = skills.find((entry) => entry.id === id);
        if (!skill) throw fail(404, 'Skill not found');
        const wantEnabled = !skill.enabled;
        const nextRules = withSkillEnabled(config.config.permissions, id, wantEnabled);
        const next = applyConfigOps(profile, [{ op: 'set', path: ['permissions'], value: nextRules }], config.revision);
        return sendJson(res, 200, { success: true, enabled: wantEnabled, revision: next.revision });
      }
      if (method === 'GET') {
        const { profileInfo, projectDir, config } = context(sp);
        const skill = readSkill({ configDir: profileInfo.configDir, projectDir: projectDir || null, config: config.config, id });
        return sendJson(res, 200, skill);
      }
      if (method === 'PUT' && !isToggle) {
        const body = await readBody(req);
        const ctx = context(new URLSearchParams({ profile: body.profile || sp.get('profile') || '' }));
        const result = writeSkill({
          configDir: ctx.profileInfo.configDir,
          projectDir: normalizeProjectDir(body.project ?? sp.get('project')) || null,
          config: ctx.config.config,
          id,
          content: body.content,
        });
        return sendJson(res, 200, { success: true, ...result });
      }
      if (method === 'DELETE' && !isToggle) {
        const ctx = context(sp);
        const result = deleteSkill({
          configDir: ctx.profileInfo.configDir,
          projectDir: ctx.projectDir || null,
          config: ctx.config.config,
          id,
        });
        return sendJson(res, 200, result);
      }
    }
  }

  // MCP
  if (method === 'GET' && pathname === '/api/mcp') {
    const { profile, profileInfo, projectDir, config } = context(sp);
    return sendJson(res, 200, { profile, projectDir, ...readMcpServers(config.config) });
  }
  if (method === 'POST' && pathname === '/api/mcp') {
    const body = await readBody(req);
    const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
    if (!MCP_NAME_RE.test(body.name || '')) throw fail(400, 'Invalid MCP server name');
    const current = readConfig(profile);
    const ops = mcpSetOps(current.config, body.name, body.config);
    const next = applyConfigOps(profile, ops, current.revision);
    return sendJson(res, 200, { success: true, revision: next.revision });
  }
  {
    const m = pathname.match(/^\/api\/mcp\/([^/]+)(\/toggle)?$/);
    if (m) {
      const name = decodeURIComponent(m[1]);
      const isToggle = Boolean(m[2]);
      if (isToggle && method === 'POST') {
        const body = await readBody(req);
        const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
        const current = readConfig(profile);
        const server = readMcpServers(current.config).servers.find((entry) => entry.name === name);
        if (!server) throw fail(404, 'MCP server not found');
        const ops = mcpToggleOps(current.config, name, !server.enabled);
        const next = applyConfigOps(profile, ops, current.revision);
        return sendJson(res, 200, { success: true, enabled: !server.enabled, revision: next.revision });
      }
      if (method === 'PUT' && !isToggle) {
        const body = await readBody(req);
        const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
        const current = readConfig(profile);
        const ops = mcpSetOps(current.config, name, body.config);
        const next = applyConfigOps(profile, ops, current.revision);
        return sendJson(res, 200, { success: true, revision: next.revision });
      }
      if (method === 'DELETE' && !isToggle) {
        const profile = resolveProfile(null, sp);
        const current = readConfig(profile);
        const ops = mcpRemoveOps(current.config, name);
        const next = applyConfigOps(profile, ops, current.revision);
        return sendJson(res, 200, { success: true, revision: next.revision });
      }
    }
  }

  // Server environment (env block of the OpenCode background service's service.json)
  if (method === 'GET' && pathname === '/api/server-env') {
    return sendJson(res, 200, readServerEnv());
  }
  if (method === 'PUT' && pathname === '/api/server-env') {
    const body = await readBody(req);
    return sendJson(res, 200, { success: true, ...replaceServerEnv(body.entries) });
  }
  if (method === 'POST' && pathname === '/api/server-env/set') {
    const body = await readBody(req);
    return sendJson(res, 200, { success: true, ...setServerEnvValue(body.name, body.value) });
  }

  // Providers
  if (method === 'GET' && pathname === '/api/providers') {
    const { profile, projectDir, config } = context(sp);
    return sendJson(res, 200, { profile, projectDir, file: config.file, ...readProviders(config.config) });
  }
  if (method === 'POST' && pathname === '/api/providers') {
    const body = await readBody(req);
    const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
    if (!PROVIDER_ID_RE.test(body.id || '')) throw fail(400, 'Invalid provider ID');
    const current = readConfig(profile);
    const ops = providerSetOps(current.config, body.id, body.config);
    const next = applyConfigOps(profile, ops, current.revision);
    return sendJson(res, 200, { success: true, revision: next.revision });
  }
  {
    const m = pathname.match(/^\/api\/providers\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (method === 'PUT') {
        const body = await readBody(req);
        const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
        const current = readConfig(profile);
        const ops = providerSetOps(current.config, id, body.config);
        const next = applyConfigOps(profile, ops, current.revision);
        return sendJson(res, 200, { success: true, revision: next.revision });
      }
      if (method === 'DELETE') {
        const profile = resolveProfile(null, sp);
        const current = readConfig(profile);
        if (!readProviders(current.config).providers.some((provider) => provider.id === id)) {
          throw fail(404, 'Provider not found');
        }
        const ops = providerRemoveOps(current.config, id);
        const next = applyConfigOps(profile, ops, current.revision);
        return sendJson(res, 200, { success: true, revision: next.revision });
      }
    }
  }

  // Plugins
  if (method === 'GET' && pathname === '/api/plugins') {
    const { profile, profileInfo, projectDir, config } = context(sp);
    return sendJson(res, 200, {
      profile,
      projectDir,
      native: Array.isArray(config.config.plugins),
      plugins: listPlugins({ configDir: profileInfo.configDir, projectDir: projectDir || null, config: config.config }),
    });
  }
  {
    const m = pathname.match(/^\/api\/plugins\/(.+)\/toggle$/);
    if (method === 'POST' && m) {
      const id = decodeURIComponent(m[1]);
      const body = await readBody(req);
      const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
      const paths = ensureProfile(profile);
      const current = readConfig(profile);
      const projectDir = normalizeProjectDir(body.project) || null;
      const plugin = listPlugins({ configDir: paths.configDir, projectDir, config: current.config }).find((entry) => entry.id === id);
      if (!plugin) throw fail(404, 'Plugin not found');
      const result = pluginToggleOps(current.config, id, plugin.enabled);
      const next = applyConfigOps(profile, result.ops, current.revision);
      return sendJson(res, 200, { success: true, enabled: result.enabled, revision: next.revision });
    }
  }

  // Agents
  if (method === 'GET' && pathname === '/api/agents') {
    const { profile, profileInfo, projectDir, config } = context(sp);
    return sendJson(res, 200, {
      profile,
      projectDir,
      agents: listAgents({ configDir: profileInfo.configDir, projectDir: projectDir || null, config: config.config }),
    });
  }
  {
    const m = pathname.match(/^\/api\/agents\/([^/]+)(\/toggle)?$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const isToggle = Boolean(m[2]);
      if (isToggle && method === 'POST') {
        const body = await readBody(req);
        const ctx = context(new URLSearchParams({ profile: body.profile || '' }));
        const projectDir = normalizeProjectDir(body.project) || null;
        const agent = listAgents({ configDir: ctx.profileInfo.configDir, projectDir, config: ctx.config.config }).find((entry) => entry.id === id);
        if (!agent) throw fail(404, 'Agent not found');
        const disable = !agent.disabled;
        if (agent.source === 'markdown') {
          toggleMarkdownAgent(agent, disable);
          return sendJson(res, 200, { success: true, disabled: disable });
        }
        const ops = agentToggleOps(ctx.config.config, id, disable);
        if (!ops) throw fail(400, 'Agent cannot be toggled from config');
        const next = applyConfigOps(ctx.profile, ops, ctx.config.revision);
        return sendJson(res, 200, { success: true, disabled: disable, revision: next.revision });
      }
      if (method === 'GET' && !isToggle) {
        const ctx = context(sp);
        const agent = listAgents({ configDir: ctx.profileInfo.configDir, projectDir: ctx.projectDir || null, config: ctx.config.config }).find((entry) => entry.id === id);
        if (!agent) throw fail(404, 'Agent not found');
        return sendJson(res, 200, readMarkdownAgent(agent));
      }
      if (method === 'PUT' && !isToggle) {
        const body = await readBody(req);
        const ctx = context(new URLSearchParams({ profile: body.profile || '' }));
        const projectDir = normalizeProjectDir(body.project) || null;
        const agent = listAgents({ configDir: ctx.profileInfo.configDir, projectDir, config: ctx.config.config }).find((entry) => entry.id === id);
        if (!agent) throw fail(404, 'Agent not found');
        return sendJson(res, 200, { success: true, ...writeMarkdownAgent(agent, body.content) });
      }
    }
  }

  // Memory (AGENTS.md)
  if (method === 'GET' && pathname === '/api/memory') {
    const { profile, profileInfo, projectDir } = context(sp);
    return sendJson(res, 200, { profile, projectDir, ...memoryInfo({ configDir: profileInfo.configDir, projectDir: projectDir || null }) });
  }
  if (method === 'PUT' && pathname === '/api/memory') {
    const body = await readBody(req);
    const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
    const paths = ensureProfile(profile);
    const projectDir = normalizeProjectDir(body.project) || null;
    const info = saveMemory({ configDir: paths.configDir, projectDir, scope: body.scope, content: body.content });
    return sendJson(res, 200, { success: true, ...info });
  }

  // v2 cli.json
  if (method === 'GET' && pathname === '/api/cli-config') {
    const profile = resolveProfile(null, sp);
    const paths = ensureProfile(profile);
    return sendJson(res, 200, { profile, ...readCliConfig(paths.configDir) });
  }
  if (method === 'PUT' && pathname === '/api/cli-config') {
    const body = await readBody(req);
    const profile = resolveProfile(null, new URLSearchParams({ profile: body.profile || '' }));
    const paths = ensureProfile(profile);
    const result = writeCliConfig(paths.configDir, body.content, body.expectedRevision);
    return sendJson(res, 200, { success: true, ...result });
  }

  throw fail(404, 'Not found');
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''));
  const target = path.resolve(PUBLIC_DIR, relative);
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  let stat;
  try { stat = fs.statSync(target); } catch { stat = null; }
  if (!stat || !stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(target).pipe(res);
}

export function createApp() {
  return http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    } catch {
      res.writeHead(400); res.end(); return;
    }
    if (url.pathname.startsWith('/api/')) {
      if (!allowedOrigin(req)) {
        return sendJson(res, 403, { error: 'Origin not allowed' });
      }
      try {
        await handleApi(req, res, url);
      } catch (error) {
        if (res.headersSent) { res.end(); return; }
        const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
        if (status >= 500) console.error(`[api] ${req.method} ${url.pathname}:`, error);
        sendJson(res, status, { error: error?.message || 'Internal server error', ...(error?.code ? { code: error.code } : {}) });
      }
      return;
    }
    try {
      serveStatic(req, res, url.pathname);
    } catch {
      res.writeHead(500); res.end('Internal server error');
    }
  });
}

async function listenWithFallback(server, startPort, host = '127.0.0.1', tries = 20) {
  for (let i = 0; i < tries; i++) {
    const port = startPort + i;
    try {
      await new Promise((resolve, reject) => {
        const onError = (error) => { server.off('listening', onListening); reject(error); };
        const onListening = () => { server.off('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });
      return port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
    }
  }
  throw new Error(`No free port in ${startPort}-${startPort + tries - 1}`);
}

export async function startServer({ port } = {}) {
  const server = createApp();
  const startPort = Number(port || process.env.PORT || 4310);
  const actualPort = await listenWithFallback(server, startPort);
  try {
    const share = await resumeDesktopShare();
    if (share.running) console.log(`  Desktop profile LAN share: http://0.0.0.0:${share.port}`);
  } catch (error) {
    console.error('Failed to restore Desktop profile LAN share:', error.message);
  }
  try {
    const restored = await resumeProfileServerProxies();
    for (const item of restored.restored) {
      console.log(`  Profile server LAN listener: "${item.name}" http://0.0.0.0:${item.port}`);
    }
  } catch (error) {
    console.error('Failed to restore profile server LAN listeners:', error.message);
  }
  return { server, port: actualPort, url: `http://127.0.0.1:${actualPort}` };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  startServer().then(({ url }) => {
    console.log(`\n  OpenCode Config\n  ${url}\n\n  Editing: ~/.config/opencode (or isolated profile roots)\n  Press Ctrl+C to stop.\n`);
  }).catch((error) => {
    console.error('Failed to start server:', error.message);
    process.exitCode = 1;
  });
}

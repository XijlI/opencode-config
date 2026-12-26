import './isolate-env.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

let home;
let originalHome;
let originalUserProfile;
let originalSkipSeed;
let server;
let base;

before(async () => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  originalSkipSeed = process.env.OPENCODE_CONFIG_SKIP_AUTH_SEED;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-api-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.OPENCODE_CONFIG_SKIP_AUTH_SEED = '1';
  server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  if (originalSkipSeed === undefined) delete process.env.OPENCODE_CONFIG_SKIP_AUTH_SEED; else process.env.OPENCODE_CONFIG_SKIP_AUTH_SEED = originalSkipSeed;
  fs.rmSync(home, { recursive: true, force: true });
});

async function call(pathname, options = {}) {
  const init = { method: options.method || 'GET', headers: { ...(options.headers || {}) } };
  if (options.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(base + pathname, init);
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, json, text, headers: response.headers };
}

test('serves UI and health', async () => {
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.text, /OpenCode Config/);
  const health = await call('/api/health');
  assert.deepEqual(health.json, { ok: true, name: 'opencode-config', version: '0.1.0' });
  const traversal = await call('/..%2fserver.mjs');
  assert.equal(traversal.status, 403);
});

test('oversized request bodies receive a 413 JSON response', async () => {
  const res = await call('/api/project', {
    method: 'POST',
    body: { projectDir: 'x'.repeat(4 * 1024 * 1024 + 16) },
  });
  assert.equal(res.status, 413);
  assert.match(res.json.error, /too large/);
});

test('bootstrap works on a fresh home and creates config on first patch', async () => {
  const boot = await call('/api/bootstrap');
  assert.equal(boot.status, 200);
  assert.equal(boot.json.activeProfile, 'default');
  assert.match(boot.json.activePaths.configDir, /\.config[\\/]opencode$/);

  const before = await call('/api/config');
  assert.equal(before.json.exists, false);
  const patched = await call('/api/config', {
    method: 'PATCH',
    body: { profile: 'default', expectedRevision: null, ops: [{ op: 'set', path: ['shell'], value: '/bin/zsh' }] },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.config.shell, '/bin/zsh');
  const file = boot.json.activePaths.configDir + path.sep + 'opencode.jsonc';
  assert.equal(fs.existsSync(file), true);

  const stale = await call('/api/config', {
    method: 'PATCH',
    body: { profile: 'default', expectedRevision: null, ops: [{ op: 'set', path: ['shell'], value: '/bin/bash' }] },
  });
  assert.equal(stale.status, 409);
});

test('skills toggle writes native permissions rules', async () => {
  const dir = path.join(home, '.config', 'opencode', 'skills', 'pdf-tools');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: PDF Tools\ndescription: Work with PDFs\n---\n\nSteps\n');
  let res = await call('/api/skills');
  const skill = res.json.skills.find((entry) => entry.id === 'pdf-tools');
  assert.ok(skill);
  assert.equal(skill.enabled, true);

  res = await call('/api/skills/pdf-tools/toggle', { method: 'POST', body: { profile: 'default' } });
  assert.equal(res.status, 200);
  assert.equal(res.json.enabled, false);
  const cfg = await call('/api/config');
  assert.deepEqual(cfg.json.config.permissions, [{ action: 'skill', resource: 'pdf-tools', effect: 'deny' }]);

  res = await call('/api/skills');
  assert.equal(res.json.skills.find((entry) => entry.id === 'pdf-tools').enabled, false);

  res = await call('/api/skills/pdf-tools/toggle', { method: 'POST', body: { profile: 'default' } });
  assert.equal(res.json.enabled, true);
  res = await call('/api/skills');
  assert.equal(res.json.skills.find((entry) => entry.id === 'pdf-tools').enabled, true);
});

test('skill hidden endpoint edits SKILL.md frontmatter', async () => {
  const dir = path.join(home, '.config', 'opencode', 'skills', 'frontmatter-toggle');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, '---\nname: FM\ndescription: x\nmetadata:\n  opencode/autoinvoke: false\n---\n\nSteps\n');

  let res = await call('/api/skills');
  let skill = res.json.skills.find((entry) => entry.id === 'frontmatter-toggle');
  assert.equal(skill.autoinvoke, false);

  res = await call('/api/skills/frontmatter-toggle/hidden', { method: 'POST', body: { profile: 'default', hidden: false } });
  assert.equal(res.status, 200);
  assert.equal(res.json.hidden, false);
  assert.equal(res.json.autoinvoke, true);
  assert.match(fs.readFileSync(file, 'utf8'), /opencode\/autoinvoke: true/);
  assert.match(fs.readFileSync(file, 'utf8'), /disable-model-invocation: false/);
  res = await call('/api/skills');
  skill = res.json.skills.find((entry) => entry.id === 'frontmatter-toggle');
  assert.equal(skill.autoinvoke, true);
  assert.equal(skill.enabled, true);

  res = await call('/api/skills/frontmatter-toggle/hidden', { method: 'POST', body: { profile: 'default', hidden: true } });
  assert.equal(res.status, 200);
  assert.equal(res.json.hidden, true);
  assert.match(fs.readFileSync(file, 'utf8'), /disable-model-invocation: true/);
  assert.match(fs.readFileSync(file, 'utf8'), /opencode\/autoinvoke: false/);
  res = await call('/api/skills');
  assert.equal(res.json.skills.find((entry) => entry.id === 'frontmatter-toggle').autoinvoke, false);

  const bad = await call('/api/skills/frontmatter-toggle/hidden', { method: 'POST', body: { profile: 'default', hidden: 'nope' } });
  assert.equal(bad.status, 400);
  const missing = await call('/api/skills/nope/hidden', { method: 'POST', body: { profile: 'default', hidden: true } });
  assert.equal(missing.status, 404);
});

test('MCP endpoints add, toggle, edit and delete', async () => {
  let res = await call('/api/mcp', {
    method: 'POST',
    body: { profile: 'default', name: 'playwright', config: { type: 'local', command: ['npx', '@playwright/mcp'] } },
  });
  assert.equal(res.status, 200);
  res = await call('/api/mcp');
  assert.equal(res.json.servers.length, 1);
  assert.equal(res.json.servers[0].enabled, true);

  res = await call('/api/mcp/playwright/toggle', { method: 'POST', body: { profile: 'default' } });
  assert.equal(res.json.enabled, false);
  res = await call('/api/mcp/playwright', { method: 'PUT', body: { profile: 'default', config: { type: 'local', command: ['npx', '@playwright/mcp'], timeout: 5000 } } });
  assert.equal(res.status, 200);
  res = await call('/api/mcp');
  assert.equal(res.json.servers[0].config.timeout, 5000);

  res = await call('/api/mcp/playwright', { method: 'DELETE' });
  assert.equal(res.status, 200);
  res = await call('/api/mcp');
  assert.equal(res.json.servers.length, 0);

  const invalid = await call('/api/mcp', { method: 'POST', body: { name: 'bad', config: { type: 'local' } } });
  assert.equal(invalid.status, 400);
});

test('provider endpoints add, list, edit and delete custom providers', async () => {
  const beforeCount = (await call('/api/overview')).json.counts.providers;
  const provider = {
    name: 'Acme',
    env: ['ACME_API_KEY'],
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: 'https://llm.acme.example/v1' },
    headers: { 'X-Gateway-Tenant': 'engineering' },
    models: { 'qwen3-coder': { name: 'Qwen 3 Coder', modelID: 'qwen3-coder-upstream', limit: { context: 128000, output: 8192 } } },
    discovery: { format: 'openai', path: '/v1/models' },
  };
  let res = await call('/api/providers', { method: 'POST', body: { profile: 'default', id: 'acme', config: provider } });
  assert.equal(res.status, 200);
  res = await call('/api/providers');
  assert.equal(res.status, 200);
  const acme = res.json.providers.find((entry) => entry.id === 'acme');
  assert.ok(acme);
  assert.equal(acme.name, 'Acme');
  assert.equal(acme.baseURL, 'https://llm.acme.example/v1');
  assert.deepEqual(acme.env, ['ACME_API_KEY']);
  assert.equal(acme.models[0].id, 'qwen3-coder');
  assert.equal(acme.models[0].modelID, 'qwen3-coder-upstream');
  assert.deepEqual(acme.models[0].limit, { context: 128000, output: 8192 });
  assert.equal(acme.discovery.format, 'openai');
  const overview = await call('/api/overview');
  assert.equal(overview.json.counts.providers, beforeCount + 1);

  res = await call('/api/providers/acme', {
    method: 'PUT',
    body: {
      profile: 'default',
      config: {
        ...provider,
        name: 'Acme Gateway',
        settings: { baseURL: 'https://llm.acme.example/v1?key=${ACME_API_KEY}' },
        headers: { Authorization: 'Bearer {env:ACME_API_KEY}' },
        models: { coder: { limit: { context: 64000, output: 4096 } } },
      },
    },
  });
  assert.equal(res.status, 200);
  res = await call('/api/providers');
  const updated = res.json.providers.find((entry) => entry.id === 'acme');
  assert.equal(updated.name, 'Acme Gateway');
  assert.deepEqual(updated.models.map((model) => model.id), ['coder']);
  assert.deepEqual(updated.models[0].limit, { context: 64000, output: 4096 });
  assert.equal(updated.config.headers.Authorization, 'Bearer {env:ACME_API_KEY}');
  assert.equal(updated.baseURL, 'https://llm.acme.example/v1?key=${ACME_API_KEY}');

  const badId = await call('/api/providers', { method: 'POST', body: { profile: 'default', id: 'bad/id', config: provider } });
  assert.equal(badId.status, 400);
  const badEnv = await call('/api/providers', { method: 'POST', body: { profile: 'default', id: 'bad-env', config: { env: 'NOT_A_LIST' } } });
  assert.equal(badEnv.status, 400);
  const badDiscovery = await call('/api/providers', { method: 'POST', body: { profile: 'default', id: 'bad-disc', config: { discovery: { format: 'nope' } } } });
  assert.equal(badDiscovery.status, 400);
  const badPath = await call('/api/providers', { method: 'POST', body: { profile: 'default', id: 'bad-path', config: { discovery: { format: 'openai', path: 'models' } } } });
  assert.equal(badPath.status, 400);
  const badHeaders = await call('/api/providers', { method: 'POST', body: { profile: 'default', id: 'bad-head', config: { headers: { X: 1 } } } });
  assert.equal(badHeaders.status, 400);

  res = await call('/api/providers/acme', { method: 'DELETE' });
  assert.equal(res.status, 200);
  res = await call('/api/providers');
  assert.equal(res.json.providers.some((entry) => entry.id === 'acme'), false);
  res = await call('/api/providers/acme', { method: 'DELETE' });
  assert.equal(res.status, 404);
});

test('server environment endpoints edit service.json env and keep managed keys', async () => {
  const serviceFile = path.join(home, '.config', 'opencode', 'service.json');
  fs.mkdirSync(path.dirname(serviceFile), { recursive: true });
  fs.writeFileSync(serviceFile, JSON.stringify({
    password: 'pw-abc',
    env: { XDG_CONFIG_HOME: path.join(home, 'xdg-cfg'), ACME_OLD: 'old' },
  }, null, 2) + '\n');
  try {
    let res = await call('/api/server-env');
    assert.equal(res.status, 200);
    assert.equal(res.json.exists, true);
    assert.equal(res.json.entries.find((entry) => entry.name === 'XDG_CONFIG_HOME').managed, true);
    assert.equal(res.json.entries.find((entry) => entry.name === 'ACME_OLD').managed, false);

    res = await call('/api/server-env', { method: 'PUT', body: { entries: [{ name: 'ACME_API_KEY', value: 'secret-1' }] } });
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    let saved = JSON.parse(fs.readFileSync(serviceFile, 'utf8'));
    assert.equal(saved.password, 'pw-abc');
    assert.equal(saved.env.ACME_API_KEY, 'secret-1');
    assert.equal(saved.env.XDG_CONFIG_HOME, path.join(home, 'xdg-cfg'));
    assert.equal('ACME_OLD' in saved.env, false);

    res = await call('/api/server-env/set', { method: 'POST', body: { name: 'ACME_API_KEY', value: 'secret-2' } });
    assert.equal(res.status, 200);
    saved = JSON.parse(fs.readFileSync(serviceFile, 'utf8'));
    assert.equal(saved.env.ACME_API_KEY, 'secret-2');
    assert.equal(saved.password, 'pw-abc');

    const managed = await call('/api/server-env', { method: 'PUT', body: { entries: [{ name: 'XDG_DATA_HOME', value: '/nope' }] } });
    assert.equal(managed.status, 400);
    const badValue = await call('/api/server-env/set', { method: 'POST', body: { name: 'ACME_API_KEY', value: 42 } });
    assert.equal(badValue.status, 400);
    const afterBad = JSON.parse(fs.readFileSync(serviceFile, 'utf8'));
    assert.equal(afterBad.env.ACME_API_KEY, 'secret-2');
  } finally {
    fs.rmSync(serviceFile, { force: true });
  }
});

test('plugin toggle uses v2 plugins directives', async () => {
  const cfg = await call('/api/config');
  await call('/api/config', {
    method: 'PATCH',
    body: { profile: 'default', expectedRevision: cfg.json.revision, ops: [{ op: 'set', path: ['plugins'], value: ['demo-plugin'] }] },
  });
  let res = await call('/api/plugins');
  assert.equal(res.json.native, true);
  let plugin = res.json.plugins.find((entry) => entry.id === 'demo-plugin');
  assert.equal(plugin.enabled, true);

  res = await call('/api/plugins/demo-plugin/toggle', { method: 'POST', body: { profile: 'default' } });
  assert.equal(res.json.enabled, false);
  const after = await call('/api/config');
  assert.deepEqual(after.json.config.plugins, ['demo-plugin', '-demo-plugin']);

  res = await call('/api/plugins/demo-plugin/toggle', { method: 'POST', body: { profile: 'default' } });
  assert.equal(res.json.enabled, true);
});

test('memory endpoints edit AGENTS.md globally and per project', async () => {
  const project = path.join(home, 'code', 'demo');
  fs.mkdirSync(project, { recursive: true });
  let res = await call(`/api/memory?project=${encodeURIComponent(project)}`);
  assert.equal(res.json.global.path, path.join(home, '.config', 'opencode', 'AGENTS.md'));
  assert.equal(res.json.project.path, path.join(project, 'AGENTS.md'));

  res = await call('/api/memory', { method: 'PUT', body: { profile: 'default', project, scope: 'global', content: '# Global\n' } });
  assert.equal(res.json.global.content, '# Global\n');
  res = await call('/api/memory', { method: 'PUT', body: { profile: 'default', project, scope: 'project', content: '# Project\n' } });
  assert.equal(res.json.project.content, '# Project\n');
  assert.equal(res.json.files.length, 2);
});

test('cli.json endpoints round trip and enforce revision', async () => {
  let res = await call('/api/cli-config');
  assert.equal(res.json.exists, false);
  const saved = await call('/api/cli-config', { method: 'PUT', body: { profile: 'default', content: '{"theme":"tokyonight"}', expectedRevision: null } });
  assert.equal(saved.status, 200);
  assert.equal(JSON.parse(saved.json.content).theme, 'tokyonight');
  const conflict = await call('/api/cli-config', { method: 'PUT', body: { profile: 'default', content: '{}', expectedRevision: null } });
  assert.equal(conflict.status, 409);
  const invalid = await call('/api/cli-config', { method: 'PUT', body: { profile: 'default', content: '{oops', expectedRevision: saved.json.revision } });
  assert.equal(invalid.status, 400);
});

test('profiles: new profiles have config, switching keeps working, delete guards', async () => {
  let res = await call('/api/profiles', { method: 'POST', body: { name: 'work' } });
  assert.equal(res.status, 201);
  res = await call('/api/profiles');
  assert.equal(res.json.profiles.some((p) => p.name === 'work' && p.hasConfig), true);
  assert.equal(res.json.desktopActive, 'default');
  assert.equal(res.json.desktop.profile, 'default');

  const boot = await call('/api/bootstrap');
  assert.equal(boot.json.desktop.profile, 'default');
  assert.equal(boot.json.desktop.service.registered, false);

  res = await call('/api/profiles/active', { method: 'POST', body: { name: 'work' } });
  assert.equal(res.status, 200);
  const boot2 = await call('/api/bootstrap');
  assert.equal(boot2.json.activeProfile, 'work');
  assert.match(boot2.json.activePaths.configDir, /opencode-config[\\/]profiles[\\/]work[\\/]config[\\/]opencode$/);
  const config = await call('/api/config?profile=work');
  assert.equal(config.status, 200);
  assert.equal(config.json.parseError, null);

  const delActive = await call('/api/profiles/work/delete', { method: 'POST', body: {} });
  assert.equal(delActive.status, 400);
  await call('/api/profiles/active', { method: 'POST', body: { name: 'default' } });
  const del = await call('/api/profiles/work/delete', { method: 'POST', body: {} });
  assert.equal(del.status, 200);
});

test('effective view reports project overrides and warnings', async () => {
  const project = path.join(home, 'code', 'override');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'opencode.jsonc'), JSON.stringify({ shell: '/project/bash', theme: 'dark' }));
  const overview = await call(`/api/overview?project=${encodeURIComponent(project)}`);
  assert.equal(overview.status, 200);
  assert.equal(overview.json.effective.overriddenKeys.some((item) => item.key === 'shell'), true);
  assert.equal(overview.json.effective.warnings.some((warning) => warning.includes('theme')), true);
  assert.equal(overview.json.effective.sources.some((source) => source.kind === 'project'), true);
});

test('agents: markdown toggle and edit', async () => {
  const dir = path.join(home, '.config', 'opencode', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'review.md'), '---\ndescription: Review code\nmode: subagent\n---\n\nReview carefully.\n');
  let res = await call('/api/agents');
  const agent = res.json.agents.find((entry) => entry.id === 'review');
  assert.equal(agent.disabled, false);

  res = await call('/api/agents/review/toggle', { method: 'POST', body: { profile: 'default' } });
  assert.equal(res.json.disabled, true);
  res = await call('/api/agents/review');
  assert.match(res.json.content, /disabled: true/);

  res = await call('/api/agents/review', { method: 'PUT', body: { profile: 'default', content: res.json.content + '\nExtra line\n' } });
  assert.equal(res.status, 200);
  assert.match(fs.readFileSync(path.join(dir, 'review.md'), 'utf8'), /Extra line/);
});

test('skill sources: manage external directories in config skills[]', async () => {
  const external = path.join(home, 'hermes', 'profiles', 'work', 'skills');
  fs.mkdirSync(path.join(external, 'hermes-export'), { recursive: true });
  fs.writeFileSync(path.join(external, 'hermes-export', 'SKILL.md'), '---\nname: Hermes Export\ndescription: Imported from Hermes\n---\n\nSteps\n');

  let res = await call('/api/skills');
  assert.equal(res.json.skills.some((skill) => skill.id === 'hermes-export'), false);
  assert.deepEqual(res.json.sources, []);

  res = await call('/api/skills/sources', { method: 'POST', body: { profile: 'default', project: '', entry: external } });
  assert.equal(res.status, 200);
  assert.equal(res.json.entry, external);
  assert.equal(res.json.sources.length, 1);
  assert.equal(res.json.sources[0].isDirectory, true);
  assert.equal(res.json.sources[0].count, 1);
  const cfg = await call('/api/config');
  assert.deepEqual(cfg.json.config.skills, [external]);

  res = await call('/api/skills');
  const migrated = res.json.skills.find((skill) => skill.id === 'hermes-export');
  assert.ok(migrated);
  assert.equal(migrated.scope, 'extra');
  assert.equal(migrated.source, 'skills config');
  assert.equal(res.json.sources.length, 1);

  const dup = await call('/api/skills/sources', { method: 'POST', body: { profile: 'default', project: '', entry: external } });
  assert.equal(dup.status, 409);
  const missing = await call('/api/skills/sources', { method: 'POST', body: { profile: 'default', project: '', entry: path.join(home, 'nope') } });
  assert.equal(missing.status, 400);

  res = await call('/api/skills/sources', { method: 'DELETE', body: { profile: 'default', entry: external } });
  assert.equal(res.status, 200);
  res = await call('/api/skills');
  assert.equal(res.json.sources.length, 0);
  assert.equal(res.json.skills.some((skill) => skill.id === 'hermes-export'), false);
  const afterCfg = await call('/api/config');
  assert.equal(Object.hasOwn(afterCfg.json.config, 'skills'), false);
  const missingDelete = await call('/api/skills/sources', { method: 'DELETE', body: { profile: 'default', entry: external } });
  assert.equal(missingDelete.status, 404);
});

test('profile server endpoints validate input and expose server status', async () => {
  const list = await call('/api/profiles');
  assert.equal(list.status, 200);
  for (const profile of list.json.profiles) assert.equal(Object.hasOwn(profile, 'server'), true);
  assert.equal(Object.hasOwn(list.json, 'desktopShare'), true);
  assert.equal(list.json.desktopShare.running, false);
  const shareStatus = await call('/api/desktop-share');
  assert.equal(shareStatus.status, 200);
  assert.equal(shareStatus.json.running, false);
  const badShareStart = await call('/api/desktop-share/start', { method: 'POST', body: { port: 70000 } });
  assert.equal(badShareStart.status, 400);
  const stopShare = await call('/api/desktop-share/stop', { method: 'POST', body: {} });
  assert.equal(stopShare.status, 200);
  assert.equal(stopShare.json.running, false);
  const badAddress = await call('/api/desktop-share/addresses', { method: 'POST', body: { address: 'not-an-ip', enabled: false } });
  assert.equal(badAddress.status, 400);
  const loopbackAddress = await call('/api/desktop-share/addresses', { method: 'POST', body: { address: '127.0.0.1', enabled: false } });
  assert.equal(loopbackAddress.status, 400);
  const toggledOff = await call('/api/desktop-share/addresses', { method: 'POST', body: { address: '203.0.113.9', enabled: false } });
  assert.equal(toggledOff.status, 200);
  assert.ok(toggledOff.json.disabledAddresses.includes('203.0.113.9'));
  const toggledOn = await call('/api/desktop-share/addresses', { method: 'POST', body: { address: '203.0.113.9', enabled: true } });
  assert.equal(toggledOn.status, 200);
  assert.equal(toggledOn.json.disabledAddresses.includes('203.0.113.9'), false);

  const missingStart = await call('/api/profiles/server/start', { method: 'POST', body: { name: 'missing' } });
  assert.equal(missingStart.status, 404);
  const missingStop = await call('/api/profiles/server/stop', { method: 'POST', body: { name: 'missing' } });
  assert.equal(missingStop.status, 404);
  const currentStart = await call('/api/profiles/server/start', { method: 'POST', body: { name: 'default' } });
  assert.equal(currentStart.status, 409);
  assert.match(currentStart.json.error, /already the local OpenCode Desktop service/);
  const badHostStart = await call('/api/profiles/server/start', { method: 'POST', body: { name: 'default', host: '192.168.1.5' } });
  assert.equal(badHostStart.status, 400);
  const missingHostProfile = await call('/api/profiles/server/host', { method: 'POST', body: { name: 'missing', host: '0.0.0.0' } });
  assert.equal(missingHostProfile.status, 404);
  const noopStop = await call('/api/profiles/server/stop', { method: 'POST', body: { name: 'default' } });
  assert.equal(noopStop.status, 200);
  assert.equal(noopStop.json.stopped, false);

  const created = await call('/api/profiles', { method: 'POST', body: { name: 'lan-pref' } });
  assert.equal(created.status, 201);
  const savedHost = await call('/api/profiles/server/host', { method: 'POST', body: { name: 'lan-pref', host: '0.0.0.0' } });
  assert.equal(savedHost.status, 200);
  assert.equal(savedHost.json.host, '0.0.0.0');
  const afterHost = await call('/api/profiles');
  assert.equal(afterHost.json.profiles.find((profile) => profile.name === 'lan-pref').serverHost, '0.0.0.0');
  const badHost = await call('/api/profiles/server/host', { method: 'POST', body: { name: 'lan-pref', host: 'example.com' } });
  assert.equal(badHost.status, 400);
  const badAddressBody = await call('/api/profiles/server/addresses', { method: 'POST', body: {} });
  assert.equal(badAddressBody.status, 400);
  const badProfileAddress = await call('/api/profiles/server/addresses', { method: 'POST', body: { name: 'lan-pref', address: 'not-an-ip', enabled: false } });
  assert.equal(badProfileAddress.status, 400);
  const noServerEntry = await call('/api/profiles/server/addresses', { method: 'POST', body: { name: 'lan-pref', address: '203.0.113.9', enabled: false } });
  assert.equal(noServerEntry.status, 404);
  await call('/api/profiles/lan-pref/delete', { method: 'POST', body: {} });
});

test('rejects cross-origin mutations and unknown API paths', async () => {
  const res = await call('/api/profiles/active', {
    method: 'POST',
    headers: { Origin: 'https://evil.example' },
    body: { name: 'default' },
  });
  assert.equal(res.status, 403);
  const missing = await call('/api/nope');
  assert.equal(missing.status, 404);
});

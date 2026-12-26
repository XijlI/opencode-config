import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readConfig, applyConfigOps } from '../src/config.mjs';
import { readMcpServers, mcpSetOps, mcpToggleOps, mcpRemoveOps } from '../src/mcp.mjs';
import { readProviders, providerSetOps, providerRemoveOps, validateProviderConfig } from '../src/providers.mjs';
import { listPlugins, pluginToggleOps, pluginEnabled } from '../src/plugins.mjs';
import { listAgents, agentToggleOps, toggleMarkdownAgent } from '../src/agents.mjs';
import { memoryInfo, saveMemory } from '../src/memory.mjs';
import { readCliConfig, writeCliConfig } from '../src/cli-config.mjs';
import { profilePaths } from '../src/paths.mjs';

let home;
let originalHome;
let originalUserProfile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-features-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const dir = profilePaths('default').configDir;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'opencode.jsonc'), '{\n  // my config\n  "shell": "/bin/bash"\n}\n');
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

test('MCP add/toggle/remove writes native mcp.servers and preserves comments', () => {
  let cfg = readConfig('default');
  const server = { type: 'local', command: ['npx', '-y', '@playwright/mcp'] };
  let next = applyConfigOps('default', mcpSetOps(cfg.config, 'playwright', server), cfg.revision);
  assert.deepEqual(next.config.mcp.servers.playwright, server);
  assert.match(next.content, /\/\/ my config/);
  cfg = readConfig('default');
  let list = readMcpServers(cfg.config);
  assert.equal(list.native, true);
  assert.equal(list.servers[0].enabled, true);
  next = applyConfigOps('default', mcpToggleOps(cfg.config, 'playwright', false), cfg.revision);
  assert.equal(next.config.mcp.servers.playwright.disabled, true);
  cfg = readConfig('default');
  next = applyConfigOps('default', mcpToggleOps(cfg.config, 'playwright', true), cfg.revision);
  assert.equal('disabled' in next.config.mcp.servers.playwright, false);
  cfg = readConfig('default');
  next = applyConfigOps('default', mcpRemoveOps(cfg.config, 'playwright'), cfg.revision);
  assert.deepEqual(next.config.mcp.servers, {});
});

test('custom provider ops preserve comments and validate fields', () => {
  let cfg = readConfig('default');
  const provider = {
    name: 'Acme',
    env: ['ACME_API_KEY'],
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: 'https://llm.acme.example/v1' },
    models: {
      'qwen3-coder': { name: 'Qwen 3 Coder', limit: { context: 128000, output: 8192 } },
    },
  };
  let next = applyConfigOps('default', providerSetOps(cfg.config, 'acme', provider), cfg.revision);
  assert.deepEqual(next.config.providers.acme, provider);
  assert.match(next.content, /\/\/ my config/);

  cfg = readConfig('default');
  const list = readProviders(cfg.config);
  assert.equal(list.providers.length, 1);
  assert.equal(list.providers[0].id, 'acme');
  assert.equal(list.providers[0].baseURL, 'https://llm.acme.example/v1');
  assert.equal(list.providers[0].models[0].id, 'qwen3-coder');
  assert.deepEqual(list.providers[0].models[0].limit, { context: 128000, output: 8192 });
  assert.equal(list.providers[0].discovery, null);
  assert.equal(readProviders({ providers: { broken: 'nope' } }).providers.length, 0);

  next = applyConfigOps('default', providerRemoveOps(cfg.config, 'acme'), cfg.revision);
  assert.deepEqual(next.config.providers, {});
  assert.throws(() => providerSetOps({}, 'bad/id', provider), (error) => error.statusCode === 400);
  assert.throws(() => validateProviderConfig({ env: 'KEY' }), (error) => error.statusCode === 400);
  assert.throws(() => validateProviderConfig({ settings: { baseURL: 5 } }), (error) => error.statusCode === 400);
  assert.throws(() => validateProviderConfig({ discovery: { format: 'missing' } }), (error) => error.statusCode === 400);
  assert.throws(() => validateProviderConfig({ models: { coder: { disabled: 'yes' } } }), (error) => error.statusCode === 400);
  assert.throws(() => validateProviderConfig({ models: { coder: { limit: 'big' } } }), (error) => error.statusCode === 400);
  assert.throws(() => validateProviderConfig({ models: { coder: { limit: { context: '128000' } } } }), (error) => error.statusCode === 400);
  assert.throws(() => validateProviderConfig({ models: { coder: { limit: { output: 0 } } } }), (error) => error.statusCode === 400);
  assert.throws(() => validateProviderConfig({ models: { coder: { limit: { context: 1.5 } } } }), (error) => error.statusCode === 400);
  assert.doesNotThrow(() => validateProviderConfig({ models: { coder: { limit: { context: 128000, input: 120000, output: 8192 } } } }));
  assert.throws(() => providerRemoveOps({}, ''), (error) => error.statusCode === 400);
  assert.doesNotThrow(() => validateProviderConfig({}));
});

test('plugin directives toggle enabled state and local plugins are discovered', () => {
  assert.equal(pluginEnabled([], 'pkg'), true);
  assert.equal(pluginEnabled(['-pkg'], 'pkg'), false);
  assert.equal(pluginEnabled(['-*', 'pkg'], 'pkg'), true);
  assert.equal(pluginEnabled(['*', '-vendor.*', 'vendor.ok'], 'vendor.bad'), false);
  assert.equal(pluginEnabled(['*', '-vendor.*', 'vendor.ok'], 'vendor.ok'), true);

  const dir = profilePaths('default').configDir;
  fs.mkdirSync(path.join(dir, 'plugins', 'local-plugin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugins', 'local-plugin', 'index.js'), 'export default {}');
  const cfg = readConfig('default').config;
  const disabled = pluginToggleOps(cfg, 'pkg', true);
  assert.deepEqual(disabled.ops[0].value, ['-pkg']);
  assert.equal(disabled.enabled, false);
  const nextCfg = { ...cfg, plugins: ['pkg', '-other', '-pkg'] };
  const enabled = pluginToggleOps(nextCfg, 'pkg', false);
  assert.equal(enabled.enabled, true);
  const plugins = listPlugins({ configDir: dir, config: { plugins: ['pkg', '-pkg'] } });
  assert.equal(plugins.find((p) => p.id === 'pkg').enabled, false);
  assert.equal(plugins.find((p) => p.id === 'local-plugin').source, 'file');
});

test('agents: config and markdown toggles', () => {
  const dir = profilePaths('default').configDir;
  fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents', 'review.md'), '---\ndescription: Review code\nmode: subagent\n---\n\nReview carefully.\n');
  fs.writeFileSync(path.join(dir, 'opencode.jsonc'), JSON.stringify({ agents: { helper: { description: 'h', model: { providerID: 'p', model: 'm', variant: 'high' } } } }));
  const cfg = readConfig('default').config;
  const agents = listAgents({ configDir: dir, config: cfg });
  assert.equal(agents.find((a) => a.id === 'helper').model, 'p/m#high');
  assert.equal(agents.find((a) => a.id === 'review').source, 'markdown');
  let ops = agentToggleOps(cfg, 'helper', true);
  let next = applyConfigOps('default', ops, readConfig('default').revision);
  assert.equal(next.config.agents.helper.disabled, true);
  const review = agents.find((a) => a.id === 'review');
  toggleMarkdownAgent(review, true);
  assert.match(fs.readFileSync(path.join(dir, 'agents', 'review.md'), 'utf8'), /disabled: true/);
  const after = listAgents({ configDir: dir, config: readConfig('default').config });
  assert.equal(after.find((a) => a.id === 'review').disabled, true);
});

test('memory uses AGENTS.md, creates it on save, and reports files', () => {
  const dir = profilePaths('default').configDir;
  const projectDir = path.join(home, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  let info = memoryInfo({ configDir: dir, projectDir });
  assert.equal(info.global.path, path.join(dir, 'AGENTS.md'));
  assert.equal(info.global.exists, false);
  info = saveMemory({ configDir: dir, projectDir, scope: 'global', content: '# Global rules' });
  assert.equal(info.global.exists, true);
  assert.equal(info.global.content.trim(), '# Global rules');
  info = saveMemory({ configDir: dir, projectDir, scope: 'project', content: '# Project rules' });
  assert.equal(info.project.path, path.join(projectDir, 'AGENTS.md'));
  assert.equal(info.project.content.trim(), '# Project rules');
  assert.equal(info.files.length, 2);
});

test('cli.json read/write validates JSON and revision', () => {
  const dir = profilePaths('default').configDir;
  const initial = readCliConfig(dir);
  assert.equal(initial.exists, false);
  const saved = writeCliConfig(dir, '{\n  "theme": "tokyonight"\n}\n', initial.revision);
  assert.equal(saved.exists, true);
  assert.equal(JSON.parse(saved.content).theme, 'tokyonight');
  assert.throws(() => writeCliConfig(dir, '{}', initial.revision), (error) => error.statusCode === 409);
  assert.throws(() => writeCliConfig(dir, 'not json', saved.revision), /Invalid JSON/);
});

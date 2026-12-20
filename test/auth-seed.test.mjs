import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedProfileAuth } from '../src/opencode.mjs';
import { profilePaths } from '../src/paths.mjs';

let home;
let originalHome;
let originalUserProfile;
let originalSkipSeed;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  originalSkipSeed = process.env.OPENCODE_CONFIG_SKIP_AUTH_SEED;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-auth-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.OPENCODE_CONFIG_SKIP_AUTH_SEED = '0';
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  if (originalSkipSeed === undefined) delete process.env.OPENCODE_CONFIG_SKIP_AUTH_SEED; else process.env.OPENCODE_CONFIG_SKIP_AUTH_SEED = originalSkipSeed;
  fs.rmSync(home, { recursive: true, force: true });
});

function fakeRunner(calls, tempRef) {
  return async (args, options) => {
    calls.push({ args, env: options.env });
    if (args[0] === 'auth' && args[1] === 'export') {
      return { ok: true, stdout: JSON.stringify([{ provider: 'example', key: 'secret-value' }]), stderr: '' };
    }
    if (args[0] === 'auth' && args[1] === 'import') {
      tempRef.file = args[3];
      tempRef.existsDuringImport = fs.existsSync(args[3]);
      tempRef.content = fs.readFileSync(args[3], 'utf8');
      return { ok: true, stdout: '', stderr: 'Imported 1 credential\n' };
    }
    return { ok: false, stdout: '', stderr: 'unexpected command' };
  };
}

test('seedProfileAuth exports from the source profile and imports into the target profile', async () => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, OPENCODE_CONFIG_SKIP_AUTH_SEED: '0' };
  const calls = [];
  const tempRef = {};
  const result = await seedProfileAuth('target', { from: 'work', env, run: fakeRunner(calls, tempRef) });

  assert.equal(result.seeded, true);
  assert.equal(result.from, 'work');
  assert.equal(result.count, 1);
  assert.equal(result.imported, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ['auth', 'export']);
  assert.equal(calls[0].env.XDG_CONFIG_HOME, profilePaths('work', env).configHome);
  assert.equal(calls[0].env.XDG_DATA_HOME, profilePaths('work', env).dataHome);
  assert.deepEqual(calls[1].args.slice(0, 3), ['auth', 'import', '--standalone']);
  assert.equal(calls[1].env.XDG_CONFIG_HOME, profilePaths('target', env).configHome);
  assert.equal(tempRef.existsDuringImport, true);
  assert.equal(JSON.parse(tempRef.content)[0].key, 'secret-value');
  assert.equal(fs.existsSync(tempRef.file), false);
  assert.equal(fs.existsSync(path.dirname(tempRef.file)), false);
  // Temp credentials must not be written into the app's own config directory.
  assert.equal(path.resolve(tempRef.file).startsWith(path.resolve(home, '.config')), false);
});

test('seedProfileAuth with from=default uses the default environment', async () => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, OPENCODE_CONFIG_SKIP_AUTH_SEED: '0' };
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DATA_HOME;
  delete env.XDG_STATE_HOME;
  delete env.XDG_CACHE_HOME;
  const calls = [];
  const result = await seedProfileAuth('target', { env, run: fakeRunner(calls, {}) });
  assert.equal(result.seeded, true);
  assert.equal(result.from, 'default');
  assert.equal(calls[0].env.XDG_CONFIG_HOME, undefined);
  assert.equal(calls[1].env.XDG_CONFIG_HOME, profilePaths('target', env).configHome);
});

test('seedProfileAuth skips default targets, self-seeding and disabled seeding', async () => {
  const run = async () => { throw new Error('must not run'); };
  const env = { ...process.env, HOME: home, USERPROFILE: home, OPENCODE_CONFIG_SKIP_AUTH_SEED: '0' };
  const mine = await seedProfileAuth('work', { from: 'work', env, run });
  assert.equal(mine.skipped, true);
  const target = await seedProfileAuth('default', { from: 'work', env, run });
  assert.equal(target.skipped, true);
  const disabled = await seedProfileAuth('target', { env: { ...env, OPENCODE_CONFIG_SKIP_AUTH_SEED: '1' }, run });
  assert.equal(disabled.skipped, true);
  const noCreds = await seedProfileAuth('target', {
    from: 'work', env, run: async () => ({ ok: true, stdout: '[]', stderr: '' }),
  });
  assert.equal(noCreds.seeded, false);
  assert.equal(noCreds.count, 0);
});

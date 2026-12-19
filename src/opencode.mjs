import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { homeDir, profileEnv, profileNameOk } from './paths.mjs';

const execFileAsync = promisify(execFile);

export function resolveOpencodeBin() {
  if (process.env.OPENCODE_BIN) return process.env.OPENCODE_BIN;
  if (process.platform === 'win32') {
    const exe = path.join(process.env.APPDATA || homeDir(), 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe');
    if (fs.existsSync(exe)) return exe;
    return 'opencode.cmd';
  }
  return 'opencode';
}

const opencodeBin = resolveOpencodeBin;

function envFor(profile) {
  return { ...process.env, ...profileEnv(profile) };
}

export async function opencodeVersion(profile = 'default') {
  try {
    const { stdout } = await execFileAsync(opencodeBin(), ['--version'], {
      env: envFor(profile), timeout: 10_000, windowsHide: true,
    });
    return stdout.trim().split(/\r?\n/).pop()?.replace(/^.*?\bv/, 'v') || stdout.trim();
  } catch {
    return null;
  }
}

/** Run the OpenCode CLI and capture output without throwing on non-zero exit. */
export async function runOpencode(args, { env = process.env, cwd = homeDir(), timeout = 30_000 } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(resolveOpencodeBin(), args, {
      env, cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    });
    return { ok: true, code: 0, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (error) {
    return {
      ok: false,
      code: typeof error?.code === 'number' ? error.code : 1,
      killed: Boolean(error?.killed),
      stdout: error?.stdout?.toString?.() ?? '',
      stderr: error?.stderr?.toString?.() || error?.message || 'OpenCode command failed',
    };
  }
}

/**
 * Copy stored credentials from one profile into an isolated profile using
 * `opencode auth export` + `opencode auth import --standalone`. Best-effort and idempotent.
 * `from` is the profile to export from (the profile currently in use); it defaults to `default`.
 */
export async function seedProfileAuth(name, { from = 'default', env = process.env, run = runOpencode } = {}) {
  if (name === 'default') return { seeded: false, skipped: true, reason: 'default profile' };
  if (env.OPENCODE_CONFIG_SKIP_AUTH_SEED === '1') return { seeded: false, skipped: true, reason: 'disabled by env' };
  if (from !== 'default' && !profileNameOk(from)) return { seeded: false, reason: 'invalid source profile' };
  if (from === name) return { seeded: false, skipped: true, reason: 'same profile' };
  const sourceEnv = from === 'default' ? env : { ...env, ...profileEnv(from, env) };
  const exported = await run(['auth', 'export'], { env: sourceEnv, timeout: 20_000 });
  if (!exported.ok) return { seeded: false, from, reason: exported.stderr.trim() || 'auth export failed' };
  let credentials;
  try { credentials = JSON.parse(exported.stdout); } catch { return { seeded: false, from, reason: 'auth export did not return JSON' }; }
  if (!Array.isArray(credentials) || credentials.length === 0) {
    return { seeded: false, from, reason: 'no stored credentials to copy', count: 0 };
  }
  // Keep the exported credentials in a private per-user temp directory that is removed even on failure.
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-auth-seed-'));
  const tempFile = path.join(tempDir, 'auth.json');
  try {
    fs.writeFileSync(tempFile, exported.stdout, { encoding: 'utf8', mode: 0o600 });
    const imported = await run(['auth', 'import', '--standalone', tempFile], {
      env: { ...env, ...profileEnv(name, env) },
      timeout: 60_000,
    });
    if (!imported.ok) return { seeded: false, from, reason: imported.stderr.trim() || 'auth import failed' };
    const match = imported.stderr.match(/Imported (\d+)/i);
    return { seeded: true, from, count: credentials.length, imported: match ? Number(match[1]) : credentials.length };
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  }
}

/** Ask a real OpenCode process which config sources it resolves (uses --standalone for a private server). */
export async function verifyWithOpenCode({ profile = 'default', projectDir = null }) {
  const cwd = projectDir && path.resolve(projectDir);
  try {
    const { stdout } = await execFileAsync(opencodeBin(), ['--standalone', 'debug', 'config'], {
      env: envFor(profile),
      cwd: cwd || homeDir(),
      timeout: 25_000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    const parsed = JSON.parse(stdout);
    const documents = Array.isArray(parsed) ? parsed : [];
    return {
      ok: true,
      sources: documents
        .filter((doc) => doc && typeof doc.path === 'string')
        .map((doc) => ({
          type: doc.type || 'document',
          path: doc.path,
          keys: doc.info && typeof doc.info === 'object' ? Object.keys(doc.info) : [],
          isDirectory: doc.type === 'directory',
        })),
    };
  } catch (error) {
    const detail = error?.stderr?.toString?.().trim?.() || error?.message || 'OpenCode check failed';
    return { ok: false, error: detail.split(/\r?\n/).slice(-6).join('\n') };
  }
}

function stripAnsi(text) {
  return String(text).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '');
}

function extractMarkdown(text) {
  const cleaned = stripAnsi(text).trim();
  const fenced = cleaned.match(/```(?:markdown|md)?\s*\n([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim() + '\n';
  const start = cleaned.indexOf('---');
  if (start > 0) return cleaned.slice(start).trim() + '\n';
  return cleaned + '\n';
}

/** Use the local OpenCode CLI to draft a SKILL.md. Returns the generated markdown. */
export async function authorSkillWithOpenCode({ profile = 'default', projectDir = null, prompt, model = null, id = null }) {
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    throw Object.assign(new Error('Describe what the skill should do'), { statusCode: 400 });
  }
  const args = ['run', '--standalone'];
  if (model && typeof model === 'string') args.push('--model', model.trim());
  const message = [
    'Write a single OpenCode skill file in Markdown. Output ONLY the file content, no explanation and no code fence.',
    'It must start with YAML frontmatter containing name and description, then concise, actionable workflow instructions.',
    id ? `The skill id (directory name) is "${id}"; the frontmatter name is the display name.` : '',
    '',
    'Skill request:',
    prompt.trim(),
  ].filter(Boolean).join('\n');
  args.push(message);
  try {
    const { stdout } = await execFileAsync(opencodeBin(), args, {
      env: envFor(profile),
      cwd: projectDir && path.resolve(projectDir) || homeDir(),
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { content: extractMarkdown(stdout) };
  } catch (error) {
    const detail = error?.killed ? 'OpenCode timed out while drafting the skill.' : (error?.stderr?.toString?.().trim?.() || error?.message || 'OpenCode failed');
    throw Object.assign(new Error(stripAnsi(detail).split(/\r?\n/).slice(-8).join('\n')), { statusCode: 502 });
  }
}

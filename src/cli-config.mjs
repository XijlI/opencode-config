import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite } from './config.mjs';
import { parseJsoncStrict } from './jsonc.mjs';

export function cliConfigFile(configDir) {
  return path.join(configDir, 'cli.json');
}

function revisionOf(text) {
  return crypto.createHash('sha256').update(text ?? '').digest('hex');
}

export function readCliConfig(configDir) {
  const file = cliConfigFile(configDir);
  const exists = fs.existsSync(file);
  const content = exists ? fs.readFileSync(file, 'utf8') : '{}\n';
  return { file, exists, content, revision: exists ? revisionOf(content) : null };
}

export function writeCliConfig(configDir, content, expectedRevision) {
  if (typeof content !== 'string') throw Object.assign(new Error('Content must be a string'), { statusCode: 400 });
  const current = readCliConfig(configDir);
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    throw Object.assign(new Error('cli.json changed on disk. Reload before saving.'), { statusCode: 409 });
  }
  let parsed;
  try { parsed = parseJsoncStrict(content); } catch (error) {
    throw Object.assign(new Error(error.message), { statusCode: 400 });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('cli.json must be a JSON object'), { statusCode: 400 });
  }
  atomicWrite(current.file, content.endsWith('\n') ? content : content + '\n');
  return readCliConfig(configDir);
}

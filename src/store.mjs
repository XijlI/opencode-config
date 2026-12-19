import fs from 'node:fs';
import path from 'node:path';
import { appDir, stateFile, DEFAULT_PROFILE, profileNameOk } from './paths.mjs';

export function readState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    const activeProfile = profileNameOk(parsed?.activeProfile) ? parsed.activeProfile : DEFAULT_PROFILE;
    const lastProject = typeof parsed?.lastProject === 'string' ? parsed.lastProject : '';
    return { activeProfile, lastProject };
  } catch {
    return { activeProfile: DEFAULT_PROFILE, lastProject: '' };
  }
}

export function writeState(patch) {
  const next = { ...readState(), ...patch };
  fs.mkdirSync(appDir(), { recursive: true });
  const tmp = path.join(appDir(), `.state.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, stateFile());
  return next;
}

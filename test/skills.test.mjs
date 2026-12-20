import './isolate-env.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverSkills, readSkill, writeSkill, deleteSkill, setSkillHidden, addSkillSource, listSkillSources, skillSourceAddOps, skillSourceRemoveOps } from '../src/skills.mjs';

let home;
let originalHome;
let originalUserProfile;

beforeEach(() => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-config-skills-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

test('discovers v2 locations, flat files, nested packages and block-scalar descriptions', () => {
  const configDir = path.join(home, '.config', 'opencode');
  const projectDir = path.join(home, 'project');
  write(path.join(home, '.agents', 'skills', 'grill', 'SKILL.md'), '---\nname: Grill\ndescription: >-\n  Ask hard\n  questions.\ndisable-model-invocation: true\n---\n\nBody');
  write(path.join(home, '.claude', 'skills', 'flat-skill.md'), '---\nname: Flat\ndescription: Flat file skill\n---\n\nBody');
  write(path.join(home, '.agents', 'skills', 'pack', 'nested', 'deep', 'SKILL.md'), '---\nname: Deep\ndescription: Nested skill\n---\n');
  // global skills override ~/.agents for the same id
  write(path.join(configDir, 'skills', 'grill', 'SKILL.md'), '---\nname: Grill Override\ndescription: Global wins\n---\n');
  // project skills
  write(path.join(projectDir, '.opencode', 'skills', 'proj', 'SKILL.md'), '---\nname: Project Skill\ndescription: From project\n---\n');
  // explicit extra source, relative to project
  write(path.join(projectDir, 'team-skills', 'extra', 'SKILL.md'), '---\nname: Extra\ndescription: Explicit source\n---\n');
  // hidden and node_modules are skipped
  write(path.join(configDir, 'skills', '.hidden', 'SKILL.md'), '---\ndescription: hidden\n---\n');
  write(path.join(configDir, 'skills', 'node_modules', 'pkg', 'SKILL.md'), '---\ndescription: dep\n---\n');

  const config = {
    skills: ['./team-skills'],
    permissions: [{ action: 'skill', resource: 'proj', effect: 'deny' }],
  };
  const skills = discoverSkills({ configDir, projectDir, config });
  const byId = Object.fromEntries(skills.map((skill) => [skill.id, skill]));

  for (const id of ['deep', 'extra', 'flat-skill', 'grill', 'proj']) {
    assert.ok(byId[id], `expected discovered skill ${id}`);
  }
  assert.equal(Object.keys(byId).some((id) => id === '.hidden' || id === 'pkg'), false);
  assert.equal(byId.grill.name, 'Grill Override');
  assert.equal(byId.grill.source, 'global skills');
  assert.equal(byId['flat-skill'].kind, 'file');
  assert.equal(byId['flat-skill'].description, 'Flat file skill');
  assert.equal(byId.deep.source, '~/.agents/skills');
  assert.equal(byId.proj.enabled, false);
  assert.equal(byId.proj.advertised, false);
  assert.equal(byId.extra.scope, 'extra');
  assert.equal(byId.extra.description, 'Explicit source');
});

test('multi-line block description and metadata autoinvoke parsing', () => {
  const configDir = path.join(home, '.config', 'opencode');
  write(path.join(configDir, 'skills', 'hidden-one', 'SKILL.md'),
    '---\nname: Hidden\ndescription: |\n  Line one\n  Line two\nmetadata:\n  opencode/autoinvoke: false\n  nested:\n    ignored: yes\n---\nBody');
  const [skill] = discoverSkills({ configDir, config: {} });
  assert.equal(skill.description, 'Line one\nLine two');
  assert.equal(skill.autoinvoke, false);
  assert.equal(skill.advertised, false);
  assert.equal(skill.enabled, true);
});

test('setSkillHidden edits frontmatter and handles metadata autoinvoke override', () => {
  const configDir = path.join(home, '.config', 'opencode');
  const config = {};
  const file = path.join(configDir, 'skills', 'toggle-me', 'SKILL.md');
  write(file, '---\nname: Toggle Me\ndescription: x\n---\n\nBody\n');

  setSkillHidden({ configDir, config, id: 'toggle-me', hidden: true });
  let skill = discoverSkills({ configDir, config }).find((entry) => entry.id === 'toggle-me');
  assert.equal(skill.autoinvoke, false);
  assert.match(fs.readFileSync(file, 'utf8'), /disable-model-invocation: true/);

  setSkillHidden({ configDir, config, id: 'toggle-me', hidden: false });
  skill = discoverSkills({ configDir, config }).find((entry) => entry.id === 'toggle-me');
  assert.equal(skill.autoinvoke, true);
  assert.match(fs.readFileSync(file, 'utf8'), /disable-model-invocation: false/);

  const metaFile = path.join(configDir, 'skills', 'meta-hidden', 'SKILL.md');
  write(metaFile, '---\nname: Meta\ndescription: y\nmetadata:\n  opencode/autoinvoke: false\n  version: 1\n---\n\nBody\n');
  setSkillHidden({ configDir, config, id: 'meta-hidden', hidden: false });
  skill = discoverSkills({ configDir, config }).find((entry) => entry.id === 'meta-hidden');
  assert.equal(skill.autoinvoke, true);
  const metaContent = fs.readFileSync(metaFile, 'utf8');
  assert.match(metaContent, /opencode\/autoinvoke: true/);
  assert.match(metaContent, /version: 1/);
  assert.match(metaContent, /Body/);

  const plainFile = path.join(configDir, 'skills', 'plain', 'SKILL.md');
  write(plainFile, '# Plain\n\nBody\n');
  setSkillHidden({ configDir, config, id: 'plain', hidden: true });
  assert.match(fs.readFileSync(plainFile, 'utf8'), /^---\ndisable-model-invocation: true\n---\n/);
  assert.equal(discoverSkills({ configDir, config }).find((entry) => entry.id === 'plain').autoinvoke, false);

  assert.throws(() => setSkillHidden({ configDir, config, id: 'missing', hidden: true }), (error) => error.statusCode === 404);
  assert.throws(() => setSkillHidden({ configDir, config, id: 'toggle-me', hidden: 'yes' }), (error) => error.statusCode === 400);
});

test('external skill sources: config skills[] entries are listed, validated and edited', () => {
  const configDir = path.join(home, '.config', 'opencode');
  const external = path.join(home, '.hermes', 'profiles', 'work', 'skills');
  write(path.join(external, 'hermes-export', 'SKILL.md'), '---\nname: Hermes Export\ndescription: Imported from Hermes\n---\n\nSteps\n');
  write(path.join(external, 'flat-extra.md'), '---\nname: Flat Extra\ndescription: Flat file\n---\n\nBody\n');
  const fileNotDir = path.join(home, 'not-a-dir.txt');
  write(fileNotDir, 'x');

  // Discovery picks up skills from an explicit source root.
  let config = { skills: ['~/.hermes/profiles/work/skills'] };
  let sources = listSkillSources({ configDir, config });
  assert.equal(sources.length, 1);
  assert.equal(sources[0].kind, 'dir');
  assert.equal(sources[0].path, external);
  assert.equal(sources[0].isDirectory, true);
  assert.equal(sources[0].count, 2);
  let skills = discoverSkills({ configDir, config });
  assert.equal(skills.find((skill) => skill.id === 'hermes-export').scope, 'extra');
  assert.ok(skills.find((skill) => skill.id === 'flat-extra'));

  // Missing paths and files are reported without throwing.
  sources = listSkillSources({ configDir, config: { skills: [path.join(home, 'gone'), fileNotDir] } });
  assert.equal(sources[0].exists, false);
  assert.equal(sources[0].count, 0);
  assert.equal(sources[1].exists, true);
  assert.equal(sources[1].isDirectory, false);

  // addSkillSource validates, trims and rejects duplicates by resolved path.
  const added = addSkillSource({ configDir, config: {}, entry: `  ~/.hermes/profiles/work/skills  ` });
  assert.equal(added.entry, '~/.hermes/profiles/work/skills');
  assert.equal(added.kind, 'dir');
  assert.equal(added.path, external);
  assert.ok(skillSourceAddOps({}, added.entry)[0].value.includes(added.entry));
  config = { skills: [added.entry] };
  assert.throws(() => addSkillSource({ configDir, config, entry: external }), (error) => error.statusCode === 409);
  assert.throws(
    () => addSkillSource({ configDir, config, entry: path.join(home, '.hermes', 'profiles', 'work', 'skills') }),
    (error) => error.statusCode === 409,
  );
  assert.throws(() => addSkillSource({ configDir, config, entry: path.join(home, 'missing') }), (error) => error.statusCode === 400);
  assert.throws(() => addSkillSource({ configDir, config, entry: fileNotDir }), (error) => error.statusCode === 400);
  assert.throws(() => addSkillSource({ configDir, config, entry: '   ' }), (error) => error.statusCode === 400);

  // HTTP catalogs are accepted as-is.
  const catalog = addSkillSource({ configDir, config, entry: 'https://example.com/skills/' });
  assert.equal(catalog.kind, 'url');
  assert.equal(catalog.url, 'https://example.com/skills/');
  assert.throws(() => addSkillSource({ configDir, config, entry: 'ftp://example.com/skills' }), (error) => error.statusCode === 400);
  assert.equal(listSkillSources({ configDir, config: { skills: ['https://example.com/skills/'] } })[0].kind, 'url');

  // Add/remove ops rewrite the config skills array and clean up when empty.
  assert.deepEqual(skillSourceAddOps({ skills: ['a'] }, 'b'), [{ op: 'set', path: ['skills'], value: ['a', 'b'] }]);
  assert.deepEqual(skillSourceRemoveOps({ skills: ['a', 'b'] }, 'a'), [{ op: 'set', path: ['skills'], value: ['b'] }]);
  assert.deepEqual(skillSourceRemoveOps({ skills: ['b'] }, 'b'), [{ op: 'remove', path: ['skills'] }]);
  assert.throws(() => skillSourceRemoveOps({ skills: ['b'] }, 'nope'), (error) => error.statusCode === 404);
});

test('skill read/write/delete works for existing and new skills', () => {
  const configDir = path.join(home, '.config', 'opencode');
  const projectDir = path.join(home, 'project');
  const config = {};
  const created = writeSkill({ configDir, projectDir, config, id: 'my-skill', content: '---\nname: Mine\ndescription: x\n---\n\nBody' });
  assert.equal(created.created, true);
  assert.equal(fs.existsSync(path.join(configDir, 'skills', 'my-skill', 'SKILL.md')), true);
  const read = readSkill({ configDir, projectDir, config, id: 'my-skill' });
  assert.match(read.content, /#? ?Body/);
  writeSkill({ configDir, projectDir, config, id: 'my-skill', content: '---\nname: Mine\ndescription: y\n---\n\nUpdated' });
  assert.match(readSkill({ configDir, projectDir, config, id: 'my-skill' }).content, /Updated/);
  deleteSkill({ configDir, projectDir, config, id: 'my-skill' });
  assert.equal(fs.existsSync(path.join(configDir, 'skills', 'my-skill')), false);
  assert.throws(() => writeSkill({ configDir, projectDir, config, id: '../evil', content: 'x' }), /Invalid skill id/);
});

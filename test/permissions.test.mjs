import './isolate-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wildcardMatch, evaluateRules, withToolEffect, withSkillEnabled, isSkillEnabled, configuredWildcardEffect,
} from '../src/permissions.mjs';

test('wildcard matching handles * and ? whole-value patterns', () => {
  assert.equal(wildcardMatch('*', 'anything/at/all'), true);
  assert.equal(wildcardMatch('*.env', 'secrets/prod.env'), true);
  assert.equal(wildcardMatch('*.env', 'secrets/prod.env.local'), false);
  assert.equal(wildcardMatch('git status *', 'git status --short'), true);
  assert.equal(wildcardMatch('git status *', 'git status'), true);
  assert.equal(wildcardMatch('git status *', 'git commit'), false);
  assert.equal(wildcardMatch('file?.txt', 'file1.txt'), true);
});

test('base policy applies: read allowed, .env files ask', () => {
  assert.equal(evaluateRules([], 'read', 'README.md'), 'allow');
  assert.equal(evaluateRules([], 'read', 'src/.env'), 'ask');
  assert.equal(evaluateRules([], 'read', 'src/.env.local'), 'ask');
  assert.equal(evaluateRules([], 'read', 'src/.env.example'), 'allow');
  assert.equal(evaluateRules([], 'shell', 'rm -rf /'), 'allow');
});

test('last matching rule wins and wildcard actions match', () => {
  const rules = [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'shell', resource: 'git status *', effect: 'allow' },
    { action: 'shell', resource: 'git push *', effect: 'deny' },
  ];
  assert.equal(evaluateRules(rules, 'shell', 'git status --short'), 'allow');
  assert.equal(evaluateRules(rules, 'shell', 'git push origin main'), 'deny');
  assert.equal(evaluateRules(rules, 'shell', 'npm test'), 'ask');
  assert.equal(evaluateRules([{ action: 'read', resource: '*.env', effect: 'deny' }], 'read', 'x/.env'), 'deny');
});

test('withToolEffect replaces the wildcard rule and default removes it', () => {
  const rules = [
    { action: 'shell', resource: 'git push *', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'ask' },
  ];
  const denied = withToolEffect(rules, 'shell', 'deny');
  assert.deepEqual(denied.filter((rule) => rule.action === 'shell'), [
    { action: 'shell', resource: 'git push *', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
  ]);
  assert.equal(configuredWildcardEffect(denied, 'shell'), 'deny');
  const cleared = withToolEffect(denied, 'shell', 'default');
  assert.equal(configuredWildcardEffect(cleared, 'shell'), null);
  assert.equal(cleared.some((rule) => rule.resource === 'git push *'), true);
});

test('skill toggles write a single ordered permission rule', () => {
  let rules = withSkillEnabled([], 'pdf-tools', false);
  assert.deepEqual(rules, [{ action: 'skill', resource: 'pdf-tools', effect: 'deny' }]);
  assert.equal(isSkillEnabled(rules, 'pdf-tools'), false);
  assert.equal(isSkillEnabled(rules, 'other'), true);
  rules = withSkillEnabled(rules, 'pdf-tools', true);
  assert.equal(isSkillEnabled(rules, 'pdf-tools'), true);
  assert.equal(rules.filter((rule) => rule.resource === 'pdf-tools').length, 1);
  // enabling beats a broad deny because the rule is appended last
  const broadDeny = [{ action: 'skill', resource: '*', effect: 'deny' }];
  rules = withSkillEnabled(broadDeny, 'pdf-tools', true);
  assert.equal(isSkillEnabled(rules, 'pdf-tools'), true);
  assert.equal(isSkillEnabled(rules, 'blocked'), false);
});

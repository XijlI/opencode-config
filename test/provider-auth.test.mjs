import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDER_ENV_VAR_RE,
  authPlaceholderVar,
  findManagedBearerHeader,
  readManagedQueryKey,
  removeManagedQueryKey,
  setQueryKeyParam,
} from '../public/provider-auth.js';

test('provider auth placeholders accept {env:NAME} and ${NAME}', () => {
  assert.equal(authPlaceholderVar('{env:ACME_API_KEY}'), 'ACME_API_KEY');
  assert.equal(authPlaceholderVar('${ACME_API_KEY}'), 'ACME_API_KEY');
  assert.equal(authPlaceholderVar('sk-plain'), null);
  assert.equal(authPlaceholderVar('${1BAD}'), null);
  assert.equal(PROVIDER_ENV_VAR_RE.test('ACME_API_KEY'), true);
  assert.equal(PROVIDER_ENV_VAR_RE.test('1BAD'), false);
});

test('managed bearer Authorization headers are detected without touching manual headers', () => {
  assert.deepEqual(
    findManagedBearerHeader({ Authorization: 'Bearer {env:ACME_API_KEY}' }),
    { key: 'Authorization', variable: 'ACME_API_KEY' },
  );
  assert.deepEqual(
    findManagedBearerHeader({ authorization: 'Bearer ${ACME_API_KEY}' }),
    { key: 'authorization', variable: 'ACME_API_KEY' },
  );
  assert.equal(findManagedBearerHeader({ Authorization: 'Bearer sk-live-secret' }), null);
  assert.equal(findManagedBearerHeader({ 'X-Gateway-Tenant': 'engineering' }), null);
  assert.equal(findManagedBearerHeader(null), null);
});

test('managed ?key= query parameter is added, read and removed without encoding placeholders', () => {
  assert.equal(readManagedQueryKey('https://llm.example/v1?key=${ACME_API_KEY}'), 'ACME_API_KEY');
  assert.equal(readManagedQueryKey('https://llm.example/v1?foo=1&key={env:ACME_API_KEY}'), 'ACME_API_KEY');
  assert.equal(readManagedQueryKey('https://llm.example/v1?key=literal'), null);
  assert.equal(readManagedQueryKey('https://llm.example/v1'), null);

  assert.equal(
    setQueryKeyParam('https://llm.example/v1', '${ACME_API_KEY}'),
    'https://llm.example/v1?key=${ACME_API_KEY}',
  );
  assert.equal(
    setQueryKeyParam('https://llm.example/v1?foo=1&key=old', '${ACME_API_KEY}'),
    'https://llm.example/v1?foo=1&key=${ACME_API_KEY}',
  );
  assert.equal(
    setQueryKeyParam('https://llm.example/v1?foo=1#frag', '${ACME_API_KEY}'),
    'https://llm.example/v1?foo=1&key=${ACME_API_KEY}#frag',
  );

  assert.equal(
    removeManagedQueryKey('https://llm.example/v1?foo=1&key=${ACME_API_KEY}'),
    'https://llm.example/v1?foo=1',
  );
  assert.equal(
    removeManagedQueryKey('https://llm.example/v1?key={env:ACME_API_KEY}#frag'),
    'https://llm.example/v1#frag',
  );
  assert.equal(
    removeManagedQueryKey('https://llm.example/v1?key=literal'),
    'https://llm.example/v1?key=literal',
  );
});

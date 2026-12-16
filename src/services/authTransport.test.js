import assert from 'node:assert/strict';
import test from 'node:test';
import { createServerAuthRequest, isValidServerSessionToken } from './authTransport.js';

test('server authentication uses a bounded body token and never sends browser credentials', () => {
  const options = createServerAuthRequest('session', {}, 'signed.token');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(options.body), { action: 'session', sessionToken: 'signed.token' });
});

test('rejects malformed or oversized saved session values before they reach the network', () => {
  assert.equal(isValidServerSessionToken('signed.token'), true);
  assert.equal(isValidServerSessionToken('not-a-session'), false);
  assert.equal(isValidServerSessionToken(`${'a'.repeat(5000)}.token`), false);
  const options = createServerAuthRequest('session', {}, `${'a'.repeat(5000)}.token`);
  assert.deepEqual(JSON.parse(options.body), { action: 'session' });
});

test('a legacy profile-bearing signed token is eligible only for the renewal body', () => {
  const payload = Buffer.from(JSON.stringify({ uid: 'alice', photoURL: 'x'.repeat(5000) })).toString('base64url');
  const token = payload + '.' + 'a'.repeat(43);
  assert.equal(isValidServerSessionToken(token), false);
  const options = createServerAuthRequest('session', {}, token);
  assert.equal(JSON.parse(options.body).sessionToken, token);
  assert.equal(options.headers.Authorization, undefined);
  assert.equal(JSON.parse(createServerAuthRequest('login', {}, token).body).sessionToken, undefined);
  const tooLarge = 'eyJ' + 'a'.repeat(1024 * 1024) + '.' + 'z'.repeat(43);
  assert.equal(JSON.parse(createServerAuthRequest('session', {}, tooLarge).body).sessionToken, undefined);
});

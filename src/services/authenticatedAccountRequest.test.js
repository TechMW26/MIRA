import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticatedAccountRequest, resolveAccountUid } from './authenticatedAccountRequest.js';
import { SERVER_SESSION_KEY, readRememberedUser, saveServerSession } from './authSessionStore.js';

const request = { endpoint: '/api/analyze', uid: 'alice', fields: { accountId: 'alice', images: ['test image'] },
  bearer: true, signInError: 'Please sign in.', unavailableError: 'Unavailable.' };
const oldToken = Buffer.from(JSON.stringify({ uid: 'alice', photoURL: 'x'.repeat(6000) })).toString('base64url') + '.' + 'a'.repeat(43);

function store() {
  const map = new Map();
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) };
  saveServerSession({ user: { uid: 'alice' }, token: oldToken }, storage);
  return storage;
}

test('parallel attachment requests exchange a legacy signed token once before sending private images', async () => {
  const storage = store(), calls = [];
  const dependencies = { storage, getAuth: async () => null, fetchImpl: async (url, init) => {
    calls.push(url);
    if (url === '/api/auth') {
      assert.deepEqual(JSON.parse(init.body), { action: 'session', sessionToken: oldToken });
      assert.equal(init.headers.Authorization, undefined);
      return Response.json({ token: 'short.token', user: { uid: 'alice' } });
    }
    assert.equal(init.headers.Authorization, 'Bearer short.token');
    assert.deepEqual(JSON.parse(init.body), request.fields);
    return Response.json({ result: 'ok' });
  } };
  await Promise.all([authenticatedAccountRequest(request, dependencies), authenticatedAccountRequest(request, dependencies)]);
  assert.deepEqual(calls, ['/api/auth', '/api/analyze', '/api/analyze']);
  assert.equal(storage.getItem(SERVER_SESSION_KEY), 'short.token');
});

test('a rejected legacy credential requires sign-in while retaining the account and withholding attachments', async () => {
  const storage = store();
  await assert.rejects(authenticatedAccountRequest(request, { storage, getAuth: async () => null,
    fetchImpl: async url => {
      assert.equal(url, '/api/auth');
      return Response.json({ error: 'Please sign in.' }, { status: 401 });
    },
  }), { status: 401 });
  assert.equal(storage.getItem(SERVER_SESSION_KEY), null);
  assert.equal(readRememberedUser(storage).uid, 'alice');
});

for (const status of [200, 401]) {
  test('a stale renewal response (' + status + ') cannot overwrite or invalidate a newer login', async () => {
    const storage = store();
    await assert.rejects(authenticatedAccountRequest(request, { storage, getAuth: async () => null,
      fetchImpl: async url => {
        assert.equal(url, '/api/auth');
        saveServerSession({ user: { uid: 'bob' }, token: 'bob.token' }, storage);
        return Response.json({ user: { uid: 'alice' }, token: 'alice.token' }, { status });
      },
    }), { code: 'auth/account-changed' });
    assert.equal(readRememberedUser(storage).uid, 'bob');
    assert.equal(storage.getItem(SERVER_SESSION_KEY), 'bob.token');
  });
}

test('a restored Firebase login works without a remembered profile, but conflicting identities are rejected', async () => {
  const auth = { currentUser: null, async authStateReady() { this.currentUser = { uid: 'alice', getIdToken: async () => 'firebase-token' }; } };
  const dependencies = { getAuth: async () => auth, readUser: () => null,
    fetchImpl: async (_url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer firebase-token');
      return Response.json({ result: 'ok' });
    } };
  assert.equal(await resolveAccountUid(dependencies), 'alice');
  await authenticatedAccountRequest(request, dependencies);
  await assert.rejects(resolveAccountUid({ ...dependencies, readUser: () => ({ uid: 'bob' }) }), { code: 'auth/account-changed' });
});

test('a new same-account login survives rejection of an older credential in flight', async () => {
  const storage = store();
  const urls = [];
  const result = await authenticatedAccountRequest(request, { storage, getAuth: async () => null,
    fetchImpl: async (url, init) => {
      urls.push(url);
      if (url === '/api/auth') {
        saveServerSession({ user: { uid: 'alice' }, token: 'new.token' }, storage);
        return Response.json({}, { status: 401 });
      }
      assert.equal(init.headers.Authorization, 'Bearer new.token');
      return Response.json({ result: 'ok' });
    },
  });
  assert.deepEqual(result, { result: 'ok' });
  assert.deepEqual(urls, ['/api/auth', '/api/analyze']);
  assert.equal(storage.getItem(SERVER_SESSION_KEY), 'new.token');
});

test('a server token verified for another user cannot authorize sending the attachment', async () => {
  const storage = store();
  await assert.rejects(authenticatedAccountRequest(request, { storage, getAuth: async () => null,
    fetchImpl: async url => {
      assert.equal(url, '/api/auth');
      return Response.json({ user: { uid: 'bob' }, token: 'bob.token' });
    },
  }), { code: 'auth/account-changed' });
  assert.equal(readRememberedUser(storage).uid, 'alice');
  assert.equal(storage.getItem(SERVER_SESSION_KEY), oldToken);
});

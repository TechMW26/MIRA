import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecentWrites, openRecord, readRecord, sealRecord, writeRecord } from './store.js';

test('a cold reader waits for a replica matching authoritative HEAD; mismatched versions are never returned', async () => {
  const secret = process.env.MIRA_AUTH_SECRET, blob = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.MIRA_AUTH_SECRET = 'fixture-only-secret-with-over-thirty-two-characters';
  process.env.BLOB_READ_WRITE_TOKEN = 'fixture-only';
  const path = 'scheduler/v1/accounts/test';
  try {
    // HEAD has moved to version 5. The first replica has 4, the next has 3.
    const returned = [4, 3, 5];
    const snapshot = await readRecord(path, {
      metadataFor: async () => ({ url: 'https://storage.example.test/' + path, etag: '"5"' }),
      read: async () => {
        const revision = returned.shift();
        return new Response(sealRecord(path, { revision }), { headers: { etag: '"' + revision + '"' } });
      },
      delay: async () => {},
    });
    assert.deepEqual(snapshot, { value: { revision: 5 }, etag: '"5"' });
    assert.equal(returned.length, 0);
    let attempts = 0;
    const recovered = await readRecord(path, {
      metadataFor: async () => ({ url: 'https://storage.example.test/' + path, etag: '"6"' }),
      read: async () => ++attempts===1 ? new Response(null,{status:503})
        : new Response(sealRecord(path,{revision:6}),{headers:{etag:'"6"'}}),
      delay: async () => {},
    });
    assert.equal(recovered.value.revision,6); assert.equal(attempts,2);
    assert.throws(() => openRecord(path, Buffer.alloc(40)), 'unauthenticated bytes cannot become a snapshot');
  } finally {
    if (secret === undefined) delete process.env.MIRA_AUTH_SECRET; else process.env.MIRA_AUTH_SECRET = secret;
    if (blob === undefined) delete process.env.BLOB_READ_WRITE_TOKEN; else process.env.BLOB_READ_WRITE_TOKEN = blob;
  }
});

test('large encrypted records request the original representation and never pass a weak validator to conditional writes', async () => {
  const savedSecret = process.env.MIRA_AUTH_SECRET, savedToken = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.MIRA_AUTH_SECRET = 'fixture-only-secret-with-over-thirty-two-characters';
  process.env.BLOB_READ_WRITE_TOKEN = 'fixture-only';
  const path = 'learning/v1/accounts/test';
  const record = { revision: 3, answer: 'example '.repeat(1024) };
  try {
    let calls = 0;
    const options = {
      metadataFor: async () => ({ url: 'https://storage.example.test/' + path, etag: '"3"' }),
      read: async (_url, init) => {
        assert.equal(new Headers(init.headers).get('accept-encoding'), 'identity');
        calls++;
        return new Response(sealRecord(path, record), { headers: { etag: calls === 1 ? 'W/"3"' : '"3"' } });
      },
      delay: async () => {}
    };
    assert.deepEqual(await readRecord(path, options), { value: record, etag: '"3"' });
    assert.equal(calls, 2);
    const weakOnly = async () => new Response(sealRecord(path, record), { headers: { etag: 'W/"3"' } });
    await assert.rejects(readRecord(path, { ...options, read: weakOnly }), /temporarily unavailable/);
  } finally {
    if (savedSecret === undefined) delete process.env.MIRA_AUTH_SECRET; else process.env.MIRA_AUTH_SECRET = savedSecret;
    if (savedToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN; else process.env.BLOB_READ_WRITE_TOKEN = savedToken;
  }
});


test('sealed write-through snapshots require a matching origin HEAD, and rejected CAS data is never cached', async () => {
  const savedKey = process.env.MIRA_AUTH_SECRET, savedToken = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.MIRA_AUTH_SECRET = 'fixture-only-secret-with-over-thirty-two-characters';
  process.env.BLOB_READ_WRITE_TOKEN = 'fixture-only';
  try {
    const path = 'learning/v1/accounts/synthetic';
    const cache = createRecentWrites();
    assert.equal(await writeRecord(path, { revision: 1 }, null, { cache, save: async () => ({ etag: '"one"' }) }), true);
    assert.equal(await writeRecord(path, { revision: 2 }, '"one"', { cache, save: async (_path, _bytes, options) => {
      assert.equal(options.ifMatch, '"one"');
      return { etag: '"two"' };
    } }), true);
    await assert.rejects(writeRecord(path, { revision: 3 }, '"two"', {
      cache, save: async () => { throw new Error('unavailable'); }
    }), /unavailable/);
    let tag = '"two"';
    const options = { cache, metadataFor: async () => ({ etag: tag, url: 'https://example.test/' + path }),
      read: assert.fail, delay: async () => {} };
    assert.deepEqual(await readRecord(path, options), { etag: '"two"', value: { revision: 2 } });
    tag = '"three"';
    const stale = () => new Response(sealRecord(path, { revision: 2 }), { headers: { etag: '"two"' } });
    await assert.rejects(readRecord(path, { ...options, read: stale }), /temporarily unavailable/);
    await assert.rejects(readRecord(path + '-other', { ...options, read: stale }), /temporarily unavailable/);
    assert.ok(Buffer.isBuffer(cache.get(path, '"two"')));
    assert.equal(cache.get(path, '"three"'), null);
  } finally {
    if (savedKey === undefined) delete process.env.MIRA_AUTH_SECRET; else process.env.MIRA_AUTH_SECRET = savedKey;
    if (savedToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN; else process.env.BLOB_READ_WRITE_TOKEN = savedToken;
  }
});

test('write-through snapshots expire and respect both byte and entry limits', () => {
  let time = 0;
  const cache = createRecentWrites({ maxEntries: 2, maxBytes: 6, ttlMs: 1000, now: () => time });
  const tag = '"strong"';
  cache.remember('a', tag, Buffer.alloc(2));
  cache.remember('b', tag, Buffer.alloc(2));
  cache.remember('c', tag, Buffer.alloc(2));
  assert.equal(cache.get('a', tag), null);
  assert.ok(cache.get('b', tag));
  cache.remember('d', tag, Buffer.alloc(5));
  assert.equal(cache.get('b', tag), null);
  assert.equal(cache.get('c', tag), null);
  assert.ok(cache.get('d', tag));
  cache.remember('e', tag, Buffer.alloc(8));
  assert.equal(cache.get('e', tag), null);
  cache.remember('f', 'W/"weak"', Buffer.alloc(1));
  assert.equal(cache.get('f', 'W/"weak"'), null);
  time += 1001;
  assert.equal(cache.get('d', tag), null);
});

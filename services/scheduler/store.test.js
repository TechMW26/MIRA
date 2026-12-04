import assert from 'node:assert/strict';
import test from 'node:test';
import { openRecord, readRecord, sealRecord } from './store.js';

test('a write between HEAD and GET returns the verified body and its own ETag; older replicas cannot replace it', async () => {
  const secret = process.env.MIRA_AUTH_SECRET, blob = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.MIRA_AUTH_SECRET = 'fixture-only-secret-with-over-thirty-two-characters';
  process.env.BLOB_READ_WRITE_TOKEN = 'fixture-only';
  const path = 'scheduler/v1/accounts/test';
  try {
    // HEAD has moved to version 5. The first replica has 4, the next has 3.
    const returned = [4, 3];
    const snapshot = await readRecord(path, {
      metadataFor: async () => ({ url: 'https://storage.example.test/' + path, etag: '"5"' }),
      read: async () => {
        const revision = returned.shift();
        return new Response(sealRecord(path, { revision }), { headers: { etag: '"' + revision + '"' } });
      },
      delay: async () => {},
    });
    assert.deepEqual(snapshot, { value: { revision: 4 }, etag: '"4"' });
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { allowsReferenceLookup, createReferenceLookupQueue, referenceShortfalls, shouldDiscoverReferences } from './referenceDiscovery.js';

const records = (kind, size) => Array.from({ length: size }, (_, index) => ({
  url: `https://example.org/${kind}/${index}`, title: `${kind} ${index}`,
}));
const question = { role: 'user', content: 'Research the company.' };
const gallery = { role: 'assistant', content: 'Company research.', media: { articles: records('articles', 10), galleryVersion: 2 } };

test('a saved article-only gallery automatically looks for both missing media types', () => {
  assert.deepEqual(referenceShortfalls(gallery.media), ['images', 'videos']);
  assert.equal(shouldDiscoverReferences(gallery, question), true);
  assert.equal(shouldDiscoverReferences({ ...gallery, media: { ...gallery.media, images: records('photos', 5), videos: records('videos', 4) } }, question), true);
  assert.equal(shouldDiscoverReferences({ ...gallery, media: { ...gallery.media, images: records('photos', 5), videos: records('videos', 5) } }, question), false);
});

test('completed short passes are durable, interrupted providers become eligible again after backoff', () => {
  assert.equal(shouldDiscoverReferences({ ...gallery, media: { ...gallery.media, discoveryVersion: 1 } }, question), false);
  const temporarilyShort = { ...gallery, media: { ...gallery.media, discoveryRetryAt: 1000 } };
  assert.equal(shouldDiscoverReferences(temporarilyShort, question, 999), false);
  assert.equal(shouldDiscoverReferences(temporarilyShort, question, 1000), true);
  assert.equal(allowsReferenceLookup(temporarilyShort, question), true);
});

test('only public research is automatically enriched and an explicit opt-out survives reload', () => {
  for (const flag of ['privateTalio', 'talioSealed', 'workspaceHistory', 'interrupted', 'recoveredLocally', 'isStreaming', 'localOnly', 'clarification']) {
    assert.equal(shouldDiscoverReferences({ ...gallery, [flag]: true }, question), false, flag);
  }
  for (const content of ['Do not browse.', 'Use only the existing sources.', 'Stay offline.', 'No web search.', 'Based on the cited findings only']) {
    assert.equal(allowsReferenceLookup(gallery, { ...question, content }), false, content);
  }
  assert.equal(allowsReferenceLookup({ ...gallery, referenceLookup: 'off' }, question), false);
  assert.equal(allowsReferenceLookup(gallery, { ...question, privateTalio: true }), false);
  assert.equal(shouldDiscoverReferences({ role: 'assistant', content: '[source](https://example.org)' }, question), false);
  assert.equal(shouldDiscoverReferences({ role: 'assistant', referenceLookup: 'public', content: '[source](https://example.org)' }, question), true);
  assert.equal(shouldDiscoverReferences({ ...gallery, media: { articles: [{ url: 'http://127.0.0.1/local' }] } }, question), false);
  assert.equal(shouldDiscoverReferences({ ...gallery, media: { articles: { a: 'invalid legacy data' } } }, question), false);
});

test('lookups for the same revision are shared and only two galleries run concurrently', async () => {
  const session = new AbortController();
  const enqueue = createReferenceLookupQueue(session.signal);
  const active = [];
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const first = enqueue('first', async () => { active.push('first'); await wait; return 1; });
  const duplicate = enqueue('first', () => assert.fail('duplicate search'));
  const second = enqueue('second', async () => { active.push('second'); await wait; return 2; });
  const third = enqueue('third', () => { active.push('third'); return 3; });
  assert.equal(duplicate, first);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(active, ['first', 'second']);
  release();
  assert.deepEqual(await Promise.all([first, second, third]), [1, 2, 3]);
});

test('leaving a chat cancels queued research; a reopened view can replace a cancelled request', async () => {
  const session = new AbortController();
  const oldView = new AbortController();
  const enqueue = createReferenceLookupQueue(session.signal);
  const old = enqueue('reply', () => assert.fail('cancelled view sent a search'), oldView.signal);
  oldView.abort();
  const reopened = enqueue('reply', () => 'saved');
  await assert.rejects(old, { name: 'AbortError' });
  assert.equal(await reopened, 'saved');
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const one = enqueue('one', () => wait);
  const two = enqueue('two', () => wait);
  const third = enqueue('three', () => assert.fail('left chat'));
  await new Promise(resolve => setImmediate(resolve));
  session.abort();
  await assert.rejects(third, { name: 'AbortError' });
  await assert.rejects(enqueue('four', () => assert.fail()), { name: 'AbortError' });
  release();
  await Promise.all([one, two]);
});

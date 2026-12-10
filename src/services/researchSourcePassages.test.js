import test from 'node:test';
import assert from 'node:assert/strict';
import { hydrateResearchSources } from './researchSourcePassages.js';

const article = (url, title) => ({ url, title, snippet: '', fromGallery: true });
const review = article('https://reviews.example/cedar', 'Cedar Works reviews');
const catalog = article('https://cedarworks.example/', 'Cedar Works');
const research = { query: 'Cedar Works', sources: [review, catalog] };

test('restores passages from the cited publisher and a second original source without transmitting the chat', async () => {
  const crawl = async (sources, signal) => {
    assert.deepEqual(sources, [{url:catalog.url}, {url:review.url}]);
    assert.ok(signal);
    return [
      { url: review.url, accessStatus: 'blocked', summary: 'Sign in for reviews' },
      { url: catalog.url, accessStatus: 'ok', summary: 'Cedar Works makes tables.', content: 'Collections. '.repeat(150) + 'Jai and Dee founded Cedar Works in 1980.' },
      { url: 'https://other.example/', accessStatus: 'ok', summary: 'Unrelated founder.' },
    ];
  };
  const result = await hydrateResearchSources(research, {request: 'Tell me about its founders', crawl});
  assert.equal(result.sources[0], review);
  assert.equal(result.sources[1].snippet, 'Cedar Works makes tables. Jai and Dee founded Cedar Works in 1980.');
  assert.equal(catalog.snippet, '');
});

test('uses saved excerpts and skips offline, private, signed, and prose-only links', async () => {
  for (const record of [
    {...research, only:true},
    {...research, sources:[{...catalog, snippet:'Cedar Works makes tables.'}]},
    {...research, sources:[{...catalog, fromGallery:false}, article('https://site.example/?token=secret','Signed'), article('http://localhost/data','Local')]},
  ]) assert.equal(await hydrateResearchSources(record, {crawl:assert.fail}),record);
});

test('unreadable pages preserve the saved cards while user cancellation propagates', async () => {
  assert.equal(await hydrateResearchSources(research, {crawl:async()=>{throw Error('offline');}}), research);
  const controller = new AbortController();
  await assert.rejects(hydrateResearchSources(research, {signal:controller.signal, crawl:async()=>{
    controller.abort();
    return [];
  }}), {name:'AbortError'});
});

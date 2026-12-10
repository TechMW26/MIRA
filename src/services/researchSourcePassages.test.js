import test from 'node:test';
import assert from 'node:assert/strict';
import { hydrateResearchSources } from './researchSourcePassages.js';

const article = (url, title) => ({ url, title, snippet: '', fromGallery: true });
const review = article('https://reviews.example/cedar', 'Cedar Works reviews');
const catalog = article('https://cedarworks.example/', 'Cedar Works');
const research = { query: 'Cedar Works', sources: [review, catalog] };

test('restores passages from the cited publisher and a second original source without transmitting the chat', async () => {
  const calls = [];
  const crawl = async (sources, signal) => {
    calls.push(sources);
    assert.ok(signal);
    return [
      { url: review.url, accessStatus: 'blocked', summary: 'Sign in for reviews' },
      { url: catalog.url, accessStatus: 'ok', summary: 'Cedar Works makes tables.', content: 'Collections. '.repeat(150) + 'Jai and Dee founded Cedar Works in 1980.' },
      { url: 'https://other.example/', accessStatus: 'ok', summary: 'Unrelated founder.' },
    ];
  };
  const result = await hydrateResearchSources(research, {request: 'Tell me about its founders', crawl});
  assert.deepEqual(calls, [[{url:catalog.url}], [{url:review.url}]]);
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

test('a founder follow-up reads the cited publisher and a company story when review snippets only answer the earlier question', async () => {
  const profile = {
    ...article('https://press.example/press-releases/cedar-growth-story', 'Cedar Works growth story'),
    snippet: 'Sales of garden furniture rose during the summer.',
  };
  const rows = [{...review, snippet:'Employees praised the workshop facilities.'},
    article('https://jobs.example/cedar', 'Cedar Works vacancies'), catalog, profile];
  const answer = 'Founded in 2008 with a shoestring budget by Willow Lake and Robin Pine, Cedar Works sells garden furniture.';
  const calls = [];
  const crawl = async sources => {
    calls.push(sources);
    return [
      { url:profile.url, accessStatus:'ok', summary:'Skip to content Menu * Opinions * News * Sports', content: 'Navigation | '.repeat(150) + answer },
      { url:catalog.url, accessStatus:'ok', content:'Cedar Works makes garden furniture.' },
      { url:review.url, accessStatus:'ok', content:'This unrequested URL called a different person its founder.' },
    ];
  };
  const value = await hydrateResearchSources({query:'Cedar Works employee reviews', sources:rows}, {
    request:'Based on these findings, tell me about the company and its founders', crawl,
  });
  assert.deepEqual(calls, [[{url:catalog.url}],[{url:profile.url}]]);
  const enriched = value.sources.find(source => source.url === profile.url);
  assert.equal(enriched.readForFollowup, true);
  assert.equal(value.sources[0].readForFollowup, undefined);
  assert.ok(enriched.snippet.includes(answer));
  assert.ok(enriched.snippet.includes(profile.snippet));
  assert.doesNotMatch(enriched.snippet, /Skip to content/);
  assert.equal(value.sources[0], rows[0]);
});

test('saved dates, founding locations, and references to unnamed founders leave the attribution question open', async () => {
  for (const snippet of ['Cedar Works was founded in 2008.', 'Cedar Works was founded in Bhopal.',
    'Cedar Works founders are not known.', 'Cedar Works employees discussed the founders and directors.']) {
    let count = 0;
    const result = await hydrateResearchSources({ ...research, sources:[{ ...catalog, snippet }] }, {
      request:'Who founded the company?', crawl:async () => { count++; return []; },
    });
    assert.equal(count, 1, snippet);
    assert.equal(result.sources[0].snippet, snippet);
  }
  for (const snippet of ['Cedar Works was founded by Robin Pine.', 'Robin Pine founded Cedar Works.',
    'Cedar Works co-founders are Robin Pine and Willow Lake.']) {
    const known = { ...research, sources:[{ ...catalog, snippet }] };
    assert.equal(await hydrateResearchSources(known, { request:'Who founded it?', crawl:assert.fail }), known);
  }
});

test('long menu-first publisher pages retain leadership context without assigning founding roles', async () => {
  const snippet = 'Annual catalog now available.';
  const founderContext = '## Our Leadership Working together every day. Robin Pine is our managing director.';
  const sources = [{ ...catalog, snippet }];
  const result = await hydrateResearchSources({...research, sources}, { request:'Tell me about the company and its founders.',
    crawl:async () => [{url:catalog.url, accessStatus:'ok', summary:'Skip to content Menu',
      content:'NAVIGATION MENU Foundation '.repeat(120) + '. Our journey began with tables. ' + founderContext }],
  });
  assert.ok(result.sources[0].snippet.includes(founderContext));
  assert.ok(result.sources[0].snippet.includes('Our journey began with tables.'));
  assert.doesNotMatch(result.sources[0].snippet, /NAVIGATION|founder/i);
});

test('a directory serving a branded error page with HTTP success cannot contribute a company description', async () => {
  const result = await hydrateResearchSources(research, {request:'Who founded it?', crawl:async ([{url}]) => [{
    url, accessStatus:'ok', summary:'PublicJobs is a global careers website.',
    content:'Jobs Menu ERROR 404. The page you are looking for could not be found.',
  }]});
  assert.equal(result, research);
});

test('a responsive publisher survives a stalled second source and only the remaining fetch gets cancelled', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let seenSlowAbort = false;
  const fetches = [];
  const pending = hydrateResearchSources(research, { request:'Who founded the company?',
    crawl:async ([{url}], signal) => {
      fetches.push(url);
      if (url === catalog.url) {
        return [{url, accessStatus:'ok', content:'Cedar Works was founded by Robin Pine.'}];
      }
      return new Promise((_, reject) => signal.addEventListener('abort', () => {
        seenSlowAbort = true;
        reject(signal.reason);
      }, {once:true}));
    },
  });
  await Promise.resolve();
  t.mock.timers.tick(18_000);
  const result = await pending;
  assert.deepEqual(fetches,[catalog.url, review.url]);
  assert.ok(seenSlowAbort);
  assert.match(result.sources[1].snippet,/founded by Robin Pine/);
  assert.equal(result.sources[0],review);
});

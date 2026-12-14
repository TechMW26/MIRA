import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEvidenceFallbackAnswer,
  buildDeepResearchQueries,
  buildSearchRetryQueries,
  cleanSearchEvidenceText,
  isSearchResultRelevant,
  loadCitedMedia,
  mergeReferenceMedia,
  referenceMediaForSearch,
  searchWeb,
} from './webSearch.js';

test('a public definition resolves the ordinary sense and excludes a same-name project from sources, media and crawls', async t => {
  const subject = 'parallel universe';
  const intent = {kind:'concept', qualifier:'physics multiverse cosmology'};
  const sources = [
    {url:'https://paralleluniverse.com.ua/', title:'Parallel Universe', snippet:'An original sculpture project combining philosophy and steampunk.'},
    {url:'https://cosmology.example.edu/multiverse', title:'Are there parallel universes?', snippet:'Some models in physics suggest a multiverse.'},
  ];
  const images = sources.map((row,i) => ({url:'https://img.example/'+i+'.jpg', source:row.url, title:row.title}));
  const calls=[];
  t.mock.method(globalThis,'fetch',async (route,{body})=>{
    const data=JSON.parse(body);
    calls.push([route,data]);
    if(route==='/api/search-query') return Response.json({intent});
    if(route==='/api/search') return Response.json({results:sources,media:{images}});
    assert.deepEqual(data.urls,[sources[1].url]);
    return Response.json({pages:[{url:sources[1].url,accessStatus:'ok',content:'Many models in cosmology consider parallel universes hypothetical. Place an order for the holiday sale.'}]});
  });
  const answer=await searchWeb({query:subject,definitionSubject:subject,resolveDefinitionIntent:true,includeMedia:true});
  assert.deepEqual(calls.map(row=>row[0]),['/api/search-query','/api/search','/api/search','/api/crawl']);
  assert.deepEqual(calls[0][1],{mode:'definition-intent',subject});
  assert.equal(calls[1][1].query,'parallel universe physics multiverse explained');
  assert.match(calls[2][1].query,/site:edu/);
  assert.equal(calls[2][1].includeMedia,false);
  assert.deepEqual(answer.definitionIntent,intent);
  assert.deepEqual(answer.results.map(row=>row.url),[sources[1].url]);
  assert.match(answer.results[0].snippet,/hypothetical/);
  assert.doesNotMatch(answer.results[0].snippet,/holiday/);
  assert.deepEqual(answer.media.images,[images[1]]);
});

test('an unavailable planner cannot crown a same-name brand and a search failure preserves the resolved sense',async t=>{
  const subject='event horizon', intent={kind:'concept',qualifier:'physics black holes'};
  let failSearch=false;
  t.mock.method(globalThis,'fetch',async route=>{
    if(route==='/api/search-query')return new Response('',{status:503});
    if(failSearch)return new Response('',{status:403});
    return Response.json({results:[{url:'https://eventhorizon.example/', title:'Event Horizon', snippet:'Event Horizon is an award-winning film.'}]});
  });
  const empty=await searchWeb({query:subject,definitionSubject:subject,resolveDefinitionIntent:true},{attemptsPerQuery:1});
  assert.deepEqual(empty.definitionIntent,{kind:'unknown',qualifier:''});
  assert.deepEqual(empty.results,[]);
  failSearch=true;
  await assert.rejects(searchWeb({query:subject,definitionSubject:subject,definitionIntent:intent}),error=>error.definitionIntent?.kind==='concept');
});

test('builds bounded deep-research queries for official presence, socials, and reputation', () => {
  const queries = buildDeepResearchQueries('Research Acme Labs');
  assert.equal(queries.length, 3);
  assert.ok(queries.some((query) => /official website.*LinkedIn/i.test(query)));
  assert.ok(queries.some((query) => /reviews.*complaints.*credibility/i.test(query)));
});

test('uses evidence and benchmark queries for product research instead of profile lookups', () => {
  const queries = buildDeepResearchQueries('civic score app gamification engagement benchmarks');
  assert.equal(queries.length, 3);
  assert.ok(queries.some((query) => /case studies.*retention.*benchmarks/i.test(query)));
  assert.ok(queries.some((query) => /competitors.*trust safety/i.test(query)));
  assert.equal(queries.some((query) => /LinkedIn|company profile|complaints/i.test(query)), false);
});

test('builds simpler fallback queries for empty search results', () => {
  const queries = buildSearchRetryQueries('What is the most expensive yacht in India?');
  assert.equal(queries[0], 'most expensive yacht in India');
  assert.ok(queries.includes('What is the most expensive yacht in India?'));
  assert.ok(queries.includes('most expensive yacht in India'));
  assert.ok(queries.includes('"most expensive yacht" India'));
  assert.ok(queries.includes('India most expensive yacht'));
});

test('adds the current year for freshness retries', () => {
  const queries = buildSearchRetryQueries('latest yacht price India', true);
  assert.ok(queries.some((query) => query.includes(String(new Date().getUTCFullYear()))));
});

test('normalizes conversational shorthand and common search typos', () => {
  const queries = buildSearchRetryQueries('most expensive yatch in india rn', true);
  assert.ok(queries.includes('most expensive yacht in india right now'));
});

test('preserves coined and brand-like compounds for AI query formation', () => {
  assert.equal(buildSearchRetryQueries('algaetree')[0], 'algaetree');
});

test('a public definition retries near-matches using the original name and retains only supported matches', async () => {
  const previousFetch = globalThis.fetch;
  const requests = [];
  const official = { url:'https://sparkcloud.example', title:'Welcome', snippet:'A toolkit for deploying applications in the cloud.' };
  const nearby = { url:'https://other.example/tips', title:'A spark in a cloud', snippet:'Lightning and thunder in a rain cloud.' };
  try {
    globalThis.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      if (url === '/api/crawl') {
        assert.deepEqual(body.urls, [official.url]);
        return Response.json({pages:[{url:official.url, accessStatus:'ok', content:'SparkCloud is a tool for packaging a project for deployment.'}]});
      }
      requests.push(body);
      return Response.json({results: requests.length === 1 ? [nearby] : [nearby, official]});
    };
    const result = await searchWeb({query:'sparkcloud', definitionSubject:'sparkcloud', includeMedia:false, requireTextResults:true});
    assert.deepEqual(requests.map(r => r.query), ['sparkcloud', '"sparkcloud"']);
    assert.ok(requests.every(r => r.definitionSubject === 'sparkcloud' && r.relevanceQuery === 'sparkcloud'));
    assert.deepEqual(result.results.map(r => r.url), [official.url]);
    assert.equal(result.results[0].crawled, true);
    assert.match(result.results[0].snippet, /packaging a project/);
    assert.equal(result.searchMeta.recovered, true);
  } finally { globalThis.fetch = previousFetch; }
});

test('extracts and expands a coined entity from a conversational question', () => {
  const queries = buildSearchRetryQueries('What do you know about the AlgaeTree?');
  assert.equal(queries[0], 'AlgaeTree');
  assert.ok(queries.includes('Algae Tree'));
  assert.ok(queries.includes('"AlgaeTree"'));
});

test('a public name keeps its spelling even if the usual search text normalizer would correct it', async (t) => {
  const queries = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    queries.push(JSON.parse(options.body).query);
    return Response.json({results: []});
  });
  await searchWeb({query:'Yaht', definitionSubject:'Yaht', includeMedia:false, requireTextResults:true});
  assert.deepEqual(queries.slice(0, 2), ['Yaht', '"Yaht"']);
});

test('an exact-name social post triggers a publisher lookup before synthesis', async t => {
  const queries = [];
  const post = {url:'https://www.instagram.com/p/example', title:'A Bright Forge pilot', snippet:'Bright Forge launched a rural heating pilot.'};
  const official = {url:'https://brightforge.in/', title:'BrightForge', snippet:'BrightForge designs electric kilns for artists.'};
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const {query} = JSON.parse(options.body);
    queries.push(query);
    return Response.json({results: query.includes('official website') ? [official] : [post]});
  });
  const result = await searchWeb({query:'BrightForge', definitionSubject:'BrightForge', includeMedia:false, crawl:false});
  assert.deepEqual(queries, ['BrightForge', '"BrightForge" official website']);
  assert.deepEqual(result.results.map(record => record.url), [official.url]);
});

test('extracts the subject from a Hinglish research question', () => {
  const queries = buildSearchRetryQueries('Mujhe algaetree ke baare mein current verified details batao.');
  assert.ok(queries.includes('algaetree'));
});

test('builds a readable evidence answer when model regeneration fails', () => {
  const answer = buildEvidenceFallbackAnswer({
    results: [{
      title: '<b>Bhopal installs an algae tree</b>',
      snippet: '<a href="https://example.com">The installation</a> uses microalgae to absorb carbon dioxide.',
      publishedAt: '2026-05-11',
      url: 'https://example.com/algae-tree',
    }],
  }, 'algae tree');
  assert.doesNotMatch(answer, /^#{1,6}\s+Summary/i);
  assert.match(answer, /^I found sources, but could not finish a reliable answer/);
  assert.match(answer, /have not synthesized or verified a conclusion/);
  assert.doesNotMatch(answer, /uses microalgae to absorb carbon dioxide/);
  assert.match(answer, /### Sources/);
  assert.match(answer, /Bhopal installs an algae tree/);
  assert.match(answer, /\(May 11, 2026\)/);
  assert.match(answer, /\[Bhopal installs an algae tree\]\(https:\/\/example\.com\/algae-tree\)/);
  assert.doesNotMatch(answer, /<a|href=/i);
});

test('cleans provider markup and raw URLs before grounding the model', () => {
  assert.equal(
    cleanSearchEvidenceText('<a href="https://example.com">AlgaeTree</a> captures CO&#8322;. https://example.com/raw'),
    'AlgaeTree captures CO₂.',
  );
});

test('retries transient failures before succeeding', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: 'temporary' }), { status: 503 });
    }
    return new Response(JSON.stringify({
      results: [{ title: 'Test query recovered', snippet: 'ok', url: 'https://example.com' }],
      media: { videos: [], images: [] },
    }), { status: 200 });
  };

  try {
    const result = await searchWeb({ query: 'test query', includeMedia: false });
    assert.equal(calls, 2);
    assert.equal(result.results[0].title, 'Test query recovered');
    assert.equal(result.searchMeta.recovered, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('retries an empty response with a simplified query', async () => {
  const originalFetch = globalThis.fetch;
  const queries = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    queries.push(body.query);
    const found = body.query === 'India most expensive yacht';
    return new Response(JSON.stringify({
      results: found ? [{
        title: "India's most expensive yacht",
        snippet: 'A report about the most expensive yacht in India.',
        url: 'https://example.com/yacht',
      }] : [],
      media: { videos: [], images: [] },
    }), { status: 200 });
  };

  try {
    const result = await searchWeb({
      query: 'most expensive yacht in India',
      includeMedia: false,
    }, { attemptsPerQuery: 1 });
    assert.ok(queries.includes('India most expensive yacht'));
    assert.equal(result.results[0].title, "India's most expensive yacht");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('does not stop at media-only results when a researched answer requires text evidence', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({
      results: calls === 1 ? [] : [{
        title: 'Algae Tree captures urban carbon',
        snippet: 'The installation circulates microalgae to absorb carbon dioxide.',
        url: 'https://example.com/algae-tree',
      }],
      media: { videos: [{ title: 'AlgaeTree demonstration', url: 'https://youtube.com/watch?v=test' }], images: [] },
    }), { status: 200 });
  };

  try {
    const result = await searchWeb({
      query: 'AlgaeTree',
      includeMedia: true,
      requireTextResults: true,
    }, { attemptsPerQuery: 1 });
    assert.equal(calls, 2);
    assert.equal(result.results[0].title, 'Algae Tree captures urban carbon');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('rejects filler-word hits and accepts the searched coined entity', () => {
  assert.equal(isSearchResultRelevant({
    results: [{
      title: 'How do trees grow?',
      snippet: 'Everything you need to know about ordinary trees.',
      url: 'https://example.com/generic-tree',
    }],
  }, 'What do you know about the AlgaeTree?'), false);

  assert.equal(isSearchResultRelevant({
    results: [{
      title: 'Bhopal installs an Algae Tree',
      snippet: 'The AlgaeTree installation uses microalgae to capture carbon dioxide.',
      url: 'https://example.com/algae-tree',
    }],
  }, 'What do you know about the AlgaeTree?'), true);
});

test('rejects generic results that do not match the searched subject', () => {
  const genericIndiaResults = {
    results: [{
      title: 'India country profile',
      snippet: 'General information about geography and trade in India.',
      url: 'https://example.com/india',
    }],
  };
  assert.equal(
    isSearchResultRelevant(genericIndiaResults, 'most expensive yacht in India'),
    false,
  );
});

test('topical research does not misdirect a scientific question to corporate profiles', () => {
  assert.doesNotMatch(buildDeepResearchQueries('cosmic microwave background measurements').join(' '), /LinkedIn|company|complaints/i);
});

test('page restrictions cannot replace the indexed evidence with a login form', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async url => url.endsWith('/crawl') ? Response.json({
      pages: [{url:'https://example.org/evidence', accessStatus:'login-required', content:'Sign in to see more'}],
    }) : Response.json({
      results: [{title:'Battery recycling', url:'https://example.org/evidence', snippet:'Battery recycling pilot results.'}],
    });
    const {results} = await searchWeb({ query:'battery recycling', deepResearch:true });
    assert.equal(results[0].snippet, 'Battery recycling pilot results.');
    assert.equal(results[0].accessStatus, 'login-required');
    assert.ok(!results[0].crawled);
  } finally { globalThis.fetch = originalFetch; }
});

test('non-Latin questions reject unrelated results even when no Latin subject tokens exist', () => {
  assert.equal(isSearchResultRelevant({results:[{ title:'Car rentals', snippet:'Daily rental rates',url:'https://example.org/car'}]}, 'सौर ऊर्जा'), false);
});

test('a definition carries publisher photos and the official video across a publisher retry and crawl', async t => {
  const topic = 'BrightForge';
  const home = 'https://brightforge.in/';
  const source = home + 'technology';
  const post = 'https://news.example/brightforge';
  const image = { url: 'https://cdn.example/pod.webp', title: 'Product', source: home };
  const video = { url: 'https://www.youtube.com/watch?v=7abDEFghiJ0', videoId: '7abDEFghiJ0', source: home };
  const diagram = { url: home + 'diagram.jpg', source };
  const wrong = { url: 'https://other.example/lookalike.png', source: post };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.includeMedia, true);
    if (url === '/api/crawl') {
      assert.deepEqual(body.urls, [source]);
      return Response.json({ pages: [{ url: source, accessStatus: 'ok', content: 'BrightForge makes kilns.', media: { images: [image, diagram], videos: [video] } }] });
    }
    return body.query.includes('official website')
      ? Response.json({ results: [{ url: source, title: topic, snippet: 'BrightForge manufactures electric kilns for artists.' }], media: { images: [image], videos: [video] } })
      : Response.json({ results: [{ url: post, title: topic, snippet: 'BrightForge launched a new project for independent artists.' }], media: { images: [wrong] } });
  });
  const result = await searchWeb({ query: topic, definitionSubject: topic, includeMedia: true });
  const refs = referenceMediaForSearch(result, topic);
  assert.deepEqual(refs.images, [image, diagram]);
  assert.deepEqual(refs.videos, [video]);
  assert.deepEqual(refs.articles.map(item => item.url), [source]);
});

test('research combines media from independent steps without borrowing another turn’s references', () => {
  const a = { url: 'https://lab.example/a.jpg' };
  const b = { url: 'https://lab.example/b.jpg' };
  const v = { url: 'https://lab.example/demo.mp4' };
  assert.deepEqual(mergeReferenceMedia(null, { images: [a] }, { images: [b, a], videos: [v] }), {
    images: [a, b], videos: [v], articles: [],
  });
  assert.equal(referenceMediaForSearch({ results: [] }, 'unrelated'), null);
});

test('older answers load just their cited pages in batches and can recover from a failed source', async t => {
  const urls = Array.from({ length: 7 }, (_, i) => 'https://press.example/' + i);
  const requests = [];
  const image = { url: 'https://press.example/photo.webp', source: urls[6] };
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    assert.equal(endpoint, '/api/crawl');
    const body = JSON.parse(options.body);
    assert.deepEqual(Object.keys(body).sort(), ['anchor', 'includeMedia', 'urls']);
    requests.push(body.urls);
    return requests.length === 1 ? new Response(null, { status: 503 }) : Response.json({
      pages: [{ url: urls[6], accessStatus: 'ok', media: { images: [image] } }],
    });
  });
  assert.deepEqual((await loadCitedMedia(urls)).images, [image]);
  assert.deepEqual(requests, [urls.slice(0, 5), urls.slice(5)]);
});

test('a supplementary gallery from the selected publisher survives definition filtering', async t => {
  const brand = 'https://beaconforge.net/';
  const independent = {url:'https://press.example/demonstration.jpg', source:'https://press.example/report', relatedTo:brand};
  const wrong = {...independent, url:'https://wrong.example/other.jpg', relatedTo:'https://other.example/'};
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    results:[{title:'BeaconForge', snippet:'BeaconForge produces lighting equipment for studios.', url:brand}],
    media:{images:[independent,wrong],articles:[{url:independent.source,relatedTo:brand}]},
  }));
  const data = await searchWeb({query:'BeaconForge', definitionSubject:'BeaconForge', includeMedia:true,crawl:false});
  assert.deepEqual(data.media.images, [independent]);
  assert.equal(data.media.articles[0].url, independent.source);
});

test('a sparse saved gallery can expand from its public query while checking the original publisher', async t => {
  const source = 'https://beaconforge.net/';
  const independent = {url:'https://news.example/photo.jpg', source:'https://news.example/local', relatedTo:source};
  const calls = [];
  t.mock.method(globalThis,'fetch',async (endpoint, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(endpoint);
    if (endpoint === '/api/search') {
      assert.equal(body.query, 'BeaconForge');
      return Response.json({
        results:[{title:'BeaconForge',url:source,snippet:'BeaconForge produces lighting equipment for studios.'}],
        media:{images:[independent]},
      });
    }
    return Response.json({pages:[{url:source,accessStatus:'ok',media:{images:[]}}]});
  });
  assert.deepEqual((await loadCitedMedia([source], undefined,'BeaconForge')).images,[independent]);
  assert.deepEqual(calls, ['/api/search','/api/crawl']);
});

test('a private historical task goal never leaves the chat during gallery expansion', async t => {
  const url = 'https://example.org/public-report';
  const privateGoal = 'Compare this report with our confidential Redwood acquisition budget';
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    assert.equal(endpoint, '/api/crawl');
    assert.deepEqual(JSON.parse(options.body), { urls:[url], includeMedia:true, anchor:'' });
    return Response.json({pages:[{url,accessStatus:'ok',media:{}}]});
  });
  assert.deepEqual(await loadCitedMedia([url], undefined, privateGoal), {images:[],videos:[],articles:[]});
});

test('a ten-article review gallery uses the publicly corroborated company name for visual discovery', async t => {
  const company = 'Mushroom World Group';
  const official = 'https://mushroomworldgroup.com/';
  const urls = [official, ...Array.from({ length: 9 }, (_, i) => `https://journal${i}.example/review`)];
  const gallery = {
    articles: urls.map(url => ({ url, title: `${company} employee reviews` })),
    images: [], videos: [],
  };
  const images = Array.from({ length: 5 }, (_, i) => ({ url: `${official}photo-${i}.jpg`, source: official }));
  const videos = Array.from({ length: 5 }, (_, i) => ({ url: `${official}video-${i}.mp4`, source: official }));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    calls.push(endpoint);
    const request = JSON.parse(options.body);
    assert.equal(request.query, company);
    assert.equal(request.anchor, company);
    assert.equal(options.body.includes('private'), false);
    return Response.json({
      results: [{ url: official, title: company, snippet: 'Mushroom World Group publishes its company history, team and recent events.' }],
      media: { images, videos },
    });
  });
  const found = await loadCitedMedia(urls, undefined, 'Review our private notes about Mushroom World Group employee feedback', gallery);
  assert.deepEqual(calls, ['/api/search']);
  assert.deepEqual(found.images, images);
  assert.deepEqual(found.videos, videos);
});

test('five existing images still trigger a search for missing videos and a failed discovery is retryable', async t => {
  const source = 'https://beaconforge.net/';
  const images = Array.from({ length: 5 }, (_, i) => ({ url: `${source}photo-${i}.jpg` }));
  const video = { url: source + 'interview.mp4', source };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async endpoint => {
    requests.push(endpoint);
    if (endpoint === '/api/search') return new Response(null, { status: 503 });
    return Response.json({ pages: [{ url: source, accessStatus: 'ok', media: { videos: [video] } }] });
  });
  const found = await loadCitedMedia([source], undefined, 'BeaconForge', { images });
  assert.deepEqual(requests, ['/api/search', '/api/crawl']);
  assert.deepEqual(found.videos, [video]);
  assert.equal(found.discoveryIncomplete, true);
});

test('a saved concept gallery keeps its intended meaning when enrichment reads cited pages', async t => {
  const source = 'https://example.edu/lessons/42';
  const intent = { kind: 'concept', qualifier: 'economics price demand' };
  const sourceRecord = { url: source, title: 'Price elasticity in economics', snippet: 'Price elasticity measures the response of demand to changes in price.' };
  const saved = referenceMediaForSearch({ results: [sourceRecord], definitionIntent: intent }, 'price elasticity');
  assert.deepEqual(saved.definitionIntent, intent);
  const chart = { url: 'https://example.edu/chart.png', source, title: 'How price elasticity affects demand' };
  const album = { url: 'https://example.edu/album.png', source, title: 'Elasticity album cover' };
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    assert.equal(endpoint, '/api/crawl');
    assert.deepEqual(JSON.parse(options.body).urls, [source]);
    return Response.json({ pages: [{ url: source, accessStatus: 'ok', media: { images: [album, chart] } }] });
  });
  const media = await loadCitedMedia([source], undefined, saved.query, saved);
  assert.deepEqual(media.images, [chart]);
});

test('media destinations and news feed redirects do not count as additional article sources', () => {
  const urls = ['https://youtu.be/rNvnTIHp7qI', 'https://example.org/image.webp', 'https://news.google.com/rss/articles/opaque', 'https://example.org/report'];
  const refs = referenceMediaForSearch({results:urls.map(url=>({url}))}, 'research');
  assert.deepEqual(refs.articles.map(item=>item.url), [urls[3]]);
});

test('a temporarily unavailable crawl keeps earlier photos and leaves the missing category retryable', async t => {
  const source = 'https://beaconforge.net/';
  const image = { url: source + 'kiln.jpg', source };
  t.mock.method(globalThis, 'fetch', async endpoint => endpoint === '/api/crawl'
    ? new Response(null, { status: 503 })
    : Response.json({
      results: [{ url: source, title: 'BeaconForge', snippet: 'BeaconForge makes industrial kilns for local studios.' }],
      media: { images: [image] },
    }));
  const found = await loadCitedMedia([source], undefined, 'BeaconForge');
  assert.deepEqual(found.images, [image]);
  assert.equal(found.discoveryIncomplete, true);
});

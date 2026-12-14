import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnchorScope } from './search.js';
import { encyclopediaDefinitions } from './_encyclopedia.js';

test('expands compact entity anchors before strict result and media matching', () => {
  assert.deepEqual(buildAnchorScope('AlgaeTree'), {
    phrase: 'Algae Tree',
    phraseNorm: 'algae tree',
    terms: ['algae', 'tree'],
  });
});

test('preserves non-Latin entity names in strict search anchors', () => {
  const anchor = buildAnchorScope('सांदीपनि आश्रम');
  assert.equal(anchor.phraseNorm, 'सांदीपनि आश्रम');
  assert.deepEqual(anchor.terms, ['सांदीपनि', 'आश्रम']);
});

test('a sparse definition gallery keeps its first-party evidence and searches again using identifying details', async (t) => {
  const { POST } = await import('./search.js');
  const lookedUp = [];
  const source = 'https://93.184.216.34/pod';
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    lookedUp.push(url.href);
    if (url.hostname === 'www.bing.com' && url.pathname === '/search') {
      return new Response(`<rss><item><title>Glasspod technology</title><link>${source}</link><description>Glasspod is a transparent vessel designed for demonstration.</description></item></rss>`);
    }
    if (url.href === source) {
      return new Response('<img src="/pod.webp" alt="Glasspod prototype"><iframe src="https://www.youtube.com/embed/Uar9PYreEOQ" title="Glasspod in action"></iframe>', {
        headers: {'content-type':'text/html'},
      });
    }
    return new Response('{}');
  });
  const response = await POST(new Request('https://itsmira.cloud/api/search', {
    method:'POST', body:JSON.stringify({query:'Glasspod', definitionSubject:'Glasspod', includeMedia:true}),
  }));
  assert.equal(response.status, 200);
  const { media } = await response.json();
  assert.equal(media.images[0].source, source);
  assert.equal(media.videos[0].source, source);
  assert.equal(media.videos[0].videoId, 'Uar9PYreEOQ');
  const queries = lookedUp.map(url => new URL(url)).filter(url => url.pathname === '/results')
    .map(url => url.searchParams.get('search_query'));
  assert.ok(queries.includes('"Glasspod"'));
  assert.ok(queries.some(query => /Glasspod .*transparent/i.test(query)));
  assert.equal(media.videos.length, 1);
  assert.equal(media.images.length, 1);
});

test('automatically fills both sparse media categories with distinct on-topic references', async (t) => {
  const { POST } = await import('./search.js');
  const subject = 'Harbor Atlas';
  const source = 'https://93.184.216.34/project';
  const description = 'Harbor Atlas uses oceanography and bathymetry to map the coastline.';
  const titles = Array.from({length: 12}, (_, i) => `Harbor Atlas "oceanography and bathymetry" survey ${i}`);
  const video = (title, i) => ({videoRenderer: {
    videoId: String(i).padStart(11, '0'), title: { runs: [{ text: title }] },
  }});
  const rows = [...titles.map(video), video(titles[0], 0), video('Unrelated tourist cruise', 99)];
  const data = {contents: {twoColumnSearchResultsRenderer: {primaryContents: {sectionListRenderer: {
    contents: [{itemSectionRenderer: {contents: rows}}],
  }}}}};
  const image = (title, i, url = `https://images.example.org/survey-${i}.jpg`) => {
    const m = JSON.stringify({murl: url, purl: source, t: title}).replaceAll('"', '&quot;');
    return `<a class="iusc" m="${m}"></a>`;
  };
  const fetched = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    fetched.push(url);
    if (url.hostname === 'www.bing.com' && url.pathname === '/search') {
      return new Response(`<rss><item><title>${subject}</title><link>${source}</link><description>${description}</description></item></rss>`);
    }
    if (url.pathname === '/images/search') return new Response([
      image('Harbor Atlas company logo', 88), image('Unrelated cruise', 98),
      image(titles[0], 0, 'http://127.0.0.1/photo.jpg'), ...titles.map((title, i) => image(title, i)),
    ].join(''));
    if (url.hostname === 'www.youtube.com') return new Response(`<script>var ytInitialData = ${JSON.stringify(data)};</script>`);
    if (url.href === source) return new Response('<p>Article without any photos or videos.</p>', {headers: {'content-type': 'text/html'}});
    return new Response('{}');
  });
  const run = async includeMedia => {
    const response = await POST(new Request('https://itsmira.cloud/api/search', {
      method:'POST', body:JSON.stringify({query:subject, definitionSubject:subject, anchor:subject, includeMedia}),
    }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const {media} = await run(true);
  for (const key of ['images', 'videos']) {
    assert.equal(media[key].length, 10);
    assert.equal(new Set(media[key].map(item => item.url)).size, 10);
    assert.ok(media[key].every(item => titles.includes(item.title) && item.source && item.relatedTo === source));
  }
  assert.ok(fetched.some(url => url.pathname === '/images/search'));
  assert.ok(fetched.some(url => url.pathname === '/results' && url.searchParams.get('search_query') === '"' + subject + '"'));
  fetched.length = 0;
  await run(false);
  assert.ok(fetched.every(url => !['/images/search', '/results', '/project'].includes(url.pathname)));
});
test('concept research keeps an exact-domain namesake out of both the answer sources and gallery', async t => {
  const { POST } = await import('./search.js');
  const science = 'https://example.edu/research/parallel-universes';
  const art = 'https://paralleluniverse.com.ua/';
  const rss = [
    ['Parallel Universe', art, 'An original sculpture project blending philosophy and steampunk in Lviv.'],
    ['Parallel universes in cosmology', science, 'In cosmology, a parallel universe is a hypothetical part of a multiverse.'],
  ].map(([title, url, snippet]) => `<item><title>${title}</title><link>${url}</link><description>${snippet}</description></item>`).join('');
  const fetched = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    fetched.push(url.href);
    return new Response(url.hostname === 'www.bing.com' && url.pathname === '/search' ? '<rss>' + rss + '</rss>' : '{}');
  });
  const response = await POST(new Request('https://itsmira.cloud/api/search', { method: 'POST', body: JSON.stringify({
    query: 'parallel universe physics cosmology multiverse', definitionSubject: 'parallel universe', anchor: 'parallel universe',
    definitionIntent: { kind: 'concept', qualifier: 'physics cosmology multiverse' }, includeMedia: true,
  }) }));
  assert.equal(response.status, 200);
  const { results, media } = await response.json();
  assert.deepEqual(results.map(row => row.url), [science]);
  assert.deepEqual(media.articles.map(row => row.url), [science]);
  assert.ok(!fetched.includes(art));
});
test('reference lookup returns introductions from encyclopedia articles and skips disambiguation and external URLs', async t => {
  const good={title:'Multiverse', fullurl:'https://en.wikipedia.org/wiki/Multiverse',extract:'An explanation of a hypothetical set of universes.'};
  const bad={...good,title:'Parallel universe',pageprops:{disambiguation:''}};
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url.origin,'https://en.wikipedia.org');
    assert.equal(url.searchParams.get('gsrsearch'),'parallel universe physics');
    return Response.json({query:{pages:[bad,good,{...good,fullurl:'https://elsewhere.example/'}]}});
  });
  assert.deepEqual(await encyclopediaDefinitions('parallel universe',{qualifier:'physics cosmology'}),
    [{title:good.title,url:good.fullurl,snippet:good.extract}]);
});

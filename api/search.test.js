import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnchorScope } from './search.js';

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

test('a definition request only attaches media from its selected evidence and skips independent media searches', async (t) => {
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
  assert.ok(lookedUp.every(url => !/youtube\.com\/results|bing\.com\/images|site%3Ainstagram/.test(url)));
});

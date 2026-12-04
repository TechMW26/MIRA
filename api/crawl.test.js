import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePublicUrl } from './crawl.js';

test('crawler accepts public web URLs and rejects local-network targets', () => {
  assert.equal(validatePublicUrl('https://example.com/about'), 'https://example.com/about');
  assert.equal(validatePublicUrl('http://localhost:3000/private'), null);
  assert.equal(validatePublicUrl('http://127.0.0.1/admin'), null);
  assert.equal(validatePublicUrl('http://192.168.1.20/'), null);
  assert.equal(validatePublicUrl('file:///etc/passwd'), null);
});

test('a later media crawl retrieves rendered publisher images after a text-only cache hit', async t => {
  const { POST } = await import('./crawl.js');
  const source = 'https://93.184.216.34/installation';
  const previousKey = process.env.JINA_API_KEY;
  process.env.JINA_API_KEY = 'test-reader';
  t.after(() => {
    if (previousKey === undefined) delete process.env.JINA_API_KEY;
    else process.env.JINA_API_KEY = previousKey;
  });
  const readerModes = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (String(input).startsWith('https://r.jina.ai/')) {
      readerModes.push(options.headers['X-Retain-Images']);
      return Response.json({data: {
        url: source, title:'Glasspod installation', content:'Glasspod installation details',
        images: {'Glasspod outdoors':'https://media.example.org/glasspod.webp'},
      }});
    }
    assert.equal(String(input), source);
    return new Response('<iframe title="Glasspod setup" src="https://youtu.be/Uar9PYreEOQ"></iframe>', {
      headers: {'content-type':'text/html'},
    });
  });
  const crawl = async includeMedia => {
    const response = await POST(new Request('https://itsmira.cloud/api/crawl', {
      method:'POST', body:JSON.stringify({url:source, anchor:'Glasspod', includeMedia}),
    }));
    assert.equal(response.status, 200);
    return (await response.json()).pages[0];
  };
  assert.equal((await crawl(false)).media, undefined);
  const page = await crawl(true);
  assert.deepEqual(readerModes, ['none', 'all']);
  assert.deepEqual(page.media.images.map(i => [i.url, i.source]), [['https://media.example.org/glasspod.webp', source]]);
  assert.deepEqual(page.media.videos.map(v => [v.videoId, v.source]), [['Uar9PYreEOQ', source]]);
});

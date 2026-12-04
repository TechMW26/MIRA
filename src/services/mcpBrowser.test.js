import test from 'node:test';
import assert from 'node:assert/strict';
import { requestBrowserDocumentation } from './mcpBrowser.js';

test('approved browser inspection attaches media captured in the actual page and credits the source', async t => {
  const url = 'https://museum.example.org/pod';
  globalThis.window = { confirm: () => true, miraMcp: { browser: { inspectWebsite: async () => ({
    url, title: 'The pod', sourceCode: '<main><img src="/gallery/pod.webp" alt="Pod"><iframe title="Pod in motion" src="https://www.youtube-nocookie.com/embed/abcDef00012"></iframe></main>',
  }) } } };
  t.after(() => { delete globalThis.window; });
  const { media } = await requestBrowserDocumentation({ url });
  assert.equal(media.images[0].source, url);
  assert.equal(media.images[0].url, 'https://museum.example.org/gallery/pod.webp');
  assert.equal(media.videos[0].videoId, 'abcDef00012');
  assert.deepEqual(media.articles, [{ url, title: 'The pod' }]);
});

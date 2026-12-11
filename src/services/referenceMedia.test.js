import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isExplicitMediaSearch, isMediaOnlyRequest, isMediaRequest, referenceMediaItems } from './referenceMedia.js';

test('video and image product descriptions cannot replace an answer with a gallery', () => {
  for (const request of [
    'Video based interactive AI please',
    'Find video-based interactive AI tools like Anam',
    'Show me low cost AI video avatars',
    'Search for photo editing apps',
    'How does YouTube analytics work?',
    'Find the cheapest video calling platform',
    'Find a tool to generate videos',
    'Summarize these images. Show a table.',
  ]) {
    assert.equal(isExplicitMediaSearch(request), false, request);
    assert.equal(isMediaRequest(request), false, request);
    assert.equal(isMediaOnlyRequest(request), false, request);
  }
});

test('explicit media galleries remain available alongside mixed requests for an answer', () => {
  for (const request of [
    'Show me photos and videos of AlgaeTree', 'Find 5 clips about this device',
    'More pictures please', 'Anam demo videos', 'Videos of the previous model',
    'Get me YouTube videos about Anam', 'Show Instagram reels about bicycles',
  ]) assert.equal(isMediaOnlyRequest(request), true, request);
  for (const request of [
    'Compare Anam alternatives and include videos of each',
    'Do deepresearch on these tools and show me photos',
    'Explain the pod and share images of it',
  ]) {
    assert.equal(isExplicitMediaSearch(request), true, request);
    assert.equal(isMediaRequest(request), true, request);
    assert.equal(isMediaOnlyRequest(request), false, request);
  }
});

test('the gallery presents every distinct image, video and article and preserves attribution', () => {
  for (const kind of ['image', 'video', 'article']) {
    const items = Array.from({ length: 12 }, (_, n) => ({
      url: `https://assets.example.com/${kind}-${n}`,
      source: `https://publisher.example.com/page-${n}`,
      title: "Space &amp; Science",
    }));
    const visible = referenceMediaItems([...items, items[0]], kind);
    assert.equal(visible.length, 12);
    assert.equal(visible.at(-1).title, 'Space & Science');
    assert.equal(visible.at(-1).sourceUrl, items[11].source);
    assert.equal(visible.at(-1).host, 'publisher.example.com');
  }
});

test('YouTube and Instagram embeds are constructed solely for known provider URLs', () => {
  const id = 'abcdefghijk';
  const [youtube, instagram, other] = referenceMediaItems([
    { url: `https://youtu.be/${id}`, platform: 'youtube', embed: 'https://arbitrary.example/embed' },
    { url: 'https://www.instagram.com/reel/ab_CD1/' },
    { url: 'https://videos.example/documentary', embed: 'https://youtube.com.evil.example/embed/abcdefghijk', platform: 'youtube' },
  ], 'video');
  assert.equal(youtube.player.url, 'https://www.youtube-nocookie.com/embed/abcdefghijk');
  assert.equal(instagram.player.url, 'https://www.instagram.com/reel/ab_CD1/embed/');
  assert.equal(other.player, null);
  assert.equal(other.sourceUrl, 'https://videos.example/documentary');
  const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url)));
  const csp = config.headers.flatMap(item => item.headers).find(header => header.key === 'Content-Security-Policy').value;
  const frames = csp.split(';').find(rule => rule.trim().startsWith('frame-src ')).split(/\s+/);
  for (const item of [youtube, instagram]) assert.ok(frames.includes(new URL(item.player.url).origin));
  assert.ok(!frames.includes('https:'));
});

test('external videos use direct playback or retain the source link; incomplete or unsafe records are ignored', () => {
  const [clip, external] = referenceMediaItems([
    { url: 'https://cdn.example.org/story.webm?version=2', source: 'https://publisher.example.org/story' },
    { source: 'https://social.example.org/post', title: 'Publisher video' },
    { url: 'javascript:invalid', embed: 'data:text/html,demo' },
    null,
  ], 'video');
  assert.equal(clip.player.type, 'video');
  assert.equal(clip.sourceUrl, 'https://publisher.example.org/story');
  assert.equal(external.player, null);
  assert.equal(external.url, 'https://social.example.org/post');
  for (const kind of ['image', 'video', 'article']) assert.deepEqual(referenceMediaItems([
    { url: 'javascript:invalid' }, { url: 'data:image/png;base64,AA' }, { url: 'http://127.0.0.1/private' },
  ], kind), []);
});

test('the chat gallery renders all references, including entries beyond the first row', async () => {
  const { createServer } = await import('vite');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const vite = await createServer({
    configFile: false, appType: 'custom', esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { default: Gallery } = await vite.ssrLoadModule('/src/components/Chat/RelatedMedia.jsx');
    const records = Array.from({ length: 9 }, (_, n) => ({ title: `Reference ${n}`, url: `https://source.example.org/record-${n}` }));
    const html = renderToStaticMarkup(createElement(Gallery, { media: { images: records, videos: records, articles: records } }));
    assert.equal([...html.matchAll(/<button /g)].length, 18);
    assert.equal([...html.matchAll(/<a /g)].length, 9);
    assert.match(html, /Open image: Reference 8/);
    assert.match(html, /Open video: Reference 8/);
    assert.match(html, /href="https:\/\/source.example.org\/record-8"/);
    assert.equal(renderToStaticMarkup(createElement(Gallery, { media: {} })), '');
  } finally { await vite.close(); }
});

test('saved chat media uses visible public citations and omits hidden links, code, downloads and signed URLs', async () => {
  const { extractCitedReferenceUrls } = await import('./referenceMedia.js');
  const content = [
    'AlgaeTree uses microalgae. [algaetree.in](<https://www.algaetree.in/>)',
    'An ordinary [signup link](https://apps.example.com/new-account) or a ![photo](https://assets.example.com/file.png) is not a citation.',
    '`[source](https://code.example.com/inline)`',
    '    [source](https://code.example.com/indent)',
    '```html\n[algaetree.in](https://algaetree.in/executable)\n<a href="https://bad.example.com/">Link</a>\n```',
    '### Sources',
    '[Publisher report](https://publication.example.org/report)',
    '- [Research brief](https://publication.example.org/record_(a))\n- [Author paper][paper]\n- [Private](http://127.0.0.1/internal)\n- [Signed](https://assets.example.com/secret?X-Amz-Signature=REDACTED)',
    '[paper]: https://publication.example.org/paper\n[unused]: https://unused.example.org/ref',
    '## Next steps\n\n[Register here](https://apps.example.com/register)',
  ].join('\n\n');
  const message = { role:'assistant', content };
  assert.deepEqual(await extractCitedReferenceUrls(message), ['https://www.algaetree.in/', 'https://publication.example.org/report', 'https://publication.example.org/record_(a)', 'https://publication.example.org/paper']);
  for (const flags of [
    { isStreaming: true }, { isThinkingActive: true }, { interrupted: true }, { recoveredLocally: true },
    { privateTalio: true }, { talioSealed: 'sealed' }, { workspaceHistory: true }, { localOnly: true },
    { role: 'user' }, { generatedMedia: { images: [] } }, { type: 'image_loading' },
  ]) {
    assert.deepEqual(await extractCitedReferenceUrls({ ...message, ...flags, media: { articles: [{ url: 'https://pub.example.org/read' }] } }), []);
  }
  assert.deepEqual(await extractCitedReferenceUrls({ role:'assistant', media:{articles:[{url:'https://pub.example.org/read'}]} }), ['https://pub.example.org/read']);
});

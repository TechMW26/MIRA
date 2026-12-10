import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPublisherMedia, publicMediaUrl, publisherVideo } from '../src/services/publisherMedia.js';
import { selectPublisherPages } from './_publisherMedia.js';

const page = { url: 'https://algaetree.in/', title: 'AlgaeTree' };

test('keeps the actual publisher photo and its embedded demonstration, excluding branding and namesakes', () => {
  const html = `
    <meta content="https://algaetree.com/og-image.png" property="og:image">
    <meta property="og:title" content="AlgaeTree">
    <img src="/logo.png" alt="AlgaeTree">
    <img src="/ping" width="1" height="1" alt="AlgaeTree">
    <img data-src="/Intro Section Image.webp" alt="AlgaeTree product">
    <img src="/_next/image?url=%2FIntro%20Section%20Image.webp&amp;w=512" alt="AlgaeTree product">
    <iframe src="https://www.youtube-nocookie.com/embed/Uar9PYreEOQ?rel=0" title="AlgaeTree homepage video"></iframe>
    <a href="https://youtu.be/Uar9PYreEOQ">AlgaeTree homepage video</a>
    <a href="https://youtu.be/abcdefghijk">Unrelated feature</a>
    <script>const fake = '<img alt="AlgaeTree" src="/made-up.jpg">'</script>
    <footer><img alt="AlgaeTree" src="/footer-background.jpg"></footer>`;
  const { images, videos } = extractPublisherMedia(html, page, 'algaetree');
  assert.deepEqual(images.map(item => [item.url, item.source]), [['https://algaetree.in/Intro%20Section%20Image.webp', page.url]]);
  assert.deepEqual(videos.map(item => [item.videoId, item.source]), [['Uar9PYreEOQ', page.url]]);
});

test('includes all distinct matched photos, captions and reader-discovered downloads', () => {
  const images = Object.fromEntries(Array.from({length: 12}, (_, i) => [`AlgaeTree in frame ${i}`, `https://media.example.org/image?id=${i}`]));
  const html = `<meta property="og:image" content="/og-image.jpg">
    <meta property="og:title" content="AlgaeTree">
    <figure><img src="/pod.webp"><figcaption>A full-size <strong>AlgaeTree</strong> pod</figcaption></figure>
    <video title="AlgaeTree in action"><source src="/demo.mp4"></video>
    <a href="https://instagram.com/reel/xyz42/">AlgaeTree installation</a>`;
  const media = extractPublisherMedia(html, {...page, images}, 'AlgaeTree');
  assert.equal(media.images.length, 13);
  assert.ok(media.images.some(image => image.title.includes('full-size') && image.url.endsWith('/pod.webp')));
  assert.deepEqual(media.videos.map(video => video.platform).sort(), ['article','instagram']);
  assert.ok(media.images.every(image => image.source === page.url));
});

test('uses publisher metadata for client-rendered articles, preserving distinct images and named video evidence', () => {
  const json = {
    '@graph': [
      { '@type': 'Product', name: 'AlgaeTree', image: ['https://cdn.example.org/pod.webp', '/north.webp'] },
      { '@type': 'VideoObject', name: 'A demonstration of AlgaeTree', embedUrl:'https://youtu.be/Uar9PYreEOQ' },
    ],
  };
  const media = extractPublisherMedia(`<script type="application/ld+json">${JSON.stringify(json)}</script>`, page, 'AlgaeTree');
  assert.equal(media.images.length, 2);
  assert.equal(media.videos[0].videoId, 'Uar9PYreEOQ');
  assert.equal(extractPublisherMedia('<meta property="og:image" content="https://algaetree.com/og-image.png">', page, 'AlgaeTree').images.length, 0);
  assert.equal(extractPublisherMedia('<meta content="/og-image.jpg" property="og:image">', page, 'AlgaeTree').images.length, 1);
});

test('visits the exact named publisher homepage and ranked subpages for definition media', () => {
  const { pages, entityHost } = selectPublisherPages([
    {url:'https://www.youtube.com/watch?v=abcdefghijk', title:'AlgaeTree namesake', snippet:'AlgaeTree was showcased in this unrelated installation.'},
    {url:'https://www.algaetree.in/technology', title:'AlgaeTree technology', snippet:'The AlgaeTree installation filters air using a microalgae photobioreactor.'},
    {url:'https://www.algaetree.in/technology', title:'Duplicate', snippet:'A duplicate AlgaeTree installation reference.'},
    {url:'https://algaetree.other.example.com/', title:'Another product', snippet:'Another product from the AlgaeTree collection.'},
  ], 'AlgaeTree');
  assert.equal(entityHost, 'algaetree.in');
  assert.deepEqual(pages.map(page => page.url), ['https://www.algaetree.in/', 'https://www.algaetree.in/technology']);
});

test('when a definition has no exact publisher, uses the same single referent as the answer', () => {
  const selected = selectPublisherPages([
    {url: 'https://science.example.org/named', title:'AlgaeTree technology', snippet:'The AlgaeTree installation filters air with microalgae.'},
    {url: 'https://www.youtube.com/watch?v=abcdefghijk', title:'AlgaeTree sculpture', snippet:'AlgaeTree is the name of an unrelated work by a different designer.'},
  ], 'AlgaeTree');
  assert.equal(selected.entityHost, '');
  assert.deepEqual(selected.pages.map(page => page.url), ['https://science.example.org/named']);
});

test('checks public media URLs without rejecting public hostnames starting with IPv6 prefix characters', () => {
  for (const url of ['https://fcbarcelona.com/', 'https://fd.example.org/image', 'https://fe80.example.org/video', 'https://[2606:4700::1111]/']) {
    assert.equal(publicMediaUrl(url), url);
  }
  for (const url of ['http://localhost./pic','http://app.internal./','http://[fd00::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://10.0.0.1/', 'https://u:p@example.org/pic', 'javascript:foo()', 'data:image/png,test']) {
    assert.equal(publicMediaUrl(url), '', url);
  }
  assert.equal(publisherVideo('https://notyoutube.example/watch?v=Uar9PYreEOQ'), null);
  assert.deepEqual(extractPublisherMedia('<img alt="AlgaeTree" src="/_next/image?url=http%3A%2F%2Flocalhost%2Fprivate">', page, 'AlgaeTree').images, []);
});

test('a citation without search terms omits background decorations and map tiles while retaining complete figures', () => {
  const media = extractPublisherMedia('<img src="/_next/image?url=%2Ffigma%2Fco2-card-bg.webp&amp;w=512">', {
    ...page,
    images: {
      'Image 1': 'https://tile.openstreetmap.org/4/11/6.png',
      'Image 2': 'https://alternate.example.org/tiles/14/1221/7890@2x.png',
      'Full map of installations': '/map-of-installations.png',
      'AlgaeTree product': '/pod.webp',
    },
  });
  assert.deepEqual(media.images.map(image => image.url), ['https://algaetree.in/map-of-installations.png', 'https://algaetree.in/pod.webp']);
});

test('finds named portraits on the exact publisher site, without attributing nearby names on other sites', () => {
  const title = 'Harbor Atlas Group';
  const html = '<a href="/harbor-atlas-films/"><img src="/tile.jpg" alt="Harbor Atlas Films"></a>' +
    '<figure><img src="/launch.jpg"><figcaption>Opening the coastal office</figcaption></figure>' +
    '<img src="/director.jpg"><div><h2>Jo Lee</h2></div>' +
    '<img src="/random.jpg"><p>Unrelated content</p><h2>Another person</h2>' +
    '<figure><img src="/tracking-pixel.jpg"><figcaption>Hidden tracker</figcaption></figure>';
  const refs = extractPublisherMedia(html, {url:'https://harboratlasgroup.com/team/', title}, title);
  assert.deepEqual(refs.images.map(item => item.title), ['Opening the coastal office', 'Jo Lee']);
  assert.deepEqual(extractPublisherMedia(html, {url:'https://journal.example/team/', title}, title).images, []);
});

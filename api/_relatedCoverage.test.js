import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesCoverage, mediaIdentity, relatedArticles } from './_relatedCoverage.js';
import { distinctMedia } from '../src/services/publisherMedia.js';

test('supplemental coverage needs the source name and its independently observed identity', () => {
  const pages = [{title:'AlgaeTree', snippet:'AlgaeTree builds self-sustaining microalgae installations.'}];
  const clips = ['Bhopal unveils AlgaeTree', "India's AlgaeTree project in Bhopal", 'AlgaeTree arrives in Bhopal, India'];
  const identity = mediaIdentity('AlgaeTree', pages, [{videos:clips.map(title => ({title}))}]);
  assert.equal(identity.named[0], 'bhopal');
  const matched = { title:'How the Algae Tree in Bhopal works', url:'https://journal.example/report' };
  const namesake = { title:'Algae Tree at another installation in India', url:'https://another.example/install' };
  const redirect = { ...matched, url:'https://news.google.com/rss/articles/redirect' };
  const relatedTo = 'https://algaetree.in/';
  assert.equal(matchesCoverage(matched, identity, true), true);
  assert.equal(matchesCoverage(namesake, identity, true), false);
  assert.deepEqual(relatedArticles([matched, namesake, redirect], identity, true, relatedTo).map(article => [article.url, article.relatedTo]), [[matched.url, relatedTo]]);
});

test('counts only distinct source images, including optimized and responsive variants', () => {
  const source = 'https://brand.example/';
  const urls = [
    source + 'panel%20-%20Mobile%20(1).webp',
    source + 'panel%20-%20Desktop.webp',
    source + '_next/image?url=%2Fpanel%20-%20Desktop.webp&w=100',
    ...Array.from({length:15}, (_, i) => source + 'photo-' + i + '.webp'),
  ];
  const photos = distinctMedia(urls.map(url => ({url})));
  assert.equal(photos.length, 10);
  assert.equal(photos[0].url, urls[0]);
  assert.equal(photos[1].url, urls[3]);
});

test('the same video counts once across watch, short and shared URLs', () => {
  const links = ['https://youtu.be/rNvnTIHp7qI', 'https://www.youtube.com/watch?v=rNvnTIHp7qI', 'https://youtube.com/shorts/rNvnTIHp7qI'];
  assert.deepEqual(distinctMedia(links.map(url => ({url}))), [{url:links[0]}]);
});

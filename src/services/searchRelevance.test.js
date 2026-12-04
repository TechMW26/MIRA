import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSearchSubject,
  extractDefinitionSubject,
  fuseSearchProviders,
  rankDefinitionEvidence,
  selectDefinitionEvidence,
  rankSearchResults,
} from './searchRelevance.js';

test('a definition cannot borrow technology, pilots or owners from a namesake', () => {
  const product = {title:'BrightForge', snippet:'BrightForge makes portable furnaces.',url:'https://brightforge.in/'};
  const details = {...product, url:'https://www.brightforge.in/technology'};
  const namesake = {...product, snippet:'BrightForge builds software and has a publishing pilot.',url:'https://brightforge.ai/'};
  const press = {...namesake, url:'https://news.example/software-pilot'};
  assert.deepEqual(selectDefinitionEvidence([product, namesake, details, press], 'BrightForge'), [product, details]);
  assert.deepEqual(selectDefinitionEvidence([press, {...press, url:'https://other.example/story'}], 'BrightForge'), [press]);
});

test('extracts the entity instead of conversational filler', () => {
  assert.equal(extractSearchSubject('What do you know about the AlgaeTree?'), 'AlgaeTree');
});

test('keeps the user spelling in public definition questions, including indirect requests', () => {
  for (const question of [
    'Can you tell me what an algaetree is ?',
    'Please search the web first and tell me what an algaetree is.',
    'What does “algaetree” mean?',
    'What exactly is an algaetree?',
  ]) {
    assert.equal(extractDefinitionSubject(question), 'algaetree');
    assert.equal(extractSearchSubject(question), 'algaetree');
  }
  assert.equal(extractDefinitionSubject('Could you explain who Ada Lovelace was?'), 'Ada Lovelace');
  assert.equal(extractDefinitionSubject('Define C++.'), 'C++');
  assert.equal(extractDefinitionSubject('Write a story about SparkCloud'), '');
});

test('ranks sources about an exact name before spaced near-matches and excludes guesses from word components', () => {
  const official = { title: 'Welcome', snippet: 'We design cloud infrastructure for independent studios.', url: 'https://sparkcloud.example/' };
  const alias = { title: 'Open source conference', snippet: 'Spark Cloud was presented at the conference as a server management tool.', url: 'https://news.example/conference' };
  const unrelated = { title: 'Spark Cloudhouse', snippet: 'Sprinklers spark as the storm cloud passes.', url: 'https://news.example/spark-cloud' };
  const restricted = { title: 'SparkCloud', snippet: 'Sign in to see more.', url: 'https://social.example/story' };
  const shortened = { title: 'SparkCloud system', snippet: 'SparkCloud', url: 'https://search.example/preview' };
  const records = [unrelated, restricted, shortened, alias, official];
  assert.deepEqual(rankDefinitionEvidence(records, 'sparkcloud'), [official, alias]);
  assert.equal(rankDefinitionEvidence([{...alias, snippet: 'SparkCloud™ hosts independent studios.'}], 'sparkcloud').length, 1);
  assert.deepEqual(fuseSearchProviders([{ provider:'test', results:records }], 'Spark Cloud', 8, 'sparkcloud').map(r => r.url), [official.url, alias.url]);
  assert.deepEqual(rankDefinitionEvidence([official], 'sparkcloudhouse'), []);
  assert.deepEqual(rankDefinitionEvidence([{...official, url:'https://news.example/c', title:'C# reference'}], 'C++'), []);
});

test('keeps relevant URL-backed results and drops generic filler matches', () => {
  const ranked = rankSearchResults([
    {
      title: 'Everything you need to know about trees',
      snippet: 'A general gardening guide.',
      url: 'https://example.com/trees',
    },
    {
      title: 'India installs its first Algae Tree',
      snippet: 'The AlgaeTree uses microalgae to capture carbon dioxide.',
      url: 'https://example.com/algae-tree',
    },
  ], 'What do you know about the AlgaeTree?');

  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].title, 'India installs its first Algae Tree');
});

test('fuses providers, ranks exact evidence first, and removes tracking duplicates', () => {
  const fused = fuseSearchProviders([
    {
      provider: 'brave',
      weight: 3,
      results: [{
        title: 'AlgaeTree captures urban carbon',
        snippet: 'An Algae Tree uses microalgae in an urban installation.',
        url: 'https://news.example/algae-tree?utm_source=search',
      }],
    },
    {
      provider: 'google',
      weight: 3,
      results: [{
        title: 'AlgaeTree captures urban carbon',
        snippet: 'The same AlgaeTree report.',
        url: 'https://news.example/algae-tree?utm_medium=web',
      }],
    },
    {
      provider: 'bing-web',
      weight: 1,
      results: [{
        title: 'Tree care guide',
        snippet: 'What to know about trees.',
        url: 'https://example.com/tree-care',
      }],
    },
  ], 'AlgaeTree');

  assert.equal(fused.length, 1);
  assert.equal(fused[0].provider, 'brave');
});

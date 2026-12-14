import test from 'node:test';
import assert from 'node:assert/strict';
import { definitionLookupScope } from './retrievalPolicy.js';
import {
  extractSearchSubject,
  extractDefinitionSubject,
  fuseSearchProviders,
  rankDefinitionEvidence,
  selectDefinitionEvidence,
  selectConceptEvidence,
  conceptReferenceRelevant,
  isExplanatoryReference,
  normalizeDefinitionIntent,
  rankSearchResults,
} from './searchRelevance.js';

test('concept galleries favor explainers over namesake film retrospectives and speculative personal claims', () => {
  const scope = {kind:'concept',qualifier:'chaos theory dynamical systems'};
  const video = {platform:'youtube',url:'https://www.youtube.com/watch?v=12345678901',snippet:'The Butterfly Effect. Chaos and suspense.'};
  assert.equal(conceptReferenceRelevant({...video,title:'Exploring The Bleak Chaos of THE BUTTERFLY EFFECT'},'butterfly effect',scope),false);
  assert.equal(conceptReferenceRelevant({...video,title:'Chaos: The Science of the Butterfly Effect'},'butterfly effect',scope),true);
  assert.equal(conceptReferenceRelevant({...video,title:'Chaos Theory and The Butterfly Effect'},'butterfly effect',scope),true);
  const physics = {kind:'concept',qualifier:'physics multiverse cosmology'};
  const article = {url:'https://magazine.example/essay',title:'A Version of You From a Parallel Universe Could Be Manipulating Your Life',snippet:'An opinion on parallel universes and quantum physics.'};
  assert.deepEqual(selectConceptEvidence([article],'parallel universe',physics),[]);
  assert.equal(conceptReferenceRelevant({...video,title:'How parallel universes might mean we are immortal (and explain déjà vu)',snippet:'A podcast on quantum physics and the multiverse.'},'parallel universe',physics),false);
  assert.equal(isExplanatoryReference({...article,title:'Could parallel universes exist?'},'parallel universe',physics),true);
  assert.equal(isExplanatoryReference({title:'Rainbows in optics'},'rainbows',{kind:'concept',qualifier:'optics'}),true);
  assert.equal(isExplanatoryReference({title:'प्रकाश का अपवर्तन'},'अपवर्तन',{kind:'concept',qualifier:'भौतिकी'}),true);
  assert.equal(isExplanatoryReference({title:'Qué es la entropía'},'entropía',{kind:'concept',qualifier:'física'}),true);
  assert.equal(isExplanatoryReference({...video,title:'Exploring The Bleak Chaos of THE BUTTERFLY EFFECT'},'The Butterfly Effect film',{kind:'entity',qualifier:'film'}),true);
});

test('a failed topic classification still rejects a movie recap for a neutral definition', () => {
  const item = { title: 'The Butterfly Effect 2004 Movie Explained', snippet: 'The butterfly effect is a film about alternate endings.', url: 'https://example.org/story' };
  assert.equal(conceptReferenceRelevant(item, 'butterfly effect', { kind: 'unknown', qualifier: '' }), false);
  assert.equal(conceptReferenceRelevant(item, 'The Butterfly Effect movie', { kind: 'entity', qualifier: 'film movie' }), true);
});

test('independent explanations match the intended sense, including synonyms and plurals', () => {
  const art = { url:'https://paralleluniverse.com.ua/', title:'Parallel Universe', snippet:'Original art project exploring human choice through sculpture.' };
  const astronomy = { url:'https://cosmology.example.edu/multiverse', title:'The multiverse', snippet:'Cosmology considers the possibility of many universes in some models.' };
  const physics = { url:'https://physics.example/journal', title:'Could parallel universes exist?', snippet:'Parallel universes are hypothetical. Researchers discuss multiverse models in physics.' };
  const namesake = { url:'https://awards.example/gallery', title:'Parallel Universe in Lviv', snippet:'A design award for this sculpture and art project.' };
  const movies = {url:'https://film.example/gallery',title:'Hollywood movies about parallel universes',snippet:'Explore the best multiverse stories inspired by quantum physics.'};
  const records = [art, astronomy, physics, namesake, movies];
  const concept = {kind:'concept', qualifier:'physics multiverse cosmology'};
  assert.deepEqual(new Set(selectConceptEvidence(records, 'parallel universe', concept).map(row=>row.url)), new Set([astronomy.url, physics.url]));
  const explicit = {kind:'entity', qualifier:'sculpture art Lviv'};
  assert.deepEqual(new Set(selectConceptEvidence(records, 'Parallel Universe', explicit).map(row=>row.url)), new Set([art.url, namesake.url]));
  assert.deepEqual(selectConceptEvidence([art], 'parallel universe', normalizeDefinitionIntent()), []);
  assert.deepEqual(normalizeDefinitionIntent({kind:'concept',qualifier:'site:example.org'}), {kind:'unknown',qualifier:''});
});

test('an explicitly disambiguated namesake cannot support a definition merely by mentioning its keywords', () => {
  const sky = {url:'https://science.example.edu/eclipse',title:'Eclipses of the Sun and Moon',snippet:'Astronomy describes what happens during an eclipse.'};
  const software = {url:'https://example.org/wiki/Eclipse_(software)',title:'Eclipse (software) - Wikipedia',snippet:'Eclipse developers once described eclipsing Sun Microsystems. The Java tools share the name eclipse.'};
  assert.deepEqual(selectConceptEvidence([software,sky],'Eclipse',{kind:'concept',qualifier:'astronomy eclipse sun moon'}),[sky]);
  assert.deepEqual(selectConceptEvidence([software,sky],'Eclipse',{kind:'entity',qualifier:'software Java'}),[software]);
});

test('definition scope retains a named work with its public location and artist while keeping private references local', () => {
  const subject='Parallel Universe art project in Lviv by Ihor Yaskevych';
  const request='What is the '+subject+'?';
  assert.equal(extractDefinitionSubject(request),subject);
  assert.deepEqual(definitionLookupScope(request),{subject,localOnly:false});
  assert.deepEqual(definitionLookupScope(request.replace('the Parallel','my private Parallel')),{subject:'',localOnly:true});
  const exhibition={url:'https://paralleluniverse.com.ua/en/',title:'Parallel Universe',snippet:'An original art project by Ihor Yaskevych in Lviv, Ukraine.'};
  const sky={url:'https://science.example.edu/universe',title:'Parallel Universe model',snippet:'Physical models in cosmology suggest other universes.'};
  assert.deepEqual(selectConceptEvidence([sky,exhibition],subject,{kind:'entity',qualifier:'art project Lviv Ihor Yaskevych'}),[exhibition]);
});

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

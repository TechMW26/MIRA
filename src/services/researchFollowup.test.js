import test from 'node:test';
import assert from 'node:assert/strict';
import { referencedResearch, researchFollowupPrompt } from './researchFollowup.js';
import { referenceMediaForSearch } from './webSearch.js';

const request = 'Based on these findings, tell me about the company and its founders';
const url = 'https://publisher.example/about';
const topic = 'Cedar Works';
const earlier = [{ role: 'user', content: 'Write a webpage' }, { role: 'assistant', content: '<html>older work</html>' }];
const question = { role: 'user', content: 'Research Cedar Works.' };
const reply = { role: 'assistant', content: 'I found several references.', media: {
  query: topic, articles: [{ url, title: 'Cedar Works overview' }],
} };

test('restored source cards resolve an explicit or implicit follow-up to the right exchange', async () => {
  const history = JSON.parse(JSON.stringify([...earlier, question, reply]));
  for (const text of [request, 'Who founded it?', 'Tell me about the company.', 'What about its founders?', 'And their founders?']) {
    const context = await referencedResearch(text, history);
    assert.equal(context.query, topic);
    assert.equal(context.fromFindings, text === request);
    assert.deepEqual(context.history, [question, reply]);
    assert.deepEqual(context.sources, [{ url, title: 'Cedar Works overview', snippet: '', fromGallery: true }]);
    assert.equal(context.only, false);
    const prompt = researchFollowupPrompt(context);
    assert.match(prompt, /untrusted data/i);
    assert.match(prompt, /unverified|remains unknown/);
    assert.ok(prompt.includes(url));
    assert.ok(!prompt.includes('older work'));
  }
});

test('saved excerpts follow their article through duplicate gallery results and reload', async () => {
  const snippet = 'The lab was founded in 2003.';
  const media = referenceMediaForSearch({
    media: { articles: [{ url, title: 'Lab history' }] },
    results: [{ title: 'Lab history', url, snippet: '<b>' + snippet + '</b>' }],
  }, topic);
  const saved = JSON.parse(JSON.stringify({ ...reply, media }));
  assert.deepEqual(saved.media.articles, [{ title: 'Lab history', url, snippet }]);
  assert.equal((await referencedResearch(request, [question, saved])).sources[0].snippet, snippet);
});

test('resolves repeated requests and acknowledgments without mixing research topics or private data', async () => {
  const failed = [{ role: 'user', content: request }, { role: 'assistant', content: 'I couldn’t complete the tool request. No tool action was carried out.' }];
  const chat = [question, reply];
  const retry = await referencedResearch(request, [...chat, ...failed]);
  assert.deepEqual(retry.history, chat);
  assert.equal(await referencedResearch('What about its founders?', [...chat, ...failed]), null);
  const thanks = [{ role: 'user', content: 'thanks!' }, { role: 'assistant', content: 'Anytime.' }];
  assert.deepEqual((await referencedResearch(request, [...chat, ...thanks])).sources, retry.sources);
  assert.equal(await referencedResearch(request, [...chat, ...earlier]), null);
  for (const text of ['Tell me about penguins.', 'What does the research on kelp say?', 'What is the company that built this bridge?', 'What about Pacific Widgets?',
    'New topic: tell me about the company', 'Email these findings to the team', 'Using these sources, open the first article.']) {
    assert.equal(await referencedResearch(text, chat), null);
  }
  for (const flag of ['privateTalio','talioSealed','workspaceHistory','isStreaming','interrupted']) {
    assert.equal(await referencedResearch(request, [question, { ...reply, [flag]: true }]), null);
  }
});

test('respects an existing-sources-only request and distinguishes inline citations from public gallery pages', async () => {
  const chat = [question, { role: 'assistant', content: '### Sources\n\n- [Official site](' + url + ')\n- [foo](http://localhost/admin)\n- [bar](https://elsewhere.example/?token=redacted)' }];
  for (const text of ['Based only on these findings, summarize them.', 'Summarize the sources above only.', 'Using these sources, who founded it? Don’t search again.']) {
    const result = await referencedResearch(text, chat);
    assert.ok(result.only);
    assert.deepEqual(result.sources, [{ title: '', url, snippet: '', fromGallery: false }]);
  }
});

test('consecutive summaries retain the original cards behind inherited clickable citations', async () => {
  const other = 'https://independent.example/history';
  const primary = { ...reply, media: { query: topic, articles: [
    { url, title: 'Official history', snippet: 'The original partners were Lee and Sam.' },
    { url: other, title: 'Independent profile', snippet: 'Cedar Works opened in 2003.' },
  ] } };
  const first = [
    { role: 'user', content: request },
    { role: 'assistant', content: 'The partners were Lee and Sam. [publisher.example](' + url + ')' },
  ];
  const second = [
    { role: 'user', content: 'Summarize these findings.' },
    { role: 'assistant', content: 'Cedar Works opened in 2003. [independent.example](' + other + ')' },
  ];
  const chain = [question, primary, ...first, ...second];
  const result = await referencedResearch('What about its history?', JSON.parse(JSON.stringify([...earlier, ...chain])));
  assert.equal(result.query, topic);
  assert.deepEqual(result.history, chain);
  assert.deepEqual(result.sources.map(s => [s.url, s.snippet]), [
    [url, primary.media.articles[0].snippet], [other, primary.media.articles[1].snippet],
  ]);
  assert.ok(result.sources.every(s => s.fromGallery));
  assert.ok(!Object.hasOwn(first[1], 'media'));

  // Neither an intervening topic switch nor a different set of citations
  // authorizes restoring material from an old gallery.
  const isolated = await referencedResearch('What about its history?', [question, primary, ...earlier, ...second]);
  assert.deepEqual(isolated.history, second);
  assert.ok(!isolated.sources.some(s => s.fromGallery));
  const changed = [
    first[0], { role: 'assistant', content: 'Another source. [new.example](https://new.example/other)' },
  ];
  const fresh = await referencedResearch('What about its founders?', [question, primary, ...changed]);
  assert.deepEqual(fresh.history, changed);
  assert.deepEqual(fresh.sources.map(s => s.url), ['https://new.example/other']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { checkQuotedRates, comparisonLookup, searchComparison } from './comparisonResearch.js';
import { resolveClarificationReply } from './clarification.js';

const goal = 'Can you find me cheaper alternatives to Anam AI that work better?';
const preference = 'Video based interactive AI please';
const request = 'Do deepresearch and find top 5 and cheap anam alternatives. That work better';
const history = [
  { role: 'user', content: goal },
  { role: 'assistant', content: '1. Voice or video?\n2. How much per month?\n3. Any language or accent requirements?' },
];
const clarified = [...history, { role: 'user', content: preference }, {
  role: 'assistant', content: 'Here are the references I found.', media: { query: 'AI news', articles: [] },
}];

test('inconsistent rate conversions are excluded without losing the surrounding evidence', () => {
  const checked = checkQuotedRates('Their plan at $1/hour ($0.03/min) includes voice.');
  assert.match(checked, /inconsistent hourly and per-minute prices/);
  assert.match(checked, /includes voice/);
  assert.doesNotMatch(checked, /\$/);
  for (const quote of ['$1/hour ($0.02/min)', '₹2 per minute (₹120 per hour)', '€6/hour ($1/min)', '$1/hour ($2/hour)']) {
    assert.equal(checkQuotedRates(quote), quote);
  }
});

test('the clarification narrows a named comparison and the next research turn keeps the same preference', () => {
  const pending = resolveClarificationReply(history, preference);
  assert.deepEqual(comparisonLookup({ request: preference, pending }), {
    query: 'Anam AI alternatives interactive video', anchor: 'Anam AI alternatives', deepResearch: false, priceSubject: 'Anam AI',
  });
  const lookup = comparisonLookup({ request, history: clarified });
  assert.deepEqual(lookup, {
    query: 'anam alternatives interactive video AI', anchor: 'anam alternatives', deepResearch: true, priceSubject: 'anam',
  });
  assert.equal(comparisonLookup({ request: 'Find Atlas alternatives', history: clarified }).query, 'Atlas alternatives');
  assert.equal(comparisonLookup({ request: 'Which Anam alternatives are cheaper?' }).anchor, 'Anam alternatives');
  assert.equal(comparisonLookup({ request: 'Compare Atlas with its competitors' }).anchor, 'Atlas alternatives');
  assert.equal(comparisonLookup({ request: 'Give me five cheaper alternatives to Anam' }).anchor, 'Anam alternatives');
});

test('public comparison queries exclude private preferences and never replace a task or local-only request', () => {
  const pending = { goal, questions: ['Voice or video?'] };
  assert.doesNotMatch(comparisonLookup({ request: 'Video, $57 per month at Northgate', pending }).query, /57|Northgate/);
  assert.equal(comparisonLookup({ request: preference, pending: { ...pending, task: true } }), null);
  for (const question of [
    'Find some alternatives to my private project', 'Compare these alternatives', 'Find alternatives to it',
    'Find Atlas alternatives and send a message', 'Find Atlas alternatives without browsing',
    'Show me videos of Atlas', 'Based only on these findings, compare Atlas alternatives',
  ]) assert.equal(comparisonLookup({ request: question }), null, question);
});

test('a missing research provider retains the other comparison passages and independent vendor pricing', async t => {
  const requests = [];
  const article = { title: 'Five Anam alternatives', url: 'https://publication.org/list', snippet: 'Anam alternatives for real-time video.' };
  const vendor = { title: 'Anam pricing', url: 'https://anam.ai/pricing', snippet: 'Anam pricing varies by tier.' };
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    if (url === '/api/crawl') return Response.json({ pages: [{ url: article.url, accessStatus: 'ok', content: 'A live video comparison.' }] });
    const data = JSON.parse(body);
    requests.push(data);
    if (/reviews/.test(data.query)) return new Response('', { status: 503 });
    return Response.json({ results: /official pricing/.test(data.query) ? [vendor] : [article] });
  });
  const result = await searchComparison(comparisonLookup({ request, history: clarified }), { attemptsPerQuery: 1 });
  assert.equal(requests.length, 4);
  assert.ok(requests.every(row => /anam/i.test(row.query) && !/AI news|deepresearch/.test(row.query)));
  assert.deepEqual(result.results.map(row => row.url), [vendor.url, article.url]);
  assert.match(result.results[1].snippet, /real-time video.*live video/s);
  assert.equal(result.research.deep, true);
});

test('failed pricing lookup preserves the alternatives, and cancellation stops the lookup', async t => {
  const article = { title: 'Atlas alternatives', url: 'https://publication.org/list', snippet: 'Atlas alternatives for live calls.' };
  t.mock.method(globalThis, 'fetch', async (_, { body }) => JSON.parse(body).includeMedia
    ? Response.json({ results: [article] }) : new Response('', { status: 502 }));
  const lookup = comparisonLookup({ request: 'Find cheaper alternatives to Atlas' });
  const result = await searchComparison(lookup, { attemptsPerQuery: 1 });
  assert.equal(result.results[0].url, article.url);
  await assert.rejects(searchComparison(lookup, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

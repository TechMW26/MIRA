import test from 'node:test';
import assert from 'node:assert/strict';
import { rejectedToolLookupQuery } from './rejectedToolLookup.js';
import { rankSearchResults } from './searchRelevance.js';

const question = "Given the current gas prices and electricity prices in India, don't you think this will be cheaper, also what if we integrate it with solar energy battery?";
const lookup = (request, extra = {}) => rejectedToolLookupQuery({ request, allowSearch: true, ...extra });
const history = [
  { role: 'user', content: 'What is an induction cooker?' },
  { role: 'assistant', content: 'An induction cooker heats suitable cookware electrically.' },
];

test('a rejected proposal becomes a focused public search for the current comparison inputs', () => {
  const source = { title: 'Published household tariff for induction cooking, LPG gas prices and solar batteries in India',
    url: 'https://example.org/household-energy',
    snippet: 'Synthetic published household tariff for electricity and LPG gas price comparisons for induction cooking and solar battery power in India.' };
  for (const previous of [history, []]) {
    const query = lookup(question, { history: previous });
    for (const word of ['gas', 'electricity', 'India', 'solar', 'battery']) assert.ok(query.includes(word), query);
    assert.doesNotMatch(query, /don't you think|what if we/i);
    assert.deepEqual(rankSearchResults([source], query).map(x => x.url), [source.url]);
  }
  assert.match(lookup(question, { history }), /induction cooker/i);
  assert.equal(lookup('How much does it cost now?'), '');
});

test('private history is kept out of the query even when the current comparison can be researched', () => {
  const privateHistory = [
    { role: 'user', content: 'What is our internal project GoldFinch?' },
    { role: 'assistant', content: 'The private project is worth 74253.',
      media: { query: 'goldfinch', articles: [{url:'https://intranet.internal/projects'}] } },
  ];
  const query = lookup(question, { history: privateHistory });
  assert.match(query, /electricity/);
  assert.doesNotMatch(query, /74253|goldfinch|intranet/i);
});

test('recovery cannot schedule or replay side effects, publish sensitive requests, or override an offline choice', () => {
  const actions = ['Remind me to check today’s gas price.', 'Get the current electricity cost and email my manager.',
    'What is the password for our project?', 'Use the attached document for current tariffs.',
    'Keep this offline. What do current prices mean?', 'Write me a new story about a cheaper battery.',
    'Hello there', 'Show me my current reminders'];
  for (const prompt of actions) assert.equal(lookup(prompt), '', prompt);
  assert.equal(lookup(question, { allowSearch:false }), '');
});

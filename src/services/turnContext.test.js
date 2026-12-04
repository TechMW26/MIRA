import test from 'node:test';
import assert from 'node:assert/strict';
import { getReferencedTurn, selectTurnContext } from './turnContext.js';
import { runAgentTask } from './agentTask.js';

const history = [
  { role: 'user', content: 'Build a website for Nebula' },
  { role: 'assistant', content: '<html><style>body{color:red}</style>NEBULA ARTIFACT</html>' },
  { role: 'user', content: 'Tell me about yourself' },
  { role: 'assistant', content: 'I am MIRA.' },
];
test('a standalone workshop request does not inherit website code or identity answers', () => {
  assert.deepEqual(selectTurnContext('Can you help me plan a workshop please?', history), []);
});
test('explicit artifact references and short followups retain context', () => {
  for (const request of ['Please improve that page', 'Continue', 'What about accessibility?']) {
    assert.equal(selectTurnContext(request, history), history);
  }
});
test('same-subject requests select the related turn instead of the latest unrelated answer', () => {
  assert.deepEqual(selectTurnContext('Please explain the architecture of Nebula', history), history.slice(0, 2));
});
test('clarification replies retain the original task but explicit topic switches do not', () => {
  const pending = [...history, {role:'assistant', clarification:{questions:['What budget?']}}];
  assert.equal(selectTurnContext('Use a budget of 5000 dollars', pending), pending);
  assert.deepEqual(selectTurnContext('New topic: explain photosynthesis', pending), []);
});
test('failed HTML stays in task details and blocks dependent reasoning or conclusion', async () => {
  const prompts = [];
  let execution = 0;
  const output = await runAgentTask({goal:'Plan a workshop',generate:async(prompt, options)=>{
    prompts.push({prompt,phase:options.phase});
    if(options.phase==='planning')return JSON.stringify([{title:'Review',instruction:'Review constraints',tool:'reason'},{title:'Schedule',instruction:'Prepare schedule',tool:'reason'}]);
    if(options.phase==='synthesizing')return 'Workshop plan: two sessions and a break.';
    return ++execution===1 ? {answer:'<html>REJECTED_NEBULA_ARTIFACT</html>',incomplete:true} : 'Use two sessions.';
  }});
  assert.match(output,/REJECTED_NEBULA_ARTIFACT/);
  for(const {prompt} of prompts.slice(2)) assert.doesNotMatch(prompt,/REJECTED_NEBULA_ARTIFACT/);
  assert.equal(execution,1);
  assert.equal(prompts.filter(p=>p.phase==='synthesizing').length,0);
  assert.match(output,/dependent work was not executed/);
});

test('a philosophical follow-up preserves the idea introduced by MIRA in the relevant exchange', () => {
  const exchange = [{role:'user', content:'Do you believe in the theory?'}, {role:'assistant', content:'I would treat a belief as a commitment I could revise if another explanation made better predictions.'}];
  assert.deepEqual(selectTurnContext('How is it to be made possible for you to get a belief system?', [...history, ...exchange]), exchange);
});

const websiteRequest = 'Create a website for this concept please in bootstrap.';
const conceptExchange = [
  {role:'user', content:'What is an Algaetree ?'},
  {role:'assistant', content:'AlgaeTree™ is a Mushroom World Group system for urban carbon capture that uses microalgae in a transparent bioreactor. [AlgaeTree](https://www.algaetree.in/)'},
];

test('a website brief can reuse the immediately explained concept and its sources across a change of format', () => {
  const previous = [...history, ...conceptExchange];
  assert.deepEqual(getReferencedTurn(websiteRequest, previous), conceptExchange);
  assert.deepEqual(selectTurnContext(websiteRequest, previous), conceptExchange);
  assert.deepEqual(getReferencedTurn('Turn that into a sales pitch.', previous), conceptExchange);
  assert.deepEqual(getReferencedTurn('Build a Bootstrap site for it.', previous), conceptExchange);
  assert.deepEqual(getReferencedTurn('Build a website for a dog shelter in Bootstrap.', previous), []);
});

test('concept material includes the user’s follow-up corrections and excludes social acknowledgments', () => {
  const correction = [{role:'user', content:'Also explain its function to visitors.'}, {role:'assistant', content:'We can show how the reactor works.'}];
  const social = [{role:'user', content:'Thanks!'}, {role:'assistant', content:'You are welcome.'}];
  assert.deepEqual(getReferencedTurn(websiteRequest, [...history, ...conceptExchange, ...correction, ...social]), [...conceptExchange, ...correction]);
});

test('an unchosen pair of concepts is available for clarification but is never labeled resolved', () => {
  const alternatives = [
    {role:'user', content:'Suggest two different concepts for my next product.'},
    {role:'assistant', content:'Two possible concepts: a winter walking map or a language-learning game. Which one do you prefer?'},
  ];
  assert.deepEqual(getReferencedTurn(websiteRequest, []), []);
  assert.deepEqual(getReferencedTurn(websiteRequest, [
    {role:'user', content:'I have an idea.'},
    {role:'assistant', content:'Tell me more about your idea.'},
  ]), []);
  assert.deepEqual(getReferencedTurn(websiteRequest, [...conceptExchange, ...alternatives]), []);
  assert.deepEqual(selectTurnContext(websiteRequest, [...conceptExchange, ...alternatives]), alternatives);
  const chosen = [{role:'user', content:'The second one.'},{role:'assistant', content:'We will use the language-learning game.'}];
  assert.deepEqual(getReferencedTurn(websiteRequest, [...alternatives, ...chosen]), [...alternatives, ...chosen]);
});

test('concept references respect explicit topic resets', () => {
  const current = [
    {role:'user', content:'New topic: I run a volunteer seed exchange.'},
    {role:'assistant', content:'A neighborhood seed exchange lets gardeners swap seeds.'},
  ];
  assert.deepEqual(getReferencedTurn(websiteRequest, [...conceptExchange, ...current]), current);
  assert.deepEqual(getReferencedTurn('New topic: create a website for this concept.', conceptExchange), []);
});

test('a new inline concept wins over a previous explanation, while output constraints preserve it', () => {
  for (const request of [
    'Create a website for this concept: a neighborhood book exchange.',
    'Make a page for this idea — a bookstore that delivers by bicycle.',
  ]) {
    assert.deepEqual(getReferencedTurn(request, conceptExchange), []);
    assert.deepEqual(selectTurnContext(request, conceptExchange), []);
  }
  assert.deepEqual(getReferencedTurn('Build a site for this concept: use Bootstrap.', conceptExchange), conceptExchange);
});

test('a failed definition lookup is never treated as a resolved website subject', () => {
  for (const failed of [
    'I couldn’t verify “AlgaeTree” because the web lookup failed. You can retry, or share the page where you saw the name.',
    'The web lookup failed. Please retry.',
  ]) assert.deepEqual(getReferencedTurn(websiteRequest, [conceptExchange[0], {role:'assistant', content:failed}]), []);
});

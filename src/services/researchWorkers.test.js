import assert from 'node:assert/strict';
import test from 'node:test';
import { runResearchWorkers } from './researchWorkers.js';
import { runAgentTask, extractAgentTaskAnswer } from './agentTask.js';

const entry = key => ({ results: [{ title: key, snippet: 'Observed source text', url: 'https://example.org/' + key }] });

test('lead delegates independent public evidence in parallel, reviews each branch, then synthesizes in plan order', async () => {
  const phases = [];
  const queries = [];
  const reviewPrompts = [];
  let finishFirst;
  const plan = [
    { id: 'a', dependsOn: [], title: 'Water', tool: 'web.search', instruction: 'Check water demand', query: 'rainwater demand' },
    { id: 'b', dependsOn: [], title: 'Power', tool: 'web.search', instruction: 'Check power demand', query: 'solar demand' },
    { id: 'c', dependsOn: ['a', 'b'], title: 'Compare', tool: 'reason', instruction: 'Compare demand' },
  ];
  const output = await runAgentTask({
    goal: 'Research water and electricity demand', requiresResearch: true,
    generate: async (prompt, {phase}) => {
      if (phase === 'planning') return JSON.stringify(plan);
      if (phase === 'reviewing-evidence') {
        reviewPrompts.push(prompt);
        return '{"sources":[1],"needsMore":false}';
      }
      assert.match(prompt, /https:\/\/example.org\/water/);
      assert.match(prompt, /https:\/\/example.org\/power/);
      return 'Water demand and power demand have different seasonal peaks.';
    },
    search: async query => {
      queries.push(query);
      if (query.includes('rainwater')) return new Promise(resolve => { finishFirst = () => resolve(entry('water')); });
      finishFirst(); return entry('power');
    },
    onPhase: info => phases.push(info),
  });
  assert.equal(queries.length, 2);
  assert.equal(reviewPrompts.length, 2);
  assert.doesNotMatch(reviewPrompts[0], /example.org\/power/);
  assert.deepEqual(phases.filter(p => p.phase === 'step-completed').map(p => p.step), [1, 2, 3]);
  assert.match(extractAgentTaskAnswer(output), /different seasonal peaks/);
});

test('worker can investigate one gap, deduplicates sources, and cannot invent source links', async () => {
  const calls = [];
  let reviews = 0;
  const [result] = await runResearchWorkers({
    assignments: [{ instruction: 'Compare measures', queries: ['primary', 'alternate', 'unused'] }],
    search: async query => { calls.push(query); return { results: query === 'primary' ? entry('a').results : [...entry('a').results, ...entry('b').results] }; },
    generate: async () => ++reviews === 1 ? '{"sources":[],"needsMore":true}' : '{"sources":[2,2],"needsMore":false}',
  });
  assert.deepEqual(calls, ['primary', 'alternate']);
  assert.deepEqual(result.results, entry('b').results);
  assert.equal(result.unreviewed, false);
});

test('reviewer can redirect the one recovery search toward the requested primary publisher', async () => {
  const queries = [];
  const [report] = await runResearchWorkers({
    assignments:[{instruction:'Check the official measurement',queries:['earth distance','earth distance primary sources']}],
    search: async query => { queries.push(query); return entry(query.includes('site:') ? 'official' : 'commentary'); },
    generate: async () => queries.length === 1
      ? '{"sources":[],"needsMore":true,"nextQuery":"site:nasa.gov earth distance"}'
      : '{"sources":[2],"needsMore":false}',
  });
  assert.deepEqual(queries, ['earth distance', 'site:nasa.gov earth distance']);
  assert.deepEqual(report.results, entry('official').results);
});

test('one failed branch retains its status and the other branch can still contribute evidence', async () => {
  const reports = await runResearchWorkers({
    assignments: [{ queries:['down','retry'], instruction:'Availability' }, { queries:['good'], instruction:'Quality' }],
    search: async q => { if (q === 'good') return entry(q); throw Error('unreachable'); },
    generate: async () => '{"sources":[999],"needsMore":false}',
  });
  assert.match(reports[0].error, /unavailable/);
  assert.deepEqual(reports[1].results, entry('good').results);
  assert.ok(reports[1].unreviewed);
});

test('cancelling workers propagates to retrieval and prevents review and fallback', async () => {
  const controller = new AbortController();
  const run = runResearchWorkers({
    signal: controller.signal, assignments: [{ queries:['q','retry'], instruction:'Quality' }],
    search: async (_query, {signal}) => { controller.abort(); signal.throwIfAborted(); },
    generate: () => assert.fail('review after cancellation'),
  });
  await assert.rejects(run, {name:'AbortError'});
});

test('a resumed research plan respects a new instruction to work offline', async () => {
  const checkpoint = {
    plan: [
      {title: 'Background', instruction: 'Read supplied notes', tool: 'reason'},
      {title: 'Market research', instruction: 'Find public data', tool: 'web.search', query: 'community garden demand'},
    ],
    results: [{status: 'done', text: 'Residents already volunteered.'}],
  };
  const phases = [];
  const answer = await runAgentTask({
    goal: 'Research the case for a community garden', requiresResearch: true, allowWebResearch: false,
    checkpoint, search: () => assert.fail('unexpected network activity'),
    onPhase: phase => phases.push(phase),
    generate: async prompt => {
      assert.match(prompt, /Residents already volunteered/);
      assert.match(prompt, /Use only the supplied information/);
      return 'Volunteer interest is established. The size of local demand is unknown.';
    },
  });
  assert.match(extractAgentTaskAnswer(answer), /size of local demand is unknown/);
  assert.deepEqual(phases.filter(p => p.phase === 'executing').map(p => p.title), ['Assess available evidence']);
});

test('cancelling a single search ends the task without retry, conclusion, or a failed step', async () => {
  const controller = new AbortController();
  const phases = [];
  const run = runAgentTask({
    goal: 'Research the case for community gardens', signal: controller.signal,
    generate: async (_prompt, {phase}) => {
      assert.equal(phase, 'planning');
      return '[]';
    },
    search: async (_query, {signal}) => { controller.abort(); assert.equal(signal.aborted, true); return entry('unused'); },
    onPhase: phase => phases.push(phase),
  });
  await assert.rejects(run, {name: 'AbortError'});
  assert.equal(phases.some(p => ['step-retrying', 'step-error', 'synthesizing'].includes(p.phase)), false);
});

test('an invalid planner response is repaired before any text is sent to public search', async () => {
  let plans = 0;
  const queries = [];
  const goal = 'Research a compound question and compare the two findings in a short answer.';
  const output = await runAgentTask({
    goal, requiresResearch: true,
    generate: async (prompt, {phase}) => {
      if (phase === 'planning' && !plans++) return 'The plan would be to check the facts.';
      if (phase === 'planning') {
        assert.match(prompt, /did not validate/);
        return JSON.stringify([
          {id:'lookup', title:'Look up evidence', instruction:'Check the measurement', tool:'web.search', query:'garden rainfall', dependsOn:[]},
          {id:'final', title:'Compare', instruction:'Explain the difference', tool:'reason', dependsOn:['lookup']},
        ]);
      }
      return 'Rainfall was measured in the garden.';
    },
    search: async query => { queries.push(query); return entry('rainfall'); },
  });
  assert.deepEqual(queries, ['garden rainfall']);
  assert.equal(plans, 2);
  assert.match(extractAgentTaskAnswer(output), /garden/);
});

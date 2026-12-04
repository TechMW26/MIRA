import assert from 'node:assert/strict';
import test from 'node:test';
import { auditResearchConclusion, runResearchWorkers } from './researchWorkers.js';
import { runAgentTask, extractAgentTaskAnswer, extractAgentTaskFallback } from './agentTask.js';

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
      if (phase === 'auditing-conclusion') {
        assert.match(prompt, /Observed source text/);
        return '{"decision":"confirmed","sources":[1,2]}';
      }
      assert.equal(phase, 'executing', 'use the completed comparison directly for the audit');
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

test('a separate claim audit removes unsupported precision, keeps raw evidence and resolves real citations', async () => {
  const records = [{url:'https://example.org/study',title:'Study',snippet:'The surveyed sites averaged about 20 meters.'}];
  const draft = 'The height is exactly 20 meters by definition, so all sites agree.';
  let calls = 0;
  const {answer} = await auditResearchConclusion({
    question:'What was the average surveyed height?', draft, records,
    generate:async (prompt,{phase}) => {
      calls++;
      assert.equal(phase,'auditing-conclusion');
      assert.match(prompt,/averaged about 20 meters/);
      assert.ok(prompt.includes(draft));
      return '{"decision":"corrected","answer":"The average was about 20 meters. [S1]","sources":[1]}';
    },
  });
  assert.equal(calls,1);
  assert.match(answer,/about 20 meters/);
  assert.match(answer,/https:\/\/example.org\/study/);
  assert.doesNotMatch(answer,/exactly|by definition|\[S1\]/);
});

test('malformed, unsupported and incomplete audits return only the verification limit', async () => {
  const options = {question:'What was the average?', draft:'Unverified result', records:entry('record').results};
  for (const report of [
    'Unparseable', {answer:'{"decision":"confirmed","sources":[1]}',incomplete:true},
    '{"decision":"unverified"}', '{"decision":"confirmed","sources":[88]}',
    '{"decision":"corrected","answer":"See [X](https://invented.test).","sources":[1]}',
    '{"decision":"corrected","answer":"Guess [S88]","sources":[1]}',
  ]) {
    const answer = await auditResearchConclusion({...options, generate: async () => report});
    assert.equal(answer.answer, undefined);
    assert.match(answer.fallback, /could not verify/);
    assert.match(answer.fallback, /example.org\/record/);
    assert.doesNotMatch(answer.fallback, /Unverified result|invented.test/);
  }
  const withInventedDraft = await auditResearchConclusion({...options, draft:'Reported at https://invented.test/report.',generate:async ()=>'{"decision":"confirmed","sources":[1]}'});
  assert.match(withInventedDraft.fallback,/could not verify/);
});

test('the final evidence audit honors cancellation and model refusals', async () => {
  const options = {question:'What did the study report?', draft:'A result', records:entry('record').results};
  await assert.rejects(auditResearchConclusion({...options,generate:async ()=>'{"status":"declined"}'}),{name:'TaskDeclinedError'});
  const c = new AbortController();
  await assert.rejects(auditResearchConclusion({...options,signal:c.signal, generate:async () => {c.abort(); return 'late';}}),{name:'AbortError'});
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

test('empty retrieval requests a simpler query and keeps the original publisher', async () => {
  for (const suggested of ['solar data', null]) {
    const queries = [];
    const [report] = await runResearchWorkers({
      assignments: [{instruction:'Find the reported solar measurement',queries:['site:example.org average solar power measurement','average solar power measurement primary sources']}],
      search: async query => { queries.push(query); return queries.length === 1 ? {results:[]} : entry('official'); },
      generate: async prompt => {
        if (queries.length > 1) return '{"sources":[1],"needsMore":false}';
        assert.match(prompt, /"records":\[\]/);
        return suggested ? JSON.stringify({sources:[],needsMore:true,nextQuery:suggested}) : 'invalid review';
      },
    });
    assert.deepEqual(queries, ['site:example.org average solar power measurement', suggested ? 'site:example.org solar data' : 'site:example.org solar power']);
    assert.deepEqual(report.results, entry('official').results);
  }
});

test('a failed audit after checkpoint resume marks synthesis partial and preserves retrieved links only', async () => {
  const phases = [];
  const output = await runAgentTask({
    goal:'Compare the studies', checkpoint: {
      plan: [{title:'A',instruction:'Read A',tool:'web.search'},{title:'B',instruction:'Read B',tool:'web.search'}],
      results: ['a','b'].map(key => ({status:'done',text:'Worker interpretations are private',researchRecords:entry(key).results})),
    },
    generate:async (prompt,{phase})=>{
      if (phase === 'synthesizing') return 'Unsupported precision from the draft.';
      assert.equal(phase, 'auditing-conclusion');
      assert.doesNotMatch(prompt, /Worker interpretations are private/);
      return 'invalid audit';
    },
    onPhase:p=>phases.push(p.phase),
  });
  assert.equal(extractAgentTaskAnswer(output), '');
  const fallback = extractAgentTaskFallback(output);
  assert.match(fallback, /could not verify/);
  assert.match(fallback, /https:\/\/example.org\/a/);
  assert.doesNotMatch(fallback, /Unsupported precision/);
  assert.ok(phases.includes('summary-error'));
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

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAgentPlan, runAgentTask } from './agentTask.js';
import { readChatResponse } from './api.js';
import { completeChatResponse } from './responseContinuation.js';
import { TaskDeclinedError } from './taskResultQuality.js';

const gated = { answer: '{"questions":["placeholder"]}', finishReason: 'content_filter' };
const declined = { answer: '{"status":"declined"}', finishReason: 'stop' };
const plan = [
  { id: 'one', dependsOn: [], title: 'First', instruction: 'Prepare an outline.', tool: 'reason' },
  { id: 'two', dependsOn: ['one'], title: 'Second', instruction: 'Write the notes.', tool: 'reason' },
];

for (const [phase, stop] of [['planning', gated], ['executing', declined], ['synthesizing', gated]]) {
  test('terminal decision during ' + phase + ' prevents fallback, retry and further work', async () => {
    let stopped = false;
    const events = [];
    await assert.rejects(runAgentTask({
      goal: 'Plan a workshop.', onPhase: event => events.push(event.phase),
      generate: async (_, options) => {
        assert.equal(stopped, false);
        if (phase === options.phase) { stopped = true; return stop; }
        return options.phase === 'planning' ? JSON.stringify(plan) : 'A usable workshop outline.';
      },
      search: () => assert.fail('No lookup after terminal decision'),
    }), TaskDeclinedError);
    assert.equal(stopped, true);
    assert.equal(events.includes('step-retrying'), false);
    assert.equal(events.includes('awaiting-input'), false);
  });
}

test('a plan decline has no deterministic fallback', () => {
  assert.throws(() => parseAgentPlan('{"status":"declined"}'), TaskDeclinedError);
});

test('closed evidence review never promotes sources or runs alternatives and synthesis', async () => {
  const researchPlan = [0, 1].map(index => ({
    id: 'branch' + index, dependsOn: [], title: 'Evidence ' + index,
    instruction: 'Check public examples ' + index, tool: 'web.search', query: 'public examples ' + index,
  }));
  const phases = [];
  const queries = [];
  await assert.rejects(runAgentTask({
    goal: 'Research public examples.', requiresResearch: true,
    search: async query => { queries.push(query); return { results: [{ title: 'Example', url: 'https://example.org', snippet: 'Candidate.' }] }; },
    generate: async (_, {phase}) => {
      phases.push(phase);
      if (phase === 'planning') return JSON.stringify(researchPlan);
      return { answer: '{"sources":[1],"needsMore":true}', finishReason: 'content_filter' };
    },
  }), TaskDeclinedError);
  assert.deepEqual(phases, ['planning', 'reviewing-evidence']);
  assert.equal(queries.length, 2);
});

test('provider filtering discards partial continuation and returns a terminal chat message', async () => {
  let calls = 0;
  const result = await completeChatResponse({ messages: [] }, async () => {
    if (++calls === 1) return { answer: 'Intermediate partial output', incomplete: true };
    return readChatResponse(new Response('data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}\n\n'));
  });
  assert.equal(calls, 2);
  assert.equal(result.incomplete, false);
  assert.equal(result.finishReason, 'content_filter');
  assert.match(result.answer, /that request/);
  assert.doesNotMatch(result.answer, /Intermediate/);
});

test('a streamed refusal stays terminal even when followed by a normal stop', async () => {
  const wire = [
    { choices: [{ delta: { content: 'Partial draft' } }] },
    { choices: [{ delta: { refusal: 'Declined' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ].map(chunk => 'data: ' + JSON.stringify(chunk)).join('\n') + '\ndata: [DONE]\n';
  const result = await readChatResponse(new Response(wire));
  assert.equal(result.finishReason, 'content_filter');
  assert.doesNotMatch(result.answer, /Partial draft/);
});

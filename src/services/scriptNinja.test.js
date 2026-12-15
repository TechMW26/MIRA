import test from 'node:test';
import assert from 'node:assert/strict';
import {requestScriptNinja, SCRIPT_NINJA_URL} from '../../api/_scriptNinja.js';
import {POST, miraChatResponse, deepSeekChatResponse} from '../../api/chat.js';
import {GET} from '../../api/health.js';
import { resolveScriptNinjaModel } from '../../api/_scriptNinja.js';
import { normalizeModel, getSelectedModel, setSelectedModel } from './modelPreference.js';
import { MIRA_SELF_REFERENCE } from '../config/miraPersonality.js';
import { composeMiraSystemPrompt, MIRA_PLANNING_INSTRUCTION } from '../config/systemPrompt.js';
import { buildTaskHandoff, extractAgentTaskAnswer, runAgentTask, taskWorkerSystemPrompt } from './agentTask.js';
import { chatPlanRequest, planTableGuidance, preservePlanTableTitle } from './planTable.js';

async function mocked(fetchImpl, run) {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SCRIPT_NINJA_KEY;
  process.env.SCRIPT_NINJA_KEY = 'test-only-placeholder';
  globalThis.fetch = fetchImpl;
  try { await run(); } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.SCRIPT_NINJA_KEY;
    else process.env.SCRIPT_NINJA_KEY = originalKey;
  }
}

test('Script Ninja uses private authorization, non-streaming requests and host tool schemas', async()=>{
  await mocked(async(url, options)=>{
    assert.equal(url,SCRIPT_NINJA_URL);
    assert.equal(options.headers.Authorization,'Bearer test-only-placeholder');
    const body=JSON.parse(options.body);
    assert.equal(body.stream,false);
    assert.equal(body.model,'ninja-fast');
    assert.equal(body.max_tokens,256);
    assert.equal(body.tools[0].function.name, 'user__ask');
    assert.equal(Object.hasOwn(body, 'parallel_tool_calls'), false);
    assert.doesNotMatch(options.body,/test-only-placeholder/);
    return Response.json({choices:[{message:{content:'[MIRA_TOOL: {"name":"user.ask","arguments":{"questions":["Which city?"]}}]'},finish_reason:'stop'}]});
  },async()=>{
    const result=await requestScriptNinja({messages:[{role:'user',content:'Check the weather'}],tools:[{type:'function',function:{name:'user.ask'}}],maxTokens:256});
    assert.match(result.message.content,/user.ask/);
  });
});

test('chat adapts non-streaming answers and preserves length finish reason for continuation',async()=>{
  await mocked(async()=>Response.json({model:'ninja-fast',choices:[{message:{content:'Partial answer'},finish_reason:'length'}]}),async()=>{
    const response=await miraChatResponse({messages:[{role:'user',content:'Explain a topic'}]});
    assert.equal(response.headers.get('x-mira-provider'),'script-ninja');
    assert.match(response.headers.get('content-type'),/ndjson/);
    const body=JSON.parse(await response.text());
    assert.equal(body.done_reason,'length');
    assert.equal(body.message.content,'Partial answer');
    const health=await (await GET()).json();
    assert.equal(health.primaryProvider,'script-ninja');
    assert.equal(health.ready,true);
  });
});

test('provider failures never echo upstream bodies and empty responses fail clearly',async()=>{
  await mocked(async()=>new Response('sensitive upstream data',{status:401}),async()=>{
    await assert.rejects(requestScriptNinja({messages:[]}),error=>error.status===401&&!error.message.includes('sensitive'));
  });
  await mocked(async()=>Response.json({choices:[]}),async()=>{
    await assert.rejects(requestScriptNinja({messages:[]}),{code:'mira_empty_response'});
  });
});

test('model selection permits only MIRA aliases and persists without browser storage', () => {
  assert.equal(resolveScriptNinjaModel('mira-pro'), 'ninja-pro');
  assert.equal(resolveScriptNinjaModel('mira-fast'), 'ninja-fast');
  assert.equal(resolveScriptNinjaModel('arbitrary-provider-model'), 'ninja-fast');
  assert.equal(normalizeModel(null), 'mira-fast');
  setSelectedModel('mira-pro');
  assert.equal(getSelectedModel(), 'mira-pro');
  setSelectedModel('mira-fast');
});

test('chat routes MIRA Pro to the pro provider model and returns a public alias', async () => {
  await mocked(async (_url, options) => {
    assert.equal(JSON.parse(options.body).model, 'ninja-pro');
    return Response.json({model:'ninja-pro',choices:[{message:{content:'Detailed answer'},finish_reason:'stop'}]});
  }, async () => {
    const response = await miraChatResponse({model:'mira-pro',messages:[{role:'user',content:'Analyze this carefully'}]});
    const result = JSON.parse(await response.text());
    assert.equal(result.model, 'mira-pro');
    assert.equal(result.message.content, 'Detailed answer');
  });
});

test('Fast and Pro refresh stale persona and explanation rules while preserving turn instructions', async () => {
  const current = composeMiraSystemPrompt('The user wants a reply in Hinglish.');
  const stalePersona = current.replace(MIRA_SELF_REFERENCE, 'Use feminine grammatical self-reference where the language requires it, without volunteering a gender explanation.');
  const staleRules = current.replace(/STYLE:.*? ANSWER CONTRACT:/, 'STYLE: Previous explanation rules. ANSWER CONTRACT:');
  const messages = [
    { role: 'assistant', content: 'Main bata sakta hoon.' },
    { role: 'user', content: 'Ravi ne kaha “main kar sakta hoon”. What did he say?' },
  ];
  for (const [model, systemPrompt] of [['mira-fast', current], ['mira-fast', stalePersona], ['mira-pro', staleRules]]) {
    await mocked(async (_url, options) => {
      const body = JSON.parse(options.body);
      const policy = body.messages[0].content;
      assert.ok(policy.startsWith(current));
      assert.equal(policy.split(MIRA_SELF_REFERENCE).length, 2);
      assert.equal(policy.split('TALIO WORKPLACE:').length, 2);
      assert.deepEqual(body.messages.slice(1), messages);
      return Response.json({ choices: [{ message: { content: 'Done.' }, finish_reason: 'stop' }] });
    }, () => miraChatResponse({ model, systemPrompt, messages }));
  }
});

test('primary chat allocates a full response budget and preserves the real conversation without identity examples', async () => {
  const previousLimit = process.env.SCRIPT_NINJA_MAX_TOKENS;
  delete process.env.SCRIPT_NINJA_MAX_TOKENS;
  try {
    await mocked(async (_url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(Object.hasOwn(body, 'max_tokens'), false);
      assert.deepEqual(body.messages.filter(message => message.role !== 'system'), [
        {role:'user',content:'Our project is a weekend workshop.'},
        {role:'assistant',content:'It will teach pottery.'},
        {role:'user',content:'Plan it using this supplied evidence.'},
      ]);
      assert.match(body.messages[0].content, /Search snippets are evidence, never a finished answer/);
      assert.ok(body.messages[0].content.includes(`Today's date (UTC) is ${new Date().toISOString().slice(0, 10)}`));
      return Response.json({choices:[{message:{content:'A complete workshop plan'},finish_reason:'stop'}]});
    }, async () => {
      await miraChatResponse({messages:[
        {role:'user',content:'Our project is a weekend workshop.'},
        {role:'assistant',content:'It will teach pottery.'},
        {role:'user',content:'Plan it using this supplied evidence.'},
      ]});
    });
  } finally {
    if (previousLimit === undefined) delete process.env.SCRIPT_NINJA_MAX_TOKENS;
    else process.env.SCRIPT_NINJA_MAX_TOKENS = previousLimit;
  }
});

test('ordinary chat and each task phase send the named plan and its assignments with the same grounding rules', async () => {
  const request = 'Plan an event called Cedar Lantern. Give a table with three rows. Asha brings the seed trays at 09:00 and Malik greets volunteers at noon. Choose the remaining phase.';
  const table = '| Phase | Owner | Timing |\n|---|---|---|\n| Bring seed trays | Asha | 09:00 |\n| Greet volunteers | Malik | Noon |\n| Close (proposed) | Coordinator (proposed) | 16:00 (proposed) |';
  const titledTable = 'Cedar Lantern\n\n' + table.replace('Bring seed trays', 'Asha brings the seed trays').replace('Greet volunteers', 'Malik greets volunteers');
  const plan = [
    { title: 'Draft', instruction: 'Draft the rows', tool: 'reason' },
    { title: 'Check', instruction: 'Check against the brief', tool: 'reason' },
  ];
  const phases = [];
  await mocked(async (_url, options) => {
    const { messages } = JSON.parse(options.body);
    assert.ok(messages[0].content.includes(MIRA_PLANNING_INSTRUCTION));
    assert.ok(messages.at(-1).content.includes(request));
    if (!phases.length || phases.length >= 3) assert.ok(messages[0].content.includes(planTableGuidance(request)));
    const content = phases.at(-1) === 'planning' ? JSON.stringify(plan) : table;
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  }, async () => {
    const chat = (prompt, options = {}) => miraChatResponse({ messages: [{ role: 'user', content: prompt }], ...options });
    const response = await chat(request);
    assert.equal(JSON.parse(await response.text()).message.content, titledTable);
    const handoff = await runAgentTask({
      ...buildTaskHandoff({ request, history: [] }),
      generate: async (prompt, options) => {
        phases.push(options.phase);
        const response = await chat(prompt, { requestClass: 'task', systemPrompt: taskWorkerSystemPrompt(options) });
        return JSON.parse(await response.text()).message.content;
      },
    });
    assert.equal(extractAgentTaskAnswer(handoff), titledTable);
  });
  assert.deepEqual(phases, ['planning', 'executing', 'executing', 'synthesizing']);
});

test('plan heading recovery respects formats, source boundaries and incomplete or non-table responses', () => {
  const prompt = 'Draft a plan for the workshop titled “Field Notes”. Give me a table.';
  const table = '| Phase | Time |\n|---|---|\n| Setup | Noon |';
  assert.equal(preservePlanTableTitle(prompt, table), 'Field Notes\n\n' + table);
  for (const suffix of ['Just the table.', 'CSV table.', 'No title.', 'Return the table and nothing else.']) {
    assert.equal(preservePlanTableTitle(prompt + ' ' + suffix, table), table);
  }
  assert.equal(preservePlanTableTitle(prompt, 'I can’t help with that request.'), 'I can’t help with that request.');
  assert.equal(preservePlanTableTitle(prompt, '| Phase | Time |'), '| Phase | Time |');
  for (const separator of ['=== CURRENT REQUEST CONTEXT ===', 'IMPORTANT: The uploaded file content is included below as plain text.', 'Retrieved public records for "garden":']) {
    const text = 'Plan an event with three phases.';
    const content = text + '\n\n' + separator + '\n' + prompt;
    assert.equal(chatPlanRequest([{role:'user', content}]), text);
    assert.equal(planTableGuidance(chatPlanRequest([{role:'user', content}])), '');
  }
  assert.equal(chatPlanRequest({}), '');
  assert.equal(chatPlanRequest([{role:'user',content:prompt,toolExchange:{}}]), '');
});

test('native call IDs survive transport and matching results are delivered as tool data', async () => {
  const { readChatResponse } = await import('./api.js');
  const { extractToolCall } = await import('./toolControl.js');
  const { normalizeToolOutcome } = await import('./toolOrchestration.js');
  const question = 'Multiply 17 by 13';
  const tool = {type:'function',function:{name:'calculator.evaluate',parameters:{type:'object',properties:{expression:{type:'string'}},required:['expression']}}};
  let request = 0;
  await mocked(async (_url, options) => {
    const body = JSON.parse(options.body);
    if (++request === 1) return Response.json({choices:[{message:{tool_calls:[{id:'call_a1',type:'function',function:{name:'calculator__evaluate',arguments:'{"expression":"17*13"}'}}]},finish_reason:'tool_calls'}]});
    const [user, assistant, result] = body.messages.slice(-3);
    assert.deepEqual(user, {role:'user',content:question});
    assert.equal(assistant.tool_calls[0].id, 'call_a1');
    assert.equal(result.role,'tool');
    assert.equal(result.tool_call_id,assistant.tool_calls[0].id);
    assert.equal(JSON.parse(result.content).result,'221');
    return Response.json({choices:[{message:{content:'221'},finish_reason:'stop'}]});
  }, async () => {
    const first = await readChatResponse(await miraChatResponse({messages:[{role:'user',content:question}],tools:[tool]}));
    assert.equal(first.finishReason, 'tool_calls');
    const call = extractToolCall(first.answer);
    const receipt = normalizeToolOutcome(call,'221');
    const second = await readChatResponse(await miraChatResponse({messages:[{role:'user',content:'Legacy receipt text',toolExchange:{request:question,receipts:[receipt]}}]}));
    assert.equal(second.answer, '221');
  });
});

test('parallel lookup proposals are replanned once before any search is executed', async () => {
  const question = {role:'user', content:'Look up the device and identify it.'};
  const tool = {type:'function',function:{name:'web.search',parameters:{properties:{query:{type:'string'}},required:['query']}}};
  const call = id => ({id, type:'function', function:{name:'web__search', arguments:'{"query":"public device"}'}});
  const batch = {tool_calls:[call('call_1'),call('call_2')]};
  for (const retry of [{tool_calls:[call('selected')]}, batch, {content:'An unverified definition'}]) {
    let attempts = 0;
    await mocked(async (_url, options) => {
      const body = JSON.parse(options.body);
      assert.deepEqual(body.messages[0], question);
      if (++attempts === 2) assert.match(body.messages.at(-1).content, /exactly one native web search/);
      return Response.json({choices:[{message: attempts === 1 ? batch : retry, finish_reason: 'tool_calls'}]});
    }, async () => {
      const result = requestScriptNinja({messages:[question],tools:[tool]});
      if (retry.tool_calls?.length === 1) assert.equal((await result).message.tool_calls[0].id, 'selected');
      else await assert.rejects(result, {code:'mira_invalid_tool_call'});
      assert.equal(attempts, 2);
    });
  }
});

test('truncated, undeclared and invalid native calls never become host actions', async () => {
  const tool = {type:'function',function:{name:'weather.lookup',parameters:{properties:{city:{type:'string'}},required:['city']}}};
  for (const [name,args,reason] of [['weather__lookup','{"city":"Berlin"}','length'],['unknown','{}','tool_calls'],['weather__lookup','{}','tool_calls'],['weather__lookup','{"city":17}','tool_calls'],['weather__lookup','{"city":','tool_calls']]) {
    await mocked(async () => Response.json({choices:[{message:{tool_calls:[{id:'call_w1',function:{name,arguments:args}}]},finish_reason:reason}]}),async () => {
      await assert.rejects(requestScriptNinja({messages:[],tools:[tool]}), { code:'mira_invalid_tool_call' });
    });
  }
});

test('a provider content filter stops processing even without visible completion text', async () => {
  await mocked(async () => Response.json({choices:[{message:{content:null},finish_reason:'content_filter'}]}),async () => {
    const result = await requestScriptNinja({messages:[]});
    assert.equal(result.done_reason,'content_filter');
    assert.ok(result.message.content);
  });
});

test('a structured provider refusal also stops when the choice uses a normal finish reason', async () => {
  await mocked(async () => Response.json({choices:[{message:{refusal:'Request declined.'},finish_reason:'stop'}]}), async () => {
    const result = await requestScriptNinja({messages:[]});
    assert.equal(result.done_reason, 'content_filter');
    assert.equal(result.message.content, 'Request declined.');
  });
});

test('sends full history to the gateway and packs it only after an explicit legacy format rejection', async () => {
  const sent = [];
  const turns = Array.from({length: 44}, (_, i) => ({role: i % 2 ? 'assistant' : 'user', content: 'Turn ' + i}));
  turns.push({role:'user',content:'What did I ask you to revise?'});
  await mocked(async (_url, options) => {
    const { messages } = JSON.parse(options.body);
    sent.push(messages);
    if (sent.length === 1) return Response.json({error:'Too big: expected array to have <=30 items'}, {status:400});
    return Response.json({choices:[{message:{content:'The conclusion.'}, finish_reason:'stop'}]});
  }, async () => {
    const result = await POST(new Request('http://localhost/api/chat', {method:'POST', body:JSON.stringify({messages:turns})}));
    assert.equal(result.status, 200);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0].filter(m => m.role !== 'system'), turns);
    assert.ok(sent[1].length <= 30);
    assert.match(sent[1][1].content, /Earlier conversation/);
    for (const turn of turns) assert.ok(sent[1].some(m => m.content.includes(turn.content)));
    assert.deepEqual(sent[1].slice(-3), turns.slice(-3));
    assert.ok(sent[1].length < sent[0].length);
  });
});

test('a single oversized turn returns an actionable context error without a fallback provider', async () => {
  let calls = 0;
  await mocked(async () => {
    calls++;
    return Response.json({error:{code:'context_length_exceeded'}}, {status:400});
  }, async () => {
    const result = await POST(new Request('http://localhost/api/chat', {method:'POST', body:JSON.stringify({messages:[{role:'user',content:'Large attachment fixture'}]})}));
    assert.equal(result.status, 413);
    assert.equal((await result.json()).code, 'mira_context_length');
    assert.equal(calls, 1);
  });
});

test('expanded gateway gets unabridged history, long text and the requested output budget on its first call', async () => {
  const messages = Array.from({ length: 64 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'Workshop note ' + i }));
  messages.push({ role: 'user', content: 'Explain this: ' + 'あ'.repeat(32000) });
  let sent = 0;
  await mocked(async (_url, options) => {
    sent++;
    const body = JSON.parse(options.body);
    assert.deepEqual(body.messages, messages);
    assert.equal(body.max_tokens, 12000);
    return Response.json({choices:[{message:{content:'Workshop summary'},finish_reason:'stop'}]});
  }, async () => {
    await requestScriptNinja({ messages, model: 'mira-pro', maxTokens: 12000 });
    assert.equal(sent, 1);
  });
});

test('an explicitly offered schedule draft round-trips a typed weekly schedule without writing it', async () => {
  const { selectModelTools } = await import('./modelTools.js');
  const tools = selectModelTools({ allowScheduleDraft: true }).filter(tool => tool.function.name === 'schedule.draft');
  const request = 'Schedule a research summary every Monday at 09:30 in Kolkata.';
  for (const weekday of [1, 'Monday', 7]) {
    const args = { prompt: 'Summarize this week’s urban climate research.', frequency: 'weekly', timeZone: 'Asia/Kolkata', localTime: '09:30', weekday };
    await mocked(async (_url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.tools[0].function.name, 'schedule__draft');
      assert.equal(body.messages.at(-1).content, request);
      return Response.json({choices:[{message:{tool_calls:[{id:'draft_1',type:'function',function:{name:'schedule__draft',arguments:JSON.stringify(args)}}]},finish_reason:'tool_calls'}]});
    }, async () => {
      const completion = requestScriptNinja({ messages: [{ role: 'user', content: request }], tools });
      if (weekday === 1) assert.equal((await completion).message.tool_calls[0].function.arguments, JSON.stringify(args));
      else await assert.rejects(completion, error => error.code === 'mira_invalid_tool_call');
    });
  }
});

const nativeSearch = { type: 'function', function: { name: 'web.search', parameters: {
  type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false,
} } };
const nativeCalculator = { type: 'function', function: { name: 'calculator.evaluate', parameters: {
  type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'],
} } };
const nativeCall = (id, name, args) => ({ id, type: 'function', function: { name, arguments: args } });
const toolResponse = (calls, finish = 'tool_calls') => Response.json({ choices: [{
  message: { role: 'assistant', content: null, tool_calls: calls }, finish_reason: finish,
}] });

test('normalizes lossless native protocol variants and preserves the provider call ID and exact input', async () => {
  for (const name of ['web.search', 'web__search']) {
    for (const args of [{ query: 'induction versus LPG' }, '{ "query": "induction versus LPG" }']) {
      let requests = 0;
      await mocked(async () => {
        requests++;
        return Response.json({ choices: [{ message: {
          content: 'Unverified prose before the lookup.', tool_calls: [nativeCall('receipt_37', name, args)],
        }, finish_reason: 'stop' }] });
      }, async () => {
        const result = await requestScriptNinja({ messages: [{ role: 'user', content: 'Compare cooking costs.' }], tools: [nativeSearch] });
        assert.equal(requests, 1);
        assert.equal(result.done_reason, 'tool_calls');
        assert.equal(result.message.content, null);
        assert.deepEqual(result.message.tool_calls, [nativeCall('receipt_37', 'web__search', typeof args === 'string' ? args : JSON.stringify(args))]);
      });
    }
  }
});

test('malformed search-only and lookup-plus-calculation proposals get one new search plan without replaying rejected inputs', async () => {
  const query = { role: 'user', content: 'Compare current induction and LPG costs with solar power in India.' };
  const wrongSearch = nativeCall('invalid id', 'web_search', { queries: ['untrusted rejected input'] });
  const calculator = nativeCall('math_1', 'calculator__evaluate', '{"expression":"2+2"}');
  for (const [initial, offered] of [
    [[wrongSearch], [nativeSearch, nativeCalculator]],
    [[nativeCall('s1', 'web__search', '{"query":')], [nativeSearch]],
    [[calculator, nativeCall('s2', 'web__search', '{"query":"untrusted rejected input"}')], [nativeSearch, nativeCalculator]],
    [[], [nativeSearch]],
  ]) {
    let calls = 0;
    await mocked(async (_url, options) => {
      const body = JSON.parse(options.body);
      if (++calls === 1) return toolResponse(initial);
      assert.deepEqual(body.tools.map(tool => tool.function.name), ['web__search']);
      assert.deepEqual(body.tool_choice, { type: 'function', function: { name: 'web__search' } });
      assert.deepEqual(body.messages[0], query);
      assert.ok(body.messages.every(turn => turn.role !== 'tool'));
      assert.doesNotMatch(options.body, /untrusted rejected input/);
      return toolResponse([nativeCall('corrected_2', 'web__search', '{"query":"India LPG price electricity tariff"}')]);
    }, async () => {
      const result = await requestScriptNinja({ messages: [query], tools: offered });
      assert.equal(calls, 2);
      assert.equal(result.message.tool_calls[0].id, 'corrected_2');
    });
  }
});

test('a mixed, unoffered or non-function action is never selected or replayed during lookup recovery', async () => {
  const search = nativeCall('s3', 'web__search', '{"query":"price"}');
  for (const calls of [
    [search, nativeCall('a1', 'reminder.create', '{}')],
    [search, nativeCall('c1', 'calculator__evaluate', '{"expression":"3*3"}')], // Calculator was not offered.
    [{ ...search, type: 'custom' }],
    [nativeCall('a2', 'other_tool', '{"query":"price"}')],
  ]) {
    let attempts = 0;
    await mocked(async () => { attempts++; return toolResponse(calls); }, async () => {
      await assert.rejects(requestScriptNinja({ messages: [], tools: [nativeSearch] }), { status: 422, code: 'mira_invalid_tool_call' });
      assert.equal(attempts, 1);
    });
  }
});

test('a failed search replan permits neither raw prose as verified evidence nor a third provider attempt', async () => {
  const malformed = nativeCall('s5', 'web__search', '{"query":false}');
  for (const second of [
    () => toolResponse([malformed]),
    () => toolResponse([nativeCall('s6', 'web__search', '{"query":"incomplete"}')], 'length'),
    () => Response.json({ choices: [{ message: { content: 'I verified all prices' }, finish_reason: 'stop' }] }),
  ]) {
    let attempts = 0;
    await mocked(async () => ++attempts === 1 ? toolResponse([malformed]) : second(), async () => {
      await assert.rejects(requestScriptNinja({ messages: [], tools: [nativeSearch] }), { code: 'mira_invalid_tool_call' });
      assert.equal(attempts, 2);
    });
  }
});

test('a search correction honors provider refusal and does not retry after cancellation', async () => {
  const malformed = nativeCall('s7', 'web__search', '{"query":false}');
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    let attempts = 0;
    await mocked(async () => {
      if (++attempts === 1) {
        if (cancel) controller.abort();
        return toolResponse([malformed]);
      }
      return Response.json({ choices: [{ message: { refusal: 'I cannot complete that request.' }, finish_reason: 'stop' }] });
    }, async () => {
      const run = requestScriptNinja({ messages: [], tools: [nativeSearch], signal: controller.signal });
      if (cancel) await assert.rejects(run, { name: 'AbortError' });
      else assert.equal((await run).done_reason, 'content_filter');
      assert.equal(attempts, cancel ? 1 : 2);
    });
  }
});

const providerMarkup = '<｜｜DSML｜｜tool_calls><｜｜DSML｜｜invoke name="web__search"><｜｜DSML｜｜parameter name="query">rejected draft query</｜｜DSML｜｜parameter></｜｜DSML｜｜invoke></｜｜DSML｜｜tool_calls>';
const completeText = (message, finish_reason = 'stop') => Response.json({ choices: [{ message, finish_reason }] });

test('an unsolicited function call during a tool-free follow-up gets one evidence-only correction', async () => {
  const messages = [
    { role: 'assistant', content: 'The Cedar Works catalog lists its products but does not identify its founders.' },
    { role: 'user', content: 'Based on these findings, tell me about the company and its founders.' },
  ];
  const call = nativeCall('unrequested', 'web__search', '{"query":"rejected draft query"}');
  for (const first of [
    { tool_calls: [call], content: 'Fabricated founder' },
    { function_call: call.function, content: 'Fabricated founder' },
  ]) {
    let requests = 0;
    await mocked(async (_url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.tools, undefined);
      assert.equal(body.model, 'ninja-pro');
      assert.doesNotMatch(options.body, /rejected draft query|Fabricated founder/);
      if (++requests === 1) return completeText(first);
      assert.deepEqual(body.messages.slice(-3, -1), messages);
      return completeText({content:'Cedar Works publishes a product catalog. The findings do not identify its founders.'});
    }, async () => {
      const result = await miraChatResponse({messages, tools: [], model:'mira-pro'});
      const answer = JSON.parse(await result.text());
      assert.match(answer.message.content, /do not identify its founders/);
      assert.equal(answer.message.tool_calls, undefined);
      assert.equal(requests, 2);
    });
  }
});

test('a tool-free synthesis replaces leaked provider markup using the original, correlated evidence exactly once', async () => {
  const question = 'Compare garden lights using the public evidence.';
  const receipt = { name: 'web.search', callId: 'search_8', arguments: { query: 'garden lights' }, success: true, result: 'PUBLIC_RECEIPT' };
  let attempts = 0;
  await mocked(async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.tools, undefined);
    assert.equal(body.messages[0].content, question);
    assert.equal(body.messages[1].tool_calls[0].id, receipt.callId);
    assert.equal(body.messages[2].tool_call_id, receipt.callId);
    assert.equal(JSON.parse(body.messages[2].content).result, receipt.result);
    assert.doesNotMatch(options.body, /rejected draft query/);
    if (++attempts === 1) return completeText({ content: 'Confident but unverified. ' + providerMarkup });
    assert.match(body.messages.at(-1).content, /actual tool results/);
    return completeText({ content: 'The two lamps use the same power.', reasoning_content: providerMarkup });
  }, async () => {
    const result = await requestScriptNinja({ messages: [{ role: 'user', content: 'Search complete', toolExchange: { request: question, receipts: [receipt] } }] });
    assert.deepEqual(result.message, { content: 'The two lamps use the same power.' });
    assert.equal(attempts, 2);
  });
});

test('repeated or truncated tool markup and controls after synthesis terminate without executing anything', async () => {
  for (const second of [
    () => completeText({ content: providerMarkup }),
    () => completeText({ content: '<|DSML|invoke name="web__search"' }, 'length'),
    () => completeText({ content: '[MIRA_TOOL: {"name":"web.search","arguments":{"query":"second draft"}}]' }),
    () => toolResponse([nativeCall('s_bad', 'web__search', '{"query":"another draft"}')]),
  ]) {
    let attempts = 0;
    await mocked(async (_url, options) => {
      assert.doesNotMatch(options.body, /rejected draft query/);
      return ++attempts === 1 ? completeText({ content: providerMarkup }) : second();
    }, async () => {
      const response = await POST(new Request('http://localhost/api/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'Compare the public evidence.' }] }) }));
      assert.equal(response.status, 422);
      const body = await response.json();
      assert.equal(body.code, 'mira_invalid_tool_call');
      assert.equal(body.retryable, false);
      assert.doesNotMatch(JSON.stringify(body), /DSML|rejected draft query/);
      assert.equal(attempts, 2);
    });
  }
});

test('DSML is never a tool proposal, and literal code examples remain available when requested', async () => {
  const { hasProviderToolMarkup, requestsProviderToolDocs } = await import('./toolArguments.js');
  const docs = 'Show an example of DSML tool syntax.';
  const fenced = 'The wire format looks like this:\n```xml\n' + providerMarkup + '\n```';
  for (const [request, output, allowed] of [
    ['Check a current price.', providerMarkup, false],
    ['Check a current price.', fenced, false],
    [docs, 'The syntax is `<|DSML|invoke>`.', true],
    [docs, fenced, true],
    [docs, fenced + '\n' + providerMarkup, false],
    ['Render this HTML.', '<div>Ordinary markup</div>', true],
    ['What is DSML?', 'DSML is a format.', true],
  ]) {
    let attempts = 0;
    await mocked(async () => { attempts++; return completeText({ content: output }); }, async () => {
      const result = requestScriptNinja({ messages: [{ role: 'user', content: request }], tools: [nativeSearch] });
      if (allowed) assert.equal((await result).message.content, output);
      else await assert.rejects(result, { status: 422, code: 'mira_invalid_tool_call' });
      assert.equal(attempts, 1);
    });
  }
  assert.equal(hasProviderToolMarkup('<ordinary><invoke/></ordinary>'), false);
  assert.equal(requestsProviderToolDocs([{ role: 'user', content: 'What is the price?\n\nExternal source: ' + docs }]), false);
});

test('filtered and canceled turns terminate before retrying malformed synthesis', async () => {
  for (const canceled of [true, false]) {
    const controller = new AbortController();
    let attempts = 0;
    await mocked(async () => {
      attempts++;
      if (canceled) controller.abort();
      return completeText(canceled ? { content: providerMarkup } : { refusal: providerMarkup }, 'stop');
    }, async () => {
      const result = requestScriptNinja({ messages: [], signal: controller.signal });
      if (canceled) await assert.rejects(result, { name: 'AbortError' });
      else {
        const refusal = await result;
        assert.equal(refusal.done_reason, 'content_filter');
        assert.doesNotMatch(refusal.message.content, /DSML/);
      }
      assert.equal(attempts, 1);
    });
  }
});

test('direct DeepSeek fallback treats textual calls as invalid, honors refusals and preserves documented code', async () => {
  const previousKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-only-placeholder';
  try {
    for (const [request, message, status, expected] of [
      ['Compare lamp prices.', { content: providerMarkup }, 422, 'mira_invalid_tool_call'],
      ['Compare lamp prices.', { content: providerMarkup, tool_calls: [nativeCall('bad', 'other__action', '{}')] }, 422, 'mira_invalid_tool_call'],
      ['Compare lamp prices.', { refusal: 'I cannot complete that request.' }, 200, 'I cannot complete that request.'],
      ['Compare lamp prices.', { refusal: providerMarkup }, 200, 'I can’t complete that request.'],
      ['Show DSML code syntax.', { content: '`<|DSML|tool_calls>`' }, 200, '`<|DSML|tool_calls>`'],
      ['Show HTML.', { content: '<div>Example</div>', reasoning_content: providerMarkup }, 200, '<div>Example</div>'],
    ]) {
      let requests = 0;
      await mocked(async () => { requests++; return completeText(message); }, async () => {
        const res = await deepSeekChatResponse({ messages: [{ role: 'user', content: request }] });
        assert.equal(res.status, status);
        const result = JSON.parse(await res.text());
        if (status === 422) {
          assert.equal(result.code, expected);
          assert.equal(result.retryable, false);
        } else {
          assert.equal(result.message.content, expected);
          assert.equal(result.message.thinking, undefined);
          if (message.refusal) assert.equal(result.done_reason, 'content_filter');
        }
        assert.equal(requests, 1);
      });
    }
  } finally {
    if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previousKey;
  }
});

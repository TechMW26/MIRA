import test from 'node:test';
import assert from 'node:assert/strict';
import {requestScriptNinja, SCRIPT_NINJA_URL} from '../../api/_scriptNinja.js';
import {POST, miraChatResponse} from '../../api/chat.js';
import {GET} from '../../api/health.js';
import { resolveScriptNinjaModel } from '../../api/_scriptNinja.js';
import { normalizeModel, getSelectedModel, setSelectedModel } from './modelPreference.js';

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

import test from 'node:test';
import assert from 'node:assert/strict';
import { generateScheduled, deliverToChat, chatContext } from '../services/scheduler/chat.js';
import { scheduleAction, runSchedules } from '../services/scheduler/jobs.js';
import { nextOccurrence, parseLocalRunAt, scheduleInput } from '../services/scheduler/recurrence.js';
import { changeRecord, sealRecord, openRecord } from '../services/scheduler/store.js';
import { handleScheduleRequest } from './schedules.js';
import { GET as cron } from './run-schedules.js';

const time = Date.parse;
const daily = { prompt: 'Write a morning reflection', frequency: 'daily', localTime: '09:00', timeZone: 'Asia/Kolkata', model: 'mira-fast' };
const once = () => ({ action:'create', ...daily, frequency:'once', runAt:1_000_001, conversationId:'chat-a', requestId:'req-a' });

function fixture() {
  const f = { time:1_000_000, store:new Map(), messages:new Map(), generates:0, deliveries:0, visible:true };
  const readRecord = async path => { const entry=f.store.get(path); return entry ? structuredClone(entry) : { value:null, etag:null }; };
  const writeRecord = async (path,value,etag) => {
    if ((f.store.get(path)?.etag ?? null) !== etag) return false;
    f.store.set(path, { value:structuredClone(value), etag: String(Number(etag)+1) });
    return true;
  };
  f.deps = {
    accountPath:uid=>'owner/'+uid, readRecord, now:()=>f.time,
    listAccountPaths:async()=>[...f.store.keys()], changeRecord:(path,fn)=>changeRecord(path,fn,{readRecord,writeRecord}),
    chatContext:async(uid,id)=>{if (uid!=='owner'||id!=='chat-a'||!f.visible) throw Object.assign(new Error('No chat'),{status:404});return { history:[],projectId:null };},
    generateScheduled:async()=>{f.generates++;if (f.unavailable) throw new Error('unavailable');return {content:'The scheduled reflection.'};},
    deliverToChat:async(uid,job,run)=>{f.deliveries++; f.messages.set(run.id,run); if(f.drop)throw new Error('connection lost');},
  };
  f.act = (input,uid='owner') => scheduleAction(uid,input,f.deps);
  f.tick = () => runSchedules(f.deps);
  return f;
}

test('uses wall clock in fractional zones, handles DST gap/fold, exact minutes and Sunday recurrence',()=>{
  assert.equal(parseLocalRunAt('2026-03-08T02:30','America/New_York'),time('2026-03-08T07:30Z'));
  assert.equal(parseLocalRunAt('2026-11-01T01:30','America/New_York'),time('2026-11-01T05:30Z'));
  assert.throws(()=>parseLocalRunAt('2026-02-30T09:00','UTC'));
  assert.throws(()=>parseLocalRunAt('2026-01-01T24:00','UTC'));
  assert.throws(()=>parseLocalRunAt('2026-01-01T09:00','Invalid/Zone'));
  assert.equal(nextOccurrence(daily,time('2026-12-04T03:30Z')),time('2026-12-05T03:30Z'));
  assert.equal(nextOccurrence({...daily,frequency:'weekly',weekday:0},time('2026-12-04T13:00Z')),time('2026-12-06T03:30Z'));
  assert.equal(nextOccurrence({...daily,frequency:'hourly',timeZone:'Asia/Kathmandu',localTime:'00:15'},time('2026-12-04T13:12Z')),time('2026-12-04T13:30Z'));
  assert.equal(nextOccurrence({...daily,timeZone:'America/New_York',localTime:'01:30'},time('2026-11-01T05:35Z')),time('2026-11-02T06:30Z'));
  assert.throws(()=>scheduleInput({...daily,timeZone:'fake'},100));
  assert.throws(()=>scheduleInput({...daily,frequency:'weekly',weekday:7},100));
});

test('offline occurrence is delivered once across simultaneous crons and duplicate creates, notifications retained across acknowledgement',async()=>{
  const f=fixture();
  const [a,b]=await Promise.all([f.act(once()), f.act(once())]);
  assert.equal(a.schedule.id,b.schedule.id);
  assert.equal(a.schedule.nextRunAt,1000001);
  f.time+=2000;
  await Promise.all([f.tick(),f.tick(),f.tick()]);
  assert.equal(f.generates,1);
  assert.equal(f.messages.size,1);
  const {schedules,notifications}=await f.act({action:'list'});
  assert.equal(schedules[0].enabled,false); assert.equal(schedules[0].lastStatus,'completed');
  assert.equal(notifications.length,1); assert.equal(notifications[0].conversationId,'chat-a');
  assert.equal((await f.act(once())).schedule.id,a.schedule.id);
  assert.deepEqual(await f.act({action:'list'},'other'),{schedules:[],notifications:[]});
  await assert.rejects(f.act({action:'delete',id:a.schedule.id},'other'),{status:404});
  await f.act({action:'ack',ids:[notifications[0].id]});
  assert.deepEqual((await f.act({action:'list'})).notifications,[]);
});

test('saving generated output before chat delivery makes an uncertain delivery recoverable without re-generation',async()=>{
  const f=fixture(); await f.act(once());f.time+=2000; f.drop=true;
  assert.equal((await f.tick()).errors,1); assert.equal(f.messages.size,1);
  f.time+=5*60000; f.drop=false; assert.equal((await f.tick()).completed,1);
  assert.equal(f.generates,1);assert.equal(f.messages.size,1);assert.equal(f.deliveries,2);
});

test('three failed model attempts produce a single failure; a subsequently deleted or private chat never generates',async()=>{
  const f=fixture();await f.act(once());f.time+=2000; f.unavailable=true;
  assert.equal((await f.tick()).retry,1);
  assert.equal((await f.tick()).retry,0);f.time+=60_000;
  assert.equal((await f.tick()).retry,1);f.time+=120_000;
  assert.equal((await f.tick()).failed,1);assert.equal(f.messages.size,1);assert.equal(f.generates,3);
  assert.equal((await f.act({action:'list'})).notifications[0].status,'failed');
  const gone=fixture();await gone.act(once());gone.time+=2000;gone.visible=false;
  assert.equal((await gone.tick()).failed,1);assert.equal(gone.generates,0);assert.equal(gone.messages.size,0);
  const stopped=await gone.act({action:'list'});assert.equal(stopped.schedules[0].enabled,false);assert.equal(stopped.notifications[0].chatAvailable,false);
});

test('paused schedules stop; resuming recomputes local time. Canceling during generation discards a stale result',async()=>{
  const f=fixture();const {schedule}=await f.act({...once(),...daily});
  await f.act({action:'update',id:schedule.id,enabled:false});
  f.time=schedule.nextRunAt+60000;await f.tick();assert.equal(f.generates,0);
  const resumed=await f.act({action:'update',id:schedule.id,enabled:true});
  assert.ok(resumed.schedule.nextRunAt>f.time);
  f.time=resumed.schedule.nextRunAt;
  let resolve,start; const finished=new Promise(r=>resolve=r),started=new Promise(r=>start=r);
  f.deps.generateScheduled=async()=>{start();await finished;return {content:'stale'};};
  const running=f.tick();await started;await f.act({action:'delete',id:schedule.id});resolve();await running;
  assert.equal(f.messages.size,0);assert.deepEqual((await f.act({action:'list'})).notifications,[]);
});

test('sealed stored prompts cannot be read or transplanted to another account without the server key',()=>{
  const oldSecret=process.env.MIRA_AUTH_SECRET,oldBlob=process.env.BLOB_READ_WRITE_TOKEN;
  process.env.MIRA_AUTH_SECRET='scheduler-test-only-abcdefghijklmnopqrstuvwxyz';process.env.BLOB_READ_WRITE_TOKEN='synthetic';
  try {const data={prompt:'Private synthetic note'}, encrypted=sealRecord('owner/a',data);
    assert.ok(!encrypted.toString().includes(data.prompt));assert.deepEqual(openRecord('owner/a',encrypted),data);
    assert.throws(()=>openRecord('owner/b',encrypted));encrypted[30]^=1;assert.throws(()=>openRecord('owner/a',encrypted));
  } finally {
    if (oldSecret===undefined) delete process.env.MIRA_AUTH_SECRET; else process.env.MIRA_AUTH_SECRET=oldSecret;
    if (oldBlob===undefined) delete process.env.BLOB_READ_WRITE_TOKEN; else process.env.BLOB_READ_WRITE_TOKEN=oldBlob;
  }
});

test('scheduler HTTP API authorizes the signed identity, ignores caller-supplied owner, cron fails closed',async()=>{
  const request=()=>new Request('https://itsmira.cloud/api/schedules',{method:'POST',body:JSON.stringify({action:'list',uid:'other'})});
  assert.equal((await handleScheduleRequest(request(),async()=>null,()=>assert.fail())).status,401);
  const valid=await handleScheduleRequest(request(),async()=>({uid:'verified'}),async(uid)=>({uid}));
  assert.deepEqual(await valid.json(),{uid:'verified'});assert.equal(valid.headers.get('cache-control'),'no-store');
  assert.equal((await cron(new Request('https://itsmira.cloud/api/run-schedules'))).status,401);
});

test('reads only the owner conversation; private chat rejected before a write or model call; delivery compares null ETag',async()=>{
  const calls=[],previous=globalThis.fetch;let sealed=true;
  globalThis.fetch=async(url,opts={})=>{
    const path=new URL(url).pathname;calls.push([path,opts.method,opts.headers]);
    if(path.includes('/conversations/owner/chat-a'))return Response.json({title:'mine',updatedAt:900});
    if(path.includes('/conversations/other/'))return Response.json(null);
    if(path.endsWith('/messages/chat-a.json'))return Response.json({m:sealed?{privateTalio:true}:{role:'user',content:'existing',timestamp:1}});
    if(opts.method==='PUT'&&opts.headers['if-match']==='null_etag')return Response.json({scheduledRunId:'run-id'},{status:412});
    throw new Error('unexpected storage operation');
  };
  try{
    await assert.rejects(chatContext('owner','chat-a'),{status:403});
    await assert.rejects(chatContext('other','chat-a'),{status:404});
    assert.equal(calls.at(-1)[0],'/conversations/other/chat-a.json');
    assert.deepEqual(calls.filter(c=>c[1]==='PUT'),[]);
    sealed=false; await deliverToChat('owner',{conversationId:'chat-a',id:'job',prompt:'reflect'}, {id:'run-id',content:'Final',createdAt:500});
    assert.equal(calls.filter(c=>c[1]==='PUT').length,1);
  }finally{globalThis.fetch=previous;}
});

test('uses the real app search contract for a cited definition, honors offline-only requests, rejects empty results',async()=>{
  const asks=[],lookups=[];
  const routes={chat:async req=>{const body=await req.json();asks.push(body);return Response.json({message:{content:'A verified answer.'},done:true,done_reason:'stop'});},
    search:async req=>{lookups.push(await req.json());return Response.json({
      results:[{title:'Subject',url:'https://example.org/',snippet:'Verified evidence.'}],
      media:{ articles: Array.from({length:6},(_,i)=>({ title:'Publisher article '+i,url:'https://example.org/coverage/'+i,type:'article' })) },
    });}};
  const r=await generateScheduled('owner',{...daily,prompt:'What is an AlgaeTree?'},[],1000,new AbortController().signal,routes);
  assert.equal(lookups[0].query.toLowerCase(),'algaetree');assert.equal(lookups.length,1);assert.equal(asks.length,1);
  assert.match(asks[0].messages.at(-1).content,/Verified evidence/);assert.equal(r.media.articles.length,7);assert.equal(r.media.galleryVersion,2);assert.equal(r.media.query.toLowerCase(),'algaetree');
  await generateScheduled('owner',{...daily,prompt:'Write a poem without browsing online'},[],1000,new AbortController().signal,routes);
  assert.equal(lookups.length,1);assert.deepEqual(asks.at(-1).tools,[]);
  await assert.rejects(generateScheduled('owner',{...daily,prompt:'What is an AlgaeTree?'},[],1000,new AbortController().signal,{...routes,search:async()=>Response.json({results:[]})}),/sources/);
});

test('a shared-project member can schedule only the verified project chat and loses access immediately on revocation',async()=>{
  const previous=globalThis.fetch;
  let member=true,personal=false;
  globalThis.fetch=async url=>{
    const p=new URL(url).pathname;
    if(p==='/conversations/member/chat.json') return Response.json(null);
    if(p==='/sharedProjects/p.json') return Response.json({ownerUid:'owner',members:member?{member:{role:'member'}}:{},conversations:{chat:true}});
    if(p==='/projectChats/p/chat.json') return Response.json({ownerUid:'owner'});
    if(p==='/conversations/owner/chat.json') return Response.json({projectId:personal?null:'p'});
    if(p==='/messages/chat.json')return Response.json({
      latest:{role:'assistant',content:'Prior scheduled result',scheduledRunId:'run',timestamp:400},
      question:{role:'user',content:'A conversation fact',timestamp:300},
    });
    throw new Error('Unexpected database path');
  };
  try{
    assert.equal((await chatContext('member','chat','p')).history.length,1);
    assert.equal((await chatContext('member','chat','p','Compare with the previous scheduled run')).history.at(-1).content,'Prior scheduled result');
    member=false; await assert.rejects(chatContext('member','chat','p'),{status:403});
    member=true; personal=true;await assert.rejects(chatContext('member','chat','p'),{status:403});
  }finally{globalThis.fetch=previous;}
});

test('scheduled current answer uses a model-selected public query, retries interruption, preserves an explicit refusal',async()=>{
  const lookups=[],turns=[];
  const call={type:'function',id:'w1',function:{name:'web__search',arguments:'{"query":"lunar mission updates December 2026"}'}};
  const routes={chat:async req=>{
    const b=await req.json();turns.push(b);
    return Response.json(b.tools?.length?{message:{content:'',tool_calls:[call]},done:true,done_reason:'tool_calls'}:{message:{content:'Public update from source'},done:true,done_reason:'stop'});
  },search:async req=>{lookups.push(await req.json());return Response.json({results:[{title:'News',snippet:'Verified news.',url:'https://example.org/news'}]});}};
  const r=await generateScheduled('member',{...daily,prompt:'Get current lunar mission news'},[{role:'user',content:'Internal budget'}],1000,new AbortController().signal,routes);
  assert.equal(r.content,'Public update from source');assert.equal(lookups.length,1);assert.equal(lookups[0].freshness,true);
  assert.equal(turns[0].messages.length,1);assert.doesNotMatch(JSON.stringify(lookups),/Internal budget/);
  await assert.rejects(generateScheduled('owner',{...daily,prompt:'Write a poem without browsing online'},[],1000,new AbortController().signal,{
    ...routes,chat:async()=>Response.json({message:{content:'Partial'},done:true,done_reason:'length'}),
  }),/interrupted/);
  const refuse=await generateScheduled('owner',{...daily,prompt:'Write a poem without browsing online'},[],1000,new AbortController().signal,{
    ...routes,chat:async()=>Response.json({message:{content:'I cannot help with that request.'},done:true,done_reason:'content_filter'}),
  });
  assert.equal(refuse.content,'I cannot help with that request.');
});

test('a transient receipt write after chat delivery retries the receipt without waiting for the lease', async () => {
  const f = fixture();
  await f.act(once());
  f.time += 2000;
  let failed = 0;
  const change = f.deps.changeRecord;
  f.deps.changeRecord = (...args) => {
    if (f.deliveries && !failed++) throw new Error('Storage switched versions.');
    return change(...args);
  };
  assert.equal((await f.tick()).completed, 1);
  assert.equal(f.generates, 1);
  assert.equal(f.deliveries, 1);
  assert.equal((await f.act({ action:'list' })).notifications.length, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscovery } from './discovery.js';
import { createLearningStore } from './store.js';
import { learnFromAccount } from './daily.js';

const today = '2026-12-11';
const scope = { conversationId: 'garden', questionId: 'q100' };
const question = { role: 'user', author: {uid: 'owner'}, automaticLearning: true, content: 'Synthetic fixture' };
const answer = { role: 'assistant', generatedBy: {uid: 'owner'}, content: 'Synthetic answer', isStreaming: false };

function fixture() {
  const records = new Map(), calls = [], observations = [];
  const sources = new Map([
    ['conversations/owner/garden', {learningVisibility: 'private'}],
    ['messages/garden', { q099: {role: 'user'}, q100: {...question}, q101: {...answer} }],
  ]);
  const rejectRead = new Set();
  const database = async (path, params) => {
    calls.push({path, params});
    if (rejectRead.has(path)) throw new Error('Storage outage');
    if (sources.has(path)) {
      const value = sources.get(path);
      if (!params) return value;
      assert.equal(params.orderBy, '$key');
      return Object.fromEntries(Object.keys(value).filter(key => key >= (params.startAt || '')
        && (!params.endAt || key <= params.endAt)).sort().slice(0, params.limitToFirst).map(key => [key, value[key]]));
    }
    const [root, id, key] = path.split('/');
    return (root === 'messages' && sources.get(root + '/' + id)?.[key]) || null;
  };
  const dependencies = {
    database, account: uid => 'owners/' + uid,
    read: async path => ({value:structuredClone(records.get(path))}),
    change: async (path, update) => {
      const result = update(structuredClone(records.get(path)));
      if (result.value) records.set(path, { ...structuredClone(result.value), revision: (records.get(path)?.revision || 0) + 1 });
      return result.reply;
    },
    observe: async (uid, pair) => { observations.push([uid, pair]); return {status:'pending'}; },
  };
  return { ...createDiscovery(dependencies), dependencies, records, calls, observations, sources, rejectRead };
}

test('normal enrollment creates an account with only identifiers and can be replayed safely', async () => {
  const f = fixture();
  assert.deepEqual(await f.enrollLearningChat('owner',scope), {status:'enrolled'});
  await f.enrollLearningChat('owner',scope);
  const record = f.records.get('owners/owner');
  assert.deepEqual(Object.values(record.questions), [scope]);
  assert.doesNotMatch(JSON.stringify(record), /Synthetic|content/);
  assert.deepEqual(await f.discoverAccount('owners/owner',today), {done:true});
  assert.deepEqual(f.observations, [['owner',{action:'observe', ...scope,answerId:'q101'}]]);
  assert.equal(f.calls.filter(call => call.path === 'messages/garden').length, 1);
  assert.deepEqual(f.calls.find(call => call.params).params,{orderBy:'$key',startAt:'q100',limitToFirst:2});
  await f.discoverAccount('owners/owner', today);
  assert.equal(f.observations.length,1);
});

test('discovery excludes legacy unmarked turns, foreign owners, private messages and shared projects', async () => {
  for (const change of [{automaticLearning:false}, {privateTalio:true}, {author:{uid:'other'}}, {workspaceHistory:true}, {role:'assistant'}]) {
    const f = fixture();
    Object.assign(f.sources.get('messages/garden').q100,change);
    assert.deepEqual(await f.enrollLearningChat('owner',scope), {status:'excluded'});
    assert.equal(f.records.size,0);
  }
  const f = fixture();
  assert.deepEqual(await f.enrollLearningChat('other',scope), {status:'excluded'});
  assert.ok(!f.calls.some(call => call.path.startsWith('messages/')));
  await assert.rejects(f.enrollLearningChat('owner',{...scope,questionId:'a/b'}));
  await f.enrollLearningChat('owner',scope);
  f.sources.set('conversations/owner/garden',{projectId:'shared'});
  f.calls.length = 0;
  await f.discoverAccount('owners/owner',today);
  assert.ok(!f.calls.some(call => call.path.startsWith('messages/')));
  assert.equal(f.observations.length,0);
});

test('opt out prevents both new enrollment and reading queued source chats; later re-enable resumes', async () => {
  const f = fixture(), preference = 'users/owner/preferences/adaptiveLearning';
  await f.enrollLearningChat('owner',scope);
  f.sources.set(preference,false);
  f.calls.length = 0;
  assert.deepEqual(await f.enrollLearningChat('owner',scope), {status:'excluded'});
  await f.discoverAccount('owners/owner',today);
  assert.deepEqual(f.calls.map(call=>call.path),[preference,preference]);
  f.sources.set(preference,true);
  await f.discoverAccount('owners/owner', '2026-12-12');
  assert.equal(f.observations.length,1);
});

test('missing or streaming reply at the end waits for the next daily run without blocking the owner', async () => {
  const f = fixture();
  await f.enrollLearningChat('owner',scope);
  const rows = f.sources.get('messages/garden');
  delete rows.q101;
  await f.discoverAccount('owners/owner',today);
  assert.equal(f.observations.length,0);
  rows.q101={...answer,isStreaming:true};
  assert.deepEqual(await f.discoverAccount('owners/owner','2026-12-12'),{done:true});
  rows.q101={...answer};
  await f.discoverAccount('owners/owner','2026-12-13');
  assert.equal(f.observations.length,1);
});

test('deleted or superseded question never learns from a later unrelated answer', async () => {
  for(const mode of ['deleted','another question','wrong author']){
    const f = fixture();
    await f.enrollLearningChat('owner',scope);
    const rows = f.sources.get('messages/garden');
    if(mode==='deleted') delete rows.q100;
    if(mode==='another question') rows.q1001={...question};
    if(mode==='wrong author') rows.q101.generatedBy={uid:'someone'};
    await f.discoverAccount('owners/owner',today);
    assert.equal(f.observations.length,0);
    assert.deepEqual(f.records.get('owners/owner').questions,{});
  }
});

test('failed reads retain identifiers, allow other chats to progress, and retry on recovery', async () => {
  const f=fixture();
  for(let i=0;i<5;i++){
    const conversationId='garden'+i;
    f.sources.set('conversations/owner/'+conversationId,{learningVisibility:'private'});
    f.sources.set('messages/'+conversationId,{q100:question,q101:answer});
    await f.enrollLearningChat('owner',{...scope,conversationId});
    if(i<4) f.rejectRead.add('messages/'+conversationId);
  }
  await assert.rejects(f.discoverAccount('owners/owner',today),/Storage outage/);
  assert.equal(f.observations.length,0);
  await assert.rejects(f.discoverAccount('owners/owner',today),/Storage outage/);
  assert.equal(f.observations.length,1);
  f.rejectRead.clear();
  assert.deepEqual(await f.discoverAccount('owners/owner',today),{done:true});
  assert.equal(f.observations.length,5);
});

test('stored owner mismatch fails closed',async()=>{
  const f=fixture();
  f.records.set('owners/owner',{uid:'other'});
  await assert.rejects(f.discoverAccount('owners/owner',today),/mismatch/);
  assert.equal(f.calls.length,0);
});


test('automatic enrollment, daily observation, fitting and private retrieval need no manual approval', async () => {
  const f = fixture();
  const store = createLearningStore({ ...f.dependencies, review: async example => example.answer === f.sources.get('messages/garden').q101.content });
  const discovery = createDiscovery({ ...f.dependencies, observe: store.learningAction });
  const rows = f.sources.get('messages/garden');
  rows.q100.content = 'Which pigment gives healthy leaves their green color?';
  rows.q100.timestamp = 1;
  rows.q101.content = 'Chlorophyll absorbs red and blue light and reflects more green light, giving healthy leaves their familiar appearance.';
  rows.q101.timestamp = 2;
  f.sources.set('conversations/owner/other-chat', {learningVisibility:'private'});
  const query = {conversationId:'other-chat',query: rows.q100.content};
  const path = 'owners/owner';

  await discovery.enrollLearningChat('owner', scope);
  assert.deepEqual(await store.retrieveLearning('owner', query), []);
  assert.deepEqual(await learnFromAccount(path, today, discovery.discoverAccount, store.processAccount), {done:true, processed:1});
  assert.deepEqual(await store.retrieveLearning('owner', query), [{question:rows.q100.content, answer:rows.q101.content}]);

  await store.learningAction('owner', {...scope,action:'revoke',answerId:'q101'});
  await discovery.enrollLearningChat('owner', scope);
  await learnFromAccount(path, '2026-12-12', discovery.discoverAccount, store.processAccount);
  assert.deepEqual(await store.retrieveLearning('owner', query), []);
});

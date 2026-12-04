import test from 'node:test';
import assert from 'node:assert/strict';
import { acknowledgedReplies, rememberAcknowledgedReplies, scheduleRequest, scheduleTiming } from './scheduledPrompts.js';

test('prompt times use the selected timezone independently of the device and reject elapsed instants', () => {
  const fields = {frequency:'once',dateTime:'2030-07-04T09:30',timeZone:'Asia/Kolkata'};
  const result = scheduleTiming(fields, Date.UTC(2028,0));
  assert.equal(new Date(result.runAt).toISOString(), '2030-07-04T04:00:00.000Z');
  assert.throws(() => scheduleTiming(fields, result.runAt), /future/);
  assert.throws(() => scheduleTiming({...fields,timeZone:'Wrong/Zone'}), /time zone/);
  assert.throws(() => scheduleTiming({frequency:'weekly',timeZone:'UTC',localTime:'07:12',weekday:7}), /week/);
});
test('an expired Firebase ID token is renewed once, keeping the authenticated account and create identity', async () => {
  const refresh = [], calls = [];
  const result = await scheduleRequest('alice','create',{requestId:'req'},undefined,{
    getAuth:async () => ({currentUser:{uid:'alice',getIdToken:async force => {refresh.push(force);return force?'new':'old';}},authStateReady:async () => {}}),
    readUser:() => ({uid:'alice'}),
    fetchImpl:async (url, request) => { calls.push(JSON.parse(request.body));return calls.length === 1 ? Response.json({},{status:401}) : Response.json({schedule:{id:'saved'}}); },
  });
  assert.deepEqual(refresh,[false,true]); assert.equal(result.schedule.id,'saved');
  assert.deepEqual(calls.map(c=>[c.action,c.requestId,c.sessionToken]),[['create','req','old'],['create','req','new']]);
});
test('an account switch during fetch discards the previous account’s unread results', async () => {
  let uid = 'a';
  await assert.rejects(scheduleRequest(uid,'list',{},undefined,{
    readUser:()=>({uid}), readToken:()=>'fixture', getAuth:async()=>null,
    fetchImpl:async()=>{uid='b'; return Response.json({notifications:[{id:'private'}]});},
  }), /account changed/);
});
test('polling recovers from a transient storage failure while a scheduled reply is being published', async () => {
  let calls = 0;
  const result = await scheduleRequest('alice','list',{},undefined,{
    getAuth:async()=>null, readUser:()=>({uid:'alice'}), readToken:()=>'fixture',
    fetchImpl:async()=> ++calls===1 ? Response.json({}, {status:503}) : Response.json({notifications:[{id:'finished'}]}),
  });
  assert.equal(calls,2);
  assert.equal(result.notifications[0].id,'finished');
});
test('dismissed updates stay private to the account even when an older server list arrives', () => {
  const map=new Map(), storage={getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)};
  rememberAcknowledgedReplies('alice',['first','second'],storage);
  rememberAcknowledgedReplies('alice',['second'],storage);
  assert.deepEqual(acknowledgedReplies('alice',storage),['first','second']);
  assert.deepEqual(acknowledgedReplies('bob',storage),[]);
});

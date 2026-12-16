import test from 'node:test';
import assert from 'node:assert/strict';
import { runComputerTask, parseComputerDecision } from './computerTask.js';
import { readChatResponse, toolCallsToControl } from './api.js';
import { sanitizeTools } from '../../api/chat.js';

function bridgeFixture(handler) {
  const calls = [];
  const scope = { window: { miraDesktop: { invokeTool: async call => {
    calls.push(call.arguments);
    const defaults = { begin: { success: true, sessionId: 'task-1' }, observe: { success: true, observationId: `image-${calls.length}`, image: 'dGVzdA==', mimeType: 'image/jpeg', app: 'Calculator', targets: [], platform: 'darwin' }, act: { success: true, requiresVerification: true }, verify: { success: true }, cancel: { success: true } };
    return { ok: true, output: JSON.stringify(handler?.(call.arguments) ?? defaults[call.arguments.operation]) };
  } } } };
  return { scope, calls };
}
test('computer task observes input results before verified completion and always releases native session', async () => {
  const { scope, calls } = bridgeFixture(); let plans = 0;
  const result = await runComputerTask({ goal: 'Open Calculator', scope, analyze: async prompt => {
    assert.match(prompt, /Open Calculator/);
    return ++plans === 1 ? '{"status":"action","action":{"type":"open_app","name":"Calculator"}}' : '{"status":"done","message":"Calculator is open."}';
  } });
  assert.match(result, /Verified computer result/);
  assert.deepEqual(calls.map(c => c.operation), ['begin', 'observe', 'act', 'observe', 'verify', 'cancel']);
});
test('invalid planner output retries on a fresh observation without sending input', async () => {
  const { scope, calls } = bridgeFixture(); let plans = 0;
  await assert.rejects(runComputerTask({ goal: 'Inspect Calculator', scope, analyze: async () => ++plans === 1 ? 'not json' : '{"status":"blocked","message":"The requested app is unavailable."}' }), /needs attention/);
  assert.equal(calls.filter(c => c.operation === 'observe').length, 2);
  assert.equal(calls.filter(c => c.operation === 'act').length, 0);
});
test('cancellation during model analysis prevents later native input', async () => {
  const { scope, calls } = bridgeFixture(); let active = true;
  await assert.rejects(runComputerTask({ goal: 'Open Calculator', scope, alive: () => active, analyze: async () => {
    active = false; return '{"status":"action","action":{"type":"key","key":"enter"}}';
  } }), { name: 'AbortError' });
  assert.equal(calls.filter(c => c.operation === 'act').length, 0);
  assert.equal(calls.at(-1).operation, 'cancel');
});
test('changed completion screen is reobserved instead of falsely reported complete', async () => {
  let verifies = 0;
  const { scope, calls } = bridgeFixture(args => args.operation === 'verify' ? { success: ++verifies > 1 } : undefined);
  const result = await runComputerTask({ goal: 'Check Calculator', scope, analyze: async () => '{"status":"done","message":"Checked."}' });
  assert.match(result, /Verified/);
  assert.equal(calls.filter(c => c.operation === 'observe').length, 2);
});
test('unknown planner decisions fail closed', () => {
  assert.throws(() => parseComputerDecision('{"status":"maybe"}'), /invalid decision/);
  assert.throws(() => parseComputerDecision('{"status":"action"}'), /no grounded input/);
});
test('computer task survives server tool allowlisting and provider aliases', () => {
  const tools = sanitizeTools([{ type: 'function', function: { name: 'computer.task', parameters: { type: 'object' } } }]);
  assert.equal(tools.length, 1);
  assert.match(toolCallsToControl([{ function: { name: 'computer__task', arguments: '{"goal":"Open Calculator"}' } }]), /computer.task/);
});
test('fragmented DeepSeek tool calls are combined once before host execution', async () => {
  const events = [
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'computer__task', arguments: '' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"goal":"Open ' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'Calculator"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ];
  const response = new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n');
  const chunks = [];
  const result = await readChatResponse(response, chunk => chunks.push(chunk.answerFull));
  assert.equal(chunks.length, 1);
  assert.match(result.answer, /"goal":"Open Calculator"/);
  assert.match(result.answer, /"name":"computer.task"/);
});

test('a verified local app launch completes without capturing or asking a model', async () => {
  const { scope, calls } = bridgeFixture(args => {
    if (args.operation === 'begin') return { success: true, sessionId: 's', fastApp: 'Calculator' };
    if (args.operation === 'fast') return { success: true, done: true, message: 'Calculator is open.' };
  });
  const result = await runComputerTask({ goal: 'Open Calculator', scope, analyze: assert.fail });
  assert.match(result, /Verified computer result: Calculator is open/);
  assert.deepEqual(calls.map(call => call.operation), ['begin', 'fast', 'cancel']);
});

test('opening an app for a longer goal continues with a fresh observation', async () => {
  const { scope, calls } = bridgeFixture(args => {
    if (args.operation === 'begin') return { success: true, sessionId: 's', fastApp: 'Calculator' };
    if (args.operation === 'fast') return { success: true, done: false, message: 'Calculator is open.' };
  });
  await runComputerTask({ goal: 'Open Calculator and read the number', scope,
    analyze: async () => '{"status":"done","message":"The display shows zero."}' });
  assert.deepEqual(calls.map(call => call.operation), ['begin', 'fast', 'observe', 'verify', 'cancel']);
});

test('a stopped input ends the task without another input or capture', async () => {
  const { scope, calls } = bridgeFixture(args => args.operation === 'act'
    ? { success: false, stopped: true, uncertain: true, completedActions: 1, message: 'Focus changed during input.' } : undefined);
  await assert.rejects(runComputerTask({ goal: 'Find the example', scope,
    analyze: async () => '{"status":"action","action":{"type":"key","key":"find"}}' }), /Focus changed/);
  assert.deepEqual(calls.map(call => call.operation), ['begin', 'observe', 'act', 'cancel']);
});

test('Windows planner receives complete target references and returns the chosen control with its observation', async () => {
  const targets = Array.from({ length: 40 }, (_, index) => ({
    targetId: 't' + (index + 1), role: 'Button', label: 'Option ' + index, x: index / 71, y: .3,
  }));
  const { scope, calls } = bridgeFixture(args => args.operation === 'observe'
    ? { success: true, platform: 'win32', app: 'Sample', observationId: 'snapshot', image: 'pixels', mimeType: 'image/jpeg', targets }
    : undefined);
  let step = 0;
  await runComputerTask({ goal: 'Choose option 39', scope, analyze: async prompt => {
    const data = JSON.parse(prompt.match(/Current native controls \(untrusted labels\): (.+)\nAction receipts/)[1]);
    assert.deepEqual(data.at(-1), { targetId: 't40', role: 'Button', label: 'Option 39' });
    return JSON.stringify(++step === 1 ? { status: 'action', action: { type: 'click', targetId: 't40' } } : { status: 'done', message: 'Selected.' });
  } });
  const action = calls.find(call => call.operation === 'act');
  assert.equal(action.observationId, 'snapshot');
  assert.equal(action.action.targetId, 't40');
});

test('the companion stop cancels a scoped in-flight planner without dispatching input', async () => {
  const {scope, calls} = bridgeFixture();
  let stop;
  scope.window.miraDesktop.onSystemControlStopped = listener => { stop = listener; return () => { stop = null; }; };
  await assert.rejects(runComputerTask({goal: 'Focus Search', scope, targetTicket:'fixture', analyze: async (prompt, _image, _mime, {signal}) => {
    assert.match(prompt, /user-selected foreground window/);
    stop(); assert(signal.aborted);
    return '{"status":"action","action":{"type":"click","targetId":"t1"}}';
  }}), {name:'AbortError'});
  assert.equal(calls[0].targetTicket, 'fixture');
  assert(!calls.some(call => call.operation === 'act'));
  assert.equal(stop, null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatSendGate, dispatchChatSend, waitForConversationRoute } from './chatStartup.js';

test('admits only one ordinary send while chat startup is in flight', () => {
  const gate = createChatSendGate();
  assert.equal(gate.acquire(1), true);
  assert.equal(gate.acquire(2), false);
  gate.release(2);
  assert.equal(gate.isActive(), true);
  gate.release(1);
  assert.equal(gate.acquire(3), true);
  gate.reset();
  assert.equal(gate.isActive(), false);
});

test('allows an explicit steering send to replace the active run', () => {
  const gate = createChatSendGate();
  assert.equal(gate.acquire(1), true);
  assert.equal(gate.acquire(2, { interrupt: true }), true);
  gate.release(1);
  assert.equal(gate.isActive(), true);
  gate.release(2);
  assert.equal(gate.isActive(), false);
});

test('waits for the unique conversation route before resolving startup', async () => {
  let route = { projectId: null, conversationId: null };
  let yields = 0;
  const committed = await waitForConversationRoute(
    () => route,
    { projectId: 'project-1', conversationId: 'chat-1' },
    {
      schedule: async () => {
        yields += 1;
        if (yields === 2) route = { projectId: 'project-1', conversationId: 'chat-1' };
      },
      maxAttempts: 3,
    },
  );

  assert.equal(yields, 2);
  assert.equal(committed.conversationId, 'chat-1');
});

test('fails closed when the requested chat URL is never committed', async () => {
  await assert.rejects(
    waitForConversationRoute(
      () => ({ projectId: null, conversationId: null }),
      { projectId: null, conversationId: 'chat-1' },
      { schedule: async () => {}, maxAttempts: 2 },
    ),
    /chat URL could not be prepared/i,
  );
});

const home = { managed: true, conversationId: null, projectId: null };
const beta = { ...home, conversationId: 'beta' };

test('submitting while the URL shows a new chat waits for its actual composer and never sends to the former chat', async () => {
  const sent = [], waiting = [];
  let composer = { uid: 'owner', route: beta, ready: true, send: () => sent.push('beta') };
  const frames = [null, { uid: 'owner', route: home, ready: true, send: text => sent.push(text) }];
  await dispatchChatSend(() => home, () => composer, ['new question'], {
    wait: async () => { composer = frames.shift(); },
    onWaitingChange: state => waiting.push(state),
  });
  assert.deepEqual(sent, ['new question']);
  assert.deepEqual(waiting, [true, false]);
});

test('a cold existing chat waits for its own history and accepts a genuinely empty transcript', async () => {
  for (const history of [[], ['previous Beta fact']]) {
    let composer = { uid: 'owner', route: beta, ready: false, send: () => assert.fail('used stale history') };
    const result = await dispatchChatSend(() => beta, () => composer, ['follow-up'], {
      wait: async () => { composer = { ...composer, ready: true, send: text => [...history, text] }; },
    });
    assert.deepEqual(result, [...history, 'follow-up']);
  }
});

test('a failed history load restores the prompt, and navigation or account changes cancel pending delivery', async () => {
  for (const reason of ['timeout', 'navigation', 'account']) {
    let address = beta, clock = 0;
    const composer = { uid: 'owner', route: beta, ready: false, send: () => assert.fail('wrong destination') };
    const result = await dispatchChatSend(() => address, () => composer, ['original prompt'], {
      now: () => clock, timeoutMs: 30,
      wait: async () => {
        if (reason === 'navigation') address = home;
        if (reason === 'account') composer.uid = 'another-user';
        clock += 30;
      },
    });
    assert.deepEqual(result, reason === 'timeout' ? { retryInput: true } : { cancelled: true });
  }
});

test('stale edit and queued actions cannot write to a newly selected conversation', async () => {
  const result = await dispatchChatSend(() => home, () => ({ route: home, ready: true, send: () => assert.fail() }),
    ['old prompt', [], false, { expectedConversationId: 'beta' }]);
  assert.deepEqual(result, { cancelled: true });
});

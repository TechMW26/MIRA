import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplyDelivery, commitTerminalReply } from './replyDelivery.js';
import { buildChatDisplayMessages } from './chatDisplayMessages.js';

const uid = 'qa-owner';
const chat = 'qa-chat';
const answer = { id: 'answer', role: 'assistant', content: 'Complete answer', timestamp: 101,
  streamStartedAt: 101, streamCompletedAt: 115, isStreaming: false };
const placeholder = { ...answer, content: '', isStreaming: true, streamCompletedAt: null };
const question = { id: 'question', role: 'user', content: 'Question', timestamp: 100 };
const tick = () => new Promise(resolve => setImmediate(resolve));
const fromServer = { fromServer: true };

function localStore() {
  const values = new Map();
  return { get length() { return values.size; }, key: index => [...values.keys()][index],
    getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key), values };
}

test('a late transcript cannot erase a completed turn before or after acknowledgement and local cache eviction', async () => {
  const storage = localStore();
  const ack = Promise.withResolvers();
  let writes = 0;
  const delivery = createReplyDelivery({ storage: () => storage, currentUser: () => uid,
    save: async () => { writes++; await ack.promise; return 'saved'; } });
  const leave = delivery.watch(uid, chat);
  delivery.enqueue(uid, chat, answer);
  assert.deepEqual(delivery.overlay(uid, chat, [question]), [question, answer]);
  assert.deepEqual(delivery.overlay(uid, chat, [question, placeholder], fromServer), [question, answer]);
  assert.equal(storage.length, 1);
  ack.resolve();
  await tick();
  assert.deepEqual(delivery.overlay(uid, chat, [question], fromServer), [question, answer]);
  assert.deepEqual(delivery.overlay(uid, chat, [question, answer], fromServer), [question, answer]);
  assert.equal(storage.length, 0);
  assert.deepEqual(delivery.overlay(uid, chat, [], fromServer), [answer]);
  await tick();
  assert.ok(writes >= 2, 'rechecks the single row after a stale omission');
  leave();
  assert.deepEqual(delivery.overlay(uid, chat, []), []);
});

test('an offline reply survives reload, scoped to its original account and chat, and persists once on reconnect', async () => {
  const storage = localStore();
  let user = uid, online = false, written = 0;
  const options = { storage: () => storage, currentUser: () => user,
    save: async entry => {
      if (!online) throw new Error('offline');
      assert.equal(entry.conversationId, chat);
      assert.deepEqual(entry.message, answer);
      written++;
      return 'saved';
    } };
  const first = createReplyDelivery(options);
  first.watch(uid, chat);
  first.enqueue(uid, chat, answer);
  await tick();
  first.clearMemory();
  const reopened = createReplyDelivery(options);
  const leave = reopened.watch(uid, chat);
  user = 'someone-else';
  assert.deepEqual(reopened.overlay(user, chat, []), []);
  assert.deepEqual(reopened.overlay(uid, chat, []), []);
  reopened.retry(uid);
  user = uid;
  assert.deepEqual(reopened.overlay(uid, 'other-chat', []), []);
  assert.deepEqual(reopened.overlay(uid, chat, []), [answer]);
  online = true;
  reopened.retry(uid);
  reopened.retry(uid);
  await tick();
  assert.equal(written, 1);
  leave();
  assert.equal(storage.length, 0);
});

test('discard verified deletions despite a locally remembered completion', async () => {
  const storage = localStore();
  let exists = true;
  const discarded = [];
  const delivery = createReplyDelivery({ storage: () => storage, currentUser: () => uid,
    save: async () => exists ? 'saved' : 'discard', onDiscard: entry => discarded.push(entry.message.id) });
  delivery.watch(uid, chat);
  delivery.enqueue(uid, chat, answer);
  await tick();
  delivery.overlay(uid, chat, [answer], fromServer);
  exists = false;
  assert.deepEqual(delivery.overlay(uid, chat, [], fromServer), [answer]);
  await tick();
  assert.deepEqual(delivery.overlay(uid, chat, []), []);
  assert.deepEqual(discarded, [answer.id]);
});

test('private replies never enter disk, and an unavailable private message never rehydrates from plaintext', async () => {
  const storage = localStore();
  const delivery = createReplyDelivery({ storage: () => storage, currentUser: () => uid,
    save: async () => { throw new Error('Private service unavailable'); } });
  delivery.watch(uid, chat);
  delivery.enqueue(uid, chat, answer, { privateChat: true });
  await tick();
  assert.equal(storage.length, 0);
  assert.deepEqual(delivery.overlay(uid, chat, []), []);
  const locked = { ...placeholder, privateTalio: true, content: 'Private message' };
  assert.deepEqual(delivery.overlay(uid, chat, [locked]), [locked]);
});

test('conditional terminal writes handle a racing chunk, deleted records, account switches, and competing completions', async () => {
  const entry = { uid, conversationId: chat, message: answer };
  let row = { ...placeholder, customField: 'preserved' };
  let revision = 1, writes = 0, owner = uid;
  const store = {
    currentUser: () => owner,
    read: async () => ({ val: () => row, etag: String(revision) }),
    protect: async (_chat, fields) => fields,
    put: async (_chat, _id, value, etag) => {
      writes++;
      if (writes === 1) revision++; // another chunk landed between our read and write
      if (String(revision) !== etag) throw Object.assign(new Error('revision changed'), { status: 412 });
      row = value;
      revision++;
    },
  };
  assert.equal(await commitTerminalReply(entry, store), 'saved');
  assert.equal(writes, 2);
  assert.equal(row.content, answer.content);
  assert.equal(row.customField, 'preserved');
  assert.equal(await commitTerminalReply(entry, store), 'saved');
  assert.equal(writes, 2);
  row = { ...answer, content: 'Later edit', streamCompletedAt: 121 };
  assert.equal(await commitTerminalReply(entry, store), 'discard');
  row = { ...placeholder, privateTalio: true };
  assert.equal(await commitTerminalReply(entry, store), 'discard');
  row = null;
  assert.equal(await commitTerminalReply(entry, store), 'discard');
  row = placeholder;
  store.protect = async (_chat, fields) => { owner = 'someone-else'; return fields; };
  await assert.rejects(commitTerminalReply(entry, store), /another session/);
  assert.equal(writes, 2);
});

test('pending visual flushes cannot replace a completed answer while metadata synchronization continues', () => {
  const messages = [question, answer];
  assert.equal(buildChatDisplayMessages({ messages, isGenerating: true, streamingContent: 'Old chunk' }), messages);
});

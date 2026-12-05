import { orderMessages } from './messageOrder.js';

const prefix = 'mira-pending-answer-v1:';
const accountPrefix = uid => prefix + encodeURIComponent(uid) + ':';
const replyKey = (uid, conversationId, id) => accountPrefix(uid) + encodeURIComponent(conversationId) + ':' + encodeURIComponent(id);

// A model reply can finish while its chat storage is offline. Keep each reply
// separately so tabs finishing different messages never overwrite one another.
export function createReplyDelivery({ storage, currentUser, save, onDiscard, onSaved }) {
  const pending = new Map();
  const writing = new Map();
  const watching = new Set();
  const chatKey = (uid, conversationId) => accountPrefix(uid) + encodeURIComponent(conversationId);

  function forgetStored(key) {
    try { storage()?.removeItem(key); } catch { /* Memory remains usable. */ }
  }

  function remove(key) {
    pending.delete(key);
    forgetStored(key);
  }

  function entries(uid) {
    if (!uid || currentUser() !== uid) return [];
    try {
      const target = storage();
      for (let i = 0; i < (target?.length || 0); i++) {
        const key = target.key(i);
        if (!key?.startsWith(accountPrefix(uid)) || pending.has(key)) continue;
        let value;
        try { value = JSON.parse(target.getItem(key)); } catch { continue; }
        if (value?.uid === uid && value.message?.role === 'assistant'
          && key === replyKey(uid, value.conversationId, value.message.id)) pending.set(key, value);
      }
    } catch { /* Local storage is optional. */ }
    return [...pending].filter(([, value]) => value.uid === uid);
  }

  function send(key, entry) {
    if (writing.has(key) || entry.saved || currentUser() !== entry.uid) return;
    writing.set(key, true);
    Promise.resolve().then(async () => {
      if (currentUser() !== entry.uid || pending.get(key) !== entry) return;
      const outcome = await save(entry);
      if (pending.get(key) !== entry) return;
      if (outcome === 'discard') {
        remove(key);
        onDiscard?.(entry);
      } else {
        entry.saved = true;
        if (!watching.has(chatKey(entry.uid, entry.conversationId))) {
          onSaved?.(entry);
          remove(key);
        }
      }
    }).catch(() => { /* Retry on reconnection and while the app is open. */ })
      .finally(() => writing.delete(key));
  }

  return {
    watch(uid, conversationId) {
      const chat = chatKey(uid, conversationId);
      watching.add(chat);
      return () => {
        watching.delete(chat);
        for (const [key, entry] of pending) {
          if (entry.uid === uid && entry.conversationId === conversationId && entry.saved) {
            onSaved?.(entry);
            remove(key);
          }
        }
      };
    },
    enqueue(uid, conversationId, message, { privateChat = false } = {}) {
      if (!uid || !conversationId || !message.id || currentUser() !== uid) return;
      const key = replyKey(uid, conversationId, message.id);
      const entry = { uid, conversationId, message, privateChat };
      if (!privateChat) {
        try { storage()?.setItem(key, JSON.stringify(entry)); } catch { /* Retain in memory if storage is full. */ }
      }
      pending.set(key, entry);
      send(key, entry);
    },
    retry(uid) {
      for (const [key, entry] of entries(uid)) send(key, entry);
    },
    overlay(uid, conversationId, messages, { fromServer = false } = {}) {
      const rows = new Map(messages.map(message => [message.id, message]));
      for (const [key, entry] of entries(uid)) {
        if (entry.conversationId !== conversationId) continue;
        const row = rows.get(entry.message.id);
        if (row && row.isStreaming === false && row.streamCompletedAt > entry.message.streamCompletedAt) {
          if (fromServer) remove(key);
        } else if (row && row.isStreaming === false && row.streamCompletedAt === entry.message.streamCompletedAt) {
          if (fromServer) {
            forgetStored(key);
            entry.saved = true;
          }
        } else if (!entry.privateChat && !row?.privateTalio) {
          rows.set(entry.message.id, { ...row, ...entry.message });
          // An older full-chat read may land even after our write and a newer
          // listener event. Verify the individual ID before accepting a removal.
          if (fromServer && entry.saved) {
            entry.saved = false;
            send(key, entry);
          }
        }
      }
      return orderMessages([...rows.values()]);
    },
    forget(uid, conversationId, id) {
      for (const [key, entry] of entries(uid)) {
        if (entry.conversationId === conversationId && (!id || entry.message.id === id)) remove(key);
      }
    },
    clearMemory() { pending.clear(); watching.clear(); },
  };
}

// A conditional update can only finalize the original placeholder. A retry
// arriving after a deletion, edit, or another terminal answer must leave it alone.
export async function commitTerminalReply(entry, store) {
  try {
    return await commitRevision(entry, store);
  } catch (error) {
    // A final answer and a partial chunk can race on the same revision.
    if (error.status !== 412) throw error;
    return commitRevision(entry, store);
  }
}

async function commitRevision(entry, { read, put, protect, currentUser }) {
  const { uid, conversationId, message, privateChat } = entry;
  if (currentUser() !== uid) throw new Error('The reply belongs to another session.');
  const snapshot = await read(conversationId, message.id);
  const saved = snapshot.val();
  if (!saved || saved.role !== 'assistant' || saved.timestamp !== message.timestamp
      || (saved.privateTalio && !privateChat)) return 'discard';
  if (saved.isStreaming === false && (saved.streamCompletedAt || saved.content)) {
    return saved.streamCompletedAt === message.streamCompletedAt ? 'saved' : 'discard';
  }
  if (!snapshot.etag) throw new Error('Missing revision for the saved answer.');
  const { id, ...fields } = message;
  const update = await protect(conversationId, fields, id, privateChat);
  if (currentUser() !== uid) throw new Error('The reply belongs to another session.');
  await put(conversationId, id, { ...saved, ...update }, snapshot.etag);
  return 'saved';
}

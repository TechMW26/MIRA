import { createHash } from 'node:crypto';
import { accountPath, changeRecord, readRecord } from '../scheduler/store.js';
import { invalid } from '../scheduler/recurrence.js';
import { buildLearningExample } from './quality.js';
import { embedLearningText, fitLearningModel, rankLearningExamples } from './vectors.js';

export const ACCOUNT_PREFIX = 'learning/v1/accounts/';
const PAIRS_PER_BATCH = 12;
const hash = text => createHash('sha256').update(text).digest('hex');
const safeKey = key => typeof key === 'string' && /^[\w-]{1,128}$/.test(key) && !Object.hasOwn(Object.prototype, key);
const pathFor = uid => ACCOUNT_PREFIX + accountPath('learning-v1:' + uid).split('/').pop();
const pairKey = pair => hash(JSON.stringify([pair.conversationId, pair.questionId, pair.answerId]));
const digest = pair => hash(JSON.stringify([pair.question, pair.answer]));
const ids = ({ conversationId, questionId, answerId }) => ({ conversationId, questionId, answerId });
const indexed = record => Object.values(record?.pairs || {}).filter(pair => pair.status === 'indexed');

async function readDatabase(path, params = {}) {
  const base = process.env.VITE_FIREBASE_DATABASE_URL || 'https://mira-3ffa4-default-rtdb.asia-southeast1.firebasedatabase.app';
  const url = new URL(path + '.json', base.replace(/\/+$/, '') + '/');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, JSON.stringify(value));
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(6500) });
  if (!response.ok) throw new Error('Source verification unavailable.');
  // Older chats may have large inline attachments. Decline oversized reads
  // before parsing them; no transcript or source material goes to another API.
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function personal(meta, uid) {
  return Boolean(meta && (!meta.ownerUid || meta.ownerUid === uid) && !meta.projectId
    && !meta.deleted && !meta.privateTalio && !meta.talioSealed && !meta.shared && !meta.isShared
    && !meta.spaceId && !meta.importedFrom && !meta.workspaceHistory && !meta.members && !meta.publiclyShared
    && (meta.learningVisibility == null || meta.learningVisibility === 'private'));
}

function verifyRecord(value, uid) {
  if (value && value.uid !== uid) throw new Error('Learning account mismatch.');
  return value;
}

export function createLearningStore({ read = readRecord, change = changeRecord, database = readDatabase, account = pathFor } = {}) {
  const metaFor = (uid, conversationId) => database('conversations/' + uid + '/' + conversationId);

  // A single operation can check multiple approvals from the same chat.
  function sourceReader(uid) {
    const chats = new Map();
    return async pair => {
      if (!chats.has(pair.conversationId)) {
        const load = async () => {
          const meta = await metaFor(uid, pair.conversationId);
          if (!personal(meta, uid)) return null;
          if (meta.learningVisibility === 'private') return { meta };
          // Legacy chats predate the sticky workplace marker. Verify the one
          // explicitly approved chat. A partial transcript cannot establish scope.
          const rows = await database('messages/' + pair.conversationId, { orderBy: '$key', limitToFirst: 129 });
          if (!rows || Object.keys(rows).length > 128 || Object.values(rows).some(row => row?.privateTalio || row?.talioSealed
            || row?.workspaceHistory || (row?.author?.uid && row.author.uid !== uid)
            || (row?.generatedBy?.uid && row.generatedBy.uid !== uid))) return null;
          return { meta, rows };
        };
        chats.set(pair.conversationId, load());
      }
      const source = await chats.get(pair.conversationId);
      if (!source || pair.questionId >= pair.answerId) return null;
      const rows = source.rows || await database('messages/' + pair.conversationId,
        { orderBy: '$key', startAt: pair.questionId, endAt: pair.answerId, limitToFirst: 3 });
      if (!rows || !Object.hasOwn(rows, pair.questionId) || !Object.hasOwn(rows, pair.answerId)) return null;
      const keys = Object.keys(rows).filter(key => key >= pair.questionId && key <= pair.answerId);
      const question = rows[pair.questionId], answer = rows[pair.answerId];
      if (keys.length !== 2 || question?.author?.uid !== uid || answer?.generatedBy?.uid !== uid
        || !(Number(question.timestamp) > 0 && Number(answer.timestamp) >= Number(question.timestamp))) return null;
      return buildLearningExample({ ...question, id: pair.questionId }, { ...answer, id: pair.answerId });
    };
  }

  async function learningAction(uid, body) {
    if (!safeKey(uid) || !safeKey(body?.conversationId)) throw invalid('Choose a valid personal chat.');
    const { action, conversationId, questionId, answerId } = body;
    const path = account(uid);
    if (action === 'list') {
      const record = verifyRecord((await read(path)).value, uid);
      const items = Object.values(record?.pairs || {}).filter(row => row.conversationId === conversationId)
        .map(row => ({ questionId: row.questionId, answerId: row.answerId, status: row.status }));
      if (!personal(await metaFor(uid, conversationId), uid)) {
        if (!items.length) throw invalid('Learning is available in your own personal chats.', 404);
        return { items, canApprove: false };
      }
      return { items };
    }
    if (!['approve', 'revoke'].includes(action) || !safeKey(questionId) || !safeKey(answerId) || questionId >= answerId) {
      throw invalid('Choose a complete question and reply.');
    }
    const pair = ids(body), key = pairKey(pair);
    if (action === 'revoke') {
      return change(path, saved => {
        const record = verifyRecord(saved, uid) || { uid, pairs: {} };
        const reply = { status: 'revoked' };
        // Also version-check a missing pair: a lagging replica may precede the
        // just-acknowledged approval. A stale conditional write will retry.
        const pairs = { ...record.pairs };
        delete pairs[key];
        return { value: { ...record, pairs, model: fitLearningModel(indexed({ pairs })) }, reply };
      });
    }
    const example = await sourceReader(uid)(pair);
    if (!example) throw invalid('Only eligible question and reply pairs from your own personal chat can be approved.', 422);
    const fingerprint = digest(example);
    return change(path, saved => {
      const record = verifyRecord(saved, uid) || { uid, pairs: {} };
      const old = record.pairs[key];
      if (old?.digest === fingerprint) return { reply: { status: old.status } };
      const pairs = { ...record.pairs, [key]: { ...pair, digest: fingerprint, status: 'pending' } };
      return { value: { ...record, pairs, model: old?.status === 'indexed' ? fitLearningModel(indexed({ pairs })) : record.model }, reply: { status: 'pending' } };
    });
  }

  async function retrieveLearning(uid, { conversationId, query } = {}) {
    if (!safeKey(uid) || !safeKey(conversationId) || typeof query !== 'string' || !query.trim()) return [];
    const path = account(uid);
    const record = verifyRecord((await read(path)).value, uid);
    const candidates = indexed(record);
    if (!candidates.length) return [];
    const destinationEligible = async () => {
      const meta = await metaFor(uid, conversationId);
      return personal(meta, uid) && meta.learningVisibility === 'private';
    };
    if (!await destinationEligible()) return [];
    const ranked = rankLearningExamples(query, candidates, 3, record.model);
    if (!ranked.length) return [];
    const check = sourceReader(uid);
    const checked = await Promise.all(ranked.map(async row => {
      const current = await check(row);
      return current && digest(current) === row.digest ? { key: pairKey(row), row, current } : { key: pairKey(row), row };
    }));
    const denied = checked.filter(result => !result.current);
    if (denied.length) {
      await change(path, saved => {
        verifyRecord(saved, uid);
        const pairs = { ...saved?.pairs };
        let changed = false;
        for (const { key, row } of denied) {
          if (pairs[key]?.digest !== row.digest) continue;
          pairs[key] = { ...ids(row), status: 'excluded' };
          changed = true;
        }
        return changed ? { value: { ...saved, pairs, model: fitLearningModel(indexed({ pairs })) } } : {};
      });
    }
    const latest = verifyRecord((await read(path)).value, uid);
    if (!await destinationEligible()) return [];
    return checked.filter(({ key, row, current }) => current && latest?.pairs[key]?.status === 'indexed' && latest.pairs[key].digest === row.digest)
      .map(({ current }) => current);
  }

  async function processAccount(path, day) {
    const record = (await read(path)).value;
    if (!record) return { done: true, processed: 0 };
    if (!safeKey(record.uid) || path !== account(record.uid)) throw new Error('Learning account mismatch.');
    if (record.processedDay >= day) return { done: true, processed: 0 };
    const after = record.scan?.day === day ? record.scan.after : '';
    const keys = Object.keys(record.pairs).filter(key => key > after && record.pairs[key].status !== 'excluded').sort();
    const batch = keys.slice(0, PAIRS_PER_BATCH);
    const check = sourceReader(record.uid);
    const results = [];
    // Bound simultaneous source calls across unrelated chats.
    for (let i = 0; i < batch.length; i += 3) {
      results.push(...await Promise.all(batch.slice(i, i + 3).map(async key => {
        const row = record.pairs[key];
        const example = await check(row);
        if (!example || row.digest !== digest(example)) return [key, { ...ids(row), status: 'excluded' }];
        return [key, { ...row, ...example, status: 'indexed', vector: embedLearningText(example.question) }];
      })));
    }
    return change(path, current => {
      // If consent changed while a source was being read, retry from a fresh
      // snapshot. Never put a revoked item back or finalize a superseded scan.
      if (!current || current.processedDay >= day) return { reply: { done: true, processed: 0 } };
      if (current.revision !== record.revision) return { reply: { done: false, processed: 0 } };
      const pairs = { ...current.pairs, ...Object.fromEntries(results) };
      const done = keys.length === batch.length;
      const value = { ...current, pairs, model: fitLearningModel(indexed({ pairs })),
        scan: done ? null : { day, after: batch.at(-1) }, ...(done ? { processedDay: day } : {}) };
      return { value, reply: { done, processed: results.length } };
    });
  }

  return { learningAction, retrieveLearning, processAccount };
}

export const { learningAction, retrieveLearning, processAccount } = createLearningStore();

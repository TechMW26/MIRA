import { createHash } from 'node:crypto';
import { accountPath, changeRecord, readRecord } from '../scheduler/store.js';
import { invalid } from '../scheduler/recurrence.js';
import { buildLearningExample } from './quality.js';
import { reviewAutomaticExample } from './review.js';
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

// An immediate, explicit correction invalidates an automatic training example.
// Keep the follow-up local to this check; it is never part of the review input.
function disputesAnswer(message, uid) {
  if (message?.role !== 'user' || message.author?.uid !== uid || typeof message.content !== 'string') return false;
  const start = message.content.trim().slice(0, 180);
  return /^(?:(?:no|actually|sorry|but)[\s,.:!-]+)*(?:(?:that(?:['’]s| is)|this is|you(?:['’]re| are)|your (?:answer|explanation) is) (?:factually )?(?:wrong|incorrect|inaccurate|false|mistaken)|(?:that(?:['’]s| is)|this is) not (?:right|correct|true|accurate)|you (?:made that up|misunderstood)|I meant to correct your answer)\b/iu.test(start)
    || /^(?:यह (?:उत्तर )?गलत है|(?:yeh?|yah) (?:jawab )?(?:galat|ghalat) hai\b|(?:esa|esta|tu) respuesta es incorrecta\b)/iu.test(start);
}

export { safeKey as isLearningKey, pathFor as learningAccountPath,
  readDatabase as readLearningDatabase, personal as isPersonalLearningChat };

function verifyRecord(value, uid) {
  if (value && value.uid !== uid) throw new Error('Learning account mismatch.');
  return value;
}

export function createLearningStore({ read = readRecord, change = changeRecord, database = readDatabase,
  account = pathFor, review = reviewAutomaticExample } = {}) {
  const metaFor = (uid, conversationId) => database('conversations/' + uid + '/' + conversationId);
  const learningEnabled = async uid => (await database('users/' + uid + '/preferences/adaptiveLearning')) !== false;

  // A single operation can check multiple examples from the same chat.
  function sourceReader(uid, { automatic = false, ownershipOnly = false } = {}) {
    const chats = new Map();
    return async pair => {
      if (!chats.has(pair.conversationId)) {
        const load = async () => {
          const meta = await metaFor(uid, pair.conversationId);
          if (!personal(meta, uid)) return null;
          if (meta.learningVisibility === 'private') return { meta };
          // Legacy chats predate the sticky workplace marker. Verify the one
          // selected chat. A partial transcript cannot establish scope.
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
        { orderBy: '$key', startAt: pair.questionId, limitToFirst: 3 });
      if (!rows || !Object.hasOwn(rows, pair.questionId) || !Object.hasOwn(rows, pair.answerId)) return null;
      const keys = Object.keys(rows).filter(key => key >= pair.questionId).sort();
      const question = rows[pair.questionId], answer = rows[pair.answerId];
      if (keys[1] !== pair.answerId || question?.role !== 'user' || answer?.role !== 'assistant'
        || question.author?.uid !== uid || answer.generatedBy?.uid !== uid
        || !(Number(question.timestamp) > 0 && Number(answer.timestamp) >= Number(question.timestamp))) return null;
      if (ownershipOnly) return true;
      // Earlier releases deleted withdrawal receipts. Automatically enrolling
      // only newly marked questions preserves those historical withdrawals.
      const marked = question.automaticLearning === true;
      if ((automatic || pair.automatic) && !marked) return null;
      if (marked && disputesAnswer(rows[keys[2]], uid)) return null;
      const example = buildLearningExample({ ...question, id: pair.questionId }, { ...answer, id: pair.answerId });
      return example ? { example, marked } : null;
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
      return await learningEnabled(uid) ? { items } : { items, canApprove: false };
    }
    if (!['observe', 'approve', 'revoke'].includes(action) || !safeKey(questionId) || !safeKey(answerId) || questionId >= answerId) {
      throw invalid('Choose a complete question and reply.');
    }
    const pair = ids(body), key = pairKey(pair);
    if (action === 'revoke') {
      const initial = verifyRecord((await read(path)).value, uid);
      // An existing receipt can always be withdrawn, even if its source moved
      // or vanished. For first-time exclusions verify only a real owned pair.
      const known = initial?.pairs?.[key] || await sourceReader(uid, { ownershipOnly: true })(pair);
      return change(path, saved => {
        const record = verifyRecord(saved, uid) || { uid, pairs: {} };
        const reply = { status: 'revoked' };
        // Also version-check a missing pair: a lagging replica may precede the
        // just-acknowledged approval. Never store fabricated pair identifiers.
        if (!known && !record.pairs[key]) return { value: record, reply };
        const pairs = { ...record.pairs, [key]: { ...pair, status: 'revoked' } };
        return { value: { ...record, pairs, model: fitLearningModel(indexed({ pairs })) }, reply };
      });
    }
    const automatic = action === 'observe';
    if (!await learningEnabled(uid)) {
      if (automatic) return { status: 'excluded' };
      throw invalid('Enable Adaptive learning in your profile to include this reply.', 409);
    }
    const source = await sourceReader(uid, { automatic })(pair);
    if (!source && automatic) return { status: 'excluded' };
    if (!source) throw invalid('Only eligible question and reply pairs from your own personal chat can be approved.', 422);
    const fingerprint = digest(source.example);
    return change(path, saved => {
      const record = verifyRecord(saved, uid) || { uid, pairs: {} };
      const old = record.pairs[key];
      if (automatic && (old?.status === 'revoked' || old?.status === 'excluded')) return { reply: { status: old.status } };
      if (old?.digest === fingerprint) {
        const reply = { status: old.status };
        return automatic ? { reply } : { value: record, reply };
      }
      // A later observation of edited material cannot silently re-admit it.
      const next = automatic && old
        ? { ...pair, status: 'excluded' }
        : { ...pair, ...(source.marked ? { automatic: true } : {}), digest: fingerprint, status: 'pending' };
      const pairs = { ...record.pairs, [key]: next };
      const value = { ...record, pairs };
      if (old?.status === 'indexed') value.model = fitLearningModel(indexed(value));
      if (next.automatic && next.status === 'pending') {
        // Enrol new arrivals without rewinding a busy account's in-flight scan.
        if (value.processedDay && !value.scan) {
          value.scan = { day: value.processedDay, remaining: [key] };
          delete value.processedDay;
        } else if (value.scan?.remaining) {
          value.scan = { ...value.scan, remaining: [...new Set([...value.scan.remaining, key])] };
        } else if (value.scan?.after && key <= value.scan.after) {
          value.scan = { ...value.scan, retries: [...new Set([...(value.scan.retries || []), key])] };
        }
      }
      return { value, reply: { status: next.status } };
    });
  }

  async function retrieveLearning(uid, { conversationId, query } = {}) {
    if (!safeKey(uid) || !safeKey(conversationId) || typeof query !== 'string' || !query.trim()) return [];
    const path = account(uid);
    const record = verifyRecord((await read(path)).value, uid);
    const candidates = indexed(record);
    if (!candidates.length || !await learningEnabled(uid)) return [];
    const destinationEligible = async () => {
      const meta = await metaFor(uid, conversationId);
      return personal(meta, uid) && meta.learningVisibility === 'private';
    };
    if (!await destinationEligible()) return [];
    const ranked = rankLearningExamples(query, candidates, 3, record.model);
    if (!ranked.length) return [];
    const check = sourceReader(uid);
    const checked = await Promise.all(ranked.map(async row => {
      const current = (await check(row))?.example;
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
    if (!await destinationEligible() || !await learningEnabled(uid)) return [];
    return checked.filter(({ key, row, current }) => current && latest?.pairs[key]?.status === 'indexed' && latest.pairs[key].digest === row.digest)
      .map(({ current }) => current);
  }

  async function processAccount(path, day) {
    const record = (await read(path)).value;
    if (!record) return { done: true, processed: 0 };
    if (!safeKey(record.uid) || path !== account(record.uid)) throw new Error('Learning account mismatch.');
    if (record.processedDay >= day) return { done: true, processed: 0 };
    if (!await learningEnabled(record.uid)) return { done: true, processed: 0 };
    const scan = record.scan?.day === day ? record.scan : {};
    const eligible = key => ['pending', 'indexed'].includes(record.pairs[key]?.status);
    const keys = scan.remaining ? scan.remaining.filter(eligible)
      : Object.keys(record.pairs).filter(key => key > (scan.after || '') && eligible(key)).sort();
    const batch = keys.slice(0, PAIRS_PER_BATCH);
    const check = sourceReader(record.uid);
    const results = [];
    const retries = new Set(scan.retries || []);
    // Bound simultaneous source calls across unrelated chats.
    for (let i = 0; i < batch.length; i += 3) {
      const group = batch.slice(i, i + 3);
      const outcomes = await Promise.allSettled(group.map(async key => {
        const row = record.pairs[key];
        const example = (await check(row))?.example;
        const excluded = [key, { ...ids(row), status: 'excluded' }];
        if (!example || row.digest !== digest(example)) return excluded;
        if (row.automatic && row.status === 'pending') {
          if (!await learningEnabled(record.uid)) return [key, row];
          const accepted = await review(example);
          if (accepted === false) return excluded;
          if (accepted !== true) throw new Error('Review unavailable.');
        }
        return [key, { ...row, ...example, status: 'indexed', vector: embedLearningText(example.question) }];
      }));
      for (const [offset, outcome] of outcomes.entries()) {
        if (outcome.status === 'fulfilled') results.push(outcome.value);
        // Retry unavailable sources/reviews once this day, then on the next
        // daily scan. A single failing example cannot starve other accounts.
        else if (!scan.retryPass) retries.add(group[offset]);
      }
    }
    return change(path, current => {
      // If consent changed while a source was being read, retry from a fresh
      // snapshot. Never put a revoked item back or finalize a superseded scan.
      if (!current || current.processedDay >= day) return { reply: { done: true, processed: 0 } };
      if (current.revision !== record.revision) return { reply: { done: false, processed: 0 } };
      const pairs = { ...current.pairs, ...Object.fromEntries(results) };
      const remaining = keys.slice(batch.length);
      let nextScan = null;
      if (remaining.length) {
        nextScan = { ...scan, day, retries: [...retries],
          ...(scan.remaining ? { remaining } : { after: batch.at(-1) }) };
      } else if (retries.size) {
        nextScan = { day, remaining: [...retries], retryPass: true };
      }
      const done = !nextScan;
      const value = { ...current, pairs, model: fitLearningModel(indexed({ pairs })),
        scan: nextScan, ...(done ? { processedDay: day } : {}) };
      return { value, reply: { done, processed: results.length } };
    });
  }

  return { learningAction, retrieveLearning, processAccount };
}

export const { learningAction, retrieveLearning, processAccount } = createLearningStore();

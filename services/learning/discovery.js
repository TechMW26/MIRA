import { createHash } from 'node:crypto';
import { changeRecord, readRecord } from '../scheduler/store.js';
import { invalid } from '../scheduler/recurrence.js';
import {
  isLearningKey, isPersonalLearningChat, learningAccountPath,
  learningAction, readLearningDatabase,
} from './store.js';

const QUESTIONS_PER_BATCH = 4;
const questionKey = (conversationId, questionId) =>
  createHash('sha256').update(JSON.stringify([conversationId, questionId])).digest('hex');

function ownedQuestion(question, uid) {
  return question?.role === 'user' && question.author?.uid === uid
    && question.automaticLearning === true && !question.privateTalio && !question.talioSealed
    && !question.workspaceHistory;
}

export function createDiscovery({ database = readLearningDatabase, change = changeRecord, read = readRecord,
  account = learningAccountPath, observe = learningAction } = {}) {
  const enabled = async uid => await database('users/' + uid + '/preferences/adaptiveLearning') !== false;
  const personal = async (uid, conversationId) =>
    isPersonalLearningChat(await database('conversations/' + uid + '/' + conversationId), uid);

  // A normal authenticated send enrolls its persisted question once. This also
  // creates the account index for users who have never managed learning settings.
  async function enrollLearningChat(uid, { conversationId, questionId } = {}) {
    if (!isLearningKey(uid) || !isLearningKey(conversationId) || !isLearningKey(questionId)) {
      throw invalid('Choose a valid personal chat and message.');
    }
    if (!await enabled(uid) || !await personal(uid, conversationId)) return { status: 'excluded' };
    const question = await database('messages/' + conversationId + '/' + questionId);
    if (!ownedQuestion(question, uid)) return { status: 'excluded' };
    const key = questionKey(conversationId, questionId);
    return change(account(uid), saved => {
      if (saved && saved.uid !== uid) throw new Error('Learning account mismatch.');
      const reply = { status: 'enrolled' };
      if (saved?.questions?.[key]) return { reply };
      const previous = saved || { uid, pairs: {} };
      return { value: { ...previous, questions: { ...previous.questions, [key]: { conversationId, questionId } } }, reply };
    });
  }

  async function checkQuestion(uid, { conversationId, questionId }) {
    if (!isLearningKey(conversationId) || !isLearningKey(questionId) || !await personal(uid, conversationId)) return 'finished';
    // Read the enrolled question and exactly one adjacent row, even in a long
    // chat. The store independently checks source ownership, quality and consent.
    const rows = await database('messages/' + conversationId, { orderBy: '$key', startAt: questionId, limitToFirst: 2 });
    if (!rows || !Object.hasOwn(rows, questionId) || !ownedQuestion(rows[questionId], uid)) return 'finished';
    const next = Object.keys(rows).filter(id => id > questionId).sort()[0];
    if (!next) return 'waiting';
    const answer = rows[next];
    if (!isLearningKey(next) || answer?.role !== 'assistant' || answer.generatedBy?.uid !== uid) return 'finished';
    if (answer.isStreaming || answer.isThinkingActive || (answer.streamStartedAt && !answer.streamCompletedAt)) return 'waiting';
    await observe(uid, { action: 'observe', conversationId, questionId, answerId: next });
    return 'finished';
  }

  async function discoverAccount(path, day) {
    const record = (await read(path)).value;
    if (!record) return { done: true };
    const uid = record.uid;
    if (!isLearningKey(uid) || account(uid) !== path) throw new Error('Learning account mismatch.');
    const ready = entry => !entry.checkedDay || entry.checkedDay < day;
    const pending = Object.entries(record.questions || {}).filter(([, entry]) => ready(entry));
    if (!pending.length || !await enabled(uid)) return { done: true };
    const batch = pending.sort(([, a], [, b]) => (a.failures || 0) - (b.failures || 0)).slice(0, QUESTIONS_PER_BATCH);
    const checked = [];
    let failure;
    for (const [key, entry] of batch) {
      try {
        checked.push([key, await checkQuestion(uid, entry)]);
      } catch (error) {
        checked.push([key, 'retry']);
        failure = error;
      }
    }
    const done = await change(path, current => {
      if (!current) return { reply: true };
      if (current.uid !== uid) throw new Error('Learning account mismatch.');
      const questions = { ...current.questions };
      let changed = false;
      for (const [key, status] of checked) {
        if (!questions[key] || !ready(questions[key])) continue;
        if (status === 'waiting') questions[key] = { ...questions[key], checkedDay: day };
        else if (status === 'retry') questions[key] = { ...questions[key], failures: (questions[key].failures || 0) + 1 };
        else delete questions[key];
        changed = true;
      }
      const reply = !Object.values(questions).some(ready);
      return changed ? { value: { ...current, questions }, reply } : { reply };
    });
    if (failure) throw failure;
    return { done };
  }

  return { enrollLearningChat, discoverAccount };
}

export const { enrollLearningChat, discoverAccount } = createDiscovery();

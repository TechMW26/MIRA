import { buildLearningExample } from '../../services/learning/quality.js';
import { authenticatedAccountRequest, currentAccountToken } from './authenticatedAccountRequest.js';

export { currentAccountToken as getLearningSessionToken };

export function learningRequest(uid, action, { conversationId, questionId, answerId }, signal, dependencies = {}) {
  const fields = { conversationId };
  if (action === 'approve' || action === 'revoke') {
    fields.questionId = questionId;
    fields.answerId = answerId;
  } else if (action !== 'list') {
    throw new Error('Unknown learning action.');
  }
  return authenticatedAccountRequest({
    endpoint: '/api/learning', uid, action, fields, signal,
    signInError: 'Sign in to manage learning.',
    unavailableError: 'Learning settings are temporarily unavailable.',
  }, dependencies);
}

export function eligibleLearningPair(question, answer, uid) {
  if (!uid || question?.author?.uid !== uid || answer?.generatedBy?.uid !== uid) return false;
  if (![question.id, answer.id].every(id => typeof id === 'string' && id && !/^(?:local-|__mira_)/.test(id))) return false;
  return Boolean(buildLearningExample(question, answer));
}

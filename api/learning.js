import { authenticateMiraAccount } from './auth.js';
import { guardRequest } from './_requestSecurity.js';
import { enrollLearningChat } from '../services/learning/discovery.js';
import { learningAction } from '../services/learning/store.js';

const json = (body, status) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function handleLearningRequest(request, authenticate = authenticateMiraAccount, dispatch = learningAction, enroll = enrollLearningChat) {
  const blocked = guardRequest(request, { key: 'learning' });
  if (blocked) return blocked;
  let body;
  try {
    if (Number(request.headers.get('content-length')) > 16000) return json({ error: 'Request too large.' }, 413);
    const raw = await request.text();
    if (raw.length > 16000) return json({ error: 'Request too large.' }, 413);
    body = JSON.parse(raw);
    if (!['list', 'enroll', 'approve', 'revoke'].includes(body?.action)) throw new Error();
  } catch {
    return json({ error: 'Choose a valid learning action.' }, 400);
  }
  try {
    const account = await authenticate(request, body);
    if (!account?.uid) return json({ error: 'Sign in to manage your learning examples.' }, 401);
    const { action, conversationId, questionId, answerId } = body;
    if (action === 'enroll') return json(await enroll(account.uid, { conversationId, questionId }), 200);
    return json(await dispatch(account.uid, { action, conversationId, questionId, answerId }), 200);
  } catch (error) {
    return json({ error: error.publicMessage || 'Learning is temporarily unavailable.' }, error.publicMessage ? error.status : 503);
  }
}

export const POST = request => handleLearningRequest(request);

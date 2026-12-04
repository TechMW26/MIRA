import { authenticateMiraAccount } from './auth.js';
import { guardRequest } from './_requestSecurity.js';
import { scheduleAction } from '../services/scheduler/jobs.js';

const json = (value, status) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

export async function handleScheduleRequest(request, authenticate = authenticateMiraAccount, dispatch = scheduleAction) {
  const blocked = guardRequest(request, { key: 'schedules', limit: 120 });
  if (blocked) return blocked;
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 64_000) return json({ error: 'The schedule request is too large.' }, 413);
    body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  } catch { return json({ error: 'A valid JSON schedule is required.' }, 400); }
  try {
    const account = await authenticate(request, body);
    if (!account) return json({ error: 'Sign in to manage scheduled prompts.' }, 401);
    return json(await dispatch(account.uid, body), 200);
  } catch (error) {
    return json({ error: error.publicMessage || 'Scheduling is temporarily unavailable.' }, error.publicMessage ? error.status : 503);
  }
}

export const POST = request => handleScheduleRequest(request);

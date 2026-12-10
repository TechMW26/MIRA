import { createHash, timingSafeEqual } from 'node:crypto';
import { runDailyLearning } from '../services/learning/daily.js';

const digest = value => createHash('sha256').update(value).digest();
const json = (data, status) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function handleDailyLearning(request, run = runDailyLearning) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || !timingSafeEqual(digest('Bearer ' + secret), digest(request.headers.get('authorization') || ''))) {
    return json({ error: 'Unauthorized.' }, 401);
  }
  try {
    const result = await run();
    return json(result, result.errors ? 503 : 200);
  } catch { return json({ error: 'Daily learning is temporarily unavailable.' }, 503); }
}

export const GET = request => handleDailyLearning(request);

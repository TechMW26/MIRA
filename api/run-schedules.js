import { createHash, timingSafeEqual } from 'node:crypto';
import { runSchedules } from '../services/scheduler/jobs.js';

const digest = value => createHash('sha256').update(value).digest();
export async function GET(request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || !timingSafeEqual(digest('Bearer ' + secret),digest(request.headers.get('authorization') || ''))) {
    return Response.json({ error: 'Unauthorized.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const counts = await runSchedules();
    return Response.json(counts, { status: counts.errors ? 503 : 200, headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ error: 'The scheduler could not read its queue.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

import { createHash, randomUUID } from 'node:crypto';
import { invalid, nextOccurrence, scheduleInput } from './recurrence.js';
import { accountPath, changeRecord, listAccountPaths, readRecord } from './store.js';
import { chatContext, deliverToChat, generateScheduled, safeKey } from './chat.js';

const LEASE = 4 * 60_000;
const runtime = { accountPath, changeRecord, listAccountPaths, readRecord, chatContext, deliverToChat, generateScheduled, now: Date.now };
const publicSchedule = ({ run, requestId, ...rest }) => rest;
const stableId = value => createHash('sha256').update(value).digest('hex').slice(0, 32);

export async function scheduleAction(uid, body, deps = runtime) {
  if (!safeKey(uid)) throw invalid('A signed-in MIRA account is required.', 401);
  const path = deps.accountPath(uid);
  const now = deps.now();
  if (body.action === 'list') {
    const { value } = await deps.readRecord(path);
    return { schedules: Object.values(value?.schedules || {}).map(publicSchedule).sort((a,b) => b.createdAt - a.createdAt),
      notifications: Object.values(value?.notifications || {}).filter(item => !item.readAt).sort((a,b) => b.createdAt - a.createdAt) };
  }
  if (!['create','update','delete','ack'].includes(body.action)) throw invalid('Unknown schedule action.');
  let input, context;
  if (body.action === 'create') {
    if (!safeKey(body.requestId) || !safeKey(body.conversationId)) throw invalid('A chat and unique request ID are required.');
    // A retried create remains idempotent even after its once-only time passes.
    const already = (await deps.readRecord(path)).value?.schedules[stableId(uid + ':' + body.requestId)];
    if (already) return { schedule: publicSchedule(already) };
    input = scheduleInput(body, now);
    context = await deps.chatContext(uid, body.conversationId, body.projectId || undefined);
  }
  return deps.changeRecord(path, stored => {
    const state = stored || { uid, schedules: {}, notifications: {} };
    if (state.uid !== uid) throw invalid('This account cannot access that schedule.', 403);
    if (body.action === 'ack') {
      if (!Array.isArray(body.ids) || body.ids.some(id => !safeKey(id))) throw invalid('Choose valid notifications.');
      for (const id of body.ids) delete state.notifications[id];
      return { value: stored ? state : null, reply: { ok: true } };
    }
    if (body.action === 'create') {
      const id = stableId(uid + ':' + body.requestId), existing = state.schedules[id];
      if (existing) return { reply: { schedule: publicSchedule(existing) } };
      const item = { ...input, id, conversationId: body.conversationId, projectId: context.projectId, enabled: true, createdAt: now, nextRunAt: nextOccurrence(input, now) };
      state.schedules[id] = item;
      return { value: state, reply: { schedule: publicSchedule(item) } };
    }
    if (!safeKey(body.id) || !Object.hasOwn(state.schedules,body.id)) throw invalid('Schedule not found.', 404);
    const job = state.schedules[body.id];
    if (job.run?.output && job.run.leaseUntil > now) throw invalid('This result is being delivered. Try again shortly.', 409);
    if (body.action === 'delete') {
      delete state.schedules[job.id];
      return { value: state, reply: { ok: true } };
    }
    if (body.conversationId && body.conversationId !== job.conversationId) throw invalid('A schedule cannot move between chats.');
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw invalid('Choose whether the schedule should run.');
    const editable = ['prompt','frequency','timeZone','localTime','weekday','runAt','cronExpression','model'];
    const changed = editable.some(key => body[key] !== undefined && body[key] !== job[key]);
    const enabled = body.enabled ?? job.enabled;
    if (changed || (enabled && !job.enabled)) {
      const fields = scheduleInput({ ...job, ...Object.fromEntries(editable.filter(k => body[k] !== undefined).map(k => [k,body[k]])) }, now);
      for (const key of editable) delete job[key];
      Object.assign(job, fields, { nextRunAt: nextOccurrence(fields, now) });
    }
    if (changed || job.enabled !== enabled) delete job.run;
    job.enabled = enabled;
    if (!enabled) job.nextRunAt = null;
    return { value: state, reply: { schedule: publicSchedule(job) } };
  });
}

function due(job, now) {
  return job.enabled && Number.isFinite(job.nextRunAt) && job.nextRunAt <= now && !(job.run?.leaseUntil > now);
}

async function runOne(path, jobId, deps) {
  const now = deps.now(), token = randomUUID();
  const claimed = await deps.changeRecord(path, state => {
    const job = state?.schedules[jobId];
    if (!job || !due(job, now)) return;
    const run = job.run || { id: stableId(job.id + ':' + job.nextRunAt), scheduledFor: job.nextRunAt, attempts: 0 };
    Object.assign(run, { token, leaseUntil: now + LEASE });
    if (!run.output) run.attempts++;
    job.run = run;
    return { value: state, reply: { uid: state.uid, job: structuredClone(job) } };
  });
  if (!claimed) return 'skipped';
  const { uid, job } = claimed;
  const updateRun = change => deps.changeRecord(path, state => {
    const current = state?.schedules[jobId];
    if (current?.run?.token !== token) return;
    return { value: state, reply: change(current, state) ?? true };
  });
  let output = job.run.output, gone = false;
  if (!output) {
    try {
      const context = await deps.chatContext(uid, job.conversationId, job.projectId, job.prompt);
      const result = await deps.generateScheduled(uid, job, context.history, job.run.scheduledFor, AbortSignal.timeout(140_000));
      output = { ...result, id: job.run.id, status: 'completed', createdAt: deps.now() };
    } catch (error) {
      gone = [403,404].includes(error.status);
      if (!gone && job.run.attempts < 3) {
        await updateRun(current => { current.run.leaseUntil = deps.now() + 60_000 * current.run.attempts; });
        return 'retry';
      }
      output = { id: job.run.id, status: 'failed', createdAt: deps.now(),
        content: gone ? 'The scheduled prompt stopped because this chat is no longer available for unattended runs.'
          : 'MIRA could not complete this scheduled prompt after three attempts. You can retry the prompt in this chat.' };
    }
    if (!await updateRun(current => { Object.assign(current.run, { output, gone, leaseUntil: deps.now() + LEASE }); })) return 'skipped';
  } else gone = Boolean(job.run.gone);
  if (!gone) {
    try { await deps.deliverToChat(uid, job, output); }
    catch (error) {
      if (![403,404].includes(error.status)) throw error; // durable output is retried without another model call
      gone = true;
      output = { ...output, status: 'failed', content: 'The scheduled result could not be delivered because the chat is no longer available.' };
    }
  }
  // A reply is already in the chat. Retry only the token-guarded receipt
  // transaction if its connection drops, including after an uncertain commit.
  const acknowledgeDelivery = () => updateRun((current,state) => {
    state.notifications[output.id] = { id: output.id, scheduleId: current.id, conversationId: current.conversationId, projectId: current.projectId,
      status: output.status, chatAvailable: !gone, title: output.status === 'completed' ? 'Scheduled reply ready' : 'Scheduled prompt could not finish',
      summary: current.prompt, createdAt: output.createdAt };
    delete current.run;
    current.lastRunAt = output.createdAt;
    current.lastStatus = output.status;
    current.nextRunAt = gone ? null : nextOccurrence(current, Math.max(deps.now(),job.run.scheduledFor));
    current.enabled = current.nextRunAt !== null;
  });
  for (let attempt = 0; ; attempt++) {
    try { await acknowledgeDelivery(); break; }
    catch (error) {
      if (attempt >= 2) {
        // If storage accepts a fresh write, let the next tick redeliver the
        // deterministic message and finish the receipt without regenerating.
        await updateRun(current => { current.run.leaseUntil = deps.now() + 15_000; }).catch(() => {});
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 150 * 3 ** attempt));
    }
  }
  return output.status;
}

export async function runSchedules(deps = runtime) {
  const accounts = await deps.listAccountPaths();
  const now = deps.now(), queue = [];
  const counts = { completed: 0, failed: 0, retry: 0, skipped: 0, errors: 0 };
  for (let i = 0; i < accounts.length; i += 12) {
    const records = await Promise.allSettled(accounts.slice(i,i+12).map(path => deps.readRecord(path)));
    for (const [index,result] of records.entries()) {
      if (result.status !== 'fulfilled') { counts.errors++; continue; }
      const record = result.value;
      for (const job of Object.values(record.value?.schedules || {})) if (due(job,now)) queue.push({ path: accounts[i+index], id: job.id, due: job.nextRunAt });
    }
  }
  queue.sort((a,b) => a.due - b.due);
  let position = 0;
  const worker = async () => {
    while (position < queue.length && deps.now() - now < 100_000) {
      const item = queue[position++];
      try { counts[await runOne(item.path,item.id,deps)]++; }
      catch { counts.errors++; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4,queue.length) }, worker));
  return counts;
}

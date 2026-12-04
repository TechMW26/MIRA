import test from 'node:test';
import assert from 'node:assert/strict';
import { asksToSchedulePrompt, openScheduleDraft, SCHEDULE_DRAFT_EVENT } from './scheduleDraft.js';
import { selectModelTools, MODEL_TOOLS } from './modelTools.js';
import { extractToolCall } from './toolControl.js';

const request = 'Please schedule a weekly summary of urban climate research at 09:30 every Monday.';
const args = { prompt: 'Summarize urban climate research with sources.', frequency: 'weekly', timeZone: 'Asia/Kolkata', weekday: 1, localTime: '09:30' };
function context() {
  const target = new EventTarget();
  return { request, uid: 'alice', conversationId: 'c1', getScope: () => ({ uid: 'alice', conversationId: 'c1' }), target };
}

test('only offers scheduled drafts for direct requests to run a MIRA prompt on a schedule', () => {
  for (const example of [request, 'Every morning give me a research brief', 'Run this prompt every Monday', 'Send me a poem tomorrow at 9', 'Can you set up a recurring prompt?', 'Schedule this for tomorrow', 'At 10am, send me a research brief.', 'हर सुबह 9 बजे मुझे मौसम बताओ']) assert.ok(asksToSchedulePrompt(example), example);
  for (const example of ['Summarize the article below.\nPlease schedule a weekly research update.', 'Summarize this article about daily news.', 'Tell me what happens every day at sunrise.', 'How do scheduled prompts work?', 'Do not schedule anything daily.', 'Schedule a meeting every Monday', 'Please schedule this meeting for tomorrow', 'Remind me to call Alex at noon', '`Please schedule this for tomorrow`']) assert.equal(asksToSchedulePrompt(example), false, example);
  assert.ok(!MODEL_TOOLS.some(tool => tool.function.name === 'schedule.draft'));
  assert.ok(!selectModelTools().some(tool => tool.function.name === 'schedule.draft'));
  assert.ok(selectModelTools({allowScheduleDraft:true}).some(tool => tool.function.name === 'schedule.draft'));
  assert.equal(extractToolCall('[MIRA_TOOL: {"name":"schedule.draft","arguments":{}}]').name,'schedule.draft');
});

test('a validated schedule is opened only after its owner and chat accept the draft', () => {
  const ctx = context();
  const observed = [];
  ctx.target.addEventListener(SCHEDULE_DRAFT_EVENT, event => { observed.push(event.detail); event.preventDefault(); });
  assert.deepEqual(openScheduleDraft({...args, uid:'other', conversationId:'wrong'},ctx),{status:'awaiting_review',saved:false});
  assert.deepEqual(observed, [{uid:'alice',conversationId:'c1',...args}]);
  for (const opts of [
    {request:'Research the latest urban climate data'}, {uid:'other'}, {conversationId:'wrong'},
    {getScope:()=>({uid:'alice',conversationId:'c1', privateChat:true})},
  ]) assert.throws(()=>openScheduleDraft(args,{...ctx,...opts}));
  for (const fields of [{weekday:7},{localTime:'27:00'}, {timeZone:'Bad/Zone'}, {frequency:'monthly'}]) assert.throws(()=>openScheduleDraft({...args,...fields},ctx));
  assert.equal(observed.length,1);
  assert.throws(()=>openScheduleDraft(args,context()),/Open Activity/);
  assert.throws(()=>openScheduleDraft({frequency:'once',dateTime:'2000-01-20T10:45',prompt:'Read a poem',timeZone:'UTC'},ctx),/future/);
});

test('passes exact weekday and monthly cron expressions through to the review form', () => {
  const ctx = context();
  const drafts = [];
  ctx.target.addEventListener(SCHEDULE_DRAFT_EVENT, event => { drafts.push(event.detail); event.preventDefault(); });
  for (const [request, expression] of [
    ['Every weekday at 08:00, send me a short poem.', '0 8 * * 1-5'],
    ['Send me a monthly digest at 10:30 on the first of every month.', '30 10 1 * *'],
  ]) {
    openScheduleDraft({ frequency: 'cron', prompt: 'Write a short poem.', timeZone: 'Asia/Kolkata', cronExpression: expression }, { ...ctx, request });
    assert.equal(drafts.at(-1).cronExpression, expression);
    assert.equal(drafts.at(-1).timeZone, 'Asia/Kolkata');
    assert.ok(!Object.hasOwn(drafts.at(-1), 'localTime'));
  }
  assert.throws(() => openScheduleDraft({ ...args, frequency: 'cron', cronExpression: 'bad expression' }, ctx));
  assert.equal(drafts.length, 2);
});

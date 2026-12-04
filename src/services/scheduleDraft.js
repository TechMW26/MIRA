import { parseLocalRunAt, scheduleInput } from '../../services/scheduler/recurrence.js';

export const SCHEDULE_DRAFT_EVENT = 'mira-schedule-draft';

export function asksToSchedulePrompt(request = '') {
  const firstLine = String(request).trim().split(/\r?\n/, 1)[0];
  // Inspect only the user's instruction, never the body of a quoted document.
  if (/^(?:कृपया\s+)?(?:मुझे\s+)?(?:हर (?:दिन|सुबह|शाम|हफ़्ते|सोमवार|महीने)|रोज़?|प्रति दिन).*(?:बताइए|बताओ|बताना|भेजें|भेजो|भेजना|सारांश दीजिए)/u.test(firstLine)) return true;
  const text = firstLine.replace(/^(?:(?:hey\s+)?mira[,!\s]+)?(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i, '');
  if (/^(?:schedule|set up|create|add|arrange|book)\s+(?:(?:me|us)\s+)?(?:(?:a|an|the|my|our|this|that)\s+)?(?:(?:daily|weekly|monthly|yearly|recurring|team)\s+)*(?:meeting|appointment|reminder|call|interview|event|class|calendar|alarm)\b/i.test(text)) return false;
  if (/^(?:schedule|automate)\s+(?:(?:a|an|the|my|that|this|these|our)\s+(?:scheduled\s+)?(?:prompt|task|query|brief(?:ing)?|summary|report|digest|update|search|job|automation|check|run)\b|(?:this|that)\b|.+\b(?:every|daily|hourly|weekly|monthly|yearly|tomorrow|tonight|once|at\s+\d)\b)/i.test(text)) return true;
  if (/^(?:create|set up|add|draft|prepare)\s+(?:(?:a|an|the|my)\s+)?(?:scheduled|recurring|hourly|daily|weekly|monthly|yearly)\s+(?:prompt|task|query|brief(?:ing)?|summary|report|digest|update|search|automation|check|run)\b/i.test(text)) return true;
  const cadence = /\b(?:every\s+(?:\d+\s+)?(?:hours?|days?|mornings?|evenings?|weeks?|months?|years?|weekdays?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?)|daily|hourly|weekly|monthly|yearly)\b/i;
  const action = /^(?:run|send|give|deliver|generate|summari[sz]e|research|check|tell|write|publish|show|prepare|search|fetch|read|compile|look up|find)\b/i;
  const when = cadence.exec(text);
  if (when?.index === 0) return /\b(?:run|send|give|deliver|generate|summari[sz]e|research|check|tell|write|show|prepare|search|fetch|compile|find)\b/i.test(text);
  if (/^(?:at \d{1,2}(?::\d{2})?(?:\s?[ap]m)?|tomorrow|tonight|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i.test(text) && /\b(?:send|give|deliver|run|generate|prepare)\b/i.test(text)) return true;
  if (!action.test(text) || /^(?:tell|show) (?:me|us) (?:what|why|how|about)\b/i.test(text)) return false;
  if (/^(?:summari[sz]e|read|check|explain) (?:the |this |that |these |following )*(?:article|quote|example|instructions?|document|passage|transcript|webpage)\b/i.test(text)) return false;
  if (/^(?:send|give|deliver|tell|show) (?:me|us)\b/i.test(text) && (when || /\b(?:tomorrow|tonight|at \d{1,2}(?::\d{2})?(?:\s?[ap]m)?|in \d+ (?:hours?|minutes?|days?))\b/i.test(text))) return true;
  return Boolean(when && (when[0].toLowerCase().startsWith('every ') || !text.slice(when.index + when[0].length).replace(/[.!?\s]/g, '')));
}

export function openScheduleDraft(args, context) {
  const { uid, conversationId, request, getScope, target = globalThis.window } = context || {};
  const scope = getScope?.();
  if (!uid || !conversationId || !asksToSchedulePrompt(request) || scope?.uid !== uid || scope?.conversationId !== conversationId || scope?.privateChat) {
    throw new Error('Open the original personal chat to prepare this schedule.');
  }
  const zone = args.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const input = { prompt: args.prompt, frequency: args.frequency, timeZone: zone };
  if (args.frequency === 'once') input.runAt = parseLocalRunAt(args.dateTime, zone);
  else if (args.frequency === 'cron') input.cronExpression = args.cronExpression;
  else {
    input.localTime = args.localTime;
    if (args.frequency === 'weekly') input.weekday = args.weekday;
  }
  const valid = scheduleInput(input, Date.now());
  const detail = { uid, conversationId, prompt: valid.prompt, frequency: valid.frequency, timeZone: valid.timeZone };
  if (valid.frequency === 'once') detail.dateTime = args.dateTime;
  else if (valid.frequency === 'cron') detail.cronExpression = valid.cronExpression;
  else detail.localTime = valid.frequency === 'hourly' ? '00:' + valid.localTime.slice(3) : valid.localTime;
  if (valid.frequency === 'weekly') detail.weekday = valid.weekday;
  const accepted = target?.dispatchEvent(new CustomEvent(SCHEDULE_DRAFT_EVENT, { detail, cancelable: true })) === false;
  if (!accepted) throw new Error('Open Activity in the original chat to review a scheduled prompt.');
  return { status: 'awaiting_review', saved: false };
}

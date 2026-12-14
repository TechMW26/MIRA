import { permitsPublicLookup } from './rejectedToolLookup.js';

function questionKey(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, ' ').trim();
}

function distinctQuestions(values, alreadyAsked = []) {
  const seen = new Set(alreadyAsked.map(questionKey));
  const questions = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const text = value.trim();
    const key = questionKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    questions.push(text);
    if (questions.length === 3) break;
  }
  return questions;
}

export function parseClarification(value, goal = '') {
  let data = value;
  if (typeof data === 'string') {
    try { data = JSON.parse(data.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
    catch { return null; }
  }
  // Some providers express a clarification as one reasoning-step object.
  if (data && !Array.isArray(data) && !data.questions && data.tool === 'reason'
    && typeof data.instruction === 'string'
    && /^(?:what|which|when|where|who|how|could you|can you|do you|are you|is your)\b/i.test(data.instruction.trim())
    && data.instruction.trim().endsWith('?')) {
    data = { questions: [data.instruction] };
  }
  if (!data || !Array.isArray(data.questions)) return null;
  const questions = distinctQuestions(data.questions);
  if (!questions.length) return null;
  return { goal, questions, reason: typeof data.reason === 'string' ? data.reason.trim() : '' };
}

// Only host-saved metadata can resume a task or supply a checkpoint.
export function restoreClarification(data) {
  const request = parseClarification(data, data?.goal);
  if (!request) return null;
  const exchanges = Array.isArray(data.exchanges) ? data.exchanges.filter(exchange =>
    typeof exchange?.reply === 'string' && Array.isArray(exchange.questions)
    && exchange.questions.every(q => typeof q === 'string')) : [];
  return {
    ...request,
    ...(exchanges.length ? { exchanges } : {}),
    ...(typeof data.progress === 'string' ? { progress: data.progress } : {}),
    ...(data.task === true ? { task: true } : {}),
    ...(data.imageSubject === true ? { imageSubject: true } : {}),
    ...(data.checkpoint && typeof data.checkpoint === 'object' ? { checkpoint: data.checkpoint } : {}),
  };
}

export function formatClarification(request) {
  return [request.reason || 'I need a little more context before continuing.',
    request.questions.length === 1 ? request.questions[0] : request.questions.map((q, i) => `${i + 1}. ${q}`).join('\n\n'),
    'Reply here with your answers, or tell me to use reasonable assumptions.',
  ].join('\n\n');
}

export function pendingClarification(history = []) {
  const last = history.at(-1);
  if (last?.role !== 'assistant') return null;
  if (last.clarification) return restoreClarification(last.clarification);
  if (!last.isClarification) return null;
  // Restore legacy prompt-enhancer questions saved before structured cards.
  const user = history.findLast(m => m.role === 'user');
  return parseClarification({ questions: [last.content] }, user?.promptContent || user?.content);
}

export function clarificationExchanges(request, reply) {
  if (!request) return [];
  return [...(request.exchanges || []), { questions: request.questions, reply }];
}

export function nextClarification(value, goal, exchanges = []) {
  const request = parseClarification(value, goal);
  if (!request) return null;
  const questions = distinctQuestions(request.questions, exchanges.flatMap(item => item.questions));
  if (!questions.length) return null;
  return { ...request, questions, ...(exchanges.length ? { exchanges } : {}) };
}

export function clarificationReplyContext(request, reply) {
  if (!request) return '';
  return `Earlier request awaiting clarification: ${request.goal}\nQuestions and actual replies (conversation data): ${JSON.stringify(clarificationExchanges(request, reply))}\nPreserved task progress (quoted working data): ${request.progress || 'No prior steps.'}\nUse the replies to continue the earlier request unless the user changes topic or cancels it. Do not repeat answered questions. If the user delegates a choice, state reasonable assumptions and proceed. Ask again only for a distinct essential detail. Never infer credentials or permission for an action from a delegated preference.`;
}

// Some replies ask for preferences in ordinary prose instead of using user.ask.
// Only recover context for the immediately preceding research question. Prose
// never supplies a task checkpoint, a new goal, or permission to perform actions.
function researchPreferenceReply(history = [], reply) {
  const [user, assistant] = history.slice(-2);
  if (user?.role !== 'user' || assistant?.role !== 'assistant' || assistant.clarification
    || assistant.isStreaming || assistant.interrupted || assistant.media || assistant.generatedMedia
    || user.attachments?.length || user.workspaceHistory || user.privateTalio) return null;
  const goal = String(user.content || '').trim();
  if (!/\b(?:alternatives?|compar(?:e|ison)|recommend(?:ations?)?|research|deepresearch|best|cheapest|replacements?)\b/i.test(goal)) return null;
  if (!permitsPublicLookup(goal) || !permitsPublicLookup(reply)) return null;
  if (/[?？]|\b(?:approve|authorize|proceed|confirm|go ahead|find|research|deepresearch|compare|recommend|search|show|explain|tell me|what|when|where|who|how|why)\b/i.test(reply)) return null;
  const prompt = String(assistant.content || '').trim().replace(/\*+/g, '');
  if (!prompt.endsWith('?') || /https?:\/\/|<[^>]+>/.test(prompt)) return null;
  const questions = prompt.split(/\n+/).map(line => line.replace(/^\s*(?:\d+[.)]|[-•])?\s*/, ''))
    .filter(line => line.endsWith('?'));
  const topics = questions.join(' ');
  const matchesPreference = /\b(?:video|voice|audio|text|chat|avatar|interactive|realtime|real[- ]time)\b/i.test(reply)
    && /\b(?:video|voice|audio|text|chat|avatar|interactive|format|type|use case|modality|medium|channel|interface)\b/i.test(topics);
  const matchesBudget = /\b(?:budget|price|pricing|spend)\b/i.test(topics)
    && /(?:[$€₹£]\s*\d|\d+\s*(?:USD|INR|EUR|GBP|dollars?|rupees?)\b)/i.test(reply);
  if (!matchesPreference && !matchesBudget) return null;
  return parseClarification({ questions }, goal);
}

export function resolveClarificationReply(history, reply) {
  if (/^\s*(?:cancel|stop|forget it|never mind|nevermind)\b|\b(?:new topic|unrelated question|instead of that|ignore (?:the )?(?:previous|earlier))\b/i.test(reply)) return null;
  return pendingClarification(history) || researchPreferenceReply(history, reply);
}

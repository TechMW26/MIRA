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

export function resolveClarificationReply(history, reply) {
  const pending = pendingClarification(history);
  if (!pending) return null;
  if (/^\s*(?:cancel|stop|forget it|never mind|nevermind)\b|\b(?:new topic|unrelated question|instead of that|ignore (?:the )?(?:previous|earlier))\b/i.test(reply)) return null;
  return pending;
}

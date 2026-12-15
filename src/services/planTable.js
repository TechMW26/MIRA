const PLAN_REQUEST = /^(?:(?:please|kindly|can you|could you|would you|help me)\s+)*(?:plan\b|(?:create|make|write|draft|give|prepare|design|build|outline)\b[^.!?\n]{0,120}\b(?:plan|roadmap|agenda|itinerary|schedule)\b)/i;
const TABLE = /\btable\b/i;
const SPECIFIC_FORMAT = /\b(?:json|csv|tsv|html|xml|yaml)\b/i;
const TABLE_ONLY = /\b(?:(?:only|just|strictly|exactly)\s+(?:(?:give|return|output|show)\s+(?:me\s+)?)?(?:(?:a|the|one|single|compact|markdown)\s+)*table|table[- ]only|nothing else|(?:no|without|omit|exclude|skip)\s+(?:a\s+|any\s+)?(?:title|headings?|preamble|extra text))\b/i;
const NAMED_EVENT = /\b(?:project|event|opening|festival|conference|workshop|campaign|program(?:me)?|initiative|retreat|meetup|launch|ceremony)\s+(?:(?:is|was)\s+)?(?:named|called|titled)\s+/i;

export function chatPlanRequest(messages, requestClass = 'chat') {
  const turn = Array.isArray(messages) && messages.at(-1);
  if (requestClass !== 'chat' || turn?.role !== 'user' || turn.toolExchange || typeof turn.content !== 'string'
      || !PLAN_REQUEST.test(turn.content.trimStart())) return '';
  // Host context, retrieved records and uploaded file contents follow the prompt.
  return turn.content.split(/\n[ \t]*\n(?====|IMPORTANT: The uploaded file|Retrieved public records for |[A-Z][A-Z ]{5,}:)/u, 1)[0];
}

export function planTableGuidance(request = '') {
  if (typeof request !== 'string' || !PLAN_REQUEST.test(request.trim()) || !TABLE.test(request) || SPECIFIC_FORMAT.test(request)) return '';
  const title = TABLE_ONLY.test(request)
    ? 'Preserve a supplied title within the table if the requested format permits.'
    : 'When the user names the project or event, put its exact title on a line above the table.';
  return `For the final plan table, follow the requested columns and row count. ${title} Copy each assigned action, owner, date and time in the user’s original words into its row. Omit other duties for that owner. Words in the title supply no activities, materials or theme unless the user asks for them. Use clearly marked assumptions solely for the gaps the user leaves open. End with the table when the user requests a compact table.`;
}

// Recover only an unambiguous name in a completed table that starts directly
// with its header. Leave prose, refusals, continuations and structured data alone.
export function preservePlanTableTitle(request, answer) {
  if (typeof answer !== 'string' || !/^\s*\|[^\n]+\n\s*\|[\s:|-]+\|/u.test(answer)
      || !planTableGuidance(request) || TABLE_ONLY.test(request)) return answer;
  const marker = NAMED_EVENT.exec(request);
  if (!marker) return answer;
  const rest = request.slice(marker.index + marker[0].length);
  const quoted = /^[“"‘']([\p{L}\p{N}][\p{L}\p{N}\p{M} &'’.,:–—-]{0,100})[”"’'](?=[\s,.!?]|$)/u.exec(rest);
  const plain = /^([\p{Lu}\d][\p{L}\p{M}\p{N}'’-]*(?:\s+(?:(?:of|the|and|for)\s+)?[\p{Lu}\d][\p{L}\p{M}\p{N}'’-]*){0,8})(?=[,.!?\n]|$)/u.exec(rest);
  const name = (quoted || plain)?.[1];
  return name && !answer.includes(name) ? `${name}\n\n${answer}` : answer;
}

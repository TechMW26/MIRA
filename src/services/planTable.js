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

function requestedPlanName(request) {
  const marker = NAMED_EVENT.exec(request);
  if (!marker) return '';
  const rest = request.slice(marker.index + marker[0].length);
  const quoted = /^[“"‘']([\p{L}\p{N}][\p{L}\p{N}\p{M} &'’.,:–—-]{0,100})[”"’'](?=[\s,.!?]|$)/u.exec(rest);
  const plain = /^([\p{Lu}\d][\p{L}\p{M}\p{N}'’-]*(?:\s+(?:(?:of|the|and|for)\s+)?[\p{Lu}\d][\p{L}\p{M}\p{N}'’-]*){0,8})(?=[,.!?\n]|$)/u.exec(rest);
  return (quoted || plain)?.[1] || '';
}

const CLOCK = /\b(?:noon|midday|midnight|(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[ap]\.?m\.?)?|(?:0?[1-9]|1[0-2])\s*[ap]\.?m\.?)\b/gi;
const SPECULATIVE = /\b(?:suppose|assuming|hypothetical|example|instead of|if|maybe|perhaps|might|could|would|possibly|optionally|tentative(?:ly)?|assume|either|unless|used to|shouldn't|should not)\b/i;

function clockMinutes(label) {
  const time = label.toLowerCase().replace(/[.\s]/g, '');
  if (time === 'noon' || time === 'midday') return 720;
  if (time === 'midnight') return 0;
  const [, hour, minute, period] = /^(\d{1,2})(?::(\d{2}))?([ap]m)?$/.exec(time);
  return (period ? Number(hour) % 12 + (period === 'pm' ? 12 : 0) : Number(hour)) * 60 + Number(minute || 0);
}

function assignmentClauses(request) {
  // Quoted examples, code and pasted transcripts are not commitments. A marker
  // also prevents joining pieces on either side into a new assignment.
  const prose = request
    .replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, '\0')
    .replace(/^[ \t]*>.*$|`[^`\n]+`|“[^”]*”|"[^"]*"|‘[^’]*’|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gmu, '\0')
    .replace(/\b([ap])\.m\./gi, '$1m');
  return prose.split(/(?<=[.!?;])\s+|\n/u).filter(sentence => !sentence.trimEnd().endsWith('?') && !SPECULATIVE.test(sentence))
    .flatMap(sentence => sentence.replace(/[.!;]$/u, '').split(/,?\s+(?:and|while)\s+(?=\p{Lu})/u))
    .map(clause => clause.trim()).filter(clause => clause && !/[\0|<>\[\]]/u.test(clause));
}

function suppliedAction(clauses, owner, time) {
  const matches = [];
  for (const clause of clauses) {
    const clocks = [...clause.matchAll(CLOCK)];
    if (clocks.length !== 1 || clockMinutes(clocks[0][0]) !== time) continue;
    const { 0: clock, index } = clocks[0];
    const before = clause.slice(0, index).trim();
    const after = clause.slice(index + clock.length).trim();
    // Accept both “Jules collects the forms at 13:00” and “At 13:00, Jules
    // collects the forms”. Other sentence structures remain model-authored.
    const statement = /^at$/i.test(before) ? after.replace(/^[,:]\s*/, '')
      : !after && /\s+at$/i.test(before) ? before.replace(/\s+at$/i, '') : '';
    if (!statement.toLowerCase().startsWith(owner.toLowerCase() + ' ')) continue;
    const action = statement.slice(owner.length).trim();
    if (!action || /^(?:may|can|or|and|isn't|is not|won't|will not|never|doesn't|does not)\b/i.test(action)) continue;
    matches.push(statement);
  }
  return matches.length === 1 ? matches[0] : '';
}

const splitCells = line => line.split(/(?<!\\)\|/u);
const plainCell = cell => cell.trim().replace(/^(\*\*|__)(.+)\1$/u, '$2').trim();

function restoreAssignedRows(lines, header, request) {
  const columns = splitCells(lines[header]).map(cell => plainCell(cell).toLowerCase());
  const ownerIndex = columns.findIndex(label => /^(?:owners?|assignees?|assigned to|responsible(?: person)?|lead)$/.test(label));
  const timeIndex = columns.findIndex(label => /^(?:time|timing|when|start time)$/.test(label));
  const taskIndex = columns.findIndex(label => /^(?:activity|activities|tasks?|actions?|assignment|responsibility|description)$/.test(label));
  const actionIndex = taskIndex < 0 ? columns.indexOf('phase') : taskIndex;
  if ([ownerIndex, timeIndex, actionIndex].includes(-1)) return;
  const clauses = assignmentClauses(request);
  const rows = new Map();
  for (let i = header + 2; i < lines.length && /^\s*\|/u.test(lines[i]); i++) {
    const cells = splitCells(lines[i]);
    if (cells.length !== columns.length) continue;
    const owner = plainCell(cells[ownerIndex]);
    if (!/^[\p{L}][\p{L}\p{M} .'’-]*$/u.test(owner) || /\b(?:assumed|suggested|proposed|tbd)\b/i.test(owner)) continue;
    const times = new Set([...cells[timeIndex].matchAll(CLOCK)].map(match => clockMinutes(match[0])));
    if (times.size !== 1) continue;
    const [time] = times;
    const key = owner.toLowerCase() + ' ' + time;
    rows.set(key, rows.has(key) ? null : { i, cells, owner, time });
  }
  for (const row of rows.values()) {
    if (!row) continue;
    const action = suppliedAction(clauses, row.owner, row.time);
    if (!action) continue;
    const cell = row.cells[actionIndex];
    row.cells[actionIndex] = cell.trim() ? cell.replace(/\S(?:.*\S)?/u, () => action) : ' ' + action + ' ';
    lines[row.i] = row.cells.join('|');
  }
}

// Called only for completed responses. Keep table-only output intact and avoid
// treating an example table in a prose response as a delivered plan.
export function preservePlanTableTitle(request, answer) {
  if (typeof answer !== 'string' || typeof request !== 'string') return answer;
  const source = chatPlanRequest([{role:'user', content:request}]);
  if (!planTableGuidance(source)) return answer;
  const lines = answer.split('\n');
  const header = lines.findIndex((line, index) => /^\s*\|[^\n]+/u.test(line) && /^\s*\|[\s:|-]+\|\s*$/u.test(lines[index + 1] || ''));
  if (header < 0) return answer;
  const name = requestedPlanName(source);
  const intro = lines.slice(0, header).join('\n').trim();
  if (intro) {
    const heading = intro.replace(/^#{1,6}\s+/, '').replace(/^[*_]+/, '');
    if (intro.includes('\n') || !(name && heading.startsWith(name)) && !/^#{1,6} [^.!?]{0,100}\b(?:plan|agenda|schedule)\b[^.!?]{0,50}$/iu.test(intro)) return answer;
  }
  restoreAssignedRows(lines, header, source);
  const table = lines.join('\n');
  return !intro && name && !table.includes(name) && !TABLE_ONLY.test(source) ? `${name}\n\n${table}` : table;
}

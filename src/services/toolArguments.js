export function validArguments(args, schema = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  if ((schema.required || []).some(key => !Object.hasOwn(args, key))) return false;
  return Object.entries(args).every(([key, value]) => {
    const spec = Object.hasOwn(schema.properties || {}, key) ? schema.properties[key] : null;
    if (!spec) return schema.additionalProperties !== false;
    if (spec.enum && !spec.enum.includes(value)) return false;
    if (spec.type === 'integer') return Number.isInteger(value) && value >= (spec.minimum ?? -Infinity) && value <= (spec.maximum ?? Infinity);
    if (spec.type === 'array') return Array.isArray(value)
      && value.length >= (spec.minItems ?? 0) && value.length <= (spec.maxItems ?? Infinity)
      && (!spec.items?.type || value.every(item => typeof item === spec.items.type && (typeof item !== 'string' || item.trim())));
    return !spec.type || (typeof value === spec.type && (typeof value !== 'string' || value.trim()));
  });
}

// These are provider wire tokens, distinct from ordinary HTML or XML. Never
// interpret anything between them as a tool name, arguments or a receipt.
const providerToolTag = /<\/?[|｜]{1,2}DSML[|｜]{1,2}(?:tool_calls|function_calls|invoke|parameter)\b/i;

export function requestsProviderToolDocs(messages = []) {
  if (!Array.isArray(messages)) return false;
  const turn = messages.findLast(message => message?.role === 'user');
  const request = String(turn?.toolExchange?.request || turn?.content || '').split(/\n\s*\n/u, 1)[0];
  return /\b(?:dsml|deepseek.{0,18}(?:markup|tool (?:tags|syntax|format)))\b/i.test(request)
    && /\b(?:document\w*|describ\w*|explain\w*|show|example\w*|sample\w*|syntax|format|code|literal|escap\w*)\b/i.test(request);
}

export function hasProviderToolMarkup(text, { allowCodeExamples = false } = {}) {
  if (typeof text !== 'string' || !providerToolTag.test(text)) return false;
  if (!allowCodeExamples) return true;
  // For an explicit documentation request, keep fenced and inline examples
  // inert while still rejecting an invocation outside the quoted example.
  let fence = '';
  return text.split('\n').some(line => {
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (delimiter?.[1].startsWith(fence) && !delimiter[2].trim()) fence = '';
      return false;
    }
    if (delimiter) { fence = delimiter[1]; return false; }
    return providerToolTag.test(line.replace(/(`+)(.*?)\1/g, ''));
  });
}

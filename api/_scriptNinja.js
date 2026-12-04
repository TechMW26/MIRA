export const SCRIPT_NINJA_URL = 'https://scriptninja.pro/api/v1/chat/completions';
export const scriptNinjaConfigured = () => Boolean(String(process.env.SCRIPT_NINJA_KEY || '').trim());

export function resolveScriptNinjaModel(model) {
  return model === 'mira-pro' ? 'ninja-pro' : 'ninja-fast';
}

// These tools have structured inputs and can safely be planned one at a time.
// Other host tools keep their existing execution and approval protocol.
const nativeTools = new Set(['web.search', 'calculator.evaluate', 'weather.lookup', 'currency.convert', 'user.ask', 'schedule.draft']);
const alias = name => name.replaceAll('.', '__');
const validCallId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id);

function validArguments(args, schema = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  if ((schema.required || []).some(key => !Object.hasOwn(args, key))) return false;
  return Object.entries(args).every(([key, value]) => {
    const spec = schema.properties?.[key];
    if (!spec) return schema.additionalProperties !== false;
    if (spec.enum && !spec.enum.includes(value)) return false;
    if (spec.type === 'integer') return Number.isInteger(value) && value >= (spec.minimum ?? -Infinity) && value <= (spec.maximum ?? Infinity);
    if (spec.type === 'array') return Array.isArray(value)
      && value.length >= (spec.minItems ?? 0) && value.length <= (spec.maxItems ?? Infinity)
      && (!spec.items?.type || value.every(item => typeof item === spec.items.type && (typeof item !== 'string' || item.trim())));
    return !spec.type || (typeof value === spec.type && (typeof value !== 'string' || value.trim()));
  });
}

function nativeReceiptMessages(turn) {
  const receipts = turn?.receipts;
  if (typeof turn?.request !== 'string' || !Array.isArray(receipts) || !receipts.length) return null;
  const messages = [{ role: 'user', content: turn.request }];
  const ids = new Set();
  for (const receipt of receipts) {
    if (!nativeTools.has(receipt?.name) || !validCallId(receipt.callId) || ids.has(receipt.callId)) return null;
    ids.add(receipt.callId);
    messages.push({ role: 'assistant', content: null, tool_calls: [{
      id: receipt.callId, type: 'function', function: { name: alias(receipt.name), arguments: JSON.stringify(receipt.arguments || {}) },
    }] }, { role: 'tool', tool_call_id: receipt.callId, content: JSON.stringify({ success: receipt.success, result: receipt.result }) });
  }
  return messages;
}

export async function requestScriptNinja(params) {
  const timeout = AbortSignal.timeout(90_000);
  const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;
  try {
    return await requestCompletion(params, signal);
  } catch (error) {
    if (!error.parallelSearches) throw error;
    signal.throwIfAborted();
    // The host executes one call per turn. Ask for one query for the user's
    // question rather than executing just the first of several proposed calls.
    return requestCompletion({
      ...params,
      tools: params.tools.filter(tool => tool?.function?.name === 'web.search'),
      messages: [...params.messages, { role: 'system', content: 'The proposed parallel searches have not run. Return exactly one native web search call with the single best query for the current user question. Wait for the result before answering.' }],
    }, signal, true);
  }
}

async function requestCompletion({messages, tools = [], maxTokens, model}, signal, requireSingleSearch = false) {
  const key = String(process.env.SCRIPT_NINJA_KEY || '').trim();
  if (!key) throw new Error('Script Ninja is not configured.');
  const limit = Number(maxTokens ?? process.env.SCRIPT_NINJA_MAX_TOKENS);
  const structured = tools.filter(tool => nativeTools.has(tool?.function?.name));
  const hostTools = tools.filter(tool => !nativeTools.has(tool?.function?.name));
  const conversation = messages.flatMap(message => {
    if (!message?.toolExchange) return [message];
    const { toolExchange, ...original } = message;
    return (message.role === 'user' && nativeReceiptMessages(toolExchange)) || [original];
  });
  const response = await fetch(SCRIPT_NINJA_URL, {
    method: 'POST',
    headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'},
    signal,
    body: JSON.stringify({
      model: resolveScriptNinjaModel(model),
      messages: hostTools.length ? [
        {role: 'system', content: `Available host tools (schemas only): ${JSON.stringify(hostTools)}. Choose at most one tool per turn. Use native function calling for native tools. For a host tool, return exactly [MIRA_TOOL: {"name":"tool.name","arguments":{...}}] using a listed name and valid arguments. Wait for its result before answering.`},
        ...conversation,
      ] : conversation,
      stream: false,
      ...(Number.isSafeInteger(limit) && limit > 0 ? { max_tokens: limit } : {}),
      ...(structured.length ? {
        tools: structured.map(tool => ({ type: 'function', function: { ...tool.function, name: alias(tool.function.name) } })),
        tool_choice: 'auto',
      } : {}),
    }),
  });
  if (!response.ok) {
    // Never pass upstream bodies (which may echo credentials or user data) to clients.
    if (response.status === 400 || response.status === 413) {
      const problem = await response.json().catch(() => null);
      if (response.status === 413 || problem?.error?.code === 'context_length_exceeded'
        || /(?:maximum context length|context (?:window|length) exceeded|input (?:is )?too long)/i.test(problem?.error?.message || '')) {
        throw Object.assign(new Error('The current material exceeds the model context window. Please narrow the material needed for this answer.'), {status: 413, code: 'mira_context_length'});
      }
    } else {
      await response.body?.cancel().catch(() => {});
    }
    const error = new Error(`The AI provider returned HTTP ${response.status}.`);
    error.status = response.status;
    error.code = 'mira_upstream_error';
    throw error;
  }
  let payload;
  try { payload = await response.json(); } catch {
    const error = new Error('The AI provider returned invalid JSON.');
    error.code = 'mira_invalid_response'; throw error;
  }
  const choice = payload?.choices?.[0];
  const message = choice?.message;
  if (choice?.finish_reason === 'content_filter' || (typeof message?.refusal === 'string' && message.refusal.trim())) {
    return { model: model === 'mira-pro' ? 'mira-pro' : 'mira-fast', message: { content: message?.refusal || 'I can’t complete that request.' }, done: true, done_reason: 'content_filter' };
  }
  if (message?.tool_calls?.length || requireSingleSearch) {
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    const valid = calls.length > 0 && choice?.finish_reason !== 'length' && calls.every(call => {
      const offered = structured.find(tool => alias(tool.function.name) === call?.function?.name);
      if (!offered || !validCallId(call.id)) return false;
      try { return validArguments(JSON.parse(call.function.arguments), offered.function.parameters); }
      catch { return false; }
    });
    if (!valid || calls.length !== 1) {
      const parallelSearches = valid && calls.length > 1 && calls.every(call => call.function.name === alias('web.search'));
      throw Object.assign(new Error('The model returned an invalid tool call.'), { status: 422, code: 'mira_invalid_tool_call', parallelSearches });
    }
  }
  if (!message || (!String(message.content || '').trim() && !message.tool_calls?.length)) {
    const error = new Error('The AI provider returned an empty answer.');
    error.code = 'mira_empty_response'; throw error;
  }
  return {model: model === 'mira-pro' ? 'mira-pro' : 'mira-fast', message, done: true, done_reason: choice.finish_reason || 'stop'};
}

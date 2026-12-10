import { readMiraProviderError } from './_miraProviderError.js';
import { fitScriptNinjaRequest } from './_scriptNinjaContext.js';
import { hasProviderToolMarkup, requestsProviderToolDocs, validArguments } from '../src/services/toolArguments.js';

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

// Normalize only the representation of an offered call. The tool ID, name and
// argument values must identify the same invocation in the following receipt.
function normalizeNativeCall(call, offeredTools) {
  if (!validCallId(call?.id) || (call.type !== undefined && call.type !== 'function')) return null;
  const fn = call.function;
  const offered = offeredTools.find(tool => fn?.name === alias(tool.function.name) || fn?.name === tool.function.name);
  if (!offered) return null;
  const raw = fn.arguments;
  let args = raw;
  if (typeof raw === 'string') {
    try { args = JSON.parse(raw); } catch { return null; }
  }
  if (!validArguments(args, offered.function.parameters)) return null;
  return { id: call.id, type: 'function', function: {
    name: alias(offered.function.name), arguments: typeof raw === 'string' ? raw : JSON.stringify(args),
  } };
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
    if (error.canRetrySynthesis) {
      signal.throwIfAborted();
      return requestCompletion({
        ...params,
        messages: [...params.messages, { role: 'system', content: 'Finish the current request in ordinary user-facing text using only the conversation and any actual tool results provided. No tools are available. Do not print tool markup or claim another lookup. If evidence is missing, explain what remains uncertain.' }],
      }, signal, 'answer');
    }
    if (!error.canReplanSearch) throw error;
    signal.throwIfAborted();
    // Ask again on the original conversation. No rejected arguments, receipts
    // or model-proposed actions are copied into the correction.
    return requestCompletion({
      ...params,
      tools: params.tools.filter(tool => tool?.function?.name === 'web.search'),
      messages: [...params.messages, { role: 'system', content: 'No search has run for the rejected tool call. Return exactly one native web search call using web__search, with a nonempty string query for the current user question. Wait for the result before answering.' }],
    }, signal, 'search');
  }
}

async function requestCompletion({messages, tools = [], maxTokens, model}, signal, correction = '') {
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
  const input = {
    model: resolveScriptNinjaModel(model),
    messages: hostTools.length ? [
      {role: 'system', content: `Available host tools (schemas only): ${JSON.stringify(hostTools)}. Choose at most one tool per turn. Use native function calling for native tools. For a host tool, return exactly [MIRA_TOOL: {"name":"tool.name","arguments":{...}}] using a listed name and valid arguments. Wait for its result before answering.`},
      ...conversation,
    ] : conversation,
    stream: false,
    ...(Number.isSafeInteger(limit) && limit > 0 ? { max_tokens: limit } : {}),
    ...(structured.length ? {
      tools: structured.map(tool => ({ type: 'function', function: { ...tool.function, name: alias(tool.function.name) } })),
      tool_choice: correction === 'search' ? { type: 'function', function: { name: alias('web.search') } } : 'auto',
    } : {}),
  };
  const send = body => fetch(SCRIPT_NINJA_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(body),
  });
  let response = await send(input);
  if (!response.ok) {
    const error = await readMiraProviderError(response);
    if (!error.legacyRequestLimit) throw error;
    // Older deployments reject these limits before metering or generation.
    // Preserve compatibility without constraining a gateway that accepts more.
    const legacy = fitScriptNinjaRequest({ ...input, max_tokens: Math.min(input.max_tokens || 8192, 8192) });
    const changedMessages = legacy.messages.length !== input.messages.length
      || legacy.messages.some((message, index) => message !== input.messages[index]);
    if (!changedMessages && !(input.max_tokens > 8192)) throw error;
    response = await send(legacy);
    if (!response.ok) throw await readMiraProviderError(response);
  }
  let payload;
  try { payload = await response.json(); } catch {
    const error = new Error('The AI provider returned invalid JSON.');
    error.code = 'mira_invalid_response'; throw error;
  }
  const choice = payload?.choices?.[0];
  const message = choice?.message;
  if (choice?.finish_reason === 'content_filter' || (typeof message?.refusal === 'string' && message.refusal.trim())) {
    const refusal = message?.refusal;
    return { model: model === 'mira-pro' ? 'mira-pro' : 'mira-fast', message: { content: refusal && !hasProviderToolMarkup(refusal) ? refusal : 'I can’t complete that request.' }, done: true, done_reason: 'content_filter' };
  }
  const rawCalls = message?.tool_calls;
  const hasCalls = Array.isArray(rawCalls) ? rawCalls.length > 0 : rawCalls != null;
  const legacyCall = message?.function_call != null || choice?.finish_reason === 'function_call';
  if (hasCalls || legacyCall || choice?.finish_reason === 'tool_calls' || correction === 'search') {
    const calls = Array.isArray(rawCalls) ? rawCalls : [];
    const normalized = !legacyCall && choice?.finish_reason !== 'length' && calls.length === 1
      ? normalizeNativeCall(calls[0], structured) : null;
    if (!normalized) {
      // A model can propose a price lookup and a calculation in one turn.
      // Replan the lookup alone so subsequent calculations use its actual data.
      const searchOffered = structured.some(tool => tool.function.name === 'web.search');
      const calculatorOffered = structured.some(tool => tool.function.name === 'calculator.evaluate');
      const isSearch = call => ['web__search', 'web.search', 'web_search'].includes(call?.function?.name);
      const onlySearchAndCalculations = calls.some(isSearch) && calls.every(call =>
        (call?.type === undefined || call.type === 'function') && (isSearch(call)
          || (calculatorOffered && ['calculator__evaluate', 'calculator.evaluate'].includes(call?.function?.name))));
      const emptySearchOnly = (rawCalls == null || Array.isArray(rawCalls)) && calls.length === 0
        && choice?.finish_reason === 'tool_calls' && tools.length === 1;
      throw Object.assign(new Error('The model returned an invalid tool call. No tool was run.'), {
        status: 422, code: 'mira_invalid_tool_call', canReplanSearch: searchOffered && (onlySearchAndCalculations || emptySearchOnly),
        // A synthesis turn can receive an unsolicited native call even with no
        // tool schemas. Discard it and recover from the original evidence.
        canRetrySynthesis: !correction && tools.length === 0,
      });
    }
    // A proposed call is not a verified answer. Surface only the invocation
    // until the host supplies its real receipt, even if the provider sent prose.
    return {
      model: model === 'mira-pro' ? 'mira-pro' : 'mira-fast',
      message: { role: 'assistant', content: null, tool_calls: [normalized] },
      done: true,
      done_reason: 'tool_calls',
    };
  }
  if (hasProviderToolMarkup(message?.content, { allowCodeExamples: requestsProviderToolDocs(messages) })
      || (correction === 'answer' && /\[(?:MIRA_TOOL|WEB_SEARCH|BROWSER_INSPECT)\s*:/i.test(message?.content || ''))) {
    throw Object.assign(new Error('The model returned an invalid tool call. No tool was run.'), {
      code: 'mira_invalid_tool_call', status: 422, canRetrySynthesis: !correction && tools.length === 0,
    });
  }
  if (!message || (!String(message.content || '').trim() && !message.tool_calls?.length)) {
    const error = new Error('The AI provider returned an empty answer.');
    error.code = 'mira_empty_response'; throw error;
  }
  const cleanMessage = { ...message };
  if (hasProviderToolMarkup(cleanMessage.reasoning_content)) delete cleanMessage.reasoning_content;
  return {model: model === 'mira-pro' ? 'mira-pro' : 'mira-fast', message: cleanMessage, done: true, done_reason: choice.finish_reason || 'stop'};
}

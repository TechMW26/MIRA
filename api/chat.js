import { requestDeepSeekChat, requestManagedChat, prepareDeepSeekTools } from './code-assist.js';
import { groundLearningAnswer, readLearningReferences } from './_conversationLearning.js';
import { guardRequest } from './_requestSecurity.js';
import { readMiraProviderError } from './_miraProviderError.js';
import { hasProviderToolMarkup, requestsProviderToolDocs } from '../src/services/toolArguments.js';
import { chatPlanRequest, preservePlanTableTitle } from '../src/services/planTable.js';
import { requestScriptNinja, resolveScriptNinjaModel, scriptNinjaConfigured } from './_scriptNinja.js';
import {
  composeMiraSystemPrompt,
  MIRA_IDENTITY_PRIMER,
} from '../src/config/systemPrompt.js';

export const config = { maxDuration: 300 };

const MAX_BODY_BYTES = 25 * 1024 * 1024;
const CHAT_TEMPERATURE = 0.2;
const ALLOWED_ROLES = new Set(['system', 'assistant', 'user']);
const ALLOWED_TOOL_NAMES = new Set([
  'talio.context', 'talio.action', 'talio.activity', 'talio.receipt',
  'user.ask',
  'web.search',
  'browser.inspect',
  'calculator.evaluate',
  'weather.lookup',
  'currency.convert',
  'code.run',
  'task.run',
  'computer.task',
  'schedule.draft',
  'reminder.create',
  'reminder.list',
  'reminder.update',
  'activity.feed',
  'image.generate',
  'video.generate',
  'desktop.screen_context',
  'filesystem.read',
  'filesystem.list',
  'filesystem.write',
  'filesystem.replace',
  'filesystem.search',
  'workspace.index',
  'workspace.search',
  'workspace.validate',
  'workspace.start',
  'shell.run',
  'test.run',
  'git.status',
  'git.diff',
  'git.info',
  'git.pull',
  'git.push',
  'git.commit',
  'git.remote.set',
  'change.list',
  'change.undo',
  'change.redo',
]);
const ACTIVE_CHAT_REQUESTS = new Map();
const DEEPSEEK_FAILURE_COOLDOWN_MS = 30 * 1000;
let deepSeekUnavailableUntil = 0;
let webDeepSeekUnavailableUntil = 0;

const MIRA_BASE_URL = String(process.env.MIRA_BASE_URL || '').trim().replace(/\/+$/, '');
const MIRA_OPENAI_BASE_URL = String(
  process.env.MIRA_OPENAI_BASE_URL || (MIRA_BASE_URL ? `${MIRA_BASE_URL}/v1` : ''),
).trim().replace(/\/+$/, '');
const MIRA_CHAT_API_URL = MIRA_OPENAI_BASE_URL
  ? `${MIRA_OPENAI_BASE_URL}/chat/completions`
  : '';
const MIRA_CHAT_API_KEY = String(process.env.MIRA_API_TOKEN || '').trim();
const MIRA_CHAT_MODEL = String(process.env.MIRA_CHAT_MODEL || 'MIRA:latest').trim();
const MIRA_FAILURE_COOLDOWN_MS = 30 * 1000;
const MIRA_PRIMARY_ATTEMPTS = 2;
const MIRA_RETRY_DELAY_MS = 250;
const MIRA_PRIMARY_TIMEOUT_MS = 40 * 1000;
const MIRA_FIRST_CHUNK_TIMEOUT_MS = 20 * 1000;
const MIRA_STREAM_IDLE_MS = 45_000;
const MIRA_STREAM_TOTAL_MS = 240_000;
const miraCircuits = new Map();

export function isMiraFallbackEligible(error) {
  if (error?.retryable === false) return false;
  const status = Number(error?.status || 0);
  const code = String(error?.code || '');
  if (error?.name === 'TimeoutError') return true;
  if ([408, 425, 429].includes(status) || status >= 500) return true;
  if ([
    'mira_connect_timeout',
    'mira_empty_response',
    'mira_invalid_response',
    'upstream_stream_timeout',
  ].includes(code)) return true;
  return error instanceof TypeError;
}

function waitForMiraRetry(signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, MIRA_RETRY_DELAY_MS);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

// Only shorten earlier exchanges after the provider rejects the actual input.
function reduceEarlierTurns(body) {
  const turns = body.messages.flatMap((message, index) => message.role === 'user' ? [index] : []);
  if (turns.length <= 2) return null;
  const start = turns[Math.min(turns.length - 2, Math.ceil(turns.length / 2))];
  return {
    ...body,
    systemPrompt: (body.systemPrompt || '') + '\nSome older conversation turns did not fit the model context window. If a missing detail matters, ask for it.',
    messages: body.messages.slice(start),
  };
}

async function requestMiraPrimary(body, signal, references) {
  let input = body;
  let lastError;
  for (let attempt = 1; attempt <= MIRA_PRIMARY_ATTEMPTS; attempt += 1) {
    try {
      const response = await miraChatResponse(input, signal, { references });
      response.headers.set('X-Mira-Primary-Attempts', String(attempt));
      return response;
    } catch (error) {
      lastError = error;
      error.primaryAttempts = attempt;
      if (error.code === 'mira_context_length' && attempt < MIRA_PRIMARY_ATTEMPTS) {
        const shorter = reduceEarlierTurns(input);
        if (shorter) {
          input = shorter;
          continue;
        }
      }
      if (!isMiraFallbackEligible(error) || attempt >= MIRA_PRIMARY_ATTEMPTS) throw error;
      await waitForMiraRetry(signal);
    }
  }
  throw lastError;
}

function prefersDeepSeekDesktopCoding() {
  return String(
    process.env.MIRA_DESKTOP_CODING_PROVIDER
    || process.env.MIRA_CHAT_PROVIDER
    || 'deepseek',
  ).trim().toLowerCase() !== 'pollinations';
}

function readUpstreamChunk(reader, timeoutMs) {
  let timer;
  return Promise.race([
    reader.read(),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('The model response stalled before it completed.');
        error.code = 'upstream_stream_timeout';
        reject(error);
      }, Math.max(1, timeoutMs));
    }),
  ]).finally(() => clearTimeout(timer));
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function withResearchDate(prompt) {
  const today = new Date().toISOString().slice(0, 10);
  return `${prompt}\n\nToday's date (UTC) is ${today}. For current information, search the requested period and location. For a price comparison, cite the source and effective date for each rate you use. A retrieval date alone does not verify that a rate is current. If a rate, location or usage assumption is missing, give a conditional comparison and identify what is needed to decide.`;
}

function normalizeMessages(messages = [], systemPrompt = '', requestClass = 'chat', includeIdentityPrimer = true, nativeHistory = false) {
  const normalized = (Array.isArray(messages) ? messages : [])
    .map(message => ({
      role: ALLOWED_ROLES.has(message?.role) ? message.role : 'user',
      content: typeof message?.content === 'string' ? message.content : String(message?.content || ''),
      ...(nativeHistory && message?.role === 'user' && message.toolExchange ? { toolExchange: message.toolExchange } : {}),
    }))
    .filter(message => message.content.trim());

  const withoutSystem = normalized.filter((message) => message.role !== 'system');
  if (requestClass === 'task') {
    return [
      {
        role: 'system',
        content: withResearchDate(String(systemPrompt || 'Complete the requested internal task phase accurately and concisely.').trim()),
      },
      ...withoutSystem,
    ];
  }
  return [
    { role: 'system', content: withResearchDate(composeMiraSystemPrompt(systemPrompt, chatPlanRequest(messages, requestClass))) },
    ...(includeIdentityPrimer ? MIRA_IDENTITY_PRIMER : []),
    ...withoutSystem,
  ];
}

export function sanitizeTools(tools = []) {
  if (!Array.isArray(tools)) return [];
  return tools.slice(0, ALLOWED_TOOL_NAMES.size).flatMap((tool) => {
    const definition = tool?.function;
    const name = String(definition?.name || '').trim().toLowerCase();
    if (tool?.type !== 'function' || !ALLOWED_TOOL_NAMES.has(name)) return [];
    const parameters = definition?.parameters && typeof definition.parameters === 'object'
      ? definition.parameters
      : { type: 'object', properties: {} };
    return [{
      type: 'function',
      function: {
        name,
        description: String(definition?.description || '').slice(0, 300),
        parameters,
      },
    }];
  });
}

function completedChatText(body, text, finishReason) {
  return finishReason === 'stop' ? preservePlanTableTitle(chatPlanRequest(body?.messages, body?.requestClass), text) : text;
}

export async function managedFallbackResponse(body, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener?.('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 25_000);
  try {
    const result = await requestManagedChat({
      messages: body?.messages,
      systemPrompt: withResearchDate(composeMiraSystemPrompt(body?.systemPrompt, chatPlanRequest(body?.messages, body?.requestClass))),
      tools: sanitizeTools(body?.tools),
      maxTokens: body?.max_tokens,
      signal: controller.signal,
    });
    const message = result.toolCalls?.length
      ? { tool_calls: result.toolCalls }
      : { content: completedChatText(body, result.suggestion || '', result.finishReason) };
    return new Response(`${JSON.stringify({ message, done: true })}\n`, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache, no-transform',
        'X-Mira-Recovery': 'managed',
      },
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener?.('abort', abort);
  }
}

export async function deepSeekChatResponse(body, signal, { recovery = '' } = {}) {
  const result = await requestDeepSeekChat({
    messages: body?.messages,
    systemPrompt: withResearchDate(composeMiraSystemPrompt(body?.systemPrompt, chatPlanRequest(body?.messages, body?.requestClass))),
    tools: sanitizeTools(body?.tools),
    maxTokens: body?.max_tokens,
    think: body?.think === true,
    signal,
  });
  const refused = result.finishReason === 'content_filter';
  const markup = hasProviderToolMarkup(result.answer, { allowCodeExamples: !refused && requestsProviderToolDocs(body?.messages) });
  if (markup && !refused) {
    return jsonResponse({ error: 'The model returned an invalid tool call. No tool was run.', code: 'mira_invalid_tool_call', retryable: false }, 422);
  }
  const message = !refused && result.toolCalls?.length ? { tool_calls: result.toolCalls } : {
    content: refused && markup ? 'I can’t complete that request.' : completedChatText(body, result.answer || '', result.finishReason),
    ...(!refused && result.thinking && !hasProviderToolMarkup(result.thinking) ? { thinking: result.thinking } : {}),
  };
  return new Response(`${JSON.stringify({ model: result.model, message, done: true, done_reason: result.finishReason })}\n`, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-cache, no-transform',
      'X-Mira-Provider': 'deepseek',
      ...(recovery ? { 'X-Mira-Recovery': recovery } : {}),
    },
  });
}

export async function miraChatResponse(body, signal, { recovery = '', references } = {}) {
  if (scriptNinjaConfigured()) {
    const messages = normalizeMessages(body?.messages, body?.systemPrompt, body?.requestClass, false, true);
    const options = { maxTokens: body?.max_tokens, signal, model: body?.model };
    const draft = await requestScriptNinja({ ...options, messages, tools: sanitizeTools(body?.tools) });
    const result = await groundLearningAnswer(draft, messages, references, groundedMessages =>
      requestScriptNinja({ ...options, messages: groundedMessages, tools: [] }));
    signal?.throwIfAborted();
    if (typeof result.message?.content === 'string') {
      result.message.content = completedChatText(body, result.message.content, result.done_reason);
    }
    return new Response(`${JSON.stringify(result)}\n`, {status: 200, headers: {
      'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache, no-transform',
      'X-Mira-Provider': 'script-ninja',
      ...(result !== draft ? { 'X-Mira-Learning': 'grounded' } : {}),
    }});
  }
  if (!MIRA_CHAT_API_URL) throw new Error('MIRA chat provider is not configured.');
  const chatMessages = normalizeMessages(body?.messages, body?.systemPrompt, body?.requestClass);
  if (!chatMessages.length) throw new Error('MIRA chat requires messages.');
  const { tools: preparedTools } = prepareDeepSeekTools(sanitizeTools(body?.tools));
  // MIRA:latest only separates reasoning from the final answer when streaming.
  // Non-streaming aggregation returns empty `content`, so always stream and
  // proxy the OpenAI-style SSE chunks to the client parser.
  const payload = {
    model: MIRA_CHAT_MODEL,
    messages: chatMessages,
    stream: true,
    temperature: CHAT_TEMPERATURE,
    ...(preparedTools.length ? { tools: preparedTools, tool_choice: 'auto' } : {}),
  };

  const attemptController = new AbortController();
  const abortAttempt = () => attemptController.abort();
  if (signal?.aborted) abortAttempt();
  else signal?.addEventListener?.('abort', abortAttempt, { once: true });
  const connectTimer = setTimeout(() => attemptController.abort(), MIRA_PRIMARY_TIMEOUT_MS);
  let upstream;
  try {
    upstream = await fetch(MIRA_CHAT_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': '1',
        ...(MIRA_CHAT_API_KEY ? { Authorization: `Bearer ${MIRA_CHAT_API_KEY}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: attemptController.signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (attemptController.signal.aborted) {
      const timeoutError = new Error('The MIRA provider did not begin responding in time.');
      timeoutError.code = 'mira_connect_timeout';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(connectTimer);
    signal?.removeEventListener?.('abort', abortAttempt);
  }

  if (!upstream.ok) throw await readMiraProviderError(upstream);

  // Fail over immediately when the ngrok gateway buffers an HTML error page or
  // a JSON error into a 200 response instead of an upstream error status.
  const contentType = String(upstream.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('text/event-stream')) {
    await upstream.body?.cancel().catch(() => {});
    const error = new Error('The MIRA provider returned an unexpected response format.');
    error.status = upstream.status;
    error.code = 'mira_invalid_response';
    throw error;
  }

  const reader = upstream.body?.getReader();
  if (!reader) {
    const error = new Error('The MIRA provider returned an empty response body.');
    error.code = 'mira_empty_response';
    throw error;
  }

  // Peek the first SSE chunk so a "service unavailable" body is detected and
  // rerouted to DeepSeek before any bytes reach the client.
  let firstChunk = null;
  try {
    const first = await readUpstreamChunk(reader, MIRA_FIRST_CHUNK_TIMEOUT_MS);
    if (first.done) {
      const error = new Error('The MIRA provider returned an empty response body.');
      error.code = 'mira_empty_response';
      throw error;
    }
    firstChunk = first.value;
  } catch (error) {
    if (signal?.aborted) throw error;
    await reader.cancel(error).catch(() => {});
    throw error;
  }

  const firstChunkText = new TextDecoder().decode(firstChunk).trim();
  const errorLikeChunk = /<html|<!doctype|\{"error"|"error"\s*:|service (?:is )?(?:temporarily )?unavailable|temporarily unavailable|tunnel .*not found|bad gateway/i
    .test(firstChunkText);
  if (errorLikeChunk && !firstChunkText.startsWith('data:')) {
    await reader.cancel(new Error(firstChunkText.slice(0, 200))).catch(() => {});
    const error = new Error(firstChunkText.slice(0, 200) || 'The MIRA provider returned an invalid stream.');
    error.code = 'mira_invalid_response';
    throw error;
  }

  const proxiedBody = new ReadableStream({
    async start(streamController) {
      const onAbort = () => {
        reader.cancel().catch?.(() => {});
        try { streamController.close(); } catch {}
      };
      signal?.addEventListener?.('abort', onAbort, { once: true });
      const streamStartedAt = Date.now();
      let wroteChunk = false;
      try {
        if (firstChunk) {
          streamController.enqueue(firstChunk);
          wroteChunk = true;
        }
        while (!signal?.aborted) {
          const remainingMs = MIRA_STREAM_TOTAL_MS - (Date.now() - streamStartedAt);
          if (remainingMs <= 0) {
            const error = new Error('The MIRA provider took too long to complete the response.');
            error.code = 'upstream_stream_timeout';
            throw error;
          }
          const { value, done } = await readUpstreamChunk(
            reader,
            Math.min(MIRA_STREAM_IDLE_MS, remainingMs),
          );
          if (done) break;
          wroteChunk = true;
          streamController.enqueue(value);
        }
      } catch (error) {
        if (!signal?.aborted && error?.code === 'upstream_stream_timeout' && !wroteChunk) {
          const payload = `${JSON.stringify({
            error: error.message,
            code: error.code,
            done: true,
          })}\n`;
          try { streamController.enqueue(new TextEncoder().encode(payload)); } catch {}
        }
        try { await reader.cancel(error); } catch {}
      } finally {
        signal?.removeEventListener?.('abort', onAbort);
        try { streamController.close(); } catch {}
      }
    },
    cancel() {
      reader.cancel().catch?.(() => {});
    },
  });

  return new Response(proxiedBody, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Mira-Provider': 'mira',
      ...(recovery ? { 'X-Mira-Recovery': recovery } : {}),
    },
  });
}

export async function POST(req) {
  const guarded = guardRequest(req, { limit: 24, windowMs: 60_000, key: 'chat' });
  if (guarded) return guarded;
  let requestId = '';
  let body = null;
  let requestController = null;
  let removeClientAbortListener = () => {};
  let managedFallbackAttempted = false;
  try {
    const contentLength = Number(req.headers?.get?.('content-length') || 0);
    if (contentLength > MAX_BODY_BYTES) return jsonResponse({ error: 'Request body is too large.' }, 413);

    body = await req.json();
    const desktopCodingRequest = !scriptNinjaConfigured() && body?.desktopCoding === true
      && req.headers?.get?.('x-mira-desktop') === '1';
    requestId = String(body?.requestId || '').trim();
    if (body?.action === 'cancel') {
      const controller = ACTIVE_CHAT_REQUESTS.get(requestId);
      if (controller && !controller.signal.aborted) controller.abort();
      ACTIVE_CHAT_REQUESTS.delete(requestId);
      return jsonResponse({ cancelled: Boolean(controller) });
    }

    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      return jsonResponse({ error: 'Messages are required.' }, 400);
    }
    const containsImages = (Array.isArray(body?.images) && body.images.length > 0)
      || body.messages.some((message) => Array.isArray(message?.images) && message.images.length > 0);
    if (containsImages) {
      return jsonResponse({ error: 'Raw images are accepted only by /api/analyze.' }, 400);
    }
    if (JSON.stringify(body).length > MAX_BODY_BYTES) {
      return jsonResponse({ error: 'Request body is too large.' }, 413);
    }

    const controller = new AbortController();
    requestController = controller;
    if (requestId) ACTIVE_CHAT_REQUESTS.set(requestId, controller);
    const onClientAbort = () => controller.abort();
    removeClientAbortListener = () => req.signal?.removeEventListener?.('abort', onClientAbort);
    if (req.signal?.aborted) onClientAbort();
    else req.signal?.addEventListener?.('abort', onClientAbort, { once: true });

    const finishEarlyResponse = (response) => {
      removeClientAbortListener();
      if (requestId) ACTIVE_CHAT_REQUESTS.delete(requestId);
      return response;
    };

    const tryManagedFallback = async () => {
      if (
        !desktopCodingRequest
        || managedFallbackAttempted
        || !String(process.env.POLLINATIONS_API_KEY || '').trim()
      ) return null;
      managedFallbackAttempted = true;
      try {
        return await managedFallbackResponse(body, controller.signal);
      } catch (error) {
        if (controller.signal.aborted || req.signal?.aborted) throw error;
        return null;
      }
    };

    const tryWebDeepSeekFallback = async (reason = 'unavailable') => {
      if (
        desktopCodingRequest
        || !String(process.env.DEEPSEEK_API_KEY || '').trim()
        || Date.now() < webDeepSeekUnavailableUntil
        || controller.signal.aborted
        || req.signal?.aborted
      ) return null;
      try {
        const fallbackSignal = typeof AbortSignal.any === 'function'
          ? AbortSignal.any([controller.signal, AbortSignal.timeout(16_000)])
          : controller.signal;
        const response = await deepSeekChatResponse(body, fallbackSignal, {
          recovery: reason,
        });
        webDeepSeekUnavailableUntil = 0;
        return response;
      } catch (error) {
        if (controller.signal.aborted || req.signal?.aborted) throw error;
        webDeepSeekUnavailableUntil = Date.now() + DEEPSEEK_FAILURE_COOLDOWN_MS;
        return null;
      }
    };

    if (
      desktopCodingRequest
      && prefersDeepSeekDesktopCoding()
      && String(process.env.DEEPSEEK_API_KEY || '').trim()
      && Date.now() >= deepSeekUnavailableUntil
    ) {
      try {
        const deepSeekSignal = typeof AbortSignal.any === 'function'
          ? AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])
          : controller.signal;
        const response = await deepSeekChatResponse(body, deepSeekSignal);
        deepSeekUnavailableUntil = 0;
        return finishEarlyResponse(response);
      } catch (error) {
        if (controller.signal.aborted || req.signal?.aborted) throw error;
        deepSeekUnavailableUntil = Date.now() + DEEPSEEK_FAILURE_COOLDOWN_MS;
        // Pollinations is the secondary provider for desktop coding only.
        const managedResponse = await tryManagedFallback();
        if (managedResponse) return finishEarlyResponse(managedResponse);
      }
    }
    if (desktopCodingRequest) {
      const managedResponse = await tryManagedFallback();
      if (managedResponse) return finishEarlyResponse(managedResponse);
      return finishEarlyResponse(jsonResponse({
        error: 'Desktop coding completion providers are temporarily unavailable.',
        code: 'desktop_coding_unavailable',
        retryable: true,
      }, 503));
    }

    // MIRA is mandatory for web chat/task traffic. DeepSeek is only an outage
    // fallback after MIRA has been attempted and failed with a retryable
    // transport, timeout, rate-limit, or upstream-service error.
    if (!scriptNinjaConfigured() && (!MIRA_CHAT_API_URL || !MIRA_CHAT_API_KEY)) {
      return finishEarlyResponse(jsonResponse({
        error: 'The MIRA API is not fully configured.', code: 'mira_primary_not_configured', retryable: false,
      }, 503));
    }

    // Fast and Pro can be rate-limited independently by the primary provider.
    const modelKey = scriptNinjaConfigured() ? resolveScriptNinjaModel(body.model) : 'legacy-mira';
    let circuit = miraCircuits.get(modelKey);
    const circuitOpen = circuit && Date.now() < circuit.until;
    if (!circuitOpen) {
      try {
        const references = scriptNinjaConfigured() && body.learning ? () => readLearningReferences(req, body) : null;
        const response = await requestMiraPrimary(body, controller.signal, references);
        miraCircuits.delete(modelKey);
        return finishEarlyResponse(response);
      } catch (error) {
        if (controller.signal.aborted || req.signal?.aborted) throw error;
        if (!isMiraFallbackEligible(error)) {
          // A configured provider rejecting one request is distinct from a missing key.
          const publicError = error.publicProviderError || ['mira_context_length', 'mira_invalid_tool_call'].includes(error.code);
          const code = publicError ? error.code : 'mira_provider_request_rejected';
          const isRequestError = ['mira_provider_request_rejected', 'mira_invalid_tool_call', 'mira_request_declined'].includes(code);
          const status = code === 'mira_context_length' ? 413 : isRequestError ? 422 : 503;
          return finishEarlyResponse(jsonResponse({
            error: publicError ? error.message : 'The AI provider could not accept this request.', code, retryable: false,
          }, status));
        }
        circuit = { until: Date.now() + MIRA_FAILURE_COOLDOWN_MS, rateLimited: error.code === 'mira_provider_rate_limited' };
        miraCircuits.set(modelKey, circuit);
      }
    }

    const fallback = await tryWebDeepSeekFallback(circuitOpen ? 'mira-circuit-open' : 'mira-retryable-outage');
    if (fallback) return finishEarlyResponse(fallback);

    if (circuit?.rateLimited) {
      const response = jsonResponse({
        error: 'The selected MIRA model is receiving too many requests. Please try again shortly.',
        code: 'mira_provider_rate_limited', retryable: true,
      }, 429);
      response.headers.set('Retry-After', String(Math.max(1, Math.ceil((circuit.until - Date.now()) / 1000))));
      return finishEarlyResponse(response);
    }
    return finishEarlyResponse(jsonResponse({
      error: 'The chat service is temporarily unavailable. Please try again shortly.',
      code: 'chat_service_unavailable',
      retryable: true,
    }, 503));
  } catch (error) {
    removeClientAbortListener();
    if (requestController && !requestController.signal.aborted && req.signal?.aborted) {
      requestController.abort();
    }
    if (requestId) ACTIVE_CHAT_REQUESTS.delete(requestId);
    const aborted = error?.name === 'AbortError';
    return jsonResponse({ error: aborted ? 'Generation stopped.' : (error?.message || 'Chat request failed.') }, aborted ? 499 : 500);
  }
}

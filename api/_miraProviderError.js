// Provider responses can echo conversation text or credentials. Only these
// known classifications and their fixed messages may leave the server.
export async function readMiraProviderError(response) {
  const { status } = response;
  let problem;
  if ([400, 403, 409, 413, 422, 429].includes(status)) {
    const body = await response.json().catch(() => null);
    problem = body?.error || body;
  } else {
    await response.body?.cancel().catch(() => {});
  }
  const reason = String(problem?.code || problem?.type || '').toLowerCase();
  const detail = typeof problem === 'string' ? problem : String(problem?.message || '');
  const error = (code, message, properties = {}) => Object.assign(new Error(message), {
    status, code, publicProviderError: true, ...properties,
  });
  if (['content_filter', 'content_policy_violation', 'moderation_blocked'].includes(reason)) {
    return error('mira_request_declined', 'The model declined this request.', { retryable: false });
  }
  if (status === 402 || ['insufficient_quota', 'insufficient_credits', 'insufficient_balance'].includes(reason)) {
    return error('mira_provider_billing', 'The AI provider has insufficient credit to complete this request.', { retryable: false });
  }
  if ([403, 409].includes(status) && /billing (review|reconciliation)/i.test(detail)) {
    return error('mira_provider_billing', 'The AI provider account requires billing review.', { retryable: false });
  }
  const legacyRequestLimit = [400, 413].includes(status) && (
    /^Too big: expected (?:array to have <=30 items|string to have <=30000 characters|number to be <=8192)$/i.test(detail)
    || detail === 'Text and tool definitions exceed 60KB.'
  );
  const contextLimit = /maximum context length|context (?:window|length) exceeded|input (?:is )?too long/i.test(detail);
  if (status === 413 || legacyRequestLimit || reason === 'context_length_exceeded' || ([400, 422].includes(status) && contextLimit)) {
    return error('mira_context_length', 'The current material exceeds the model context window. Please narrow the material needed for this answer.', { status: 413, legacyRequestLimit });
  }
  if (status === 401) return error('mira_primary_authentication_failed', 'The MIRA API credential is missing or invalid.');
  if (status === 403) return error('mira_provider_access_denied', 'The AI provider denied access to the selected model.');
  if (status === 404 || reason === 'model_not_found') return error('mira_model_unavailable', 'The selected MIRA model could not be found.');
  if (status === 429) return error('mira_provider_rate_limited', 'The selected MIRA model is receiving too many requests. Please try again shortly.');
  if (status >= 400 && status < 500) return error('mira_provider_request_rejected', 'The AI provider could not accept this request.');
  return error('mira_upstream_error', 'The AI provider is temporarily unavailable.');
}

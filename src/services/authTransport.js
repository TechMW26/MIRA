export const MAX_SESSION_TOKEN_CHARS = 4096;
export const MAX_LEGACY_SESSION_TOKEN_CHARS = 1024 * 1024;

export function isValidServerSessionToken(token = '') {
  const value = String(token || '').trim();
  if (!value || value.length > MAX_SESSION_TOKEN_CHARS) return false;
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

// Older sessions included the full profile, sometimes an inline avatar. Only
// the session renewal endpoint can accept those signed tokens in its JSON body.
export function isLegacyServerSessionToken(token) {
  return typeof token === 'string'
    && token.length > MAX_SESSION_TOKEN_CHARS && token.length <= MAX_LEGACY_SESSION_TOKEN_CHARS
    && /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token);
}

export function createServerAuthRequest(action, payload = {}, token = '', signal) {
  const sessionToken = action === 'session' && (isValidServerSessionToken(token) || isLegacyServerSessionToken(token))
    ? String(token).trim()
    : '';
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    // Keep the bounded session token in the JSON body. Vercel rejects any
    // individual request header above 16 KB before the function runs (HTTP
    // 494), so Authorization is the wrong recovery channel for a value read
    // from mutable browser storage.
    body: JSON.stringify({ action, ...payload, ...(sessionToken ? { sessionToken } : {}) }),
    credentials: 'omit',
    signal,
  };
}

export async function serverAuth(action, payload = {}, token = '', fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl('/api/auth', createServerAuthRequest(
      action,
      payload,
      token,
      AbortSignal.timeout(12_000),
    ));
  } catch (cause) {
    throw Object.assign(new Error('Authentication is temporarily unavailable.'), {
      code: 'auth/network-request-failed',
      retryable: true,
      cause,
    });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(
      new Error(data.error || 'Authentication is temporarily unavailable.'),
      {
        code: data.code || `auth/http-${response.status}`,
        status: response.status,
        retryable: response.status === 408
          || response.status === 429
          || response.status === 494
          || response.status >= 500,
      },
    );
  }
  return data;
}

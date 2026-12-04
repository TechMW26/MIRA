import { lookup } from 'node:dns/promises';

import { isPrivateHostname, validatePublicHttpUrl } from '../src/services/publicWebUrl.js';
export { isPrivateHostname, validatePublicHttpUrl };

async function resolvesPublicly(target) {
  try {
    const addresses = await lookup(target.hostname, { all: true, verbatim: true });
    return addresses.length > 0 && addresses.every(({ address }) => !isPrivateHostname(address));
  } catch {
    return false;
  }
}

export async function fetchPublicUrl(initialTarget, {
  signal,
  headers = {},
  maxRedirects = 3,
} = {}) {
  let target = initialTarget instanceof URL ? initialTarget : validatePublicHttpUrl(initialTarget);
  if (!target) throw new Error('The URL is not allowed.');
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    if (!await resolvesPublicly(target)) throw new Error('Private-network targets are not allowed.');
    const response = await fetch(target.toString(), {
      method: 'GET',
      signal,
      redirect: 'manual',
      headers,
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    const redirected = location ? validatePublicHttpUrl(new URL(location, target).toString()) : null;
    if (!redirected) throw new Error('The redirect target is not allowed.');
    target = redirected;
  }
  throw new Error('The URL redirected too many times.');
}

export async function readLimitedText(response, maxBytes = 1_500_000) {
  if (!response.body?.getReader) return (await response.text()).slice(0, maxBytes);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let output = '';
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = Math.min(value.byteLength, maxBytes - total);
      output += decoder.decode(value.subarray(0, remaining), { stream: total + remaining < maxBytes });
      total += remaining;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return output;
}

const HTTP_PROTOCOLS = new Set(['http:', 'https:']);

export function isPrivateHostname(hostname) {
  if (!hostname) return true;
  const h = String(hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h === '0' || h === '0.0.0.0') return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan')) return true;
  if (h.includes(':')) {
    if (h.startsWith('::ffff:')) {
      const mapped = h.slice(7);
      const pair = mapped.match(/^([\da-f]{1,4}):([\da-f]{1,4})$/);
      if (!pair) return isPrivateHostname(mapped);
      const [high, low] = pair.slice(1).map(word => Number.parseInt(word, 16));
      return isPrivateHostname([high >> 8, high & 255, low >> 8, low & 255].join('.'));
    }
    return !/^[23][\da-f]{3}:/.test(h) || h.startsWith('2001:db8:');
  }
  const match = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (match) {
    const octets = match.slice(1).map(Number);
    if (octets.some((value) => value > 255)) return true;
    const [a, b] = octets;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}

export function validatePublicHttpUrl(value = '') {
  let parsed;
  try { parsed = new URL(String(value || '').trim()); } catch { return null; }
  if (!HTTP_PROTOCOLS.has(parsed.protocol) || parsed.username || parsed.password || isPrivateHostname(parsed.hostname)) return null;
  parsed.hash = '';
  return parsed;
}

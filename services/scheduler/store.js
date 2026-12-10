import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { BlobNotFoundError, BlobPreconditionFailedError, BlobServiceNotAvailable, BlobServiceRateLimited, head, list, put } from '@vercel/blob';

const PREFIX = 'scheduler/v1/accounts/';

function secret() {
  const value = String(process.env.MIRA_AUTH_SECRET || '').trim();
  if (value.length < 32 || !process.env.BLOB_READ_WRITE_TOKEN) throw new Error('Scheduler storage is not configured.');
  return value;
}

export function accountPath(uid) {
  return PREFIX + createHmac('sha256', secret()).update('account:' + uid).digest('hex');
}

function encryptionKey() {
  return hkdfSync('sha256', secret(), 'mira-scheduler-v1', 'account-record', 32);
}

export function sealRecord(path, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(path));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function openRecord(path, bytes) {
  const data = Buffer.from(bytes);
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), data.subarray(0, 12));
  decipher.setAAD(Buffer.from(path));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]));
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const strongTag = etag => typeof etag === 'string' && /^"[^"]+"$/.test(etag);

// The public Blob CDN can serve the previous bytes after an overwrite, even
// with a unique query. Keep short-lived ciphertext from confirmed writes.
// An authenticated HEAD must match before any cached record can be opened.
export function createRecentWrites({ maxEntries = 32, maxBytes = 8 * 1024 * 1024, ttlMs = 90_000, now = Date.now } = {}) {
  const entries = new Map();
  let totalBytes = 0;

  function remove(path) {
    const entry = entries.get(path);
    if (!entry) return;
    clearTimeout(entry.timer);
    totalBytes -= entry.bytes.byteLength;
    entries.delete(path);
  }

  return {
    remember(path, etag, bytes) {
      remove(path);
      if (!strongTag(etag) || bytes.byteLength > maxBytes || maxEntries < 1) return;
      const entry = { etag, bytes, expiresAt: now() + ttlMs };
      entry.timer = setTimeout(() => { if (entries.get(path) === entry) remove(path); }, ttlMs);
      entry.timer.unref?.();
      entries.set(path, entry);
      totalBytes += bytes.byteLength;
      while (entries.size > maxEntries || totalBytes > maxBytes) remove(entries.keys().next().value);
    },
    get(path, etag) {
      const entry = entries.get(path);
      if (!entry) return null;
      if (entry.expiresAt <= now()) { remove(path); return null; }
      return entry.etag === etag ? entry.bytes : null;
    },
  };
}

const recentWrites = createRecentWrites();

export async function readRecord(path, { metadataFor = head, read = fetch, delay = wait, cache = recentWrites } = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    let metadata;
    try { metadata = await metadataFor(path); }
    catch (error) {
      if (error instanceof BlobNotFoundError) return { value: null, etag: null };
      if (!(error instanceof BlobServiceNotAvailable || error instanceof BlobServiceRateLimited || error instanceof TypeError)) throw error;
    }
    if (metadata && strongTag(metadata.etag)) {
      const cached = cache.get(path, metadata.etag);
      if (cached) return { value: openRecord(path, cached), etag: metadata.etag };
      const url = new URL(metadata.url);
      url.searchParams.set('version', metadata.etag);
      if (attempt) url.searchParams.set('read', randomBytes(8).toString('hex'));
      let response;
      // A compressed representation can have a weak ETag. Request the exact
      // bytes used to generate the strong validator on conditional writes.
      try { response = await read(url, { cache: 'no-store', headers: { 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(4500) }); }
      catch (error) {
        if (!(error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError')) throw error;
      }
      if (response?.ok) {
        if (response.headers.get('etag') === metadata.etag) {
          return { value: openRecord(path, await response.arrayBuffer()), etag: metadata.etag };
        }
        // A replica can retain withdrawn data. Never return bytes for an older
        // version, even when that replica consistently reports its own ETag.
        await response.body?.cancel();
      } else if (response) {
        if (![404,408,412,429,500,502,503,504].includes(response.status)) throw new Error('Scheduler storage is unavailable.');
        await response.body?.cancel();
      }
    }
    if (attempt < 4) await delay(Math.min(1600, 100 * 2 ** attempt) + Math.floor(Math.random() * 100));
  }
  throw new Error('Scheduler storage is temporarily unavailable.');
}

export async function writeRecord(path, value, etag, { save = put, cache = recentWrites } = {}) {
  try {
    const bytes = sealRecord(path, value);
    const stored = await save(path, bytes, {
      access: 'public', addRandomSuffix: false, contentType: 'application/octet-stream',
      cacheControlMaxAge: 60, allowOverwrite: Boolean(etag), ...(etag ? { ifMatch: etag } : {}),
    });
    cache.remember(path, stored.etag, bytes);
    return true;
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError || (!etag && /already exists|already in use/i.test(error.message))) return false;
    throw error;
  }
}

export async function listAccountPaths() {
  const paths = [];
  let cursor;
  do {
    const page = await list({ prefix: PREFIX, cursor, limit: 1000 });
    paths.push(...page.blobs.map(blob => blob.pathname));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return paths;
}

// Pure change callbacks can be replayed on an ETag collision. They must never
// send a model request or write to a conversation.
export async function changeRecord(path, change, store = { readRecord, writeRecord }) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { value, etag } = await store.readRecord(path);
    const result = change(value);
    if (!result?.value) return result?.reply;
    result.value.revision = (value?.revision || 0) + 1;
    if (await store.writeRecord(path, result.value, etag)) return result.reply;
    await wait(Math.min(750, 30 * 2 ** attempt) + Math.floor(Math.random() * 100));
  }
  throw new Error('Concurrent scheduler update. Retry shortly.');
}

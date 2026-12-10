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

export async function readRecord(path, { metadataFor = head, read = fetch, delay = wait } = {}) {
  let latest = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    let metadata;
    try { metadata = await metadataFor(path); }
    catch (error) {
      if (error instanceof BlobNotFoundError) return { value: null, etag: null };
      if (!(error instanceof BlobServiceNotAvailable || error instanceof BlobServiceRateLimited || error instanceof TypeError)) throw error;
    }
    if (metadata) {
      const url = new URL(metadata.url);
      url.searchParams.set('version', metadata.etag);
      // A cache entry for the previous HEAD may have been populated while that
      // version was propagating. Always request a fresh response on a retry.
      if (attempt) url.searchParams.set('read', randomBytes(8).toString('hex'));
      let response;
      // Blob's CDN compresses larger records and marks the transformed
      // representation's ETag weak. Conditional writes require a strong ETag.
      try { response = await read(url, { cache: 'no-store', headers: { 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(4500) }); }
      catch (error) {
        if (!(error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError')) throw error;
      }
      if (response?.ok) {
        const etag = response.headers.get('etag');
        if (!etag) throw new Error('Scheduler storage did not return a version.');
        // A concurrent write can legitimately change the version between HEAD
        // and GET. The GET's bytes and ETag describe one snapshot. Never pair
        // them with the earlier HEAD's ETag in a subsequent comparison.
        if (/^W\//i.test(etag)) {
          await response.body?.cancel();
        } else {
          const snapshot = { value: openRecord(path, await response.arrayBuffer()), etag };
          if (!latest || (snapshot.value.revision || 0) >= (latest.value.revision || 0)) latest = snapshot;
          if (etag === metadata.etag || attempt > 0) return latest;
        }
      } else if (response) {
        if (![404,408,429,500,502,503,504].includes(response.status)) throw new Error('Scheduler storage is unavailable.');
        await response.body?.cancel();
      }
    }
    if (attempt < 4) await delay(Math.min(1600, 100 * 2 ** attempt) + Math.floor(Math.random() * 100));
  }
  if (latest) return latest;
  throw new Error('Scheduler storage is temporarily unavailable.');
}

async function writeRecord(path, value, etag) {
  try {
    await put(path, sealRecord(path, value), {
      access: 'public', addRandomSuffix: false, contentType: 'application/octet-stream',
      cacheControlMaxAge: 60, allowOverwrite: Boolean(etag), ...(etag ? { ifMatch: etag } : {}),
    });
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

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { BlobNotFoundError, BlobPreconditionFailedError, head, list, put } from '@vercel/blob';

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

export async function readRecord(path) {
  for (let attempt = 0; attempt < 4; attempt++) {
    let metadata;
    try { metadata = await head(path); }
    catch (error) { if (error instanceof BlobNotFoundError) return { value: null, etag: null }; throw error; }
    const current = new URL(metadata.url);
    // Public stores reject the SDK's private-store cache=0 option. The
    // metadata read is authenticated; never trust bytes from a different version.
    current.searchParams.set('version', metadata.etag);
    const result = await fetch(current, { cache: 'no-store', signal: AbortSignal.timeout(8_000) });
    if (!result.ok) throw new Error('Scheduler storage is unavailable.');
    if (result.headers.get('etag') === metadata.etag) {
      return { value: openRecord(path, await result.arrayBuffer()), etag: metadata.etag };
    }
    await result.body?.cancel();
    await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
  }
  throw new Error('Scheduler storage changed during the read.');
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
    if (await store.writeRecord(path, result.value, etag)) return result.reply;
  }
  throw new Error('Concurrent scheduler update. Retry shortly.');
}

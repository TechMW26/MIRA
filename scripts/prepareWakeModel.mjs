import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const manifestPath = fileURLToPath(new URL('../public/models/mira-vosk-en-0.15.json', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export async function prepareWakeModel(manifestFile = manifestPath, fetchArchive = fetch) {
  const { archive, url, sha256 } = JSON.parse(await readFile(manifestFile, 'utf8'));
  const directory = dirname(manifestFile);
  const target = join(directory, archive);
  function verify(bytes) {
    if (digest(bytes) !== sha256) throw new Error(`Wake model checksum mismatch for ${archive}.`);
  }
  try {
    verify(await readFile(target));
    return;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetchArchive(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Wake model download failed (HTTP ${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  verify(bytes);
  const staging = await mkdtemp(join(directory, '.wake-download-'));
  try {
    const file = join(staging, archive);
    await writeFile(file, bytes);
    await rename(file, target);
  } finally { await rm(staging, { recursive: true, force: true }); }
}

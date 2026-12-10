import { canLoadCitedMedia, publicCitationUrl, referenceMediaItems } from './referenceMedia.js';
import { MEDIA_TARGET } from './publisherMedia.js';
import { declinesWebResearch, usesOnlyExistingSources } from './retrievalPolicy.js';

export const REFERENCE_DISCOVERY_VERSION = 1;
export const REFERENCE_RETRY_DELAY = 5 * 60_000;
const categories = { images: 'image', videos: 'video', articles: 'article' };

export function referenceShortfalls(media) {
  return Object.keys(categories).filter(key => referenceMediaItems(media?.[key], categories[key]).length < MEDIA_TARGET);
}

export function allowsReferenceLookup(message, question) {
  return canLoadCitedMedia(message) && message.referenceLookup !== 'off' && !message.clarification
    && !question?.privateTalio && !question?.talioSealed && !question?.workspaceHistory
    && !declinesWebResearch(question?.content)
    && !usesOnlyExistingSources(question?.content);
}

export function shouldDiscoverReferences(message, question, now = Date.now()) {
  if (!allowsReferenceLookup(message, question) || !referenceShortfalls(message.media).length) return false;
  const media = message.media;
  if (media?.discoveryVersion >= REFERENCE_DISCOVERY_VERSION || media?.discoveryRetryAt > now) return false;
  // Earlier research turns saved their public provenance in the gallery. An
  // arbitrary link in a draft or a pasted document is not an automatic lookup.
  return message.referenceLookup === 'public' || (Array.isArray(media?.articles) && media.articles.some(article => publicCitationUrl(article?.url)));
}

// Mounted galleries share two network slots. Repeated renders, retries, or a
// second view of the same revision join the in-flight promise.
export function createReferenceLookupQueue(signal) {
  const queued = [], byRevision = new Map();
  let active = 0;
  signal.addEventListener('abort', () => {
    for (const job of queued.splice(0)) job.reject(signal.reason);
    byRevision.clear();
  }, { once: true });
  function drain() {
    while (!signal.aborted && active < 2 && queued.length) {
      const job = queued.shift();
      active++;
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        job.viewSignal?.throwIfAborted();
        return job.execute();
      }).then(job.resolve, job.reject).finally(() => {
        active--;
        if (byRevision.get(job.key) === job) byRevision.delete(job.key);
        drain();
      });
    }
  }
  return (key, execute, viewSignal) => {
    if (signal.aborted || viewSignal?.aborted) return Promise.reject(signal.reason || viewSignal.reason);
    const existing = byRevision.get(key);
    if (existing && !existing.viewSignal?.aborted) return existing.result;
    const job = { key, execute, viewSignal };
    job.result = new Promise((resolve, reject) => { Object.assign(job, { resolve, reject }); });
    byRevision.set(key, job);
    queued.push(job);
    drain();
    return job.result;
  };
}

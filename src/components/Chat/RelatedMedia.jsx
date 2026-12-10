import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Play, ExternalLink, X, ImageIcon, Newspaper } from 'lucide-react';
import { extractCitedReferenceUrls, referenceMediaItems } from '../../services/referenceMedia.js';
import { allowsReferenceLookup, REFERENCE_RETRY_DELAY, referenceShortfalls, shouldDiscoverReferences } from '../../services/referenceDiscovery.js';

const sectionLabels = { video: 'Videos', image: 'Images', article: 'Articles and sources' };

function ReferenceImage({ src, alt, expanded = false }) {
  const [attempt, setAttempt] = useState(0);
  const proxy = `/api/image?url=${encodeURIComponent(src)}`;
  const direct = src.startsWith('https:');
  const options = src ? (direct ? [src, proxy] : [proxy]) : [];
  if (attempt >= options.length) {
    return expanded ? <p className="p-8 text-center text-sm text-white/80">Image preview unavailable.</p> : <ImageIcon aria-hidden="true" size={22} />;
  }
  return (
    <img src={options[attempt]} alt={alt} loading={expanded ? 'eager' : 'lazy'} referrerPolicy="no-referrer"
      onError={() => setAttempt(value => value + 1)}
      className={expanded ? 'max-h-[67dvh] max-w-full object-contain' : 'absolute inset-0 h-full w-full object-cover'} />
  );
}

function SourceLink({ href, children }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1.5 rounded text-sm underline underline-offset-4">
    {children}<ExternalLink size={13} aria-hidden="true" />
  </a>;
}

function Lightbox({ item, onClose }) {
  const dialog = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const player = item.player;
  return createPortal(
    <dialog ref={dialog} aria-label={item.title} onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}
      className="fixed inset-0 m-auto max-h-[94dvh] w-[min(52rem,94vw)] max-w-full overflow-auto rounded-2xl bg-zinc-950 p-0 text-white backdrop:bg-black/80">
      <div className="flex items-center justify-between gap-4 px-4 py-2">
        <span className="min-w-0 break-words text-sm font-medium">{item.title}</span>
        <button type="button" onClick={close} aria-label="Close preview" className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-white/10"><X size={19} /></button>
      </div>
      <div className="grid min-h-28 place-items-center bg-black">
        {item.kind === 'image' ? <ReferenceImage key={item.url} src={item.url} alt={item.title} expanded />
          : !failed && player?.type === 'iframe' ? (
            <iframe src={player.url} title={item.title} allow="encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen referrerPolicy="strict-origin-when-cross-origin" onError={() => setFailed(true)}
              className={player.platform === 'Instagram' ? 'h-[min(38rem,65dvh)] w-full max-w-[30rem] border-0' : 'aspect-video w-full border-0'} />
          ) : !failed && player?.type === 'video' ? (
            <video controls playsInline src={player.url} onError={() => setFailed(true)} className="max-h-[67dvh] max-w-full" />
          ) : <p className="p-6 text-center text-sm text-white/80">Open the source to watch this video.</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 px-4 py-2 text-white/85">
        <SourceLink href={item.sourceUrl}>{item.host}</SourceLink>
        {item.url !== item.sourceUrl && <SourceLink href={item.url}>{item.kind === 'image' ? 'Original image' : 'Open video'}</SourceLink>}
      </div>
    </dialog>, document.body,
  );
}

export default function RelatedMedia({ media }) {
  const [active, setActive] = useState(null);
  if (!media) return null;
  const sections = [
    ['video', referenceMediaItems(media.videos, 'video')],
    ['image', referenceMediaItems(media.images, 'image')],
    ['article', referenceMediaItems(media.articles, 'article')],
  ].filter(([, items]) => items.length);
  if (!sections.length) return null;
  return (
    <div className="not-prose mt-4 min-w-0 space-y-4">
      {sections.map(([kind, items]) => (
        <section key={kind} aria-label={sectionLabels[kind]}>
          <div className="mb-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>{sectionLabels[kind]} <span className="font-normal">({items.length})</span></div>
          <ul className="m-0 grid list-none gap-2 p-0" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${kind === 'article' ? '13rem' : '8.5rem'}), 1fr))` }}>
            {items.map(item => (
              <li key={item.key} className="m-0 min-w-0">
                {kind === 'article' ? (
                  <a href={item.url} target="_blank" rel="noopener noreferrer" className="flex h-full min-w-0 items-start gap-2 rounded-lg bg-white/5 p-2.5 hover:bg-white/10">
                    <Newspaper size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
                    <span className="min-w-0 text-xs"><span className="block truncate opacity-70">{item.host}</span><span className="line-clamp-2 font-medium">{item.title}</span></span>
                  </a>
                ) : (
                  <button type="button" aria-label={`Open ${kind}: ${item.title} (${item.host})`} onClick={() => setActive(item)}
                    className="block w-full overflow-hidden rounded-lg bg-white/5 text-left hover:bg-white/10 focus-visible:outline focus-visible:outline-2">
                    <span className="relative grid aspect-video w-full place-items-center overflow-hidden bg-black/30">
                      {item.thumbnail ? <ReferenceImage key={item.thumbnail} src={item.thumbnail} alt="" /> : kind === 'image' ? <ImageIcon size={22} aria-hidden="true" /> : null}
                      {kind === 'video' && <span className="absolute grid h-8 w-8 place-items-center rounded-full bg-black/65 text-white"><Play size={14} fill="currentColor" aria-hidden="true" /></span>}
                    </span>
                    <span className="block px-2 py-1.5 text-xs"><span className="block truncate font-medium">{item.title}</span><span className="block truncate opacity-70">{item.player?.platform && `${item.player.platform} · `}{item.host}</span></span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {active && <Lightbox item={active} onClose={() => setActive(null)} />}
    </div>
  );
}

export function MessageReferenceMedia({ message, precedingMessage, isLatest, onLoadReferenceMedia }) {
  const [urls, setUrls] = useState([]);
  const [status, setStatus] = useState('idle');
  const [retryPass, setRetryPass] = useState(0);
  const [online, setOnline] = useState(() => globalThis.navigator?.onLine !== false);
  const [visible, setVisible] = useState(false);
  const element = useRef(null);
  const request = useRef(null);
  const attempted = useRef(false);
  const media = message.media;
  const shortfalls = referenceShortfalls(media);
  const eligible = Boolean(onLoadReferenceMedia && message.id && shortfalls.length && allowsReferenceLookup(message, precedingMessage));
  const articleUrls = JSON.stringify(Array.isArray(media?.articles) ? media.articles.map(article => article?.url) : []);
  const auto = eligible && shouldDiscoverReferences(message, precedingMessage);

  useEffect(() => {
    let current = true;
    if (eligible) {
      // Depend only on citation inputs. Live database snapshots replace the
      // enclosing message object even when its text and links are unchanged.
      const source = { role: 'assistant', content: message.content, media: { articles: JSON.parse(articleUrls).map(url => ({ url })) } };
      extractCitedReferenceUrls(source).then(result => { if (current) setUrls(result); }).catch(() => {});
    }
    return () => { current = false; };
  }, [eligible, message.content, articleUrls]);

  useEffect(() => {
    if (!eligible || !urls.length) return;
    setOnline(navigator.onLine !== false);
    const reconnect = () => { attempted.current = false; setStatus('idle'); setOnline(true); };
    const disconnect = () => { request.current?.abort(); request.current = null; setOnline(false); };
    window.addEventListener('online', reconnect);
    window.addEventListener('offline', disconnect);
    return () => {
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', disconnect);
    };
  }, [eligible, urls.length]);

  useEffect(() => {
    if (!eligible || !urls.length || isLatest || visible || !element.current) return;
    if (typeof IntersectionObserver !== 'function') { setVisible(true); return; }
    // A long reopened chat searches its visible research turns first. Older
    // galleries start as the reader reaches them, without a click.
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '240px' });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [eligible, urls.length, isLatest, visible]);

  useEffect(() => () => { request.current?.abort(); request.current = null; }, [eligible, onLoadReferenceMedia, message.content]);

  const load = useCallback(async (automatic) => {
    if (!eligible || !online || !urls.length || request.current || (automatic && attempted.current)) return;
    attempted.current = true;
    const controller = new AbortController();
    request.current = controller;
    setStatus('loading');
    try {
      const updated = await onLoadReferenceMedia(message.id, urls, { automatic, signal: controller.signal });
      if (!controller.signal.aborted) setStatus(updated?.discoveryRetryAt > Date.now() ? 'error' : 'done');
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error?.name === 'AbortError' ? 'idle' : 'error');
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [eligible, online, urls, onLoadReferenceMedia, message.id]);

  useEffect(() => {
    if (auto && (isLatest || visible)) void load(true);
  }, [auto, isLatest, visible, load, retryPass]);

  // If the provider was temporarily unavailable, retry once while the reader
  // stays here. The saved retry time also applies when this chat is reopened.
  useEffect(() => {
    if (!online || !eligible || !(isLatest || visible) || retryPass || media?.discoveryVersion) return;
    if (!media?.discoveryRetryAt && status !== 'error') return;
    const delay = media?.discoveryRetryAt ? Math.max(0, media.discoveryRetryAt - Date.now()) : REFERENCE_RETRY_DELAY;
    const timer = setTimeout(() => { attempted.current = false; setRetryPass(1); }, delay + 1);
    return () => clearTimeout(timer);
  }, [online, eligible, isLatest, visible, media?.discoveryVersion, media?.discoveryRetryAt, status, retryPass]);

  const loading = online && status === 'loading';
  const incomplete = status === 'error' || Boolean(media?.discoveryRetryAt);
  const finished = Boolean(media?.discoveryVersion) || status === 'done';
  return (
    <div ref={element}>
      <RelatedMedia media={media} />
      {eligible && urls.length > 0 && (
        <div className="not-prose mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
          {loading ? <p role="status">Finding photos, videos and sources…</p>
            : !online ? <p role="status">Reference search is offline.</p>
            : incomplete ? <p role="status">Some reference sources could not be reached.</p>
            : finished ? <p role="status">Found {shortfalls.map(kind => `${referenceMediaItems(media?.[kind], kind.slice(0, -1)).length} ${kind}`).join(', ')} from the available sources.</p> : null}
          {!loading && online && (!auto || attempted.current) && (
            <button type="button" onClick={() => load(false)}
              className="inline-flex min-h-9 items-center gap-1.5 rounded px-1 font-medium underline underline-offset-4 hover:opacity-85">
              <ImageIcon aria-hidden="true" size={14} />
              {incomplete ? 'Retry reference search' : finished ? 'Search again' : 'Load reference media'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

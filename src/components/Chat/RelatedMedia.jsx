import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Play, ExternalLink, X, ImageIcon, Newspaper } from 'lucide-react';
import { canLoadCitedMedia, extractCitedReferenceUrls, referenceMediaItems } from '../../services/referenceMedia.js';
import { MEDIA_TARGET } from '../../services/publisherMedia.js';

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

// Saved answers can acquire previews on demand without replaying the conversation.
export function MessageReferenceMedia({ message, onLoadReferenceMedia }) {
  const saved = message.media;
  const [citationUrls, setCitationUrls] = useState([]);
  const [lookup, setLookup] = useState({ status: 'idle' });
  const inFlight = useRef(false);
  const media = lookup.media || saved;
  const categories = ['images', 'videos', 'articles'];
  const shortfalls = categories.filter(kind => (media?.[kind]?.length || 0) < MEDIA_TARGET);
  const hasReferences = categories.some(kind => media?.[kind]?.length);
  const eligible = Boolean(onLoadReferenceMedia && message.id && canLoadCitedMedia(message) && shortfalls.length);
  const requestVersion = useRef(0);
  useEffect(() => {
    inFlight.current = false;
    setLookup({ status: 'idle' });
    return () => { requestVersion.current++; };
  }, [message.id, message.content]);
  useEffect(() => {
    let current = true;
    setCitationUrls([]);
    if (eligible) {
      extractCitedReferenceUrls(message).then(urls => {
        if (current) setCitationUrls(urls);
      }).catch(() => {});
    }
    return () => { current = false; };
  }, [eligible, message.id, message.content, saved]);

  async function load() {
    if (!eligible || !citationUrls.length || inFlight.current) return;
    const version = requestVersion.current;
    inFlight.current = true;
    setLookup({ status: 'loading' });
    try {
      const updated = await onLoadReferenceMedia(message.id, citationUrls);
      if (version === requestVersion.current) setLookup({ media: updated, status: 'loaded' });
    } catch {
      if (version === requestVersion.current) setLookup({ status: 'error' });
    } finally {
      if (version === requestVersion.current) inFlight.current = false;
    }
  }
  return (
    <>
      <RelatedMedia media={media} />
      {eligible && citationUrls.length > 0 && (
        <div className="not-prose mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
          {(lookup.status === 'loaded' || media?.galleryVersion === 2) && (
            <p role="status">The sources yielded {shortfalls.map(kind => `${media?.[kind]?.length || 0} ${media?.[kind]?.length === 1 ? kind.slice(0, -1) : kind}`).join(', ')}.</p>
          )}
          {lookup.status === 'error' && <span role="status">The cited media could not be loaded. </span>}
          <button type="button" onClick={load} disabled={lookup.status === 'loading'}
            className="inline-flex min-h-9 items-center gap-1.5 rounded px-1 font-medium underline underline-offset-4 hover:opacity-85">
            <ImageIcon aria-hidden="true" size={14} />
            {lookup.status === 'loading' ? 'Loading reference media…' : lookup.status === 'error' ? 'Retry media lookup' : hasReferences ? 'Find more references' : 'Load reference media'}
          </button>
        </div>
      )}
    </>
  );
}

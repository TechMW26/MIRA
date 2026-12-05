import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import { normalizeLocalPreviewUrl } from '../../services/localPreview.js';

export default function WorkspaceBrowser({ initialUrl, onClose, agentActive = false }) {
  const [input, setInput] = useState(initialUrl || 'http://localhost:3000');
  const [url, setUrl] = useState(normalizeLocalPreviewUrl(initialUrl) || '');
  const [frameKey, setFrameKey] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    const next = normalizeLocalPreviewUrl(initialUrl);
    if (!next) return;
    setInput(next);
    setUrl(next);
    setFrameKey((current) => current + 1);
  }, [initialUrl]);

  function navigate(event) {
    event?.preventDefault();
    const next = normalizeLocalPreviewUrl(input);
    if (!next) {
      setError('Only localhost and loopback HTTP links can open inside the workspace browser.');
      return;
    }
    setError('');
    setUrl(next);
    setInput(next);
    setFrameKey((current) => current + 1);
  }

  return (
    <section className="desktop-local-browser" aria-label="Local application preview">
      <form className="desktop-browser-toolbar" onSubmit={navigate}>
        <span className="desktop-browser-dot" aria-hidden="true" />
        <input value={input} onChange={(event) => setInput(event.target.value)} aria-label="Local preview URL" placeholder="http://localhost:3000" />
        <button type="submit">Open</button>
        <button type="button" onClick={() => setFrameKey((current) => current + 1)} disabled={!url} aria-label="Reload preview"><RefreshCw size={14} /></button>
        <a href={url || '#'} target="_blank" rel="noreferrer" aria-label="Open preview externally"><ExternalLink size={14} /></a>
        <button type="button" onClick={onClose} aria-label="Close local preview"><X size={14} /></button>
      </form>
      {error && <p className="desktop-browser-error" role="alert">{error}</p>}
      <div className="desktop-browser-viewport">
        {url ? (
          window.miraDesktop?.bridgeVersion >= 5 ? (
            <webview
              key={`${url}:${frameKey}`}
              src={url}
              title={`Local preview: ${url}`}
              partition="mira-local-preview"
            />
          ) : (
            <iframe
              key={`${url}:${frameKey}`}
              src={url}
              title={`Local preview: ${url}`}
              sandbox="allow-downloads allow-forms allow-modals allow-popups allow-same-origin allow-scripts"
              referrerPolicy="no-referrer"
            />
          )
        ) : (
          <div className="desktop-preview-empty">Start a local development server, then open its terminal link here.</div>
        )}
        {agentActive && (
          <div className="desktop-browser-agent-indicator" aria-hidden="true" />
        )}
      </div>
    </section>
  );
}

import { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { canPreviewCode, combineWebArtifacts, extractCodeArtifacts } from '../../services/codeArtifacts.js';
import { X, RefreshCw, Download, Code2, Eye, Copy, Check, Maximize2 } from 'lucide-react';

function buildPreviewHtml(artifact) {
  if (artifact.type === 'html') {
    if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(artifact.code)) return artifact.code;
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:system-ui,sans-serif;margin:16px;}</style></head><body>${artifact.code}</body></html>`;
  }
  if (artifact.type === 'svg') {
    return `<!DOCTYPE html><html><head><style>body{display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;}\n${artifact.css || ''}</style></head><body>${artifact.code}</body></html>`;
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><script src="https://unpkg.com/react@18/umd/react.development.js"></script><script src="https://unpkg.com/react-dom@18/umd/react-dom.development.js"></script><script src="https://unpkg.com/@babel/standalone/babel.min.js"></script><style>body{font-family:system-ui,sans-serif;margin:16px;}\n${artifact.css || ''}</style></head><body><div id="root"></div><script type="text/babel">${artifact.code}\nconst rootEl = document.getElementById('root');\nconst root = ReactDOM.createRoot(rootEl);\ntry { root.render(React.createElement(typeof App !== 'undefined' ? App : 'div', null, 'Component loaded')); } catch(e) { rootEl.innerHTML = '<pre style="color:red">'+e.message+'</pre>'; }</script></body></html>`;
}

export default function CanvasPanel({ messages = [], onClose }) {
  const [tab, setTab] = useState('preview');
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [selection, setSelection] = useState(null);
  const result = useMemo(() => {
    function find(role) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message?.role !== role) continue;
        const snippets = extractCodeArtifacts(message.content);
        if (!snippets.length) continue;
        const combined = combineWebArtifacts(snippets);
        const artifacts = combined ? [combined, ...snippets] : snippets;
        const previewIndex = artifacts.findIndex(item => canPreviewCode(item.type));
        return { key: message.id || i, streaming: Boolean(message.isStreaming), artifacts, defaultIndex: previewIndex >= 0 ? previewIndex : artifacts.length - 1 };
      }
      return null;
    }
    return find('assistant') || find('user');
  }, [messages]);
  const index = selection?.key === result?.key && result?.artifacts[selection?.index] ? selection.index : result?.defaultIndex;
  const artifact = result?.artifacts[index];
  const canPreview = artifact && !result.streaming && canPreviewCode(artifact.type);
  const previewHtml = useMemo(() => {
    if (!canPreview) return null;
    const css = result.artifacts.filter(item => item.type === 'css').map(item => item.code).join('\n\n');
    return buildPreviewHtml({ ...artifact, css });
  }, [canPreview, artifact, result]);
  const effectiveTab = canPreview ? tab : 'code';

  function handleCopy() {
    if (artifact) {
      navigator.clipboard.writeText(artifact.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  function handleDownload() {
    if (!artifact) return;
    const blob = new Blob([artifact.code], { type: 'text/plain' });
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = artifact.filename || `mira-artifact.${artifact.extension}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  }

  const content = (
    <div className={`flex flex-col ${fullscreen ? 'fixed inset-0 z-[300]' : 'h-full w-full'}`}
      style={fullscreen ? { background: 'var(--bg-primary)' } : undefined}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 flex-shrink-0" style={{ borderBottom: '1px solid var(--border)' }}>
        <Code2 size={13} style={{ color: 'var(--accent)' }} />
        <span className="text-xs font-semibold flex-1" style={{ color: 'var(--text-primary)' }}>
          Canvas {artifact ? `- ${artifact.type.toUpperCase()}` : ''}
        </span>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
          {result?.artifacts.length > 1 && (
            <select aria-label="Code artifact" value={index} onChange={event => setSelection({ key: result.key, index: Number(event.target.value) })}
              className="min-w-0 max-w-36 rounded bg-zinc-900 px-1 py-1 text-xs text-white">
              {result.artifacts.map((item, i) => <option key={i} value={i}>{item.filename || `${i + 1}. ${item.type.toUpperCase()}`}</option>)}
            </select>
          )}
          {canPreview && (
            <button onClick={() => setTab(current => current === 'preview' ? 'code' : 'preview')}
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] transition-all hover:opacity-80"
              style={{ background: 'var(--hover-bg)', color: 'var(--text-secondary)' }}>
              {tab === 'preview' ? <><Code2 size={10} /> Code</> : <><Eye size={10} /> Preview</>}
            </button>
          )}
          {artifact && <>
            <button aria-label="Copy artifact code" onClick={handleCopy} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--text-tertiary)' }}>
              {copied ? <Check size={12} style={{ color: '#10b981' }} /> : <Copy size={12} />}
            </button>
            <button aria-label="Download artifact" onClick={handleDownload} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--text-tertiary)' }}>
              <Download size={12} />
            </button>
            {canPreview && (
              <button aria-label="Reload preview" onClick={() => setReloadKey(key => key + 1)}
                className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--text-tertiary)' }}>
                <RefreshCw size={12} />
              </button>
            )}
          </>}
          <button aria-label="Toggle full screen" aria-pressed={fullscreen} onClick={() => setFullscreen(value => !value)} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--text-tertiary)' }}>
            <Maximize2 size={12} />
          </button>
          <button aria-label="Close canvas" onClick={onClose} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--text-tertiary)' }}>
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-hidden">
        {!artifact ? (
          <div className="flex flex-col items-center justify-center h-full gap-3 p-6 text-center">
            <Code2 size={32} style={{ color: 'var(--text-tertiary)', opacity: 0.4 }} />
            <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>No artifact yet</p>
            <p className="text-xs max-w-xs" style={{ color: 'var(--text-tertiary)' }}>
              Ask MIRA to build something like an HTML page, a React component, or an SVG logo.
            </p>
          </div>
        ) : effectiveTab === 'preview' ? (
          <iframe
            key={reloadKey}
            srcDoc={previewHtml || ''}
            className="w-full h-full border-0"
            title="Canvas Preview"
            sandbox="allow-scripts allow-forms allow-popups"
          />
        ) : (
          <pre className="p-4 text-xs overflow-auto h-full whitespace-pre-wrap break-words" style={{ color: 'var(--text-primary)', fontFamily: 'monospace' }}>
            {artifact.code}
          </pre>
        )}
      </div>
    </div>
  );
  return fullscreen ? createPortal(content, document.body) : content;
}

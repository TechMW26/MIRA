(() => {
  if (!/^https?:$/.test(location.protocol)) return;

  // Older HTML resolves a relative entry module below /chat/assets. Vercel
  // serves this file there. The normal bootstrap is a classic head script.
  const legacyEntry = !document.currentScript;
  const retryKey = 'mira-last-asset-recovery';
  let recovering = false;

  async function refresh() {
    if (recovering) return;
    recovering = true;
    try {
      const worker = await navigator.serviceWorker?.getRegistration();
      if (worker) {
        // A broken entry cannot register the current worker. Bypass its cached
        // shell for this navigation while preserving chat, auth and app caches.
        if (!document.getElementById('root')?.hasChildNodes() && new URL(worker.active?.scriptURL || location.href).pathname === '/sw.js') {
          await worker.unregister();
        } else {
          await worker.update();
        }
      }
    } catch {
      // The document can still refresh if workers are unavailable.
    } finally {
      location.reload();
    }
  }

  function report(failedEntry = false) {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => report(failedEntry), { once: true });
      return;
    }
    if (failedEntry && navigator.onLine && !document.getElementById('root')?.hasChildNodes()) {
      try {
        if (Date.now() - Number(sessionStorage.getItem(retryKey) || 0) > 300000) {
          sessionStorage.setItem(retryKey, String(Date.now()));
          void refresh();
          return;
        }
      } catch { /* Retry manually when storage is unavailable. */ }
    }
    if (recovering || document.getElementById('mira-asset-notice')) return;
    const notice = document.createElement('aside');
    notice.id = 'mira-asset-notice';
    notice.setAttribute('role', 'status');
    notice.style.cssText = 'position:fixed;z-index:1000;top:8px;left:50%;transform:translateX(-50%);width:max-content;max-width:92vw;padding:10px 14px;background:#191919;color:#fff;border-radius:8px;font:14px system-ui';
    notice.append('Part of MIRA could not load. ');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Refresh page';
    button.style.cssText = 'font:inherit;color:inherit;text-decoration:underline;cursor:pointer';
    button.addEventListener('click', refresh);
    notice.append(button);
    document.body.append(notice);
  }

  function isAppAsset(value) {
    try {
      const url = new URL(value, location.href);
      return url.origin === location.origin && /^\/assets\/[^/]+-[\w-]+\.(?:css|js)$/.test(url.pathname);
    } catch { return false; }
  }

  window.addEventListener('error', event => {
    const target = event.target;
    if (target?.tagName === 'SCRIPT' && isAppAsset(target.src)) {
      report(target.type === 'module' && /^\/assets\/index-[\w-]+\.js$/.test(new URL(target.src).pathname));
    } else if (target?.tagName === 'LINK' && ['stylesheet', 'modulepreload'].includes(target.rel) && isAppAsset(target.href)) {
      report();
    }
  }, true);
  window.addEventListener('vite:preloadError', event => {
    const message = String(event.payload?.message || '');
    if (/Unable to preload CSS|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(message)) report();
  });
  if (legacyEntry) report(true);
})();

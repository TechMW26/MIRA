import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('production assets use a root base so nested chat routes can reload', () => {
  const viteConfig = readFileSync(new URL('../../vite.config.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const vercelConfig = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  assert.match(viteConfig, /base:\s*['"]\/['"]/);
  assert.doesNotMatch(viteConfig, /base:\s*['"]\.\/['"]/);
  assert.match(html, /href="\/manifest\.webmanifest"/);
  assert.match(html, /src="\/src\/main\.jsx"/);
  assert.match(viteConfig, /cacheId:\s*['"]mira-v3['"]/);
  assert.match(viteConfig, /importScripts:\s*\[['"]\/pwa-cache-reset-v3\.js['"]\]/);
  assert.match(packageJson.scripts['desktop:build'], /vite build --base=\.\//);
  assert.match(packageJson.scripts['desktop:pack'], /vite build --base=\.\//);
  const pages = vercelConfig.rewrites.filter(rule => rule.destination === '/index.html').map(rule => rule.source);
  assert.deepEqual(pages, ['/auth', '/voice', '/chat/:chatId', '/project/:projectId', '/project/:projectId/chat/:chatId']);
  assert.ok(vercelConfig.rewrites.filter(rule => rule.destination === '/asset-recovery-v3.js').every(rule => rule.source.endsWith('.js')));
  assert.match(html, /<script src="%BASE_URL%asset-recovery-v3.js">/);
});

const recovery = readFileSync(new URL('../../public/asset-recovery-v3.js', import.meta.url), 'utf8');

function openPage({ mounted = false, legacy = false, storage = new Map() } = {}) {
  const listeners = {};
  const elements = new Map();
  let reloads = 0;
  const context = {
    URL, Date,
    location: { href: 'https://mira.example/chat/chat-123?tab=1#reply', origin: 'https://mira.example', protocol: 'https:', reload: () => reloads++ },
    navigator: { onLine: true },
    sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    window: { addEventListener: (type, callback) => { listeners[type] = callback; } },
    document: {
      currentScript: legacy ? null : {},
      body: { append: el => elements.set(el.id, el) },
      createElement: () => ({
        children: [], append(child) { this.children.push(child); }, setAttribute() {},
        style: {}, addEventListener(type, handler) { this[type] = handler; },
      }),
      getElementById: id => id === 'root' ? { hasChildNodes: () => mounted } : elements.get(id),
    },
  };
  runInNewContext(recovery, context);
  return { listeners, get reloads() { return reloads; }, get notice() { return elements.get('mira-asset-notice'); } };
}

test('a missing MIRA stylesheet leaves a running chat in place and offers one explicit refresh', async () => {
  const page = openPage({ mounted: true });
  const error = href => page.listeners.error({ target: { tagName: 'LINK', rel: 'stylesheet', href } });
  error('chrome-extension://other/assets/index-blah.css');
  error('https://example.com/assets/index-123.css');
  assert.equal(page.notice, undefined);
  error('https://mira.example/assets/index-DXNW48YY.css');
  const notice = page.notice;
  assert.ok(notice);
  page.listeners['vite:preloadError']({ payload: new Error('Unable to preload CSS for /assets/index-DXNW48YY.css') });
  assert.equal(page.notice, notice);
  assert.equal(page.reloads, 0);
  await notice.children[1].click();
  assert.equal(page.reloads, 1);
});

test('a broken legacy or current entry retries once, then presents recovery without a reload loop', async () => {
  const storage = new Map();
  const legacy = openPage({ legacy: true, storage });
  await Promise.resolve();
  assert.equal(legacy.reloads, 1);
  const next = openPage({ storage });
  next.listeners.error({ target: { tagName: 'SCRIPT', type: 'module', src: 'https://mira.example/assets/index-DPftxqCD.js' } });
  assert.equal(next.reloads, 0);
  assert.ok(next.notice);
});

test('worker activation preserves open chats and unrelated caches', async () => {
  const worker = readFileSync(new URL('../../public/pwa-cache-reset-v3.js', import.meta.url), 'utf8');
  const deleted = [];
  let activation;
  let claimCount = 0;
  runInNewContext(worker, {
    self: { addEventListener(type, cb) { if (type === 'activate') activation = cb; }, clients: { async claim() { claimCount++; } } },
    caches: { keys: async () => ['mira-v2-precache', 'mira-v3-precache', 'other-app'], delete: async key => deleted.push(key) },
  });
  let finished;
  activation({ waitUntil(work) { finished = work; } });
  await finished;
  assert.equal(claimCount, 1);
  assert.deepEqual(deleted, ['mira-v2-precache']);
});

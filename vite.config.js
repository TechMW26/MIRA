import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { voskWakeWorker } from './scripts/voskWakeWorker.mjs';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // The web app uses BrowserRouter and must be reloadable from nested chat
  // routes. A relative base makes Vite emit ./assets links, which browsers
  // resolve below /project/:id/chat/:id and replace JavaScript with the SPA
  // fallback HTML. Electron packaging explicitly overrides this with
  // `vite build --base=./` because file:// assets must remain relative.
  base: '/',
  plugins: [
    react(),
    voskWakeWorker(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: [
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-512-maskable.png',
        'icons/apple-touch-icon.png',
      ],
      manifest: false,
      workbox: {
        cacheId: 'mira-v3',
        globIgnores: ['**/audio/mira-wake-worker-*.js', '**/node_modules/**/*', '**/sw.js', '**/workbox-*.js'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        importScripts: ['/pwa-cache-reset-v3.js'],
        navigateFallbackAllowlist: [/^\/(?:auth|voice|chat\/[^/?]+|project\/[^/?]+(?:\/chat\/[^/?]+)?)?\/?(?:\?.*)?$/],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  build: {
    chunkSizeWarningLimit: 3000,
  },
  server: {
    port: 3000,
    proxy: {
      '/api/chat': {
        target: 'http://localhost:3002',
        changeOrigin: true,
        // Streaming hygiene: never buffer, never time out mid-stream, and
        // forward chunks the moment the upstream emits them so model tokens
        // hit the browser with no intermediate hold-up.
        ws: false,
        proxyTimeout: 0,
        timeout: 0,
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            try {
              proxyRes.headers['x-accel-buffering'] = 'no';
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
            } catch { /* ignore */ }
            try { proxyRes.socket?.setNoDelay?.(true); } catch { /* ignore */ }
          });
          proxy.on('proxyReq', (proxyReq) => {
            try { proxyReq.setNoDelay?.(true); } catch { /* ignore */ }
          });
        },
      },
      '/api/auth': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/talio-link': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/analyze': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/analyse': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/health': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/search': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/search-query': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/browser-mcp': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/crawl': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/code-assist': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/voice-health': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/voice-agent': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/voice-speech': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/voice-transcribe': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/voice-chat': {
        target: 'http://localhost:3002',
        changeOrigin: true,
        proxyTimeout: 0,
        timeout: 0,
      },
      '/api/image': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/generate-image': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/generate-video': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/media': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/learning': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/run-learning': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/schedules': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/run-schedules': { target: 'http://localhost:3002', changeOrigin: true },
      '/api/cleanup-media': { target: 'http://localhost:3002', changeOrigin: true },
    },
  },
});

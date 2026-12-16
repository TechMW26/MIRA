import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { prepareWakeModel } from './prepareWakeModel.mjs';

const require = createRequire(import.meta.url);
const workerPath = 'audio/mira-wake-worker-0.0.8.js';
// The pinned Vosk release embeds its WASM worker as a blob. A standalone worker
// can use its own CSP for Emscripten's bindings without allowing eval in MIRA.
export const wakeWorkerPolicy = "default-src 'none'; script-src 'unsafe-eval'; connect-src 'self' data:";

export function voskWakeWorker() {
  let worker;
  function source() {
    if (worker) return worker;
    const bundle = readFileSync(require.resolve('vosk-browser'), 'utf8');
    const match = bundle.match(/var WorkerFactory = createBase64WorkerFactory\('([A-Za-z0-9+/=]+)'/);
    if (!match) throw new Error('Vosk worker format changed. Verify the wake model adapter.');
    worker = Buffer.from(match[1], 'base64');
    return worker;
  }
  return {
    name: 'mira-local-wake-worker',
    async configResolved() { await prepareWakeModel(); },
    configureServer(server) {
      server.middlewares.use(`/${workerPath}`, (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript');
        res.setHeader('Content-Security-Policy', wakeWorkerPolicy);
        res.end(source());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: workerPath, source: source() });
    },
  };
}

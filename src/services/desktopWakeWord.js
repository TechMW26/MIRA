import { primeMiraAudio, confirmMiraAudio, prepareMiraAudioCapture, createMiraAudioCapture } from './microphoneCapture.js';

const MODEL_URL = '/models/mira-vosk-en-0.15.tar.gz';
const WORKER_URL = '/audio/mira-wake-worker-0.0.8.js';

export function isHeyMira(result) {
  const words = result?.result;
  if (!Array.isArray(words) || words.length !== 2) return false;
  const [hey, mira] = words;
  return [hey, mira].every((word, index) => word?.word?.toLowerCase() === ['hey', 'mira'][index]
    && Number.isFinite(word.conf) && word.conf >= 0.97 && word.conf <= 1
    && Number.isFinite(word.start) && Number.isFinite(word.end)
    && word.start >= 0 && word.end - word.start >= 0.09 && word.end - word.start <= 1.2)
    && mira.start >= hey.end - 0.02 && mira.end - hey.start <= 1.8;
}

export async function startWakeRecognition({ signal, onWake, onError }) {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext || !navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access is unavailable on this device.');
  signal.throwIfAborted();
  const context = new AudioContext();
  let stream, worker, processor, source, timer, closed = false;
  const stop = () => {
    if (closed) return;
    closed = true;
    stream?.getTracks().forEach(track => track.stop());
    source?.disconnect();
    processor?.close();
    worker?.terminate();
    void context.close().catch(() => {});
    signal.removeEventListener('abort', stop);
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    // Begin resume during the enable gesture. Some devices need capture
    // permission before the audio context will actually start running.
    void primeMiraAudio(context);
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false });
    if (closed) { stream.getTracks().forEach(track => track.stop()); signal.throwIfAborted(); }
    stream.getAudioTracks()[0].addEventListener('ended', () => { if (!closed) onError(new Error('The microphone was disconnected.')); }, { once: true });
    await confirmMiraAudio(context, signal);
    signal.throwIfAborted();
    worker = new Worker(WORKER_URL);
    const recognizerId = 'mira-wake';
    await new Promise((resolve, reject) => {
      const cancel = () => { clearTimeout(timer); reject(signal.reason); };
      const fail = () => reject(new Error('MIRA could not prepare the local wake model.'));
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); };
      signal.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => { cleanup(); fail(); }, 90000);
      worker.onerror = () => { cleanup(); fail(); };
      worker.onmessage = ({ data }) => {
        if (data.event === 'error' || (data.event === 'load' && !data.result)) { cleanup(); fail(); }
        if (data.event === 'load' && data.result) {
          worker.postMessage({ action: 'create', recognizerId, sampleRate: context.sampleRate, grammar: JSON.stringify(['hey mira', '[unk]']) });
          worker.postMessage({ action: 'set', recognizerId, key: 'words', value: true });
          cleanup(); resolve();
        }
      };
      worker.postMessage({ action: 'set', key: 'logLevel', value: -1 });
      worker.postMessage({ action: 'load', modelUrl: MODEL_URL });
    });
    signal.throwIfAborted();
    worker.onerror = () => { if (!closed) onError(new Error('Local wake recognition stopped.')); };
    worker.onmessage = ({ data }) => {
      if (closed || !data) return;
      if (data.event === 'error') onError(new Error('Local wake recognition stopped.'));
      if (data.event === 'result' && data.recognizerId === recognizerId && isHeyMira(data.result)) onWake();
    };
    const sendSamples = samples => {
      if (closed) return;
      const data = samples.map(value => value * 0x8000);
      worker.postMessage({ action: 'audioChunk', recognizerId, data, sampleRate: context.sampleRate }, [data.buffer]);
    };
    const useWorklet = await prepareMiraAudioCapture(context);
    signal.throwIfAborted();
    processor = createMiraAudioCapture(context, useWorklet, sendSamples);
    source = context.createMediaStreamSource(stream);
    source.connect(processor.node);
    processor.node.connect(context.destination);
  } catch (error) { stop(); throw error; }
}

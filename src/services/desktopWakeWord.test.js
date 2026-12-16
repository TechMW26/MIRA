import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isHeyMira } from './desktopWakeWord.js';
import { createWakeController } from './desktopWakeController.js';
import { prepareWakeModel } from '../../scripts/prepareWakeModel.mjs';
import { isMiraPlaybackEcho } from './voiceEcho.js';

const words = [{ word: 'hey', start: 2.1, end: 2.28, conf: 1 }, { word: 'mira', start: 2.28, end: 2.64, conf: 1 }];

test('only a complete, confident, isolated Hey MIRA activates wake', () => {
  assert.equal(isHeyMira({ result: words }), true);
  for (const result of [{ partial: 'hey mira' }, { result: [words[1]] }, { result: [...words, words[0]] },
    { result: [words[0], { ...words[1], word: 'mirror' }] }, { result: [words[0], { ...words[1], conf: 0.93 }] },
    { result: [words[0], { ...words[1], end: 6 }] }, { result: [{ ...words[0], start: -1 }, words[1]] }]) {
    assert.equal(isHeyMira(result), false);
  }
});

test('wake consent is per owner and stopping releases pending and active recognition', async () => {
  const stored = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => stored.get(k), setItem: (k, v) => stored.set(k, v) } });
  try {
    const runs = [], wakeSignals = [];
    const controller = createWakeController(config => { runs.push(config); return Promise.resolve(); });
    const detach = controller.attach('a', () => wakeSignals.push(runs.at(-1).signal.aborted), false);
    assert.equal(runs.length, 0);
    controller.enable(true); controller.suspend(false); await Promise.resolve();
    assert.equal(runs.length, 1);
    runs[0].onWake(); runs[0].onWake();
    assert.deepEqual(wakeSignals, [true]);
    assert.equal(controller.getSnapshot().status, 'paused');
    controller.suspend(false); assert.equal(runs.length, 2);
    detach(); assert.equal(runs[1].signal.aborted, true);
    controller.attach('b', () => assert.fail(), false); assert.equal(runs.length, 2);
    controller.attach('a', () => {}, true); assert.equal(runs.length, 2);
    controller.suspend(false); assert.equal(runs.length, 3);
    runs[1].onError(new Error('old session')); await Promise.resolve();
    assert.equal(controller.getSnapshot().status, 'listening');
    controller.enable(false); assert.equal(runs[2].signal.aborted, true);
    assert.equal(stored.get('mira_wake_enabled:a'), 'false');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});

test('the wake archive is downloaded once and both downloaded and cached bytes must match', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mira-wake-test-'));
  try {
    const file = join(dir, 'manifest.json'), body = 'fixture model';
    await writeFile(file, JSON.stringify({ archive: 'model.tar.gz', url: 'https://example.invalid/model', sha256: createHash('sha256').update(body).digest('hex') }));
    await assert.rejects(prepareWakeModel(file, async () => new Response('bad')), /checksum/);
    await prepareWakeModel(file, async () => new Response(body));
    assert.equal(await readFile(join(dir, 'model.tar.gz'), 'utf8'), body);
    await prepareWakeModel(file, () => assert.fail('cached model should not be downloaded'));
    await writeFile(join(dir, 'model.tar.gz'), 'bad');
    await assert.rejects(prepareWakeModel(file, () => assert.fail()), /checksum/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('matching speaker echo is recognized while unrelated speech and short interruptions remain usable', () => {
  const spoken = 'I found the appointment on Tuesday morning.';
  assert.equal(isMiraPlaybackEcho('the appointment on Tuesday morning', spoken), true);
  assert.equal(isMiraPlaybackEcho('the appointment on Tuesdee morning', spoken), true);
  assert.equal(isMiraPlaybackEcho('stop', spoken), false);
  assert.equal(isMiraPlaybackEcho('Please check tomorrow too', spoken), false);
});

test('only distinct committed speech starts the chat path, with barge-in and stale turn suppression', async () => {
  const { createDesktopVoiceTurns } = await import('./desktopVoiceTurns.js');
  const controller = new AbortController();
  const turns = [], partials = [], statuses = [];
  let interrupts = 0;
  const flow = createDesktopVoiceTurns({ signal: controller.signal, onInterrupt: () => { interrupts++; },
    onListening: () => statuses.push('listening'), onThinking: () => statuses.push('thinking'), onError: err => assert.fail(err.message),
    onPartial: text => partials.push(text), onTranscript: (text, options) => new Promise(done => turns.push({ text, options, done })),
  });
  flow.partial('What is'); assert.deepEqual(partials, ['What is']); assert.equal(turns.length, 0);
  const first = flow.commit({ text: 'What is two plus two?' });
  await flow.commit({ text: 'What is two plus two?' }); assert.equal(turns.length, 1);
  flow.setSpeaking('The answer is four.');
  await flow.commit({ text: 'The answer is four.' }); assert.equal(turns.length, 1);
  const second = flow.commit({ text: 'stop' });
  assert.equal(turns.length, 2); assert.equal(turns[0].options.signal.aborted, true); assert.equal(turns[1].options.interruptExisting, true);
  turns[0].done(); await first; assert.deepEqual(statuses, ['thinking', 'thinking']);
  turns[1].done(); await second; assert.equal(statuses.at(-1), 'listening');
  const third = flow.commit({ text: 'Now please continue.' }); controller.abort(); assert.equal(turns[2].options.signal.aborted, true);
  turns[2].done(); await third; assert.equal(interrupts, 2);
  await flow.commit({ text: 'after disconnect' }); assert.equal(turns.length, 3);
});

test('releasing dictation cannot resume wake while the desktop is locked', async () => {
  let starts = 0;
  const wake = createWakeController(async () => { starts++; });
  const detach = wake.attach('fixture', () => {}, false);
  wake.enable(true);
  const release = wake.holdMicrophone();
  assert.equal(wake.getSnapshot().status, 'paused');
  wake.suspend(true);
  release();
  assert.equal(starts, 1);
  wake.suspend(false);
  assert.equal(starts, 2);
  detach();
});

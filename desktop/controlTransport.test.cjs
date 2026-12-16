'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createControlTransport } = require('./native/controlTransport.cjs');

function fixture() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdin = new EventEmitter();
  const frames = [];
  const launches = [];
  let kills = 0;
  child.stdin.write = frame => frames.push(frame);
  child.kill = () => { kills++; };
  const transport = createControlTransport('fixture-helper', ['--serve'], (...args) => { launches.push(args); return child; });
  return { child, transport, frames, launches, kills: () => kills };
}

test('task pipe reuses one process and decodes fragmented multilingual replies', async () => {
  const f = fixture();
  const data = { success: true, label: 'खोजें' };
  for (let i = 0; i < 3; i++) {
    const result = f.transport.request({ type: 'status' });
    for (const byte of Buffer.from(JSON.stringify(data) + '\n')) f.child.stdout.emit('data', Buffer.from([byte]));
    assert.deepEqual(await result, data);
  }
  f.transport.stop();
  assert.equal(f.launches.length, 1);
  assert.equal(f.frames.length, 3);
  assert.equal(f.kills(), 1);
});

test('concurrent requests are refused and a crashed or cancelled input never replays', async () => {
  for (const event of ['exit', 'error', 'cancel']) {
    const f = fixture(), pending = f.transport.request({ type: 'click' });
    await assert.rejects(f.transport.request({ type: 'key' }), /already running/);
    if (event === 'cancel') f.transport.stop();
    else f.child.emit(event, new Error('interrupted'));
    await assert.rejects(pending, { uncertain: true });
    await assert.rejects(f.transport.request({ type: 'click' }), /stopped/);
    assert.equal(f.frames.length, 1);
    assert.equal(f.launches.length, 1);
    assert.equal(f.kills(), 1);
  }
});

test('invalid, oversized and unsolicited native replies stop the task pipe', async () => {
  for (const data of ['{}\n', '0\n', '{broken}\n', '{"success":true}\n{"success":true}\n', 'क'.repeat(34000)]) {
    const f = fixture(), pending = f.transport.request({ type: 'status' });
    f.child.stdout.emit('data', Buffer.from(data));
    await assert.rejects(pending, { uncertain: true });
    assert.equal(f.kills(), 1);
  }
  const f = fixture(), pending = f.transport.request({ type: 'status' });
  f.child.stdout.emit('data', '{"success":true}\n');
  assert.deepEqual(await pending, { success: true });
  f.child.stdout.emit('data', '{"success":true}\n');
  await assert.rejects(f.transport.request({ type: 'status' }), /stopped/);
});

test('only screen capture replies accept the larger bounded image payload', async () => {
  const f = fixture();
  const good = f.transport.request({ type: 'capture', displayId: 1 });
  const image = 'a'.repeat(140000);
  f.child.stdout.emit('data', JSON.stringify({ success: true, image }) + '\n');
  assert.equal((await good).image.length, image.length);
  const tooLarge = f.transport.request({ type: 'capture', displayId: 1 });
  f.child.stdout.emit('data', 'a'.repeat(2000001));
  await assert.rejects(tooLarge, { uncertain: true });
});

test('oversized input is refused locally before the helper starts', async () => {
  const f = fixture();
  await assert.rejects(f.transport.request({ type: 'type', text: '海'.repeat(3500) }), /exceeds/);
  assert.equal(f.launches.length, 0);
});

test('a timed-out request cannot be resent on the same transport', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(), pending = f.transport.request({ type: 'click' });
  t.mock.timers.tick(12001);
  await assert.rejects(pending, { uncertain: true });
  await assert.rejects(f.transport.request({ type: 'click' }), /stopped/);
  assert.equal(f.frames.length, 1);
});

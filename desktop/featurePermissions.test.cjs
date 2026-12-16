'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { createFeaturePermissions } = require('./featurePermissions.cjs');
const origin = 'https://mira.example';
const frame = { isMainFrame: true, requestingUrl: origin };
const audio = { ...frame, mediaTypes: ['audio'] };
function fixture(ask) {
  const permissions = createFeaturePermissions({ ask, trusted: url => url === origin });
  const contents = Object.assign(new EventEmitter(), { getURL: () => origin, isDestroyed: () => false });
  permissions.attach(contents);
  return { permissions, contents };
}

test('desktop checks stay silent and concurrent mic requests share one prompt', async () => {
  const calls = [];
  const { contents, permissions } = fixture(async (_, feature) => { calls.push(feature); return true; });
  assert.equal(permissions.check(contents, 'media', origin, {...frame, mediaType:'audio'}), false);
  assert.deepEqual(calls, []);
  assert.deepEqual(await Promise.all([permissions.request(contents, 'media', audio), permissions.request(contents, 'media', audio)]), [true, true]);
  assert.equal(permissions.check(contents, 'media', origin, {...frame, mediaType:'audio'}), true);
  assert.equal(permissions.check(contents, 'media', origin, {...frame, mediaType:'video'}), false);
  assert.deepEqual(calls, ['microphone']);
  contents.emit('did-start-navigation', {}, origin, false, true);
  assert.equal(permissions.check(contents, 'media', origin, {...frame, mediaType:'audio'}), false);
});

test('denial allows an explicit retry and a late answer cannot grant access to a replacement document', async () => {
  let confirm;
  const { contents, permissions } = fixture(() => new Promise(resolve => { confirm = resolve; }));
  const pending = permissions.request(contents, 'media', audio);
  await Promise.resolve(); confirm(false); assert.equal(await pending, false);
  const retry = permissions.request(contents, 'media', audio);
  await Promise.resolve();
  contents.emit('did-start-navigation', {}, origin, false, true);
  confirm(true); assert.equal(await retry, false);
});

test('embedded pages, unknown devices and unregistered windows cannot prompt', async () => {
  const { contents, permissions } = fixture(assert.fail);
  for (const details of [{...audio, isMainFrame:false}, {...audio, requestingUrl:'https://elsewhere.example'}, {...frame, mediaTypes:['other']}, frame]) {
    assert.equal(await permissions.request(contents, 'media', details), false);
  }
  assert.equal(await permissions.request(null, 'geolocation', frame), false);
});

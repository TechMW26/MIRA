import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveArtworkEdit } from './imageArtworkEdit.js';
import { prepareContextualImageGeneration } from './imageBriefRefinement.js';
import { generateImageReply } from './generatedImage.js';

const scope = { userId: 'alice', conversationId: 'chat' };
const request = String.raw`Now add this lable to the \candle please !`;
const upload = (name, bytes) => ({ name, base64: 'data:image/png;base64,' + bytes, type: 'image/png', isImage: true });
const artwork = upload('upload.png', 'YQ==');
const photo = upload('capture.png', 'Yg==');
function generated(subject) {
  const url = 'https://store.public.blob.vercel-storage.com/generated/alice/chat/' + subject + '.png';
  return { role: 'assistant', content: '', generatedMedia: { images: [{ url, prompt: 'A studio photo of a ' + subject }] } };
}

test('the label instruction sends the matched candle first and the original uploaded pixels second in one authenticated edit', async t => {
  const candle = generated('candle');
  const history = [candle, generated('shoe'), { role: 'assistant', content: 'Happy to help.' }];
  const edit = resolveArtworkEdit(request, [artwork], history, scope);
  const prepared = await prepareContextualImageGeneration({ ...edit, userText: edit.request },
    { complete: () => assert.fail('this edit needs no text or vision completion') });
  const response = { url: 'https://example.org/edited.png' };
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/media');
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    const body = JSON.parse(options.body);
    assert.equal(body.referenceImage, candle.generatedMedia.images[0].url);
    assert.equal(body.artworkReference, artwork.base64);
    assert.match(body.prompt, /first image.*base photograph.*second image/s);
    assert.ok(body.prompt.includes(request));
    assert.doesNotMatch(body.prompt, /data:image\/|base64/);
    assert.equal(body.width, undefined);
    return Response.json({ image: response });
  });
  const reply = await generateImageReply(prepared, { ...scope, ...edit, messageId: 'turn' }, async uid => {
    assert.equal(uid, 'alice'); return 'fixture';
  });
  assert.deepEqual(reply.generatedMedia.images, [response]);
  assert.equal(reply.generatedMedia.generation.mode, 'edit');
  assert.doesNotMatch(JSON.stringify(reply), /data:image\/|base64/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('previous uploaded photos with camera filenames can be identified from their chat turn', () => {
  const prior = { role: 'user', content: 'Describe this photo', attachments: [photo] };
  const reply = { role: 'assistant', content: 'A candle in an amber glass jar sits on the shelf.' };
  for (const history of [[prior, reply], [{ ...prior, content: 'Here is the candle' }]]) {
    assert.equal(resolveArtworkEdit(request, [artwork], history, scope).referenceImage, photo.base64);
  }
});

test('missing or out-of-scope bases prompt for the photo and the next uploaded base completes the edit', () => {
  const candle = generated('candle');
  for (const candidate of [
    { ...candle, workspaceHistory: true }, { ...candle, privateTalio: true },
    { ...candle, conversationId: 'another' }, { ...candle, generatedBy: { uid: 'bob' } },
    { ...candle, generatedMedia: { images: [{ url: 'https://example.org/generated/bob/chat/p.png', prompt: 'candle' }] } },
    { role: 'assistant', content: '[IMAGE_GEN: An unsaved candle]' }, generated('dog'),
  ]) {
    const missing = resolveArtworkEdit(request, [artwork], [candidate], scope);
    assert.equal(missing.needsArtworkBase, true);
    assert.equal(missing.referenceImage, undefined);
  }
  const history = [{ role: 'user', content: request, attachments: [artwork] },
    { role: 'assistant', needsArtworkBase: true, content: 'Please attach a photo of the candle.' }];
  const resumed = resolveArtworkEdit('', [photo], history, scope);
  assert.equal(resumed.referenceImage, photo.base64);
  assert.equal(resumed.artworkReference, artwork.base64);
  assert.equal(resumed.request, request);
  assert.equal(resolveArtworkEdit('What does this image say?', [photo], history, scope), null);
});

test('two explicit uploads take precedence over an older generated photo and ambiguous filenames can be clarified', async t => {
  const logo = { ...artwork, name: 'logo.png' };
  for (const images of [[logo, photo], [photo, logo]]) {
    const edit = resolveArtworkEdit(request, images, [generated('candle')], scope);
    assert.equal(edit.referenceImage, photo.base64);
    assert.equal(edit.artworkReference, artwork.base64);
  }
  const order = resolveArtworkEdit(request, [artwork, photo], [], scope);
  assert.equal(order.needsArtworkOrder, true);
  const resumed = resolveArtworkEdit('First', [], [{ role: 'user', content: request, attachments: [artwork, photo] },
    { role: 'assistant', ...order }], scope);
  assert.equal(resumed.referenceImage, photo.base64);
  assert.equal(resumed.artworkReference, artwork.base64);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ image: { url: 'https://example.org/output.png' } }));
  const reply = await generateImageReply({ prompt: 'Apply the artwork.' }, { ...scope, ...resumed, messageId: 'turn' }, async () => 'fixture');
  assert.equal(reply.generatedMedia.generation.mode, 'edit');
  assert.doesNotMatch(JSON.stringify(reply), /data:image\/|base64/);
});

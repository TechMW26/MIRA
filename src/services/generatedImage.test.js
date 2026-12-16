import test from 'node:test';
import assert from 'node:assert/strict';
import { generateImageReply, persistGeneratedImageAsset } from './generatedImage.js';
import { prepareImageGeneration } from './imagePrompt.js';
import { pendingClarification } from './clarification.js';

const request = { prompt: 'A flying elephant', userId: 'test-user', conversationId: 'chat', messageId: 'turn' };

test('a missing artwork reference or signed-in account cannot fall back to a one-image edit', async t => {
  const calls = t.mock.method(globalThis, 'fetch', () => assert.fail('no media call should be sent'));
  const referenceImage = 'https://example.org/candle.png';
  for (const artworkReference of ['', null]) {
    await assert.rejects(persistGeneratedImageAsset({ ...request, referenceImage, artworkReference }), /reference image/);
  }
  for (const token of [null, 'malformed token', 'a'.repeat(4097)]) {
    await assert.rejects(persistGeneratedImageAsset({ ...request, referenceImage, artworkReference: 'data:image/png;base64,YQ==' }, async () => token), /sign in/i);
  }
  assert.equal(calls.mock.callCount(), 0);
});

test('a missing image subject resumes in the same chat and submits only the completed request', async t => {
  const ask = 'Create an image';
  const answer = 'A coffee candle with a dark amber jar';
  const asset = { url: 'https://example.org/candle.jpg' };
  const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/media');
    assert.ok(JSON.parse(options.body).prompt.includes(answer));
    return Response.json({ image: asset });
  });
  const question = await generateImageReply(prepareImageGeneration({ userText: ask }), request);
  const pending = pendingClarification([{ ...question, role: 'assistant' }]);
  assert.equal(pending.goal, ask);
  assert.equal(pending.imageSubject, true);
  assert.equal(calls.mock.callCount(), 0);
  const reply = await generateImageReply(prepareImageGeneration({ userText: answer, sceneContext: pending.goal }), request);
  assert.equal(calls.mock.callCount(), 1);
  assert.deepEqual(reply.generatedMedia.images, [asset]);
  assert.equal(reply.generatedMedia.generation.caption, answer);
});

test('a failed image request returns the provider failure with no image marker or retry', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'provider_balance_required' }, { status: 503 }));
  const reply = await generateImageReply(prepareImageGeneration({ userText: request.prompt }), request);
  assert.match(reply.content, /needs credit/);
  assert.equal(reply.generatedMedia, undefined);
  assert.equal(calls.mock.callCount(), 1);
});

test('one image request returns the stored asset and forwards the original reference on edits', async t => {
  const referenceImage = 'https://example.org/elephant.png';
  const image = { url: 'https://example.org/flying.png', mode: 'edit' };
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/media');
    const body = JSON.parse(options.body);
    assert.equal(body.action, 'persist-image');
    assert.equal(body.referenceImage, referenceImage);
    assert.equal(body.messageId, request.messageId);
    return Response.json({ image });
  });
  assert.deepEqual(await persistGeneratedImageAsset({ ...request, referenceImage }), image);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('reports generation and storage failures separately without copying raw provider diagnostics', async t => {
  let code;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code, error: 'private diagnostic' }, {status: 503}));
  for (const [reason, expected] of [
    ['provider_authentication_failed', /connection to the image provider/],
    ['provider_balance_required', /account needs credit/],
    ['storage_write_failed', /generated the image, but couldn’t save/],
    ['unknown', /couldn’t generate the image/],
  ]) {
    code = reason;
    await assert.rejects(persistGeneratedImageAsset(request), err => expected.test(err.message) && !err.message.includes('private diagnostic'));
  }
});

test('output dimensions follow the current brief and preserve reference framing by default', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { width, height } = JSON.parse(options.body);
    calls.push([width, height]);
    return Response.json({ image: { url: 'https://example.org/candle.jpg' } });
  });
  const source = { ...request, sizeContext: 'Compose the poster in 4:5.' };
  for (const [input, expected] of [
    [{ sizeRequest: 'Generate the poster.' }, [1024, 1280]],
    [{ sizeRequest: 'Make a 16:9 version.' }, [1536, 864]],
    [{ sizeRequest: 'Render it at 1536×864 pixels.' }, [1536, 864]],
    [{ sizeRequest: 'Use large type reading "16:9"' }, [1024, 1280]],
    [{ sizeRequest: 'Cool the lighting.', referenceImage: 'https://example.org/candle.jpg' }, [undefined, undefined]],
    [{ sizeRequest: 'Make it an Instagram story.', referenceImage: 'https://example.org/candle.jpg' }, [864, 1536]],
  ]) {
    await persistGeneratedImageAsset({ ...source, ...input });
    assert.deepEqual(calls.at(-1), expected);
  }
});

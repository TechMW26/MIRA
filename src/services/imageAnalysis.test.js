import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeImage,
  buildVisionAnalysisPrompt,
  extractVisionSearchAnchor,
} from './imageAnalysis.js';

test('builds a bounded, evidence-focused vision prompt', () => {
  const prompt = buildVisionAnalysisPrompt('What device is this?', 0, 2);
  assert.match(prompt, /image 1 of 2/i);
  assert.match(prompt, /SEARCH_ANCHOR/);
  assert.match(prompt, /visible text\/OCR/i);
});

test('extracts only the explicit vision search anchor', () => {
  assert.equal(
    extractVisionSearchAnchor('SEARCH_ANCHOR: AlgaeTree installation\nVISUAL_ANALYSIS: Outdoor device'),
    'AlgaeTree installation',
  );
  assert.equal(extractVisionSearchAnchor('SEARCH_ANCHOR: NONE'), '');
});

test('routes image analysis through the account-bound dedicated endpoint', async () => {
  let request;
  const dependencies = {
    readUser: () => ({ uid: 'a' }), getAuth: async () => null, readToken: () => 'fixture-token',
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return Response.json({ result: 'Visible details' });
    },
  };
  const result = await analyzeImage('Describe this', 'YWJj', 'image/jpeg', dependencies);
  assert.deepEqual(result, { result: 'Visible details' });
  assert.equal(request.url, '/api/analyze');
  assert.equal(request.options.headers.Authorization, 'Bearer fixture-token');
  assert.equal(request.body.accountId, 'a');
  assert.equal(request.body.images.length, 1);
  assert.doesNotMatch(request.options.body, /fixture-token/);
});

test('signed-out and oversized stored credentials never send image data', async () => {
  const input = { getAuth: async () => null, fetchImpl: () => assert.fail('Unexpected network request') };
  for (const [uid, token] of [['', ''], ['a', 'x'.repeat(5000)]]) {
    await assert.rejects(analyzeImage('Describe this', 'YWJj', 'image/png', {
      ...input, readUser: () => ({ uid }), readToken: () => token,
    }), /sign in/i);
  }
});

test('an account switch while an image is being analyzed discards its private result', async () => {
  let uid = 'a';
  await assert.rejects(analyzeImage('Describe this', 'YWJj', 'image/png', {
    readUser: () => ({ uid }), getAuth: async () => null, readToken: () => 'fixture-token',
    fetchImpl: async () => {
      uid = 'b';
      return Response.json({ result: 'Account A private result' });
    },
  }), /account changed/i);
});

test('a remembered profile with no credential can renew sign-in without sending the attachment', async () => {
  await assert.rejects(analyzeImage('Read this status', 'YWJj', 'image/png', {
    expectedUid: 'a', readUser: () => ({ uid: 'a' }), getAuth: async () => null,
    readToken: () => null, fetchImpl: () => assert.fail('Unexpected upload'),
  }), { code: 'image/sign-in-required', status: 401 });
});

test('an image queued by a previous account is never uploaded by the next account', async () => {
  await assert.rejects(analyzeImage('Read this status', 'YWJj', 'image/png', {
    expectedUid: 'a', readUser: () => ({ uid: 'b' }), getAuth: async () => null,
    readToken: () => 'b-token', fetchImpl: () => assert.fail('Unexpected upload'),
  }), { code: 'auth/account-changed', status: 403 });
});

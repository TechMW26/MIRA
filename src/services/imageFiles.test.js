import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fitArtworkReferences,
  getClipboardImageFiles,
  isSupportedImageUrl,
} from '../utils/imageFiles.js';

test('oversized phone photos are resized while a small transparent artwork stays byte-for-byte intact', async t => {
  const originalPhoto = 'data:image/jpeg;base64,' + 'AAAA'.repeat(1_100_000);
  const artwork = 'data:image/png;base64,YQ==';
  const resized = 'data:image/webp;base64,Yg==';
  const draws = [];
  const canvas = { getContext: () => ({ drawImage: (...args) => draws.push(args.slice(1)) }),
    toDataURL: type => { assert.equal(type, 'image/webp'); return resized; } };
  const originalImage = globalThis.Image;
  const originalDocument = globalThis.document;
  t.after(() => {
    if (originalImage) globalThis.Image = originalImage; else delete globalThis.Image;
    if (originalDocument) globalThis.document = originalDocument; else delete globalThis.document;
  });
  globalThis.Image = class {
    width = 4000;
    height = 3000;
    async decode() { assert.equal(this.src, originalPhoto); }
  };
  globalThis.document = { createElement: tag => { assert.equal(tag, 'canvas'); return canvas; } };
  assert.deepEqual(await fitArtworkReferences(originalPhoto, artwork), [resized, artwork]);
  assert.deepEqual(draws, [[0, 0, 2048, 1536]]);
});

test('clipboard image extraction deduplicates file and item representations', () => {
  const image = { name: 'screenshot.png', type: 'image/png', size: 42, lastModified: 1 };
  const itemImage = { ...image, lastModified: 2 };
  const clipboard = {
    files: [image],
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => itemImage }],
  };

  assert.deepEqual(getClipboardImageFiles(clipboard), [image]);
});

test('clipboard image extraction falls back to item files', () => {
  const image = { name: 'screenshot.png', type: 'image/png', size: 42, lastModified: 1 };
  const clipboard = {
    files: [],
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }],
  };

  assert.deepEqual(getClipboardImageFiles(clipboard), [image]);
});

test('clipboard image extraction ignores non-image files', () => {
  const text = { name: 'notes.txt', type: 'text/plain', size: 12, lastModified: 1 };
  assert.deepEqual(getClipboardImageFiles({ files: [text], items: [] }), []);
});

test('copied image URL detection accepts image data and file URLs only', () => {
  assert.equal(isSupportedImageUrl('data:image/png;base64,AAAA'), true);
  assert.equal(isSupportedImageUrl('https://example.com/photo.webp?size=large'), true);
  assert.equal(isSupportedImageUrl('https://example.com/page'), false);
});

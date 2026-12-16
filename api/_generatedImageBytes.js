const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function detectImageMime(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && bytes.length >= 16) {
    const boxSize = Math.min(bytes.readUInt32BE(0), bytes.length);
    for (let offset = 8; offset + 4 <= boxSize; offset += 4) {
      if (offset !== 12 && /^(avif|avis)$/.test(bytes.toString('ascii', offset, offset + 4))) return 'image/avif';
    }
  }
  return '';
}

export async function decodeImageResponse(upstream) {
  const payload = await upstream.json();
  const item = payload?.data?.[0];
  const encoded = String(item?.b64_json || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  if (!encoded || !/^[a-z0-9+/=\s]+$/i.test(encoded)) {
    throw new Error('The provider returned no image data');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('Generated image has an invalid size');
  }
  const contentType = detectImageMime(bytes);
  if (!contentType) throw new Error('Unsupported generated image format');
  return { bytes, contentType };
}

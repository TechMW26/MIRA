export const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'heic']);

export function getExt(name = '') {
  return name.split('.').pop().toLowerCase();
}

export function mimeFromName(name = '') {
  const ext = getExt(name);
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'svg') return 'image/svg+xml';
  if (IMAGE_EXTS.has(ext)) return `image/${ext}`;
  return '';
}

export function isImageFile(file) {
  return file?.type?.startsWith('image/') || IMAGE_EXTS.has(getExt(file?.name || ''));
}

const maxEditBytes = 3_000_000;

function inlineImageBytes(value) {
  if (!value.startsWith('data:')) return 0;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return (value.length - value.indexOf(',') - 1) * 3 / 4 - padding;
}

// Keep the original lettering and transparency when the source already fits.
// For a large camera photo, leave the smaller artwork its original byte budget.
export async function fitArtworkReferences(base, artwork, signal) {
  const inputs = [base, artwork];
  const sizes = inputs.map(inlineImageBytes);
  const total = sizes[0] + sizes[1];
  const budgets = sizes.map((size, i) => total <= maxEditBytes
    ? size + Math.floor((maxEditBytes - total) / 2)
    : size <= maxEditBytes / 2 ? size : maxEditBytes - Math.min(sizes[1 - i], maxEditBytes / 2));
  return Promise.all(inputs.map(async (value, index) => {
    signal?.throwIfAborted();
    if (!value.startsWith('data:')) return value;
    const supported = /^data:image\/(?:png|jpeg|webp);base64,/i.test(value);
    const budget = budgets[index];
    if (supported && sizes[index] <= budget) return value;
    if (!/^data:image\/(?:png|jpeg|webp|gif|avif|bmp|heic|heif);base64,/i.test(value)
      || typeof Image === 'undefined') throw new Error('Please attach a smaller PNG, JPEG, or WebP version of the image.');
    const image = new Image();
    image.src = value;
    try { await image.decode(); } catch { throw new Error('This image could not be opened. Please attach a PNG, JPEG, or WebP copy.'); }
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Please upload a smaller PNG, JPEG, or WebP copy.');
    for (let side = Math.min(2048, Math.max(image.width, image.height)); side > 0; side = Math.floor(side * 0.75)) {
      signal?.throwIfAborted();
      const scale = side / Math.max(image.width, image.height);
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const resized = canvas.toDataURL('image/webp', 0.94);
      if (/^data:image\/(?:png|webp);base64,/.test(resized) && inlineImageBytes(resized) <= budget) return resized;
    }
    throw new Error('Please upload smaller PNG, JPEG, or WebP copies for this edit.');
  }));
}

export function isSupportedImageUrl(url = '') {
  if (url.startsWith('data:image/')) return true;
  if (!/^https?:\/\//i.test(url)) return false;
  return IMAGE_EXTS.has(getExt(url.split('?')[0].split('#')[0]));
}

export function getClipboardImageFiles(clipboard) {
  const files = Array.from(clipboard?.files || []).filter(isImageFile);
  const candidates = files.length
    ? files
    : Array.from(clipboard?.items || [])
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
  const seen = new Set();

  return candidates.filter((file) => {
    if (!isImageFile(file)) return false;
    const key = `${file.name}:${file.type}:${file.size}:${file.lastModified}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

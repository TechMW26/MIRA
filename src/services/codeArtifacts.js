import { fromMarkdown } from 'mdast-util-from-markdown';

const types = { htm: 'html', js: 'javascript', ts: 'typescript', py: 'python', jsx: 'react', tsx: 'react' };
const extensions = { javascript: 'js', typescript: 'ts', react: 'jsx', python: 'py', text: 'txt', 'c++': 'cpp', 'c#': 'cs', bash: 'sh' };
export const canPreviewCode = type => ['html', 'react', 'svg'].includes(type);

export function hasMarkdownCode(text = '') {
  return /`|~{3}|^(?: {4,}|\t)\S/m.test(text);
}

function makeArtifact(language, meta, code) {
  let hint = (language || '').toLowerCase();
  const fileHint = meta?.match(/(?:^|\s)(?:(?:file(?:name)?|title)=)?["']?([\w./-]+\.[\w+-]+)["']?(?=\s|$)/i)?.[1]
    || (language && /^([\w./-]+)\.([\w+-]+)$/.test(language) ? language : '');
  if (fileHint === language) hint = fileHint.split('.').pop().toLowerCase();
  if (!hint && /^\s*(?:<!doctype\s+html|<html\b)/i.test(code)) hint = 'html';
  if (!hint && /^\s*<svg\b/i.test(code)) hint = 'svg';
  const type = Object.hasOwn(types, hint) ? types[hint] : hint || 'text';
  const extension = hint === 'tsx' ? 'tsx' : Object.hasOwn(extensions, type) ? extensions[type] : /^[a-z\d_-]+$/.test(type) ? type : 'txt';
  return { type, code, filename: fileHint.split('/').pop() || '', extension };
}

export function extractCodeArtifacts(text = '') {
  if (typeof text !== 'string' || !text || (!hasMarkdownCode(text) && !/<(?:!doctype\s+html|html\b|svg\b)/i.test(text))) return [];
  const artifacts = [];
  let rawHtmlEnd = 0;
  function visit(node) {
    const start = node.position?.start.offset;
    if (start < rawHtmlEnd) return;
    if (node.type === 'code') {
      artifacts.push(makeArtifact(node.lang, node.meta, node.value));
    } else if (node.type === 'html' && /^(?:<!doctype\s+html|<html\b|<svg\b)/i.test(node.value)) {
      // CommonMark can split a raw document across blocks on a blank line.
      const isSvg = /^<svg\b/i.test(node.value);
      const close = (isSvg ? /<\/svg\s*>/ig : /<\/html\s*>/ig);
      close.lastIndex = start;
      if (close.exec(text)) {
        rawHtmlEnd = close.lastIndex;
        artifacts.push(makeArtifact(isSvg ? 'svg' : 'html', '', text.slice(start, rawHtmlEnd)));
      }
    } else {
      node.children?.forEach(visit);
    }
  }
  visit(fromMarkdown(text));
  return artifacts;
}

export function combineWebArtifacts(artifacts) {
  const htmlBlocks = artifacts.filter(block => block.type === 'html');
  const css = artifacts.filter(block => block.type === 'css').map(block => block.code).join('\n\n');
  const js = artifacts.filter(block => block.type === 'javascript').map(block => block.code).join('\n\n');
  const documents = htmlBlocks.filter(block => /^\s*(?:<!doctype\s+html|<html\b)/i.test(block.code));
  // Multiple documents or named HTML files represent distinct deliverables.
  if (!htmlBlocks.length || documents.length > 1 || htmlBlocks.filter(block => block.filename).length > 1) return null;
  if (htmlBlocks.length === 1 && !(css || js)) return null;
  const fragments = htmlBlocks.filter(block => block !== documents[0]).map(block => block.code).join('\n\n');
  let html = documents[0]?.code || fragments;
  if (css) {
    html = html.replace(/<link\b[^>]*>/gi, tag => {
      if (!/\brel=["']?stylesheet\b/i.test(tag)) return tag;
      const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
      return href && !/^(?:[a-z]+:|\/\/)/i.test(href) ? '' : tag;
    });
  }
  if (js) {
    html = html.replace(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>\s*<\/script>/gi,
      (tag, src) => /^(?:[a-z]+:|\/\/)/i.test(src) ? tag : '');
  }
  if (!/^\s*(?:<!doctype\s+html|<html\b)/i.test(html)) {
    html = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' + html + '</body></html>';
  }
  function insert(tag, value) {
    const closeTag = new RegExp('</' + tag + '\\s*>', 'i');
    // A replacement string would reinterpret literal $&, $` and $' from the source.
    html = closeTag.test(html) ? html.replace(closeTag, match => value + '\n' + match) : html + '\n' + value;
  }
  if (documents.length && fragments) insert('body', fragments);
  if (css) insert('head', '<style>\n' + css.replace(/<\/style\b/gi, '<\\/style') + '\n</style>');
  if (js) insert('body', '<script>\n' + js.replace(/<\/script\b/gi, '<\\/script') + '\n</script>');
  return { type: 'html', code: html, filename: 'mira-preview.html', extension: 'html' };
}

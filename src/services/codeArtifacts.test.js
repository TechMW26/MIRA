import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combineWebArtifacts, extractCodeArtifacts } from './codeArtifacts.js';

test('preserves nested fence examples, indentation, punctuation in tags and filenames', () => {
  const source = [
    'Example with `inline code`.', '````markdown', '  ```js', '  const sample = 1;  ', '  ```', '````',
    '~~~c++ filename="main.cpp"', '    int main() {}  ', '~~~', '', '~~~', 'unlabelled example', '~~~',
    'Afterword.',
  ].join('\n');
  const [example, cpp, plain] = extractCodeArtifacts(source);
  assert.equal(example.code, '  ```js\n  const sample = 1;  \n  ```');
  assert.deepEqual(cpp, { type: 'c++', filename: 'main.cpp', extension: 'cpp', code: '    int main() {}  ' });
  assert.equal(plain.type, 'text');
  assert.equal(plain.code, 'unlabelled example');
});

test('identifies live unclosed fences, indented samples, raw HTML and SVG without treating inline examples as artifacts', () => {
  const [partial] = extractCodeArtifacts('Building…\n\n~~~app.tsx\nexport const App = () => <div');
  assert.equal(partial.type, 'react');
  assert.equal(partial.filename, 'app.tsx');
  assert.equal(partial.extension, 'tsx');
  assert.equal(partial.code, 'export const App = () => <div');
  const [indented] = extractCodeArtifacts('\n      code example\n');
  assert.equal(indented.code, '  code example');
  const html = '<!doctype html>\n<html>\n\n<body>Site</body>\n</html>';
  const svg = '<svg viewBox="0 0 1 1"><circle /></svg>';
  assert.deepEqual(extractCodeArtifacts(['Before', html, svg, 'After'].join('\n\n')).map(a => a.code), [html, svg]);
  assert.deepEqual(extractCodeArtifacts('Try `<svg></svg>` or `<html></html>`.'), []);
  const [coded] = extractCodeArtifacts('~~~js\nconst sample = "<svg></svg>";\n~~~');
  assert.equal(coded.type,'javascript');
});

test('a composed HTML preview preserves JS replacement literals, authored source files and external dependencies', () => {
  const html = '<!DOCTYPE html><html><head><link rel="stylesheet" href="./styles.css"><link rel="stylesheet" href="https://cdn.example.org/ui.css"></head><body><script src="app.js"></script></body></html>';
  const js = 'const t = "$&";\nconsole.log(t);';
  const css = '.status::after { content: "$&"; }';
  const snippets = extractCodeArtifacts(['~~~html index.html', html, '~~~', '~~~css styles.css', css, '~~~', '~~~js app.js', js, '~~~'].join('\n'));
  assert.deepEqual(snippets.map(a => a.code), [html, css, js]);
  const preview = combineWebArtifacts(snippets);
  assert.ok(preview.code.includes(js));
  assert.ok(preview.code.includes(css));
  assert.ok(preview.code.includes('https://cdn.example.org/ui.css'));
  assert.ok(!preview.code.includes('src="app.js"'));
  assert.equal(combineWebArtifacts([snippets[0], snippets[0], snippets[1]]), null);
  assert.equal(combineWebArtifacts([snippets[0]]), null);
});

async function withMessageBubble(run) {
  const { createServer } = await import('vite');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const vite = await createServer({
    configFile: false, appType: 'custom', esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { default: MessageBubble } = await vite.ssrLoadModule('/src/components/Chat/MessageBubble.jsx');
    await run(message => renderToStaticMarkup(createElement(MessageBubble, { message })));
  } finally { await vite.close(); }
}

test('ranked chat answers preserve numbered headings and list starts separated by prose', () =>
  withMessageBubble(render => {
    const html = render({
      role: 'assistant', id: 'ranked',
      content: '## 1. First\n\nDetails.\n\n## 2. Second\n\nDetails.\n\n3. Third\n\nMore details.\n\n4. Fourth',
    });
    assert.match(html, /<h2[^>]*>1\. First<\/h2>/);
    assert.match(html, /<h2[^>]*>2\. Second<\/h2>/);
    assert.match(html, /<ol [^>]*start="3"/);
    assert.match(html, /<ol [^>]*start="4"/);
  }));

test('partial and saved chat replies render one copyable block per fence and keep inline code in prose', () =>
  withMessageBubble(render => {
    const markdown = 'Intro with `inline`.\n\n~~~c++\n  const char *label = "[IMAGE_GEN: literal]";\n~~~\n~~~\n  sample  ';
    for (const isStreaming of [true, false]) {
      const message = { role: 'assistant', id: 'sample', content: markdown + (isStreaming ? '' : '\n~~~\n\nDone.'), isStreaming };
      const html = render(message);
      assert.equal([...html.matchAll(/aria-label="Copy code"/g)].length, 2);
      assert.equal([...html.matchAll(/<pre[ >]/g)].length, 2);
      assert.match(html, /language-c\+\+/);
      assert.match(html, /\[IMAGE_GEN: literal\]/);
      assert.match(html, /  sample  <\/code>/);
      assert.doesNotMatch(html, /\/api\/generate-image/);
    }
  }));

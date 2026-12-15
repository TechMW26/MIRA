import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectDocumentRequest,
  documentFilename,
  getDocumentExportSource,
  getIllustratedDocument,
  isDocumentBody,
  recoverDocumentBody,
  sanitizeDocumentContent,
} from '../utils/documentContent.js';

test('document intent detection stays lightweight and requires an explicit export action', () => {
  assert.equal(detectDocumentRequest('Create this as a PDF'), 'pdf');
  assert.equal(detectDocumentRequest('Export a Word document'), 'docx');
  assert.equal(detectDocumentRequest('Make a PowerPoint presentation'), 'pptx');
  assert.equal(detectDocumentRequest('Explain what a PDF is'), null);
});

test('document sanitization removes conversational and fake-download wrappers', () => {
  const source = [
    'Sure, here is the document:',
    '',
    '# Quarterly Report',
    '',
    '[Download Button]',
    '',
    'Revenue increased by 12%.',
  ].join('\n');
  assert.equal(
    sanitizeDocumentContent(source),
    '# Quarterly Report\n\nRevenue increased by 12%.',
  );
});

const plan = '# Weekend market plan\n\n## Saturday pilot\n\n| Owner | Milestone |\n| --- | --- |\n| Rosa | Open the orchard stall at noon |';
const plannedChat = [
  { role: 'user', content: 'Plan our weekend market pilot.' },
  { role: 'assistant', content: plan },
];

test('format conversions preserve the same chat plan and distinguish editing requests', () => {
  for (const [request, format] of [
    ['Turn the plan into a PDF', 'pdf'], ['Create a document from the plan', 'pdf'],
    ['Give me a Word document of the plan', 'docx'], ['The plan as a PowerPoint', 'pptx'],
    ['Export the plan', 'pdf'], ['PDF please', 'pdf'],
  ]) {
    assert.equal(detectDocumentRequest(request, false, plannedChat), format, request);
    assert.equal(getDocumentExportSource(request, plannedChat), plan, request);
  }
  const expanded = 'Write a more detailed document based on this plan';
  assert.equal(detectDocumentRequest(expanded, false, plannedChat), 'pdf');
  assert.equal(getDocumentExportSource(expanded, plannedChat), '');
  assert.equal(getDocumentExportSource('Create a PDF about another market', plannedChat), '');
  assert.equal(documentFilename(plan, 'pdf'), 'Weekend market plan.pdf');
});

test('an illustration of a plan can intervene, while an unrelated image or conversation ends the source', () => {
  function afterImage(request) {
    return [...plannedChat, { role: 'user', content: request },
      { role: 'assistant', content: '[IMAGE_GEN: a market illustration]', generatedMedia: { images: [{}] } }];
  }
  assert.equal(getDocumentExportSource('Turn the plan into a PDF', afterImage('Generate its image')), plan);
  assert.equal(getDocumentExportSource('Turn the plan into a PDF', afterImage('Create an image of the plan')), plan);
  assert.equal(getDocumentExportSource('Turn this into a PDF', afterImage('Generate its image')), '');
  assert.equal(getDocumentExportSource('Turn the plan into a PDF', afterImage('Create an image of the moon')), '');
  assert.equal(getDocumentExportSource('Turn the plan into a PDF', [
    ...plannedChat, { role: 'user', content: 'What is the moon?' }, { role: 'assistant', content: 'The Moon orbits Earth.' },
  ]), '');
  assert.equal(getDocumentExportSource('Turn the plan into a PDF', plannedChat.map(m => ({ ...m, workspaceHistory: true }))), '');
});

test('detects a requested file independently of input formats and discussion of downloads', () => {
  assert.equal(detectDocumentRequest('Convert this PDF into a Word document', true), 'docx');
  assert.equal(detectDocumentRequest('Create a Word document about access to PDF files'), 'docx');
  assert.equal(detectDocumentRequest('Prepare the plan and give me a PDF'), 'pdf');
  assert.equal(detectDocumentRequest('How do I download a PDF?'), null);
  assert.equal(detectDocumentRequest("Don't export the document"), null);
  assert.equal(detectDocumentRequest('Summarize the attached PDF', true), null);
  assert.equal(detectDocumentRequest('Give me a word for welcoming'), null);
});

test('a refusal, download claim, placeholder or host marker cannot become a generated file', () => {
  for (const text of [
    '', 'Sure, here is the PDF:\n\n[Download Button]',
    '[Download the document](sandbox:/mnt/data/plan.pdf)',
    'I can’t create a PDF in this chat.', 'Your document is ready to download.',
    '[IMAGE_GEN: market stall]', 'This task is incomplete: 2 of 3 parts failed.',
  ]) assert.equal(isDocumentBody(text), false, text);
  assert.equal(isDocumentBody(plan), true);
  assert.equal(isDocumentBody('I can’t wait for that first cup. Bring the café home.'), true);
  assert.equal(sanitizeDocumentContent('# Oklahoma orchard\n\nBring 12 crates.'), '# Oklahoma orchard\n\nBring 12 crates.');
});

test('saved plan bodies produce readable PDF, DOCX and PowerPoint downloads with the requested details', async () => {
  const { createDocumentBlob } = await import('../utils/documentExport.js');
  const { default: JSZip } = await import('jszip');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const saved = JSON.parse(JSON.stringify({ content: getDocumentExportSource('Turn the plan into a PDF', plannedChat) }));
  for (const format of ['pdf', 'docx', 'pptx']) {
    const blob = await createDocumentBlob(saved.content, format);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text;
    if (format === 'pdf') {
      assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), '%PDF-');
      const pdf = await getDocument({ data: bytes, useSystemFonts: true }).promise;
      try {
        const pages = [];
        for (let i = 1; i <= pdf.numPages; i++) pages.push((await (await pdf.getPage(i)).getTextContent()).items.map(item => item.str).join(' '));
        text = pages.join('\n');
      } finally {
        await pdf.destroy();
      }
    } else {
      const zip = await JSZip.loadAsync(bytes);
      const files = format === 'docx' ? [zip.file('word/document.xml')] : zip.file(/^ppt\/slides\/slide\d+\.xml$/);
      text = (await Promise.all(files.map(file => file.async('string')))).join('\n');
    }
    for (const detail of ['Weekend market plan', 'Saturday pilot', 'Rosa', 'Open the orchard stall at noon']) {
      assert.ok(text.includes(detail), format + ' lacks ' + detail);
    }
  }
  await assert.rejects(createDocumentBlob('[Download Button]', 'pdf'), /no document content/i);
});

test('a post or its approved caption can be exported after illustrating the same post', () => {
  const title = '# Coffee candle Instagram post';
  const caption = 'A little morning light for slow weekends.\n\n#CoffeeCandle';
  const post = [title, '## Design brief', 'Amber jar on a cream background, with a cobalt title.', '## Caption', caption, '## Schedule', 'Saturday at noon.'].join('\n\n');
  const history = [
    {role:'user',content:'Write an Instagram post for the coffee candle and include a design brief.'},
    {role:'assistant',content:post},
    {role:'user',content:'Create the coffe candle post imge for instagram !'},
    {role:'assistant',content:'[IMAGE_GEN: a jar]',generatedMedia:{images:[{}]}},
  ];
  for (const [request, format, content] of [
    ['Turn this post into a PDF','pdf',post], ['Make a Word document of the caption','docx',caption],
  ]) {
    assert.equal(detectDocumentRequest(request,false,history),format);
    assert.equal(getDocumentExportSource(request,history),content);
  }
  const unrelated = history.map((m,i) => i===2 ? {...m,content:'Draw an image of a sailboat'} : m);
  assert.equal(getDocumentExportSource('Turn this post into a PDF',unrelated),'');
});

test('exporting an Instagram caption stops at the next labeled section', () => {
  const caption = 'I can’t wait for that first cup.\n\n#CoffeeCandle';
  for (const section of ['**Hashtags**', '**Visual direction for the post:**', 'CTA — Shop now']) {
    const history = [
      { role: 'user', content: 'Draft a coffee candle Instagram post.' },
      { role: 'assistant', content: `**Caption**\n\n${caption}\n\n${section}\n\nOther publishing details` },
    ];
    assert.equal(getDocumentExportSource('Make a Word document of the caption', history), caption);
  }
});

test('a file-only promise triggers one body rewrite and never becomes a successful download', async () => {
  const receipt = 'Your document is ready to download.';
  let calls = 0;
  assert.deepEqual(await recoverDocumentBody(receipt, () => { calls++; return plan; }), { content: plan, exportable: true });
  const missing = await recoverDocumentBody(receipt, () => { calls++; return receipt; });
  assert.equal(missing.exportable, false);
  assert.match(missing.content, /retry the export/i);
  for (const result of ['I can’t fulfill that request.', 'Which of the two plans would you like?', plan + '\n\n_Response interrupted before completion. Ask me to continue from here._']) {
    assert.deepEqual(await recoverDocumentBody(result, () => { calls++; }), { content: result, exportable: false });
  }
  assert.equal(calls, 2);
});

test('a request for both the post and its saved illustration selects only that same-chat image', () => {
  const body = '# Coffee candle post\n\nDesign a cream label, amber jar and rust-colored headline.';
  const pathname = 'generated/tester/chat/123-imageMsg.jpg';
  const image = { pathname, url: 'https://fixture.public.blob.vercel-storage.com/' + pathname };
  const history = [
    { role: 'user', content: 'Write a post for the coffee candle with a design brief.' },
    { role: 'assistant', content: body },
    { role: 'user', content: 'Create the coffe candle post imge for instagram !' },
    { role: 'assistant', id: 'imageMsg', content: '[IMAGE_GEN: A coffee candle]', generatedMedia: { images: [image] } },
  ];
  const scope = {userId:'tester',conversationId:'chat'};
  const request = 'Put this post and the image you just made into a Word document';
  assert.deepEqual(getIllustratedDocument(request,history,scope), {body,imageUrl:image.url});
  assert.equal(getIllustratedDocument('Turn this post into a PDF',history,scope), null);
  assert.equal(getIllustratedDocument('Create a new image for this post',history,scope), null);
  for (const unavailable of [
    history.slice(0,2), history.map((m,i)=>i===3?{...m,generatedMedia:null}:m),
    history.map((m,i)=>i===3?{...m,workspaceHistory:true}:m),
    history.map((m,i)=>i===2?{...m,content:'Create an image of a different bridge'}:m),
    history.map((m,i)=>i===2?{...m,content:'Create an image of this dinosaur'}:m),
    history.map((m,i)=>i===3?{...m,generatedMedia:{images:[{...image,url:'https://example.org/other.jpg'}]}}:m),
    [...history,{role:'user',content:'What is a lilac?'},{role:'assistant',content:'A flowering shrub.'}],
  ]) assert.ok(getIllustratedDocument(request,unavailable,scope)?.question);
  assert.ok(getIllustratedDocument(request,history,{...scope,userId:'another-user'}).question);
});

test('required image bytes are embedded in Word and PDF, and missing bytes block the download', async (t) => {
  const { createDocumentBlob } = await import('../utils/documentExport.js');
  const { default: JSZip } = await import('jszip');
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMI2PcBAANgAf/r+W+kAAAAAElFTkSuQmCC';
  const png = 'data:image/png;base64,' + pixel;
  const originalImage = globalThis.Image;
  // Node has no browser decoder. Exercise the real Office/PDF packers with a
  // tiny image, then exercise failure before either writer can return a file.
  globalThis.Image = class {
    naturalWidth = 1;
    naturalHeight = 1;
    set src(value) { if (this.onload) queueMicrotask(() => this.onload()); }
    async decode() {}
  };
  t.after(() => { if (originalImage) globalThis.Image = originalImage; else delete globalThis.Image; });
  const docx = await createDocumentBlob(plan, 'docx', undefined, png);
  const zip = await JSZip.loadAsync(await docx.arrayBuffer());
  const [media] = zip.file(/^word\/media\/.+\.png$/);
  assert.deepEqual(await media.async('nodebuffer'), Buffer.from(pixel,'base64'));
  const pdf = await createDocumentBlob(plan, 'pdf', undefined, png);
  assert.match(Buffer.from(await pdf.arrayBuffer()).toString('latin1'), /\/Subtype \/Image/);
  t.mock.method(globalThis, 'fetch', async () => new Response('', {status:404}));
  await assert.rejects(createDocumentBlob(plan, 'pdf', undefined, 'https://fixture.invalid/missing.png'), /saved image could not be loaded/i);
});

test('untitled post options stay with their captions in Word and PDF, without an invented cover', async () => {
  const { createDocumentBlob } = await import('../utils/documentExport.js');
  const { default: JSZip } = await import('jszip');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const order = ['Option 1', 'First light fills the room.', 'Option 2', 'Warm coffee on a slow Sunday.'];
  const content = '### Option 1\n\n' + order[1] + '\n\n### Option 2\n\n' + order[3];
  const docx = await createDocumentBlob(content,'docx');
  const zip = await JSZip.loadAsync(await docx.arrayBuffer());
  const xml = await zip.file('word/document.xml').async('string');
  assert.doesNotMatch(xml, /w:type="page"/);
  function checkOrder(text) {
    const indices = order.map(value => text.indexOf(value));
    assert(indices.every((v,i) => v >= 0 && (!i || v > indices[i-1])), 'headings and captions must retain source order');
    for (const heading of ['Option 1','Option 2']) assert.equal(text.split(heading).length,2);
  }
  checkOrder(xml);
  const pdfBlob = await createDocumentBlob(content,'pdf');
  const pdf = await getDocument({data:new Uint8Array(await pdfBlob.arrayBuffer()),useSystemFonts:true}).promise;
  try {
    assert.equal(pdf.numPages,1);
    const page = await pdf.getPage(1);
    checkOrder((await page.getTextContent()).items.map(item=>item.str).join(' '));
  } finally { await pdf.destroy(); }
});

test('emoji in a caption preserves selectable text, glyph counts and the PDF body width', async (t) => {
  const { createDocumentBlob } = await import('../utils/documentExport.js');
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const paragraph = ('A warm cup of coffee with a friend. ').repeat(4) +
    'Coffee ☕✨ tastes better together. This gift 🎁✨ is for the weekend.';
  const painted = [];
  const original = globalThis.document;
  globalThis.document = {createElement: () => ({
    getContext: () => ({fillText: glyph => painted.push(glyph)}),
    toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMI2PcBAANgAf/r+W+kAAAAAElFTkSuQmCC',
  })};
  t.after(() => { if (original) globalThis.document = original; else delete globalThis.document; });
  const blob = await createDocumentBlob(paragraph, 'pdf');
  assert.deepEqual(painted, ['☕','✨','🎁']);
  const pdf = await getDocument({data:new Uint8Array(await blob.arrayBuffer()),useSystemFonts:true}).promise;
  try {
    const page = await pdf.getPage(1);
    const items = (await page.getTextContent()).items;
    const text = items.map(item => item.str).join(' ').replace(/\s+/g,' ');
    assert.ok(text.includes(paragraph.replace(/[☕✨🎁]/gu,'').replace(/\s+/g,' ').trim()));
    const imageOps = (await page.getOperatorList()).fnArray.filter(op => op === OPS.paintImageXObject);
    assert.equal(imageOps.length, 4);
    const rightMargin = page.view[2] - 18 * 72 / 25.4;
    assert.ok(items.every(item => item.transform[4] + item.width <= rightMargin + 1));
  } finally { await pdf.destroy(); }
});

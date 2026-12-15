import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectDocumentRequest,
  documentFilename,
  getDocumentExportSource,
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareContextualImageGeneration } from './imageBriefRefinement.js';
import { extractImagePrompt, resolveImageBrief } from './imagePrompt.js';

const original = 'create a scented candle instagram post for a cooffe candle';
const visual = 'a lit candle next to a small cup of espresso and scattered coffee beans on a wooden table, warm window light, steam rising in the background.';
const plan = [
  { role: 'user', content: original },
  { role: 'assistant', content: `**Caption:** Slow mornings\n\n**Hashtags:** #coffee #morning\n\n**Image/visual suggestion:** ${visual}\n\n**Want a shorter/punchier version for reels?**` },
];
const request = 'Generate an image for one ofe these ideas please !';
const named = 'Create the coffe candle post imge for instagram !';
const response = { subject: 'a lit candle', composition: 'next to a small cup of espresso', lightStyle: 'warm window light', details: ['steam rising in the background'] };
const prepare = (userText, history, complete) => prepareContextualImageGeneration({ userText, ...resolveImageBrief(userText, history) }, { complete });

test('refines the visual idea in an Instagram plan and keeps social copy outside the provider request', async () => {
  let payload;
  const result = await prepare(request, plan, async options => {
    payload = options;
    return { result: JSON.stringify(response) };
  });
  assert.deepEqual(payload.tools, []);
  assert.equal(payload.think, false);
  assert.equal(payload.messages.length, 1);
  const data = JSON.parse(payload.messages[0].content);
  assert.deepEqual(data.userRequirements, [original]);
  assert.equal(data.request, request);
  assert.ok(data.visualMaterial.includes(visual));
  assert.ok(result.prompt.includes('Make a lit candle the visual focus.'));
  assert.ok(result.prompt.includes(visual));
  assert.ok(result.prompt.includes(original));
  assert.ok(result.prompt.includes(request));
  assert.ok(result.prompt.includes('only when the brief explicitly requests lettering'));
  assert.equal(result.caption, visual);
  assert.ok(extractImagePrompt(result.content).includes(visual));
  for (const value of [result.prompt, result.content, payload.messages[0].content]) {
    assert.doesNotMatch(value, /Slow mornings|#morning|punchier/);
  }
});

test('a named, misspelled deliverable recovers its visual direction across unrelated turns', async () => {
  const unrelated = [
    { role: 'user', content: 'What is ocean salinity?' },
    { role: 'assistant', content: 'Salinity measures dissolved salts.' },
    { role: 'user', content: 'I prefer a shorter explanation.' },
    { role: 'assistant', content: 'It measures salt.' },
  ];
  const result = await prepare(named, [...plan, ...unrelated], async () => ({ result: '{}' }));
  assert.ok(result.prompt.includes(visual));
  assert.ok(result.prompt.includes(named));
  assert.doesNotMatch(result.prompt, /salinity|salt|shorter explanation|Slow mornings/i);
});

test('preserves selected plan facts, exact user requirements and current changes through a failed or ungrounded refinement', async () => {
  const history = [
    { role: 'user', content: 'Plan two illustrated posters. Keep exactly 3 mugs, no people, and 4:5.' },
    { role: 'assistant', content: '1. A beach party on yellow sand.\n2. Coffee on a midnight blue windowsill.\nLighting: moonlight.' },
    { role: 'user', content: 'Use the second option. Keep the handle on the left.' },
    { role: 'assistant', content: 'Got it.' },
  ];
  const userText = 'Create an image for that idea. The sign should read "[OPEN LATE]".';
  for (const complete of [
    async () => { throw new Error('offline'); },
    async () => ({ result: 'not valid JSON' }),
    async () => ({ result: JSON.stringify({ ...response, subject: 'a dotted wetsuit' }) }),
  ]) {
    const result = await prepare(userText, history, complete);
    for (const detail of ['midnight blue windowsill', 'moonlight', 'exactly 3 mugs', 'no people', '4:5', 'handle on the left', '[OPEN LATE]']) assert.ok(result.prompt.includes(detail), detail);
    assert.ok(result.caption === userText);
    assert.doesNotMatch(result.prompt, /beach party|yellow sand|dotted wetsuit/);
  }
});

test('selects one specific visual row in a campaign calendar before making a model request', async () => {
  const history = [
    { role: 'user', content: 'Give me a content calendar with visual ideas for Instagram.' },
    { role: 'assistant', content: '| Post | Visual |\n| --- | --- |\n| Rose soap | A white rose on slate |\n| Coffee candle | A lit wick beside a demitasse |' },
  ];
  const result = await prepare(named, history, async options => {
    assert.doesNotMatch(options.messages[0].content, /Rose soap|white rose/);
    return { result: '{}' };
  });
  assert.ok(result.prompt.includes('A lit wick beside a demitasse'));
  assert.doesNotMatch(result.prompt, /Rose soap/);
});

test('explicit image requests and edits bypass planning refinement and a missing choice asks for its source', async () => {
  let calls = 0;
  const complete = async () => { calls++; return { result: '{}' }; };
  const standalone = 'Create an image of a sign reading “Day 2”';
  assert.equal((await prepare(standalone, plan, complete)).prompt, 'a sign reading “Day 2”');
  const missing = await prepare(request, [], complete);
  assert.equal(missing.prompt, undefined);
  assert.ok(missing.clarification);
  const edit = await prepareContextualImageGeneration({ userText: 'Change just the wick', sceneContext: visual, referenceImage: 'https://example.test/c.png' }, { complete });
  assert.match(edit.prompt, /Edit the supplied image/);
  assert.ok(!edit.prompt.includes(visual));
  assert.equal(calls, 0);
});

test('private, fetched and imported data cannot become the scene for an explicit reference', async () => {
  for (const metadata of [{ privateTalio: true }, { workspaceHistory: true }, { referenceLookup: 'public' }, { webPage: {} }, { promptContent: 'hidden' }, { attachments: [{}] }]) {
    let calls = 0;
    const result = await prepare('Draw the above scene', [{ ...plan[0], ...metadata }, plan[1]], async () => { calls++; });
    assert.ok(result.clarification);
    assert.equal(calls, 0);
  }
  assert.ok(resolveImageBrief(request, [plan[0], { ...plan[1], referenceLookup: 'off' }]).sceneContext.includes(visual));
  const lighthouse = 'A quiet lighthouse in the fog.';
  assert.equal(resolveImageBrief('Draw the above scene', [{ role: 'user', content: lighthouse }, { role: 'assistant', content: 'Got it.' }]).sceneContext, lighthouse);
});

test('a caption-only post uses the named product without printing the marketing copy', async () => {
  const noVisual = [plan[0], { role: 'assistant', content: 'Caption: Begin every morning with a spark!\nHashtags: #rise' }];
  const result = await prepare(request, noVisual, async () => ({ result: '{}' }));
  assert.equal(result.caption, 'a cooffe candle');
  assert.ok(result.prompt.includes(original));
  assert.doesNotMatch(result.prompt, /spark|#rise/);
});

test('adds requested framing and lighting to a delegated standalone design and preserves exact or fully specified instructions', async () => {
  let calls = 0;
  const offline = async () => { calls++; throw new Error('offline'); };
  const userText = 'Design a candle launch poster. Choose the framing and lighting.';
  const result = await prepare(userText, [], offline);
  assert.ok(result.prompt.startsWith(userText));
  assert.ok(result.prompt.includes('inside the crop'));
  assert.ok(result.prompt.includes('soft directional light'));
  assert.equal(result.caption, userText);
  for (const exact of [
    'Use exactly this prompt: Design a candle launch poster. Choose the framing and lighting.',
    'Design a candle launch poster in close-up with light from the right. Choose the composition.',
    'Design a candle launch poster.',
    'Generate an image of a candle',
  ]) {
    const unmodified = await prepare(exact, [], offline);
    assert.ok(!unmodified.prompt.includes('directional light'));
    assert.ok(!unmodified.prompt.includes('inside the crop'));
  }
  assert.equal(calls, 0);
});

test('an explicit topic reset also prevents a later named request from recovering a retired brief', () => {
  const reset = [{ role: 'user', content: 'New topic. Ignore the previous brief.' }, { role: 'assistant', content: 'Got it.' }];
  assert.equal(resolveImageBrief(named, [...plan, ...reset]).sceneContext, '');
});

test('a cancelled refinement cannot yield an image request', async () => {
  const controller = new AbortController();
  const complete = async () => { controller.abort(); return { result: JSON.stringify(response) }; };
  await assert.rejects(prepareContextualImageGeneration({ userText: request, ...resolveImageBrief(request, plan) }, { complete, signal: controller.signal }), { name: 'AbortError' });
});

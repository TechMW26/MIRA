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
  assert.ok(result.prompt.includes('only when the user explicitly requests lettering'));
  assert.equal(result.caption, visual);
  assert.ok(extractImagePrompt(result.content).includes(visual));
  for (const value of [result.prompt, result.content, payload.messages[0].content]) {
    assert.doesNotMatch(value, /Slow mornings|#morning|punchier/);
  }
});

test('extracts art direction from Markdown headings, inline labels and unlabeled promotional replies', async () => {
  const caption = 'Some mornings you need coffee for the soul, not just the mug.';
  const claim = 'Hand-poured · Clean-burning soy wax · Notes of espresso, vanilla & warm caramel';
  const observed = 'a lit amber jar on a wooden table beside a steaming cup of coffee and scattered coffee beans, warm low morning light, soft linen backdrop, keep the caption separate from the image, no text baked into the photo.';
  for (const heading of ['**Visual direction for the post:** ', '### Visual direction\n\n', "Image direction (if you're pairing it with a photo): ", '**Suggested photo setup (for a carousel):** ', 'Image idea\n', '1. **Visual:** ', 'Visual direction:\n' ]) {
    const incoming = `**Caption**\n\n${caption}\n${claim}\n\n**Hashtags**\n#SoyCandles\n\n${heading}${observed}\n\nOne note: the wax type is a placeholder.`;
    const result = await prepare(request, [plan[0], { role: 'assistant', content: incoming }], async options => {
      assert.doesNotMatch(options.messages[0].content, /for the soul|soy wax|#SoyCandles|placeholder/i);
      return { result: '{}' };
    });
    assert.equal(result.caption, observed);
    assert.ok(result.prompt.includes(observed));
    assert.doesNotMatch(result.prompt, /for the soul|soy wax|#SoyCandles|placeholder/i);
  }
  const promoOnly = `${caption}\n\n${claim}\n\nTap the link in bio. #SoyCandles`;
  const fallback = await prepare(request, [plan[0], { role: 'assistant', content: promoOnly }], async () => ({ result: '{}' }));
  assert.equal(fallback.caption, 'a cooffe candle');
  assert.doesNotMatch(fallback.prompt, /for the soul|soy wax|#SoyCandles/i);
});

test('a shared image idea after numbered caption options is available when the user selects any idea', async () => {
  const visual = 'a lit candle in a ceramic jar beside a steaming cup of black coffee.';
  const reply = `Option 1: Morning is better! Buy now.\nOption 2: Smells like success!\nOption 3: A 40-hour burn.\n\nSuggested hashtags: #gifts\n\nImage direction (if you’re pairing it with a photo): ${visual}\n\nWant me to write an on-image text overlay?`;
  for (const choice of [request, 'Draw the second option']) {
    const result = await prepare(choice, [plan[0], { role: 'assistant', content: reply }], async () => ({ result: '{}' }));
    assert.ok(result.prompt.includes(visual));
    assert.equal(result.caption, visual);
    assert.doesNotMatch(result.prompt, /40-hour|Buy now|Smells like success|#gifts/);
  }
  const separate = 'Option 1, copy only\nGood to the last drop.\nOption 2, blue version\nPhoto direction: A blue candlestick beside a blue car.';
  const first = await prepare('Draw the first option', [plan[0], { role: 'assistant', content: separate }], async () => ({ result: '{}' }));
  assert.doesNotMatch(first.prompt, /blue car|last drop/);
  const second = await prepare('Draw the second option', [plan[0], { role: 'assistant', content: separate }], async () => ({ result: '{}' }));
  assert.ok(second.prompt.includes('blue candlestick'));
  const translated = 'Prenez le temps de savourer chaque instant. Le matin devient un moment de douceur.';
  const fallback = await prepare(request, [plan[0], { role: 'assistant', content: translated }], async () => ({ result: '{}' }));
  assert.equal(fallback.caption, 'a cooffe candle');
  assert.doesNotMatch(fallback.prompt, /savourer|douceur/);
});

test('separates the live post’s unrequested overlay from its selected visual, preserving user-endorsed wording', async () => {
  const scene = 'An amber glass candle lit on a wooden desk beside a ceramic mug and a closed notebook, soft morning window light, steam curling upward, warm brown tones with a faint glow around the wick.';
  const overlay = 'COFFEE BREAK, hand-poured candle';
  for (const separator of [' ', '\n', '\n\n']) {
    const reply = `Caption\nPoured by hand in small batches. Slow, even burn.\n\nOn-image text: ${overlay}${separator}Suggested scene: ${scene}\n\nHashtags: #handpouredcandle #smallbatchcandles`;
    const history = [plan[0], { role: 'assistant', content: reply }];
    const result = await prepare(request, history, async args => {
      assert.ok(args.messages[0].content.includes(scene));
      assert.doesNotMatch(args.messages[0].content, /COFFEE BREAK|hand-poured|small batches|#handpouredcandle/);
      return { result: '{}' };
    });
    assert.equal(result.caption, scene);
    assert.ok(result.prompt.includes(scene));
    assert.doesNotMatch(result.prompt, /COFFEE BREAK|hand-poured|small batches|#handpouredcandle/);
    const accepted = await prepare(request + ' Include the suggested on-image text.', history, async () => ({ result: '{}' }));
    assert.ok(accepted.prompt.includes('User-approved on-image wording: ' + overlay));
    const denied = await prepare(request + ' Do not include the suggested on-image text.', history, async () => ({ result: '{}' }));
    assert.doesNotMatch(denied.prompt, /COFFEE BREAK/);
    const replacement = await prepare(request + ' Include the on-image text "[OPEN]".', history, async () => ({ result: '{}' }));
    assert.ok(replacement.prompt.includes('[OPEN]'));
    assert.doesNotMatch(replacement.prompt, /COFFEE BREAK/);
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
    { role: 'assistant', content: '| Post | Visual | Caption |\n| --- | --- | --- |\n| Rose soap | A white rose on slate | Bloom now! |\n| Coffee candle | A lit wick beside a demitasse | Slow mornings! |' },
  ];
  const result = await prepare(named, history, async options => {
    assert.doesNotMatch(options.messages[0].content, /Rose soap|white rose/);
    return { result: '{}' };
  });
  assert.ok(result.prompt.includes('A lit wick beside a demitasse'));
  assert.doesNotMatch(result.prompt, /Rose soap|Slow mornings/);
});

test('an ordinal calendar choice keeps its subject when the visual cell only describes framing', async () => {
  const history = [
    { role: 'user', content: 'Give me a content calendar with visual directions for Instagram.' },
    { role: 'assistant', content: '| Product | Visual | Caption | CTA |\n| --- | --- | --- | --- |\n| Rose soap | In a garden | Fresh roses | Buy now |\n| Coffee candle | Overhead shot beside a demitasse | Slow mornings | Tap here |' },
  ];
  const result = await prepare('Draw the second one', history, async () => ({ result: '{}' }));
  assert.ok(result.prompt.includes('Coffee candle'));
  assert.ok(result.prompt.includes('Overhead shot beside a demitasse'));
  assert.doesNotMatch(result.prompt, /Rose soap|Fresh roses|Buy now|Slow mornings|Tap here/);
});

test('ordinary visual briefs retain a subject above lighting or visual subheadings', async () => {
  for (const heading of ['Lighting:', 'Visual:']) {
    const scene = `A basilisk on a rock.\n${heading} side-light its scales.`;
    const result = await prepare('Draw the above scene', [{ role: 'assistant', content: scene }], async () => ({ result: '{}' }));
    assert.ok(result.prompt.includes(scene));
  }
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

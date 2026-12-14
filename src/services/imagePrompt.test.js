import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanImagePrompt,
  extractImagePrompt,
  imagePromptCaption,
  imagePromptSeed,
  prepareImageGeneration,
  resolveImageSceneContext,
} from './imagePrompt.js';

test('uses the requested subject even when a model embellishes or returns a placeholder', () => {
  const subject = 'a flying elephant';
  for (const suggestion of ['...', 'family portrait', 'a flying elephant, huge feathered wings above a golden savanna']) {
    const result = prepareImageGeneration({
      modelText: `[IMAGE_GEN: ${suggestion}]`,
      userText: `Please generate an image of ${subject}`,
    });
    assert.equal(result.prompt, subject);
    assert.equal(result.caption, subject);
    assert.equal(extractImagePrompt(result.content), subject);
  }
});

test('preserves counts, camera, dimensions, exclusions, medium and exact visible text', () => {
  const request = 'Generate a photograph of exactly 3 elephants, the smallest wearing a red hat, low angle, 16:9, no people, sign reading "[SAVE WATER]"';
  const result = prepareImageGeneration({ modelText: '[IMAGE_GEN: an elephant in a savanna]', userText: request });
  assert.equal(result.prompt, request);
  assert.equal(extractImagePrompt(result.content), request);
  assert.equal(cleanImagePrompt('Create an image of a sign reading "[OPEN]"'), 'a sign reading "[OPEN]"');
});

test('local spatial references and possessives do not pull in unrelated history', () => {
  const userText = 'Create an image of an elephant flying above the clouds with its trunk curled';
  const history = [{ role: 'assistant', content: 'A fox beside a blue lake.' }];
  assert.equal(resolveImageSceneContext(userText, history), '');
  assert.equal(prepareImageGeneration({ userText }).prompt, 'an elephant flying above the clouds with its trunk curled');
});

test('a named follow-up uses the matching recent artwork brief and keeps the current caption verbatim', () => {
  const brief = 'Design brief for the coffee candle Instagram post. Use an amber jar on a cream background, headline "Morning Light".';
  const history = [
    { role: 'user', content: 'Give me a design brief for a coffee candle Instagram post.' },
    { role: 'assistant', content: brief },
  ];
  const userText = 'Create the coffe candle post imge for instagram ! Change the headline to "[FIRST LIGHT]".';
  const sceneContext = resolveImageSceneContext(userText, history);
  const result = prepareImageGeneration({ userText, sceneContext, modelText: '[IMAGE_GEN: a beach]' });
  assert.ok(sceneContext.includes(brief));
  assert.equal(result.caption, userText);
  assert.ok(result.prompt.startsWith(userText));
  assert.ok(result.prompt.includes('amber jar'));
  assert.doesNotMatch(result.prompt, /beach/);
});

test('a named artwork request does not import old subjects, outside material, or unrelated discussions', () => {
  const userText = 'Make the winter market banner';
  const question = { role: 'user', content: 'Design brief for a winter market banner' };
  const answer = { role: 'assistant', content: 'Use evergreen lettering on an ivory background.' };
  assert.ok(resolveImageSceneContext(userText, [question, answer]).includes(answer.content));
  for (const request of ['Make a winter market banner', 'Make the spring market banner', 'Make the Instagram post', 'Make the winter market banner from scratch']) {
    assert.equal(resolveImageSceneContext(request, [question, answer]), '');
  }
  const unrelated = [
    { role: 'user', content: 'What is the background of the winter market?' },
    { role: 'assistant', content: 'Its history dates back to 1905.' },
  ];
  assert.equal(resolveImageSceneContext(userText, [question, answer, ...unrelated]), '');
  for (const metadata of [{ workspaceHistory: true }, { privateTalio: true }, { attachments: [{ name: 'notes.txt' }] }, { promptContent: 'External page text' }]) {
    assert.equal(resolveImageSceneContext(userText, [{ ...question, ...metadata }, answer]), '');
  }
  assert.equal(resolveImageSceneContext(userText, [question, { ...answer, media: { articles: [] } }]), '');
});

test('an image request without a subject asks a resumable question without using an invented scene', () => {
  for (const userText of ['Create an image', 'Could you please make me a picture?', 'Generate an illustration for me, please!', 'Create an image of something']) {
    const result = prepareImageGeneration({ userText, modelText: '[IMAGE_GEN: an invented city]' });
    assert.equal(result.prompt, undefined);
    assert.equal(result.content, 'What would you like the image to show?');
    assert.deepEqual(result.clarification, { goal: userText, questions: [result.content] });
  }
  const userText = 'Create an image';
  const prepare = modelText => prepareImageGeneration({ userText, modelText, useModelDescription: true });
  assert.equal(prepare('[IMAGE_GEN: Create an image]').prompt, undefined);
  assert.equal(prepare('[IMAGE_GEN: ...]').prompt, undefined);
  assert.match(prepare('[IMAGE_GEN: A red canoe on the supplied map]').prompt, /red canoe/);
  assert.match(prepareImageGeneration({ userText, sceneContext: 'A lilac in bloom' }).prompt, /lilac in bloom/);
  assert.equal(prepareImageGeneration({ userText, sceneContext: 'Make me a picture' }).prompt, undefined);
  assert.equal(resolveImageSceneContext('Draw the above scene', [
    { role: 'user', content: userText },
    { role: 'assistant', content: 'What should it show?', clarification: { goal: userText } },
  ]), '');
  assert.equal(prepareImageGeneration({ userText: 'Create an image of a dot' }).prompt, 'a dot');
});

test('resolves a referenced scene from conversation and asks when the source is absent', () => {
  const scene = 'A red fox beside a blue lake under snowy mountains.';
  const request = 'Can you create an image of the above scene!';
  const history = [
    { role: 'assistant', content: scene },
    { role: 'assistant', content: 'Please provide the details of the scene.' },
  ];
  const sceneContext = resolveImageSceneContext(request, history);
  assert.equal(sceneContext, scene);
  const result = prepareImageGeneration({ modelText: '[IMAGE_GEN: a fox in a jungle]', userText: request, sceneContext });
  assert.ok(result.prompt.includes(scene));
  assert.doesNotMatch(result.prompt, /jungle|Please provide/);
  assert.ok(extractImagePrompt(result.content).includes(scene));
  assert.equal(prepareImageGeneration({ modelText: '[IMAGE_GEN: a random portrait]', userText: request }).prompt, undefined);
  assert.equal(resolveImageSceneContext('Create an image of that fox in watercolor', history), scene);
});

test('edits the actual reference using only the current changes while retaining the history for conversation', () => {
  const request = 'Change the hat to blue, remove the child, and keep the same camera angle';
  const scene = 'A family portrait with a child, a red hat, and a low camera angle';
  const result = prepareImageGeneration({
    userText: request, sceneContext: scene, referenceImage: 'https://example.org/portrait.png',
    modelText: '[IMAGE_GEN: polished portrait with new studio lighting]',
  });
  assert.ok(result.prompt.startsWith(request));
  assert.ok(!result.prompt.includes(scene));
  assert.match(result.prompt, /supplied image/);
  assert.doesNotMatch(result.prompt, /studio lighting/);
  assert.equal(result.caption, request);
  assert.ok(extractImagePrompt(result.content).includes(scene));
  assert.ok(extractImagePrompt(result.content).includes(request));
  const second = prepareImageGeneration({
    userText: 'Now make it green', sceneContext: extractImagePrompt(result.content),
    referenceImage: 'https://example.org/blue-hat.png', useModelDescription: true,
    modelText: '[IMAGE_GEN: swap the red hat for a blue one]',
  });
  assert.match(second.prompt, /Now make it green/);
  assert.doesNotMatch(second.prompt, /blue|red|child/);
});

test('attachment-derived visual descriptions survive the generation step', () => {
  const request = 'Turn this image into a watercolor';
  const description = 'A grey cat seated on a patterned blue chair in watercolor.';
  const result = prepareImageGeneration({
    userText: request, modelText: `[IMAGE_GEN: ${description}]`, useModelDescription: true,
  });
  assert.ok(result.prompt.includes(description));
  assert.ok(result.prompt.includes(request));
  assert.equal(result.caption, request);
});

test('cleans legacy nested prompts for cards, lightboxes and later edits', () => {
  const initial = 'MANDATORY USER REQUIREMENTS (preserve every detail exactly): a flying elephant\n\nADDITIVE VISUAL REFINEMENT (must not override the requirements above): a winged elephant over a golden savanna';
  assert.equal(imagePromptCaption(initial), 'a flying elephant');
  const edited = `BASE SCENE (preserve unless explicitly changed): ${initial} MANDATORY USER CHANGES (apply exactly; these override conflicting base details): Raise the trunk ADDITIVE VISUAL REFINEMENT (must not override the requirements above): new rim lighting`;
  assert.equal(imagePromptCaption(edited), 'a flying elephant Raise the trunk');
  assert.equal(imagePromptCaption('A billboard reading "BASE SCENE"'), 'A billboard reading "BASE SCENE"');
});

test('derives prompt-specific seeds', () => {
  assert.notEqual(imagePromptSeed('elephant'), imagePromptSeed('family portrait'));
});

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

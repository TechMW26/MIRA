import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAssistantIdentityResponse,
  buildGreetingResponse,
  getPreviousGeneratedImageContext,
  getMostRecentAssistantMessage,
  isPreviousImageEditRequest,
  isAssistantIdentityQuestion,
  isSimpleGreeting,
} from './contextPolicy.js';
import { selectModelTools } from './modelTools.js';

test('simple greetings form a hard text-only context boundary', () => {
  assert.equal(isSimpleGreeting('Hey'), true);
  assert.equal(isSimpleGreeting('Good morning!'), true);
  assert.equal(isSimpleGreeting('Hello, ssup ?'), true);
  assert.equal(isSimpleGreeting("Hey, what's up?"), true);
  assert.equal(isSimpleGreeting('Yo sup'), true);
  assert.equal(isSimpleGreeting('Hey, generate an image'), false);
  assert.equal(isSimpleGreeting('Hello, search the latest news'), false);
  assert.doesNotMatch(buildGreetingResponse('Hey'), /IMAGE_GEN|MIRA_TOOL/i);
  assert.deepEqual(selectModelTools({ disableTools: true }), []);
});

test('assistant identity questions stay conversational and produce a grounded MIRA answer', () => {
  assert.equal(isAssistantIdentityQuestion('Tell me something about yourself!'), true);
  assert.equal(isAssistantIdentityQuestion('Who are you?'), true);
  assert.equal(isAssistantIdentityQuestion('What can you do?'), true);
  assert.equal(isAssistantIdentityQuestion('Tell me something about the Algae tree'), false);
  assert.equal(isAssistantIdentityQuestion('Search the latest MIRA release'), false);
  assert.match(buildAssistantIdentityResponse(), /MIRA/);
  assert.match(buildAssistantIdentityResponse(), /MW FutureTech/);
  assert.doesNotMatch(buildAssistantIdentityResponse(), /definition|pronoun|dictionary/i);
});

test('MIRA answers questions about her own pronouns without changing the speaker of a writing request', () => {
  for (const question of ['What are your pronouns?', 'MIRA, are you female?', "What's your gender?"]) {
    assert.equal(isAssistantIdentityQuestion(question), true);
    assert.match(buildAssistantIdentityResponse(question), /female AI assistant.*she\/her/);
  }
  assert.equal(isAssistantIdentityQuestion('What are his pronouns?'), false);
  assert.equal(isAssistantIdentityQuestion('Translate “What are your pronouns?” into French'), false);
});

test('routes only explicit previous-image edits through image context', () => {
  assert.equal(isPreviousImageEditRequest('Make an image of a blue elephant'), false);
  assert.equal(isPreviousImageEditRequest('Change the previous image background to blue'), true);
  assert.equal(isPreviousImageEditRequest('Refine this generated image and keep the face'), true);
  assert.equal(isPreviousImageEditRequest('Make it brighter'), true);
  const priorImage = { role: 'assistant', content: '[IMAGE_GEN: a candle]' };
  const subsequentCaption = { role: 'assistant', content: 'Bring the coffeehouse home.' };
  assert.equal(isPreviousImageEditRequest('Make it warmer', [priorImage]), true);
  assert.equal(isPreviousImageEditRequest('Make it warmer', [priorImage, subsequentCaption]), false);
  assert.equal(isPreviousImageEditRequest('Make the previous image warmer', [priorImage, subsequentCaption]), true);

  assert.deepEqual(getPreviousGeneratedImageContext([
    {
      role: 'assistant',
      content: '[IMAGE_GEN: a studio portrait]',
      generatedMedia: { images: [{ url: 'https://blob.example/portrait.png' }] },
    },
    { role: 'user', content: 'That looks good.' },
    { role: 'assistant', content: 'Glad you like it.' },
  ]), {
    prompt: 'a studio portrait',
    referenceImage: 'https://blob.example/portrait.png',
  });
});

test('media generation tools require current-turn media intent', () => {
  const generalTools = selectModelTools();
  assert.equal(generalTools.some((tool) => tool.function.name === 'image.generate'), false);
  assert.equal(generalTools.some((tool) => tool.function.name === 'video.generate'), false);

  const imageTools = selectModelTools({ allowImageGeneration: true });
  assert.equal(imageTools.some((tool) => tool.function.name === 'image.generate'), true);
  assert.equal(imageTools.some((tool) => tool.function.name === 'video.generate'), false);
});

test('web search can be withheld for self-contained turns', () => {
  const tools = selectModelTools({ allowWebSearch: false });
  assert.equal(tools.some((tool) => tool.function.name === 'web.search'), false);
  assert.equal(tools.some((tool) => tool.function.name === 'task.run'), true);
});

test('desktop command tools are exposed only through an advertised desktop runtime', () => {
  const webTools = selectModelTools();
  assert.equal(webTools.some((tool) => tool.function.name === 'shell.run'), false);

  const desktopTools = selectModelTools({
    runtime: {
      runtime: 'desktop',
      capabilities: [
        'web.search',
        'calculator.evaluate',
        'task.run',
        'shell.run',
        'test.run',
        'git.status',
        'git.info',
        'git.push',
        'change.undo',
      ],
    },
  });
  assert.equal(desktopTools.some((tool) => tool.function.name === 'shell.run'), true);
  assert.equal(desktopTools.some((tool) => tool.function.name === 'git.push'), true);
  assert.equal(desktopTools.some((tool) => tool.function.name === 'change.undo'), true);
  assert.equal(desktopTools.some((tool) => tool.function.name === 'filesystem.write'), false);
});

test('only the most recent assistant turn can anchor a refinement', () => {
  const latest = getMostRecentAssistantMessage([
    { role: 'assistant', content: '[IMAGE_GEN: an old scene]' },
    { role: 'user', content: 'Explain gravity' },
    { role: 'assistant', content: 'Gravity attracts masses.' },
  ]);
  assert.equal(latest.content, 'Gravity attracts masses.');
});

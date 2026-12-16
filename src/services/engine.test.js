import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachedArtworkTarget,
  isFactBasedQuestion,
  isImageCapabilityQuestion,
  isNonGenerationMediaRequest,
  needsFreshInformation,
  processQuery,
  shouldUseModelThinking,
} from './engine.js';

test('a request to apply uploaded artwork identifies the target from the current instruction', () => {
  for (const [request, target] of [
    [String.raw`Now add this lable to the \candle please !`, 'the candle'],
    ['Could you put my attached logo onto the amber jar?', 'the amber jar'],
    ['Please apply the uploaded artwork on the previous picture.', 'the previous picture'],
  ]) {
    assert.equal(attachedArtworkTarget(request), target);
    assert.equal(processQuery(request, true).interpretation.route, 'image');
  }
  for (const request of ['What does this label say?', 'How do I add this logo to a bottle?',
    'Put this label on my form field', 'Add this logo to the video', 'Edit this uploaded image to make it brighter',
    'Write a caption about adding this artwork to the candle', 'Add a handwritten label to this photo']) {
    assert.equal(attachedArtworkTarget(request), '', request);
  }
});

test('requires web validation for fact-based questions, including conversational wrappers', () => {
  assert.equal(processQuery('Explain how gravity works').needsSearch, true);
  assert.equal(processQuery('What does recursion mean?').needsSearch, true);
  assert.equal(processQuery('Okay can you let me know what an algae tree is?').needsSearch, true);
  assert.equal(processQuery('Is giant kelp an algae?').needsSearch, true);
  assert.equal(isFactBasedQuestion('Could you please tell me who founded Anthropic?'), true);
});

test('keeps assistant identity and capability questions out of web retrieval', () => {
  assert.equal(processQuery('Tell me something about yourself!').needsSearch, false);
  assert.equal(processQuery('Introduce yourself').needsSearch, false);
  assert.equal(processQuery('What can you do?').needsSearch, false);
});

test('routes current, explicit, and high-stakes facts to search', () => {
  assert.equal(processQuery('What is the latest Bitcoin price?').needsSearch, true);
  assert.equal(processQuery('Search the web for MIRA release notes').needsSearch, true);
  assert.equal(processQuery('What are the current visa regulations for India?').needsSearch, true);
  assert.equal(processQuery('इंटरनेट पर खोजो कि आज बिटकॉइन की कीमत क्या है').needsSearch, true);
  assert.equal(processQuery('Busca en internet las noticias actuales').needsSearch, true);
  assert.equal(processQuery('在网上搜索今天的新闻').needsSearch, true);
  assert.equal(processQuery('ابحث في الإنترنت عن أحدث الأخبار').needsSearch, true);
});

test('identifies requests that require newest-first evidence', () => {
  assert.equal(needsFreshInformation('What is the latest release?'), true);
  assert.equal(needsFreshInformation('Explain the release process'), false);
  assert.equal(needsFreshInformation('आज की ताज़ा खबर क्या है?'), true);
  assert.equal(needsFreshInformation('最新ニュースを調べて'), true);
});

test('routes sufficiently specific niche topics to search', () => {
  assert.equal(processQuery('Tell me about AlgaeTree BioUrban').needsSearch, true);
  assert.equal(processQuery('Tell me something about the Algae tree').needsSearch, true);
  assert.equal(processQuery('What is an algae tree?').needsSearch, true);
});

test('does not expose model-routing metadata', () => {
  assert.equal('model' in processQuery('Hello there'), false);
  assert.equal('model' in processQuery('Build a React component'), false);
});

test('keeps greetings and ordinary conversation out of media generation', () => {
  assert.equal(processQuery('Hey').classification.intent, 'general');
  assert.equal(processQuery('Hello there').interpretation.imageIntent, false);
  assert.equal(processQuery('How are you?').interpretation.videoIntent, false);
  assert.equal(processQuery('Please generate an image of an elephant').interpretation.imageIntent, true);
});

test('routes visual briefs by their requested asset, including typos and subject-first descriptions', () => {
  for (const request of [
    'Create the coffe candle post imge for instagram !',
    'I am launching a new product. Please create an image for Instagram.',
    'I’d love for you to create an image of a candle',
    'Create an Instagram post with an image of my coffee candle',
    'Please make a neighborhood summer night market grand opening flyer for print',
    'For our new candle collection can you design a launch graphic?',
    'Create a cinematic product photo for the website hero',
    'I need an album cover for our video',
    'Could you make a video thumbnail for my reel?',
    'Design an Instagram post for the autumn sale',
    'Create an image of a cocker spaniel. Add a caption reading "Hello!"',
    'Generate an illustration of एक मोमबत्ती',
    'Make a mountain iamge for my wall',
    'Please genrate a market day graphic',
    'I need an Instagram story graphic for my shop',
    'Please create a "no text" product photo',
    'Could u make an insta graphic?',
    'Turn my pencil sketch into a photo',
    'Create an image',
  ]) {
    assert.equal(processQuery(request).interpretation.route, 'image', request);
    assert.equal(isNonGenerationMediaRequest(request), false, request);
  }
});

test('image references in text, source lookup and implementation requests do not start generation', () => {
  for (const request of [
    'How do I edit this image?',
    'Can I make an image from this sketch?',
    'Explain how to draw a coffee candle',
    'I want to create an image but what are good fonts?',
    'Explain the quoted instruction “Create an image of a motorcycle”',
    'Make a short caption for the launch image',
    'Write an Instagram caption for an image of the new candle',
    'Generate a detailed image prompt for a coffee candle ad',
    'Create a brief for an illustrator to draw my logo',
    'Create a report with pictures of each product',
    'Find me a photo of the original candle',
    'Show me existing photos of the launch',
    'Please do not generate an image of the mascot',
  ]) {
    assert.equal(processQuery(request).interpretation.route, 'chat', request);
    assert.equal(isNonGenerationMediaRequest(request), true, request);
  }
  for (const request of [
    'Create an image gallery using React',
    'Make an image generator app',
    'Write code to make it brighter',
  ]) assert.equal(processQuery(request).interpretation.route, 'code', request);
  assert.equal(processQuery('Create an Instagram post').interpretation.imageIntent, false);
});

test('distinguishes general image capability questions from concrete requests and technical questions', () => {
  for (const request of ['Can you generate images here?', 'Do you support image generation?', 'Are you able to edit pictures in this chat?']) {
    assert.equal(isImageCapabilityQuestion(request), true, request);
    const result = processQuery(request);
    assert.equal(result.interpretation.route, 'chat', request);
    assert.equal(result.needsSearch, false, request);
  }
  for (const request of ['Can you generate an image of my dog?', 'Create an image', 'How do I generate an image?', 'What model do you use?']) {
    assert.equal(isImageCapabilityQuestion(request), false, request);
  }
});

test('keeps video as the deliverable when a still image is the source', () => {
  for (const request of ['Create a reel from the product image', 'Animate this picture', 'Turn the poster into a video', 'Generate a short video of a candle']) {
    assert.equal(processQuery(request).interpretation.route, 'video', request);
  }
});

test('does not turn creative, transformation, calculation, or implementation work into web searches', () => {
  assert.equal(processQuery('Write a poem about gravity').needsSearch, false);
  assert.equal(processQuery('Translate this sentence into Hindi').needsSearch, false);
  assert.equal(processQuery('Calculate 37 * 42').needsSearch, false);
  assert.equal(processQuery('Build a React component for a profile card').needsSearch, false);
});

test('uses reasoning only when request complexity justifies its latency', () => {
  assert.equal(shouldUseModelThinking({ complexity: 'low' }), false);
  assert.equal(shouldUseModelThinking({ complexity: 'medium' }), true);
  assert.equal(shouldUseModelThinking({ complexity: 'low', hasAttachments: true }), true);
  assert.equal(shouldUseModelThinking({ complexity: 'low', document: true }), true);
});

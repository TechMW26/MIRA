import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRunAgentTask } from './agentTask.js';
import { buildSearchToolGuidance, decideRetrievalPolicy, declinesWebResearch, definitionLookupScope } from './retrievalPolicy.js';

test('unverified definitions receive source-free guidance without example citation IDs', () => {
  const guidance = buildSearchToolGuidance({definitionSubject:'event horizon', definitionIntent:{kind:'concept'}, hasDefinitionEvidence:false});
  assert.match(guidance, /web check was inconclusive/);
  assert.doesNotMatch(guidance, /\[S\d+\]/);
});

test('verifies the literal name before answering a public definition', () => {
  for (const [request, name] of [
    ['Can you tell me what an algaetree is ?', 'algaetree'],
    ['Please search the web first and tell me what an algaetree is.', 'algaetree'],
    ['Could you please explain what LuminoFern is?', 'LuminoFern'],
    ['Who was Ada Lovelace?', 'Ada Lovelace'],
    ['What does C++ mean?', 'C++'],
  ]) {
    const { subject } = definitionLookupScope(request);
    assert.equal(subject, name);
    const policy = decideRetrievalPolicy({ definitionSubject: subject });
    assert.equal(policy.definitionSubject, name);
    assert.equal(policy.search, true);
    assert.equal(policy.includeMedia, true);
    for (const guard of ['researchDeclined', 'websiteInspection', 'directConversation', 'hasAuthoritativeContext']) {
      const disabled = decideRetrievalPolicy({ definitionSubject: subject, [guard]: true });
      assert.equal(disabled.search, false);
      assert.equal(disabled.definitionSubject, undefined);
    }
  }
});

test('uses the local meaning of names supplied by the user, their project or files', () => {
  for (const [question, context] of [
    ['What is our private account codename?', {}],
    ['What does ABC mean in the document?', {}],
    ['Define LocalSettings.json', {}],
    ['What is Northlantern?', { history: [{ role: 'user', content: 'We call the internal prototype Northlantern.' }] }],
    ['Define Northlantern', { history: [{ role: 'user', content: 'Northlantern means an unfinished design.' }] }],
    ['What is Northlantern?', { history: [{ role: 'user', attachments: [{ parsedText: 'Northlantern is a working title.' }] }] }],
    ['What is Northlantern?', { projectContext: { projectProfile: { instructions: 'Northlantern is our working title.' } } }],
    ['What is Northlantern?', { projectContext: { conversations: { first: { turns: { a: { request: 'Our internal app is Northlantern.' } } } } } }],
  ]) {
    assert.deepEqual(definitionLookupScope(question, context), { subject: '', localOnly: true });
  }
  assert.equal(definitionLookupScope('What is Northlantern?', {
    history: [{ role: 'user', content: 'I heard the name Northlantern yesterday.' }],
    projectContext: { conversations: { first: { turns: { a: { request: 'What is Northlantern?', outcome: 'Northlantern might be a private art project.' } } } } },
  }).subject, 'Northlantern');
});

test('other work keeps its normal tools and conversational routing', () => {
  for (const question of [
    'What is the meaning of life?', 'What do you believe about it?',
    'Write a poem about LuminoFern.', 'What is the weather in Delhi?',
    'What is 47 times 53?', 'What is the capital of France?',
    'Who is the CEO of Apple?', 'What is Ada Lovelace known for?',
    'What is the best way to compare two plans?', 'Tell me about yourself.',
  ]) assert.equal(definitionLookupScope(question).subject, '', question);
});

test('classifier hints leave text search decisions to the model', () => {
  assert.deepEqual(decideRetrievalPolicy({ engineNeedsSearch: true }), {
    search: false,
    includeMedia: true,
    allowSearchTool: true,
    searchPriority: false,
  });
});

test('researched explanations follow the intended meaning and only cite matching records', () => {
  const question = { definitionSubject: 'Mercury' };
  const concept = buildSearchToolGuidance({ ...question, definitionIntent: { kind: 'concept', qualifier: 'Untrusted text' } });
  const entity = buildSearchToolGuidance({ ...question, definitionIntent: { kind: 'entity' } });
  assert.match(concept, /concrete example/);
  assert.match(concept, /no suitable source/);
  assert.match(entity, /specific subject/);
  assert.doesNotMatch(entity, /established background from knowledge/);
  for (const guidance of [concept, entity, buildSearchToolGuidance(question)]) {
    assert.match(guidance, /Cite only supplied records/);
    assert.match(guidance, /Select sources silently/);
    assert.doesNotMatch(guidance, /Untrusted text|two or three sentences suffice/);
  }
});

test('explicit media needs prioritize the model search tool', () => {
  assert.deepEqual(decideRetrievalPolicy({ mediaRequested: true }), {
    search: true,
    includeMedia: true,
    allowSearchTool: true,
    searchPriority: true,
  });
  assert.deepEqual(decideRetrievalPolicy({ visualSearch: true }), {
    search: true,
    includeMedia: true,
    allowSearchTool: true,
    searchPriority: true,
  });
  assert.deepEqual(decideRetrievalPolicy({ engineNeedsSearch: true, contextualMedia: true }), {
    search: false,
    includeMedia: true,
    allowSearchTool: true,
    searchPriority: false,
  });
});

test('website inspection and greetings bypass generic retrieval', () => {
  assert.deepEqual(decideRetrievalPolicy({ websiteInspection: true, manualSearch: true }), {
    search: false,
    includeMedia: false,
    allowSearchTool: false,
    searchPriority: false,
  });
  assert.deepEqual(decideRetrievalPolicy({ simpleGreeting: true, engineNeedsSearch: true }), {
    search: false,
    includeMedia: false,
    allowSearchTool: false,
    searchPriority: false,
  });
  assert.deepEqual(decideRetrievalPolicy({ simpleGreeting: true, manualSearch: true }), {
    search: false,
    includeMedia: false,
    allowSearchTool: false,
    searchPriority: false,
  });
  assert.deepEqual(decideRetrievalPolicy({ directConversation: true, engineNeedsSearch: true }), {
    search: false,
    includeMedia: false,
    allowSearchTool: false,
    searchPriority: false,
  });
});

test('manual web mode asks the model to call search instead of prefetching', () => {
  assert.deepEqual(decideRetrievalPolicy({ manualSearch: true }), {
    search: false,
    includeMedia: true,
    allowSearchTool: true,
    searchPriority: true,
  });
});

test('self-contained attachments disable search despite unrelated router signals', () => {
  assert.deepEqual(decideRetrievalPolicy({
    hasAuthoritativeContext: true,
    engineNeedsSearch: true,
    contextualSearch: true,
  }), {
    search: false,
    includeMedia: false,
    allowSearchTool: false,
    searchPriority: false,
  });
  assert.equal(buildSearchToolGuidance({ allowSearchTool: false }).includes('Do not search'), true);
});

test('an explicit offline discussion overrides the search toggle and classifier', () => {
  for (const prompt of ["Let's move away from the facts please, do you believe in the theory?", "Don't search the web. Give me your view.", "Design a workshop without browsing."]) {
    const policy = decideRetrievalPolicy({ researchDeclined: declinesWebResearch(prompt), manualSearch: true, engineNeedsSearch: true });
    assert.equal(policy.allowSearchTool, false);
    assert.equal(policy.search, false);
  }
  assert.equal(declinesWebResearch('Compare the evidence for the theory'), false);
  assert.equal(declinesWebResearch('Do you think the latest result changes the theory?'), false);
});

test('mentioning research in an offline reflection does not open a task runner', () => {
  const allowWebResearch = false;
  assert.equal(shouldRunAgentTask({text:'No web research please. What do you think?', allowWebResearch}), false);
  assert.equal(shouldRunAgentTask({text:'Plan a small workshop without browsing.', allowWebResearch}), true);
});

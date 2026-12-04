import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRunAgentTask } from './agentTask.js';
import { buildSearchToolGuidance, decideRetrievalPolicy, declinesWebResearch } from './retrievalPolicy.js';

test('classifier hints leave text search decisions to the model', () => {
  assert.deepEqual(decideRetrievalPolicy({ engineNeedsSearch: true }), {
    search: false,
    includeMedia: false,
    allowSearchTool: true,
    searchPriority: false,
  });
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
    includeMedia: false,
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
    includeMedia: false,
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

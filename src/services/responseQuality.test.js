import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendDefinitionSources,
  assessResponseQuality,
  humanizeAssistantText,
  polishAssistantAnswer,
  removeResponseRepetition,
} from './responseQuality.js';

const yachtSearch = {
  results: [{
    title: "India's most expensive yacht is owned by Lakshmi Mittal",
    snippet: 'The Amevi yacht is reported to be worth about Rs 1,000 crore.',
    url: 'https://example.com/yacht',
  }],
};

test('public definitions show retrieved source links even when the model supplies only prose', () => {
  const records = [
    {url: 'https://www.example.org/about', title: 'Title with [untrusted](markup)'},
    {url: 'https://example.org/'},
    {url: 'javascript:alert(1)'},
    {url: 'https://name:secret@example.com/'},
    {url: 'https://publisher.example/project_(A)'},
  ];
  const answer = 'It is a public project.';
  const linked = appendDefinitionSources(answer, records);
  assert.equal(linked, answer + '\n\nLookup source: [example.org](<https://www.example.org/about>)');
  assert.equal(appendDefinitionSources(linked, records), linked);
  assert.equal(appendDefinitionSources(answer, []), answer);
  assert.equal(appendDefinitionSources('The maker describes a public project. [S5]', records), 'The maker describes a public project. [publisher.example](<https://publisher.example/project_(A)>)');
  assert.equal(appendDefinitionSources('Two records. [S1, S5][S5]', records), 'Two records. [example.org](<https://www.example.org/about>) · [publisher.example](<https://publisher.example/project_(A)>)');
  assert.equal(appendDefinitionSources('See [this project](https://invented.example/) [S98]', records), 'See this project\n\nLookup source: [example.org](<https://www.example.org/about>)');
});

test('an empty definition lookup removes unsupported citations cleanly from prose', () => {
  const answer = 'This is hypothetical [S1]. [Source](https://invented.example/). A web check was inconclusive.';
  assert.equal(appendDefinitionSources(answer, []), 'This is hypothetical. A web check was inconclusive.');
});

test('retrieval success does not prove the requested fact', () => {
  const check = answer => assessResponseQuality({ answer, userQuery: 'Who owns Amevi now?', searchData: yachtSearch });
  assert.equal(check('I cannot verify current ownership. The article names an owner but gives no date.').ok, true);
  assert.deepEqual(check('The search returned no results.').reasons, ['incorrect-retrieval-status']);
  assert.equal(check('I am Mira. I cannot browse the internet.').ok, false);
});

test('rejects a pasted snippet while allowing short, translated or paraphrased answers', () => {
  const snippet = 'The community submitted three different proposals for the library, including a room for public workshops.';
  const check = answer => assessResponseQuality({ answer, userQuery: 'How many proposals?', searchData: {results: [{title:'Library proposals', snippet}]} });
  assert.deepEqual(check(snippet).reasons, ['copied-search-snippet']);
  assert.equal(check('Three.').ok, true);
  assert.equal(check('तीन प्रस्ताव आए थे।').ok, true);
});

test('accepts a MIRA self-description when the user asks for it', () => {
  const result = assessResponseQuality({
    answer: "I'm MIRA, an AI assistant built by MW FutureTech.",
    userQuery: 'Tell me something about yourself!',
  });
  assert.equal(result.ok, true);
});

test('accepts a direct cited grounded answer', () => {
  const result = assessResponseQuality({
    answer: "India's most expensive yacht is reported to be Lakshmi Mittal's Amevi, valued around Rs 1,000 crore [1].",
    userQuery: 'What is the most expensive yacht in India?',
    searchQuery: 'most expensive yacht in India',
    searchData: yachtSearch,
  });
  assert.equal(result.ok, true);
});

test('polishes grounded answers without removing meaningful numbers', () => {
  const result = polishAssistantAnswer(
    'The device utilizes algae [1, 3]. Here are some key facts:\n\n- It can match 25 trees [2, 4].',
    { grounded: true },
  );
  assert.equal(result, 'The device uses algae.\n\n- It can match 25 trees.');
});

test('humanizes prose and removes em dashes without changing code blocks', () => {
  const result = humanizeAssistantText(
    'It is important to note that this works — and it feels natural.\n\n```js\nconst symbol = "—";\n```',
  );
  assert.equal(
    result,
    'This works, and it feels natural.\n\n```js\nconst symbol = "—";\n```',
  );
});

test('removes canned acknowledgments and generic closing offers', () => {
  const result = polishAssistantAnswer(
    "Certainly! OAuth uses delegated authorization.\n\nLet me know if you'd like more details!",
  );
  assert.equal(result, 'OAuth uses delegated authorization.');
  assert.equal(polishAssistantAnswer('Surety bonds protect the project owner.'), 'Surety bonds protect the project owner.');
});

test('removes a redundant grounded summary label and repairs a run-on sources heading', () => {
  const result = polishAssistantAnswer(
    '## Summary AlgaeTree captures carbon.\n\n## Sources - [Article](https://example.com)',
    { grounded: true },
  );
  assert.equal(result, 'AlgaeTree captures carbon.\n\n### Sources\n\n- [Article](https://example.com)');
});

test('removes repeated model-loop paragraphs and their trailing fragment', () => {
  const repeated = 'Maine project context se samjha hai ki Canact ek social platform hai. Isme profile verification facial biometrics ke through hoti hai.';
  const result = removeResponseRepetition([
    'Canact users ko profiles, polls, ratings aur nearby interactions deta hai.',
    repeated,
    repeated,
    repeated,
    'Maine project context se',
  ].join('\n\n'));

  assert.equal(
    result,
    `Canact users ko profiles, polls, ratings aur nearby interactions deta hai.\n\n${repeated}`,
  );
});

test('keeps intentional repetition inside fenced code', () => {
  const result = removeResponseRepetition([
    'This explanation is deliberately long enough to be considered for repetition detection.',
    '```txt\nrepeat me\nrepeat me\n```',
    'This explanation is deliberately long enough to be considered for repetition detection.',
  ].join('\n\n'));

  assert.equal(
    result,
    'This explanation is deliberately long enough to be considered for repetition detection.\n\n```txt\nrepeat me\nrepeat me\n```',
  );
});
test('fallback links prioritize the cited passage read for this follow-up', () => {
  const directory = { url: 'https://reviews.example/cedar' };
  const unrelated = { url: 'https://example.org/jobs', snippet: 'Former Cedar employees posted reviews.' };
  const profile = { url: 'https://cedar.example/history', snippet: 'Lee founded Cedar Works.', readForFollowup: true };
  const answer = appendDefinitionSources('Lee founded Cedar Works.', [directory, unrelated, profile], { showReferences: true });
  assert.ok(answer.includes(profile.url));
  assert.ok(!answer.includes(unrelated.url) && !answer.includes(directory.url));
});

test('research follow-ups retain available sources when the model omits links or invents a destination', () => {
  const sources = [{ url: 'https://cedar.example/about' }, { url: 'https://history.example/catalog' }];
  const answer = 'Cedar makes tables. The records do not name a founder.';
  const linked = appendDefinitionSources(answer + ' [Profile](https://unlisted.example/bio)', sources, { showReferences: true });
  assert.ok(linked.startsWith(answer));
  for (const {url} of sources) assert.ok(linked.includes(url));
  assert.doesNotMatch(linked, /unlisted\.example/);
  assert.equal(appendDefinitionSources(linked, sources, { showReferences: true }), linked);
});

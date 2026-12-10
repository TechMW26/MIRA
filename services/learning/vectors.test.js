import test from 'node:test';
import assert from 'node:assert/strict';
import { embedLearningText, fitLearningModel, rankLearningExamples } from './vectors.js';

const records = [
  { id: 'planter', question: 'How does a self-watering planter refill?', answer: 'A wick carries moisture upward by capillary action between the fibres.' },
  { id: 'dough', question: 'Why does bread dough need resting?', answer: 'Gluten strands relax after kneading, so the dough stretches without tearing.' },
  { id: 'compost', question: 'Why should a compost pile be turned?', answer: 'Aeration supplies oxygen to decomposers, helping them break down scraps.' },
  { id: 'hinge', question: 'What quiets a squeaky hinge?', answer: 'Lubricant reduces friction between the pin and the barrel.' },
].map(record => ({ ...record, vector: embedLearningText(record.question) }));
const fitted = JSON.parse(JSON.stringify(fitLearningModel(records)));

test('local encoding is unit-normalized, finite, deterministic and multilingual', () => {
  const vector = embedLearningText('Why are compost piles turned?');
  assert.equal(vector.length, 384);
  assert.ok(Math.abs(Math.hypot(...vector) - 1) < 0.00001);
  assert.deepEqual(vector, embedLearningText('Why are compost piles turned?'));
  for (const phrase of ['कम्पोस्ट में हवा', '堆肥通气', 'تسميد التربة']) assert.ok(Math.hypot(...embedLearningText(phrase)) > 0.99);
  assert.deepEqual(embedLearningText({}), Array(384).fill(0));
});

test('fitted vocabulary associations improve top-1 retrieval on held-out paraphrases; unrelated queries abstain', () => {
  const heldOut = [
    ['What is the role of capillary action?', 'planter'],
    ['What makes gluten strands relax after kneading?', 'dough'],
    ['Why do decomposers need oxygen and aeration?', 'compost'],
    ['How does lubricant reduce friction at a barrel pin?', 'hinge'],
  ];
  const hits = model => heldOut.filter(([query, expected]) => rankLearningExamples(query, records, 1, model)[0]?.id === expected).length;
  assert.equal(hits(undefined), 0);
  assert.equal(hits(fitted), heldOut.length);
  for (const unrelated of ['How do nebulae cool after a supernova?', 'What causes tidal locking?', 'Sketch a paper kite.', 'What is the oxygen isotope of a star?']) {
    assert.deepEqual(rankLearningExamples(unrelated, records, 3, fitted), [], unrelated);
  }
});

test('classical vectors still retrieve directly phrased questions for legacy and tiny corpora', () => {
  const q = 'self watering planter refill';
  assert.equal(rankLearningExamples(q, records)[0]?.id, 'planter');
  assert.equal(rankLearningExamples(q, [{ ...records[0], vector: ['invalid'] }], 1, fitLearningModel([records[0]]))[0]?.id, 'planter');
  const hindi = { question: 'कम्पोस्ट को हवा क्यों चाहिए?', answer: 'हवा जैविक पदार्थ तोड़ने वाले जीवों तक ऑक्सीजन पहुँचाती है।' };
  assert.equal(rankLearningExamples('कम्पोस्ट को हवा', [hindi])[0], hindi);
});

test('rebuilding learns only retained examples and never retrieves missing, changed or duplicate source pairs', () => {
  const retained = records.slice(1);
  const newModel = fitLearningModel(retained);
  assert.equal(newModel.documents, 3);
  assert.equal(newModel.idf.tcapillary, undefined);
  assert.deepEqual(rankLearningExamples('capillary action', retained, 1, fitted), []);
  assert.deepEqual(rankLearningExamples('capillary action', records, 1, newModel), []);
  assert.deepEqual(rankLearningExamples('capillary action', [{ ...records[0], answer: 'This is a different answer.' }], 1, fitted), []);
  assert.deepEqual(rankLearningExamples('what is a squeaky hinge', [records[3], records[3]], 3, fitted), [records[3]]);
  assert.equal(fitLearningModel([...records, records[1], {}, null]).documents, 4);
  assert.equal(fitLearningModel(records.concat({ question: 'Why are trees pruned?', answer: 'Pruning removes weak tree branches.' })).documents, 5);
  assert.deepEqual(rankLearningExamples('rainbow', null), []);
  assert.deepEqual(rankLearningExamples('   ', records), []);
  assert.deepEqual(rankLearningExamples('squeaky hinge', records, 0), []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { promotionalBrief, groundPromotionalCopy, finishPromotionalCopy } from './promotionalCopy.js';

const request = 'create a scented candle instagram post for a cooffe candle';
const option = 'For the person who says "I\'m not human until coffee." Our coffee candle is the gift version: roasted coffee aroma, 40+ hours of burn, and zero coffee-breath. 🎁☕ [Product name], in the shop now.';

test('keeps the caption and CTA while omitting a made-up burn-time clause', () => {
  const brief = promotionalBrief(request, [{role:'assistant',content:'Product brief: 40+ hours of burn.'}]);
  assert.equal(groundPromotionalCopy(option, brief), option.replace(' 40+ hours of burn,', ''));
});

test('new ad copy can use confirmed price, warranty and quantified limits from its own user brief', () => {
  const goal = 'Write an Instagram post for the Beacon speaker.';
  const caption = 'Meet Beacon. Battery life up to 12 hours. Get it for $49.95. Comes with a 2-year warranty.';
  const history = [
    {role:'user',content:'The Beacon speaker has battery life up to 12 hours. Its price is USD 49.95. Warranty: 2 years.'},
    {role:'assistant',content:'We can also offer 15% off.'},
  ];
  const brief = promotionalBrief(goal, history);
  assert.equal(groundPromotionalCopy(caption, brief), caption);
  assert.equal(groundPromotionalCopy(caption + ' Save 15% off.', brief), caption);
  assert.equal(groundPromotionalCopy('Battery life: 12 hours. Meet Beacon.', brief), 'Meet Beacon.');
  const minimum = promotionalBrief('Write a product description for the Beacon speaker. Its battery life is at least 10 hours.');
  assert.equal(groundPromotionalCopy('10+ hours of battery life.', minimum), '10+ hours of battery life.');
  assert.equal(groundPromotionalCopy('Up to 10 hours of battery life.', minimum), '');
});

test('dates, CTA timing, post order and slide counts survive', () => {
  const draft = 'Post #2: 3 slide captions for June 12. Join us at 4:30 PM. See you in 2 hours! Only 2 hours left to order the battery!';
  assert.equal(groundPromotionalCopy(draft, promotionalBrief(request)), draft);
});

test('assistant guesses, unrelated briefs, uncertainty and private or cross-chat turns cannot establish specs', () => {
  const goal = 'Write an Instagram caption for the Kite bottle.';
  const fact = 'The Kite bottle keeps drinks cold for 18 hours.';
  const scope = {conversationId:'current',userId:'writer'};
  for (const turn of [
    {role:'assistant',content:fact}, {role:'user',content:'The other flask keeps drinks cold for 18 hours.'},
    {role:'user',content:'Does the Kite bottle keep drinks cold for 18 hours?'},
    {role:'user',content:'The Kite bottle does not keep drinks cold for 18 hours.'},
    {role:'user',content:'Suppose the Kite bottle keeps drinks cold for 18 hours.'},
    {role:'user',content:fact,privateTalio:true}, {role:'user',content:fact,talioSealed:true},
    {role:'user',content:fact,webPage:{}}, {role:'user',content:fact,workspaceHistory:true},
    {role:'user',content:fact,attachments:[{}]}, {role:'user',content:fact,conversationId:'another'},
    {role:'user',content:fact,author:{uid:'another'}},
    {role:'user',content:'The Kite bottle is blue. The other flask keeps drinks cold for 18 hours.'},
  ]) assert.equal(groundPromotionalCopy('Meet Kite. Keeps drinks cold for 18 hours.', promotionalBrief(goal,[turn],scope)), 'Meet Kite.', JSON.stringify(turn));
});

test('existing copy, quotations, exports and ordinary questions retain their original text', () => {
  for (const goal of ['Export the approved post to PDF.', 'Is 40+ hours of burn a good claim?', 'Rewrite my Instagram post.', 'Create a Word file containing the approved caption.', 'Write an analysis of this Instagram caption.', 'Write this Instagram caption verbatim.']) {
    const brief = promotionalBrief(goal);
    assert.equal(brief, null, goal);
    assert.equal(groundPromotionalCopy(option, brief), option);
  }
});

test('a claim-only draft gets at most one revision and always yields a usable response', async () => {
  const brief = promotionalBrief(request);
  let calls = 0;
  const answer = await finishPromotionalCopy('40+ hours of burn.', brief, async () => { calls++; return 'A little light for slow mornings.'; });
  assert.equal(answer, 'A little light for slow mornings.');
  assert.equal(calls, 1);
  for (const retry of [async () => '80 hours of burn.', async () => { throw new Error('offline'); }]) {
    assert.match(await finishPromotionalCopy('40+ hours of burn.', brief, retry), /confirmed product detail/);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { currentPriceComparisonGap } from './priceComparison.js';

const request = 'Given current gas prices and electricity prices in India, would this be cheaper with a solar battery?';
const source = snippet => ({url: 'https://example.org/tariffs', snippet});

test('a solar article with unrelated numbers cannot establish a household fuel comparison', () => {
  const answer = currentPriceComparisonGap(request, [source('A 3 kWh solar battery costs ₹20,000. Customers also cook with gas and electricity.')]);
  assert.match(answer, /current gas and electricity rates/);
  assert.match(answer, /charging losses/);
  assert.doesNotMatch(answer, /20,000/);
});

test('a reported price must match each named input and user-supplied rates count', () => {
  const rates = source('Domestic LPG is ₹800 per cylinder; electricity is INR 6 per kWh.');
  assert.equal(currentPriceComparisonGap(request, [rates]), '');
  assert.match(currentPriceComparisonGap(request, [source('Electricity is INR 6 per kWh.')]), /current gas rate/);
  assert.equal(currentPriceComparisonGap(request + ' My LPG costs ₹800 per cylinder.', [source('Electricity is INR 6 per kWh.')]), '');
  assert.equal(currentPriceComparisonGap('Compare gas and electricity prices in 2004.', []), '');
});

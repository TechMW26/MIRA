import test from 'node:test';
import assert from 'node:assert/strict';
import { preservePlanTableTitle } from './planTable.js';

const request = 'Plan a one-day community garden opening called Cedar Lantern. Give me a compact table of three phases, owners and timing. Asha brings the seed trays at 09:00, and Malik greets volunteers at noon. Keep both assignments in the plan. Use just these details and make reasonable assumptions for the other phase.';
const header = '| Phase | Owner | Time |\n|---|---|---|';
const openRow = '| Closing / Cleanup | Assumed: Asha | 14:00 |';

test('repairs the delivered Pro and Fast plan tables without changing the named title or assumed third row', () => {
  for (const [setup, welcome] of [
    ['Opening / Setup', 'Midday / Volunteer Greeting'],
    ['Place seed trays, prepare the site and light lanterns', 'Welcome volunteers and open the event'],
  ]) {
    const actual = ['Cedar Lantern', '', header, `| ${setup} | Asha | 09:00 |`, `| ${welcome} | Malik | 12:00 |`, openRow].join('\n');
    const fixed = ['Cedar Lantern', '', header, '| Asha brings the seed trays | Asha | 09:00 |', '| Malik greets volunteers | Malik | 12:00 |', openRow].join('\n');
    assert.equal(preservePlanTableTitle(request, actual), fixed);
    assert.equal(preservePlanTableTitle(request, fixed), fixed);
  }
});

test('matches reordered columns and separate times for the same assignee while retaining table-only formatting', () => {
  const prompt = 'Draft a plan for a workshop called Book Day. Return only a table. At 2 pm, Jules collects the forms. Jules posts the results at 4 pm.';
  const table = '| Assignee | Timing | Phase | Action |\n|:---|---:|---|---|\n| **Jules** | 16:00 | 2 | Publish |\n| Jules | 14:00 | 1 | Collect |';
  assert.equal(preservePlanTableTitle(prompt, table), table.replace('Publish |', 'Jules posts the results |').replace('Collect |', 'Jules collects the forms |'));
});

test('ignores quoted, attached, conditional, ambiguous, incorrectly timed and unrelated assignments', () => {
  const table = header + '\n| Check in | Cam | 12:00 |';
  const brief = 'Plan a workshop. Give a table.';
  for (const source of [
    'An old note says “Cam packs samples at noon.”',
    'For example, Cam packs samples at noon.',
    'If there is time, Cam packs samples at noon.',
    'Cam might pack samples at noon.',
    'Cam packs samples at noon?',
    'Cam packs samples at noon. Cam tests pumps at noon.',
    'Cam packs samples at 13:00.',
    'Alex packs samples at noon.',
    '\n\nIMPORTANT: The uploaded file content is included below as plain text.\nCam packs samples at noon.',
    '\n\n=== CURRENT REQUEST CONTEXT ===\nCam packs samples at noon.',
    '\n  > Cam packs samples at noon.',
    '\n```\nCam packs samples at noon.\n```',
  ]) assert.equal(preservePlanTableTitle(brief + ' ' + source, table), table, source);
  const duplicates = table + '\n| Assemble | Cam | Noon |';
  assert.equal(preservePlanTableTitle(brief + ' Cam packs samples at noon.', duplicates), duplicates);
  const refusal = 'I can’t complete this request.\n\n' + table;
  assert.equal(preservePlanTableTitle(brief + ' Cam packs samples at noon.', refusal), refusal);
  const named = 'Plan an event called Acorn. Give me a table. Cam packs samples at noon.';
  const namedRefusal = 'I can’t complete the Acorn request.\n\n' + table;
  assert.equal(preservePlanTableTitle(named, namedRefusal), namedRefusal);
});

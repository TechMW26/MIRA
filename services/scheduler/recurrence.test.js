import assert from 'node:assert/strict';
import test from 'node:test';
import { nextOccurrence, scheduleInput } from './recurrence.js';

const when = Date.parse;
const config = { frequency:'cron', timeZone:'Asia/Kolkata', prompt:'Generate a report', cronExpression:'0 9,17 * * MON-FRI' };

test('custom cron picks the next of multiple weekday hours and rolls Friday to Monday in the chosen time zone',()=>{
  const spec=scheduleInput(config,when('2026-12-04T02:00Z'));
  assert.equal(nextOccurrence(spec,when('2026-12-04T03:30Z')),when('2026-12-04T11:30Z'));
  assert.equal(nextOccurrence(spec,when('2026-12-04T11:30Z')),when('2026-12-07T03:30Z'));
  assert.equal(nextOccurrence({...spec,cronExpression:'0 6 1 * *'},when('2026-12-04T11:30Z')),when('2027-01-01T00:30Z'));
  assert.equal(nextOccurrence({...spec,cronExpression:'*/5 * * * *'},when('2026-12-04T11:34:59Z')),when('2026-12-04T11:35Z'));
});

test('custom fixed-hour cron handles DST gaps and repeats and rejects invalid schedules with minute-level precision',()=>{
  const spec={...config,timeZone:'America/New_York',cronExpression:'30 1 * * *'};
  assert.equal(nextOccurrence(spec,when('2026-11-01T04:00Z')),when('2026-11-01T05:30Z'));
  assert.equal(nextOccurrence(spec,when('2026-11-01T05:30Z')),when('2026-11-02T06:30Z'));
  assert.equal(nextOccurrence({...spec,cronExpression:'30 2 * * *'},when('2026-03-08T05:00Z')),when('2026-03-08T07:00Z'));
  for(const pattern of ['* * *','* * * * * *','60 1 * * *','0 0 31 FEB *','0 8 * * BAD','@hourly','* '.repeat(260)]) {
    assert.throws(()=>scheduleInput({...config,cronExpression:pattern},Date.now()),{status:400});
  }
});

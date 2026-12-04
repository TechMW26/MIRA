import { Cron } from 'croner';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status, publicMessage: message });
}

function localClock(timeZone) {
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    return instant => {
      const p = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
      return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute);
    };
  } catch { throw invalid('Choose a valid time zone.'); }
}

// Resolve a wall-clock minute into an instant. Run once on fall-back days,
// and shift forward by the missing interval on spring-forward days.
function instantForLocal(localMs, clock) {
  const offsets = new Set([-2 * DAY, 0, 2 * DAY].map(delta => clock(localMs + delta) - (localMs + delta)));
  const candidates = [...offsets].map(offset => localMs - offset);
  const exact = candidates.filter(instant => clock(instant) === localMs);
  if (exact.length) return Math.min(...exact);
  return Math.max(...candidates);
}

export function parseLocalRunAt(value, timeZone) {
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match || !timeZone) throw invalid('Choose a date, time and time zone.');
  const [, year, month, day, hour, minute] = match.map(Number);
  const local = Date.UTC(year, month - 1, day, hour, minute);
  if (!Number.isFinite(local) || new Date(local).toISOString().slice(0,16) !== value) throw invalid('Choose a valid date and time.');
  return instantForLocal(local, localClock(timeZone));
}

function nextCron(expression, timeZone, after) {
  if (typeof expression !== 'string' || expression.length > 256 || expression.trim().split(/\s+/).length !== 5
      || !/^[A-Za-z0-9*,/\-\s]+$/.test(expression)) throw invalid('Enter a five-field cron expression (minute, hour, day, month, weekday).');
  try {
    // No callback means no timer. Croner computes the calendar match directly.
    const trigger = new Cron(expression.trim(), { timezone: timeZone, mode: '5-part', domAndDow: false });
    const next = trigger.nextRun(new Date(after))?.getTime();
    if (next > after) return next;
  } catch { /* Invalid calendar fields receive the same actionable error below. */ }
  throw invalid('This cron expression has no valid future occurrence.');
}

export function nextOccurrence(schedule, after) {
  if (schedule.frequency === 'cron') return nextCron(schedule.cronExpression, schedule.timeZone, after);
  if (schedule.frequency === 'once') return schedule.runAt > after ? schedule.runAt : null;
  const clock = localClock(schedule.timeZone);
  const wall = new Date(clock(after));
  const [hour, minute] = schedule.localTime.split(':').map(Number);
  if (schedule.frequency === 'hourly') {
    const start = Math.floor(after / MINUTE) * MINUTE + MINUTE;
    // Some time zones have changed by half an hour during daylight saving.
    for (let instant = start; instant <= start + 2 * HOUR; instant += MINUTE) {
      if (new Date(clock(instant)).getUTCMinutes() === minute) return instant;
    }
  }
  const localDate = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), hour, minute);
  for (let day = 0; day <= 8; day++) {
    const candidate = localDate + day * DAY;
    if (schedule.frequency === 'weekly' && new Date(candidate).getUTCDay() !== schedule.weekday) continue;
    const instant = instantForLocal(candidate, clock);
    if (instant > after) return instant;
  }
  throw invalid('The next scheduled time could not be calculated.');
}

export function scheduleInput(input, now) {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt || prompt.length > 32_000) throw invalid('Enter a prompt of up to 32,000 characters.');
  const frequency = input.frequency;
  if (!['once', 'hourly', 'daily', 'weekly', 'cron'].includes(frequency)) throw invalid('Choose a supported recurrence.');
  const timeZone = String(input.timeZone || '');
  if (!timeZone || timeZone.length > 100) throw invalid('Choose a time zone.');
  localClock(timeZone);
  const model = input.model || 'mira-fast';
  if (!['mira-fast', 'mira-pro'].includes(model)) throw invalid('Choose MIRA Fast or MIRA Pro.');
  const schedule = { prompt, frequency, timeZone, model };
  if (frequency === 'cron') {
    nextCron(input.cronExpression, timeZone, now);
    schedule.cronExpression = input.cronExpression.trim().replace(/\s+/g, ' ');
  } else if (frequency === 'once') {
    if (!Number.isSafeInteger(input.runAt) || input.runAt <= now || input.runAt >= 8.64e15) throw invalid('Choose a future time.');
    schedule.runAt = input.runAt;
  } else {
    schedule.localTime = input.localTime || (frequency === 'hourly' ? '00:00' : '');
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.localTime)) throw invalid('Choose a time in HH:mm format.');
    if (frequency === 'weekly') {
      if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6) throw invalid('Choose a weekday.');
      schedule.weekday = input.weekday;
    }
  }
  return schedule;
}

// Cuts a doctor's weekly timing into 15-minute slots.
export const SLOT_MINUTES = 15;
export const DAYS_AHEAD = 14;

const pad = (n) => String(n).padStart(2, '0');

function wallClock(instant, timeZone) {
  const parts = {};
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  for (const { type, value } of format.formatToParts(instant)) parts[type] = value;
  return parts;
}

export function localDate(instant, timeZone) {
  const p = wallClock(instant, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

function offsetMs(instant, timeZone) {
  const p = wallClock(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

// Local date + minutes after midnight -> UTC instant.
// Returns null for a time skipped by a daylight-saving change.
export function toInstant(date, minutes, timeZone) {
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * 60_000;
  let result = new Date(wall - offsetMs(new Date(wall), timeZone));
  result = new Date(wall - offsetMs(result, timeZone));
  const p = wallClock(result, timeZone);
  const matches = `${p.year}-${p.month}-${p.day}` === date
    && Number(p.hour) * 60 + Number(p.minute) === minutes;
  return matches ? result : null;
}

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function parseTime(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof value === 'string' ? value : '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export const formatTime = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

// Returns every future slot in the booking window as an ISO string.
export function slotsFor({ timing = [], leave = [] }, { now, timeZone, taken = new Set() }) {
  const today = localDate(now, timeZone);
  const slots = [];
  for (let i = 0; i < DAYS_AHEAD; i += 1) {
    const date = addDays(today, i);
    if (leave.includes(date)) continue;
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    const ranges = timing.filter((r) => r.day === day)
      .sort((a, b) => parseTime(a.from) - parseTime(b.from));
    for (const { from, to } of ranges) {
      for (let m = parseTime(from); m + SLOT_MINUTES <= parseTime(to); m += SLOT_MINUTES) {
        const start = toInstant(date, m, timeZone);
        if (start && start > now && !taken.has(start.toISOString())) slots.push(start.toISOString());
      }
    }
  }
  return slots;
}

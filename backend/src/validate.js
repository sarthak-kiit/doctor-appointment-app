import { SLOT_MINUTES, parseTime } from './slots.js';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const bad = (message) => new HttpError(400, message, 'invalid');

// Insisting on real strings also stops query objects such as {"$ne": null}.
export function text(value, label, { max = 200, optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return '';
    throw bad(`${label} is required`);
  }
  if (typeof value !== 'string') throw bad(`${label} must be text`);
  const clean = value.trim();
  if (!clean && !optional) throw bad(`${label} is required`);
  if (clean.length > max) throw bad(`${label} must be at most ${max} characters`);
  return clean;
}

export function phone(value) {
  const clean = text(value, 'Phone', { max: 20 });
  if (!/^\+?[\d\s-]{7,20}$/.test(clean)) throw bad('Phone number is not valid');
  return clean;
}

export function integer(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw bad(`${label} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

export function timing(value) {
  if (!Array.isArray(value) || value.length > 28) throw bad('Timing must be a list of up to 28 entries');
  const ranges = value.map((entry) => {
    const day = integer(entry?.day, 'Day', 0, 6);
    const from = parseTime(entry.from);
    const to = parseTime(entry.to);
    if (from === null || to === null) throw bad('Times must look like 10:00');
    if (from % SLOT_MINUTES || to % SLOT_MINUTES) throw bad(`Times must be in steps of ${SLOT_MINUTES} minutes`);
    if (from >= to) throw bad('The end time must be after the start time');
    return { day, from: entry.from, to: entry.to };
  }).sort((a, b) => a.day - b.day || parseTime(a.from) - parseTime(b.from));
  for (let i = 1; i < ranges.length; i += 1) {
    const previous = ranges[i - 1];
    if (previous.day === ranges[i].day && parseTime(ranges[i].from) < parseTime(previous.to)) {
      throw bad('Two timings on the same day overlap');
    }
  }
  return ranges;
}

// Trust the file's first bytes, not the type that the browser claims.
export function certificateType(body) {
  if (!Buffer.isBuffer(body) || body.length === 0) throw bad('Choose a file to upload');
  if (body.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  throw bad('The certificate must be a PDF, JPG or PNG file');
}

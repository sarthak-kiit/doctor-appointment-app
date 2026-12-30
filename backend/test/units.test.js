import test from 'node:test';
import assert from 'node:assert/strict';
import { DAYS_AHEAD, slotsFor, toInstant } from '../src/slots.js';
import { certificateType, timing } from '../src/validate.js';
import { emailDetail, reminderTime } from '../src/notify.js';
import { buildMessage } from '../../lambda/send-email/message.mjs';
import { loadConfig } from '../src/config.js';

const timeZone = 'Asia/Kolkata';
const sunday = new Date('2027-01-03T06:00:00Z'); // Sunday 11:30 in India
const monday = [{ day: 1, from: '10:00', to: '13:00' }];

test('Monday 10:00 to 13:00 becomes twelve 15-minute slots each week', () => {
  const slots = slotsFor({ timing: monday }, { now: sunday, timeZone });
  assert.equal(slots.length, 12 * (DAYS_AHEAD / 7));
  assert.deepEqual(slots.slice(0, 3), [
    '2027-01-04T04:30:00.000Z', '2027-01-04T04:45:00.000Z', '2027-01-04T05:00:00.000Z',
  ]);
  assert.equal(slots[11], '2027-01-04T07:15:00.000Z'); // 12:45, ends at 13:00
});

test('leave, booked and past slots are left out', () => {
  const now = new Date('2027-01-04T04:50:00Z'); // Monday 10:20
  const taken = new Set(['2027-01-04T05:00:00.000Z']);
  const slots = slotsFor({ timing: monday, leave: ['2027-01-11'] }, { now, timeZone, taken });
  assert.equal(slots[0], '2027-01-04T05:15:00.000Z');
  assert.equal(slots.length, 9);
});

test('times skipped by daylight saving are not offered', () => {
  assert.equal(toInstant('2027-03-14', 150, 'America/New_York'), null);
  assert.equal(toInstant('2027-03-14', 240, 'America/New_York').toISOString(), '2027-03-14T08:00:00.000Z');
});

test('bad timings are refused', () => {
  assert.throws(() => timing([{ day: 1, from: '13:00', to: '10:00' }]), /after/);
  assert.throws(() => timing([{ day: 1, from: '10:05', to: '11:00' }]), /steps/);
  assert.throws(() => timing([{ day: 1, from: '10:00', to: '12:00' }, { day: 1, from: '11:00', to: '13:00' }]), /overlap/);
  assert.throws(() => timing([null]), /Day/);
});

test('certificates are recognised by content', () => {
  assert.equal(certificateType(Buffer.from('%PDF-1.7')), 'application/pdf');
  assert.throws(() => certificateType(Buffer.from('<html>')), /PDF/);
});

test('reminder is a day before, or an hour before, or not sent', () => {
  const now = new Date('2027-01-04T00:00:00Z');
  const at = (iso) => reminderTime(new Date(iso), now)?.toISOString();
  assert.equal(at('2027-01-06T10:00:00Z'), '2027-01-05T10:00:00.000Z');
  assert.equal(at('2027-01-04T10:00:00Z'), '2027-01-04T09:00:00.000Z');
  assert.equal(at('2027-01-04T00:30:00Z'), undefined);
});

test('emails show the local time and never the medical need', () => {
  const detail = emailDetail({
    _id: '1', start: new Date('2027-01-04T04:30:00Z'), need: 'SECRET',
    patient: { name: 'Asha', email: 'a@example.com' }, doctor: { name: 'Dr Rao', departmentName: 'ENT' },
  }, timeZone);
  for (const type of ['AppointmentBooked', 'AppointmentReminder', 'AppointmentCancelled']) {
    const { body } = buildMessage(type, detail);
    assert.match(body, /Dr Rao/);
    assert.match(body, /10:00/);
    assert.doesNotMatch(body, /SECRET/);
  }
});

test('local mode refuses to run in production', () => {
  Object.assign(process.env, { APP_MODE: 'local', NODE_ENV: 'production' });
  try {
    assert.throws(loadConfig, /not allowed/);
  } finally {
    delete process.env.APP_MODE;
    delete process.env.NODE_ENV;
  }
});

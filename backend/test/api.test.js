import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { localAuth, startMongo } from '../dev/local.js';

const auth = localAuth();
const sent = [];
const files = new Map();
let mongo; let db; let server; let base;
let clock = new Date('2027-01-03T06:00:00Z'); // Sunday 11:30 in India
let notifierFails = false;
let duringBooking = null;

const record = (kind) => async (a, by) => {
  if (notifierFails) throw new Error('email is down');
  sent.push({ kind, id: a._id, by });
  if (kind === 'booked') await duringBooking?.(a);
};

before(async () => {
  mongo = await startMongo();
  db = await openDb(new MongoClient(mongo.getUri()));
  const app = createApp({
    db,
    verifyToken: auth.verify,
    storage: { put: async (k, b) => files.set(k, b), get: async (k) => files.get(k) },
    notifier: { booked: record('booked'), cancelled: record('cancelled'), removeReminder: record('removeReminder') },
    timeZone: 'Asia/Kolkata',
    now: () => clock,
    log: { error() {} },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  server?.close();
  server?.closeAllConnections();
  await db?.client.close();
  await mongo?.stop();
});

function as(role, name = role) {
  const token = auth.issue(`${name}@example.com`, role);
  return async (method, path, body) => {
    const raw = Buffer.isBuffer(body);
    const res = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body && { 'content-type': raw ? 'application/pdf' : 'application/json' }),
      },
      body: raw ? body : body && JSON.stringify(body),
    });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
  };
}

const admin = as('admin');
const profile = {
  name: 'Dr Rao', phone: '+91 9000000000', departmentId: 'cardiology', qualification: 'MBBS, MD',
  specialization: 'Heart failure', experienceYears: 9, about: '',
};
const pdf = Buffer.from('%PDF-1.7 certificate');
const FIRST = '2027-01-04T04:30:00.000Z';
const SECOND = '2027-01-04T04:45:00.000Z';

async function approvedDoctor(name) {
  const doctor = as('doctor', name);
  await doctor('PUT', '/doctor/profile', { ...profile, name });
  const { body } = await doctor('PUT', '/doctor/certificate', pdf);
  assert.equal(body.doctor.status, 'pending');
  const decision = await admin('POST', `/admin/doctors/${body.id}/decision`, { approve: true, revision: body.doctor.revision });
  assert.equal(decision.status, 200);
  const saved = await doctor('PUT', '/doctor/timing', { timing: [{ day: 1, from: '10:00', to: '13:00' }] });
  assert.equal(saved.status, 200);
  return { call: doctor, id: body.id };
}

async function patient(name) {
  const call = as('patient', name);
  const saved = await call('PUT', '/patient/profile', { name, phone: '9000000001', birthDate: '1990-05-01' });
  assert.equal(saved.status, 200);
  return call;
}

const find = async (call) => (await call('GET', '/doctors?departmentId=cardiology')).body;

test('the full journey in the diagram', async () => {
  const doctor = as('doctor', 'journey');
  const asha = await patient('asha');

  // 1. Profile alone is not enough: the certificate is needed too.
  let me = (await doctor('PUT', '/doctor/profile', { ...profile, name: 'journey' })).body;
  assert.equal(me.doctor.status, 'draft');
  me = (await doctor('PUT', '/doctor/certificate', pdf)).body;
  assert.equal(me.doctor.status, 'pending');
  assert.equal((await doctor('PUT', '/doctor/timing', { timing: [] })).status, 403);

  // 2. The admin looks at the certificate and approves.
  assert.equal((await admin('GET', `/admin/doctors/${me.id}/certificate`)).body, pdf.toString());
  assert.equal((await admin('POST', `/admin/doctors/${me.id}/decision`, { approve: true, revision: me.doctor.revision })).status, 200);
  assert.deepEqual(await find(asha), [], 'a doctor without free slots is not shown');

  // 3-6. Timing becomes slots, and the patient sees the doctor.
  await doctor('PUT', '/doctor/timing', { timing: [{ day: 1, from: '10:00', to: '13:00' }] });
  const [match] = await find(asha);
  assert.equal(match.name, 'journey');
  assert.equal(match.slots[0], FIRST);
  assert.deepEqual((await asha('GET', '/doctors?departmentId=ent')).body, [], 'other departments do not match');

  // 7-9. Booking.
  const booking = await asha('POST', '/appointments', { doctorId: match.id, start: FIRST, need: 'Chest pain' });
  assert.equal(booking.status, 201);
  assert.ok(sent.some((s) => s.kind === 'booked' && s.id === booking.body.id));
  const [seen] = (await doctor('GET', '/appointments')).body;
  assert.equal(seen.need, 'Chest pain');
  assert.equal(seen.patient.name, 'asha');
  assert.ok(!(await find(asha))[0].slots.includes(FIRST));

  // The doctor cancels: the patient is told, and the slot is free again.
  assert.equal((await doctor('POST', `/appointments/${booking.body.id}/cancel`)).status, 200);
  assert.ok(sent.some((s) => s.kind === 'cancelled' && s.by === 'doctor'));
  assert.ok((await find(asha))[0].slots.includes(FIRST));
  assert.equal((await doctor('POST', `/appointments/${booking.body.id}/cancel`)).status, 404);

  // Leave removes that day.
  await doctor('PUT', '/doctor/leave/2027-01-04');
  assert.ok((await find(asha))[0].slots.every((s) => s.startsWith('2027-01-11')));
});

test('when 20 patients want one slot, exactly one gets it', async () => {
  const doctor = await approvedDoctor('race');
  const patients = await Promise.all(Array.from({ length: 20 }, (_, i) => patient(`racer${i}`)));
  const results = await Promise.all(patients.map((p) => p('POST', '/appointments', { doctorId: doctor.id, start: FIRST, need: 'x' })));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  const losers = results.filter((r) => r.status === 409);
  assert.equal(losers.length, 19);
  assert.ok(losers.every((r) => r.body.code === 'slot_taken'));
});

test('a patient cannot be in two places at once', async () => {
  const [one, two] = [await approvedDoctor('busy1'), await approvedDoctor('busy2')];
  const p = await patient('busy');
  assert.equal((await p('POST', '/appointments', { doctorId: one.id, start: SECOND, need: 'x' })).status, 201);
  assert.equal((await p('POST', '/appointments', { doctorId: two.id, start: SECOND, need: 'x' })).body.code, 'patient_busy');
});

test('only real, future slots of approved doctors can be booked', async () => {
  const doctor = await approvedDoctor('strict');
  const p = await patient('strictpatient');
  const book = (start, doctorId = doctor.id) => p('POST', '/appointments', { doctorId, start, need: 'x' });
  assert.equal((await book('2027-01-04T04:31:00.000Z')).status, 409);
  assert.equal((await book('2027-01-05T04:30:00.000Z')).status, 409);
  assert.equal((await book(FIRST, { $ne: null })).status, 400);
  clock = new Date('2027-01-04T04:31:00Z');
  try {
    assert.equal((await book(FIRST)).status, 409);
  } finally {
    clock = new Date('2027-01-03T06:00:00Z');
  }
  // Changing the qualification needs a new approval, so booking stops.
  const changed = await doctor.call('PUT', '/doctor/profile', { ...profile, name: 'strict', qualification: 'Surgeon' });
  assert.equal(changed.body.doctor.status, 'pending');
  assert.equal((await book(FIRST)).status, 409);
});

test('the admin cannot approve a version they have not seen', async () => {
  const doctor = as('doctor', 'stale');
  await doctor('PUT', '/doctor/profile', { ...profile, name: 'stale' });
  const seen = (await doctor('PUT', '/doctor/certificate', pdf)).body;
  await doctor('PUT', '/doctor/profile', { ...profile, name: 'stale', qualification: 'Changed' });
  const decide = (body) => admin('POST', `/admin/doctors/${seen.id}/decision`, body);
  assert.equal((await decide({ approve: true, revision: seen.doctor.revision })).status, 409);
  const rejected = await decide({ approve: false, revision: seen.doctor.revision + 1, reason: 'Unreadable' });
  assert.equal(rejected.body.doctor.rejectReason, 'Unreadable');
});

test('each role sees only what it is allowed to', async () => {
  const doctor = await approvedDoctor('roles');
  const p = await patient('owner');
  const other = await patient('stranger');
  const { body } = await p('POST', '/appointments', { doctorId: doctor.id, start: FIRST, need: 'private' });

  assert.equal((await fetch(`${base}/me`)).status, 401);
  assert.equal((await fetch(`${base}/me`, { headers: { authorization: 'Bearer forged.token' } })).status, 401);
  for (const call of [p, doctor.call]) {
    assert.equal((await call('GET', '/admin/users')).status, 403);
    assert.equal((await call('GET', `/admin/doctors/${doctor.id}/certificate`)).status, 403);
  }
  assert.equal((await p('PUT', '/doctor/timing', { timing: [] })).status, 403);
  assert.equal((await doctor.call('GET', '/doctors?departmentId=cardiology')).status, 403);
  assert.equal((await other('POST', `/appointments/${body.id}/cancel`)).status, 404);
  assert.deepEqual((await other('GET', '/appointments')).body, []);
  assert.equal((await admin('GET', '/appointments')).status, 403);
});

test('the admin can turn users off and manage departments', async () => {
  const p = await patient('blocked');
  const { id } = (await p('GET', '/me')).body;
  await admin('PUT', `/admin/users/${id}/disabled`, { disabled: true });
  assert.equal((await p('GET', '/me')).body.code, 'disabled');
  await admin('PUT', `/admin/users/${id}/disabled`, { disabled: false });
  assert.equal((await p('GET', '/me')).status, 200);
  const self = (await admin('GET', '/me')).body.id;
  assert.equal((await admin('PUT', `/admin/users/${self}/disabled`, { disabled: true })).status, 400);

  assert.equal((await admin('POST', '/admin/departments', { name: 'Eye Care' })).body.id, 'eye-care');
  assert.equal((await admin('POST', '/admin/departments', { name: 'Eye care' })).status, 409);
  assert.equal((await admin('DELETE', '/admin/departments/eye-care')).status, 204);
  await approvedDoctor('indept');
  assert.equal((await admin('DELETE', '/admin/departments/cardiology')).status, 409);
});

test('a booking survives an email failure', async () => {
  const doctor = await approvedDoctor('mail');
  const p = await patient('mailpatient');
  notifierFails = true;
  try {
    assert.equal((await p('POST', '/appointments', { doctorId: doctor.id, start: FIRST, need: 'x' })).status, 201);
  } finally {
    notifierFails = false;
  }
  assert.equal((await p('GET', '/appointments')).body.length, 1);
});

test('cancelling while the booking is still finishing leaves no reminder', async () => {
  const doctor = await approvedDoctor('quick');
  const p = await patient('quickpatient');
  let id;
  duringBooking = async (a) => {
    id = a._id;
    assert.equal((await doctor.call('POST', `/appointments/${id}/cancel`)).status, 200);
  };
  try {
    await p('POST', '/appointments', { doctorId: doctor.id, start: FIRST, need: 'x' });
  } finally {
    duringBooking = null;
  }
  assert.ok(sent.some((s) => s.kind === 'removeReminder' && s.id === id));
});

test('a patient who is made a doctor starts with a draft profile', async () => {
  const p = await patient('changer');
  const { id } = (await p('GET', '/me')).body;
  // Local ids depend on the role, so change the stored record to match.
  const doctor = as('doctor', 'changer');
  const doctorId = (await doctor('GET', '/me')).body.id;
  assert.notEqual(id, doctorId);
  await db.users.updateOne({ _id: doctorId }, { $set: { role: 'patient' }, $unset: { doctor: '' } });
  assert.equal((await doctor('GET', '/me')).body.doctor.status, 'draft');
  assert.equal((await admin('GET', '/admin/doctors')).status, 200);
});

test('oversized and disguised uploads are refused', async () => {
  const doctor = as('doctor', 'upload');
  assert.equal((await doctor('PUT', '/doctor/certificate', Buffer.from('<script>'))).status, 400);
  assert.equal((await doctor('PUT', '/doctor/certificate', Buffer.alloc(6 * 1024 * 1024))).status, 413);
});

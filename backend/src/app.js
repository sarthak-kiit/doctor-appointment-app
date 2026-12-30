import { randomUUID } from 'node:crypto';
import express from 'express';
import { slug } from './db.js';
import { addDays, isDate, localDate, slotsFor, DAYS_AHEAD } from './slots.js';
import {
  HttpError, bad, certificateType, integer, phone, text, timing,
} from './validate.js';

const MAX_CERTIFICATE = '5mb';

// deps: { db, verifyToken, storage, notifier, timeZone, now?, log? }
export function createApp({
  db, verifyToken, storage, notifier, timeZone,
  now = () => new Date(), log = console, extend,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  if (extend) extend(app); // local development only

  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // ---- Sign-in and role check, on every request ----
  api.use(async (req, res, next) => {
    const token = /^Bearer (.+)$/.exec(req.get('authorization') || '')?.[1];
    if (!token) throw new HttpError(401, 'Please sign in', 'signed_out');
    let identity;
    try {
      identity = await verifyToken(token);
    } catch {
      throw new HttpError(401, 'Your session has expired. Please sign in again', 'signed_out');
    }
    if (!identity.role) throw new HttpError(403, 'This account has no role yet. Contact the admin', 'no_role');

    const update = { $set: { email: identity.email, role: identity.role }, $setOnInsert: { createdAt: now() } };
    const options = { upsert: true, returnDocument: 'after' };
    try {
      req.user = await db.users.findOneAndUpdate({ _id: identity.id }, update, options);
    } catch (error) {
      if (error.code !== 11000) throw error; // two first requests at once: try again
      req.user = await db.users.findOneAndUpdate({ _id: identity.id }, update, options);
    }
    // Separate from the upsert, so it also covers a patient who becomes a doctor.
    if (identity.role === 'doctor' && !req.user.doctor) {
      await db.users.updateOne(
        { _id: identity.id, doctor: { $exists: false } },
        { $set: { doctor: { status: 'draft', revision: 0, timing: [], leave: [] } } },
      );
      req.user = await db.users.findOne({ _id: identity.id });
    }
    if (req.user.disabled) throw new HttpError(403, 'This account has been turned off by the admin', 'disabled');
    next();
  });
  api.use(express.json({ limit: '50kb' }));
  api.use((req, res, next) => {
    req.body ??= {};
    next();
  });

  const only = (...roles) => (req, res, next) => {
    if (!roles.includes(req.user.role)) throw new HttpError(403, 'You are not allowed to do this', 'forbidden');
    next();
  };

  // ---- Shared ----
  api.get('/me', (req, res) => res.json(ownProfile(req.user)));

  api.get('/departments', async (req, res) => {
    res.json(await listDepartments());
  });

  async function listDepartments() {
    const rows = await db.departments.find().sort({ name: 1 }).toArray();
    return rows.map((d) => ({ id: d._id, name: d.name }));
  }

  async function departmentById(id) {
    const department = await db.departments.findOne({ _id: text(id, 'Department') });
    if (!department) throw bad('Choose a department from the list');
    return department;
  }

  // ---- Doctor ----
  api.put('/doctor/profile', only('doctor'), async (req, res) => {
    const department = await departmentById(req.body.departmentId);
    const name = text(req.body.name, 'Name', { max: 100 });
    const phoneNumber = phone(req.body.phone);
    const checked = {
      departmentId: department._id,
      qualification: text(req.body.qualification, 'Qualification'),
      specialization: text(req.body.specialization, 'Specialization'),
      experienceYears: integer(req.body.experienceYears, 'Years of experience', 0, 70),
    };
    const about = text(req.body.about, 'About', { max: 1000, optional: true });

    const current = req.user.doctor;
    // The name is part of what the admin compares with the certificate.
    const needsReview = name !== req.user.name
      || Object.entries(checked).some(([key, value]) => current[key] !== value);
    const set = { name, phone: phoneNumber, 'doctor.about': about };
    for (const [key, value] of Object.entries(checked)) set[`doctor.${key}`] = value;
    res.json(ownProfile(await saveDoctor(req.user, set, needsReview, Boolean(current.certificate))));
  });

  api.put(
    '/doctor/certificate',
    only('doctor'),
    express.raw({ type: () => true, limit: MAX_CERTIFICATE }),
    async (req, res) => {
      const contentType = certificateType(req.body);
      const key = `certificates/${req.user._id}/${randomUUID()}`;
      await storage.put(key, req.body, contentType);
      const set = { 'doctor.certificate': { key, contentType, uploadedAt: now() } };
      const complete = Boolean(req.user.name && req.user.doctor.departmentId);
      res.json(ownProfile(await saveDoctor(req.user, set, true, complete)));
    },
  );

  // Changing anything the admin checked sends the doctor back for approval.
  async function saveDoctor(user, set, needsReview, complete) {
    const update = { $set: { ...set } };
    if (needsReview || user.doctor.status === 'rejected') {
      update.$set['doctor.status'] = complete ? 'pending' : 'draft';
      update.$inc = { 'doctor.revision': 1 };
      update.$unset = { 'doctor.rejectReason': '' };
    }
    // Matching on the revision stops two simultaneous saves from mixing.
    const saved = await db.users.findOneAndUpdate(
      { _id: user._id, 'doctor.revision': user.doctor.revision },
      update,
      { returnDocument: 'after' },
    );
    if (!saved) throw new HttpError(409, 'Your profile changed in the meantime. Please try again', 'changed');
    return saved;
  }

  const approvedDoctor = (req, res, next) => {
    if (req.user.doctor.status !== 'approved') {
      throw new HttpError(403, 'The admin must approve your profile first', 'not_approved');
    }
    next();
  };

  api.put('/doctor/timing', only('doctor'), approvedDoctor, async (req, res) => {
    const user = await db.users.findOneAndUpdate(
      { _id: req.user._id },
      { $set: { 'doctor.timing': timing(req.body.timing) } },
      { returnDocument: 'after' },
    );
    res.json(ownProfile(user));
  });

  api.put('/doctor/leave/:date', only('doctor'), approvedDoctor, async (req, res) => {
    const { date } = req.params;
    const today = localDate(now(), timeZone);
    if (!isDate(date) || date < today || date > addDays(today, 365)) {
      throw bad('Choose a date from today up to one year ahead');
    }
    const user = await db.users.findOneAndUpdate(
      { _id: req.user._id }, { $addToSet: { 'doctor.leave': date } }, { returnDocument: 'after' },
    );
    res.json(ownProfile(user));
  });

  api.delete('/doctor/leave/:date', only('doctor'), approvedDoctor, async (req, res) => {
    const user = await db.users.findOneAndUpdate(
      { _id: req.user._id }, { $pull: { 'doctor.leave': req.params.date } }, { returnDocument: 'after' },
    );
    res.json(ownProfile(user));
  });

  // ---- Patient ----
  api.put('/patient/profile', only('patient'), async (req, res) => {
    const birthDate = req.body.birthDate;
    if (!isDate(birthDate) || birthDate < '1900-01-01' || birthDate > localDate(now(), timeZone)) {
      throw bad('Enter a valid date of birth');
    }
    const set = { name: text(req.body.name, 'Name', { max: 100 }), phone: phone(req.body.phone), birthDate };
    res.json(ownProfile(await db.users.findOneAndUpdate(
      { _id: req.user._id }, { $set: set }, { returnDocument: 'after' },
    )));
  });

  // The right doctors: same department + approved + has free slots.
  api.get('/doctors', only('patient'), async (req, res) => {
    const department = await departmentById(req.query.departmentId);
    const doctors = await db.users.find({
      role: 'doctor',
      'doctor.status': 'approved',
      'doctor.departmentId': department._id,
      disabled: { $ne: true },
    }).toArray();
    const time = now();
    const booked = await db.appointments.find({
      doctorId: { $in: doctors.map((d) => d._id) },
      status: 'booked',
      start: { $gte: time, $lt: new Date(time.getTime() + (DAYS_AHEAD + 1) * 86_400_000) },
    }, { projection: { doctorId: 1, start: 1 } }).toArray();

    const taken = new Map(doctors.map((d) => [d._id, new Set()]));
    for (const a of booked) taken.get(a.doctorId).add(a.start.toISOString());

    res.json(doctors.map((d) => ({
      id: d._id,
      name: d.name,
      departmentName: department.name,
      qualification: d.doctor.qualification,
      specialization: d.doctor.specialization,
      experienceYears: d.doctor.experienceYears,
      about: d.doctor.about,
      slots: slotsFor(d.doctor, { now: time, timeZone, taken: taken.get(d._id) }),
    })).filter((d) => d.slots.length > 0).sort((a, b) => a.slots[0].localeCompare(b.slots[0])));
  });

  api.post('/appointments', only('patient'), async (req, res) => {
    const patient = req.user;
    if (!patient.name) throw new HttpError(400, 'Fill in your details first', 'no_profile');
    const need = text(req.body.need, 'What help you need', { max: 1000 });
    const start = text(req.body.start, 'Slot', { max: 30 });

    const doctorId = text(req.body.doctorId, 'Doctor');
    // Returns the doctor if this slot is on offer, whether or not it is booked.
    const doctorOffering = async () => {
      const found = await db.users.findOne({
        _id: doctorId, role: 'doctor', 'doctor.status': 'approved', disabled: { $ne: true },
      });
      return found && slotsFor(found.doctor, { now: now(), timeZone }).includes(start) ? found : null;
    };
    const slotGone = () => new HttpError(409, 'That slot is no longer free. Please pick another', 'slot_taken');
    const doctor = await doctorOffering();
    if (!doctor) throw slotGone();
    const department = await db.departments.findOne({ _id: doctor.doctor.departmentId });

    const appointment = {
      _id: randomUUID(),
      doctorId: doctor._id,
      patientId: patient._id,
      slotKey: `${doctor._id}|${start}`,
      patientKey: `${patient._id}|${start}`,
      start: new Date(start),
      status: 'booked',
      need,
      doctor: { name: doctor.name, departmentName: department?.name || '', specialization: doctor.doctor.specialization },
      patient: { name: patient.name, email: patient.email, phone: patient.phone, birthDate: patient.birthDate },
      createdAt: now(),
    };
    try {
      // One insert decides the winner: the unique index rejects everyone else.
      await db.appointments.insertOne(appointment);
    } catch (error) {
      if (error.code !== 11000) throw error;
      if (await db.appointments.findOne({ slotKey: { $eq: appointment.slotKey, $exists: true } })) throw slotGone();
      throw new HttpError(409, 'You already have an appointment at that time', 'patient_busy');
    }
    // The doctor may have marked leave, or been turned off, during the booking.
    if (!(await doctorOffering())) {
      await db.appointments.deleteOne({ _id: appointment._id });
      throw slotGone();
    }
    await notify('booked', appointment);
    // If it was cancelled while the reminder was being set up, remove the reminder.
    if (!(await db.appointments.findOne({ _id: appointment._id, status: 'booked' }))) {
      await notify('removeReminder', appointment);
    }
    res.status(201).json(appointmentFor(patient, appointment));
  });

  // ---- Appointments, for the patient or doctor they belong to ----
  const ownerField = (user) => (user.role === 'doctor' ? 'doctorId' : 'patientId');

  api.get('/appointments', only('doctor', 'patient'), async (req, res) => {
    const mine = { [ownerField(req.user)]: req.user._id };
    const time = now();
    // Two queries, so that a long history can never push out what is coming up.
    const [upcoming, past] = await Promise.all([
      db.appointments.find({ ...mine, start: { $gt: time } }).sort({ start: 1 }).limit(1000).toArray(),
      db.appointments.find({ ...mine, start: { $lte: time } }).sort({ start: -1 }).limit(200).toArray(),
    ]);
    res.json([...upcoming.reverse(), ...past].map((a) => appointmentFor(req.user, a)));
  });

  api.post('/appointments/:id/cancel', only('doctor', 'patient'), async (req, res) => {
    const appointment = await db.appointments.findOneAndUpdate(
      {
        _id: req.params.id,
        [ownerField(req.user)]: req.user._id,
        status: 'booked',
        start: { $gt: now() },
      },
      {
        $set: { status: 'cancelled', cancelledBy: req.user.role, cancelledAt: now() },
        $unset: { slotKey: '', patientKey: '' },
      },
      { returnDocument: 'after' },
    );
    if (!appointment) throw new HttpError(404, 'This appointment can no longer be cancelled', 'not_found');
    await notify('cancelled', appointment, req.user.role);
    res.json(appointmentFor(req.user, appointment));
  });

  // The booking is already saved, so an email problem must not undo it.
  // The error log line raises a CloudWatch alarm.
  async function notify(kind, appointment, ...rest) {
    try {
      await notifier[kind](appointment, ...rest);
    } catch (error) {
      log.error(JSON.stringify({
        level: 'ERROR', message: `Notification failed: ${kind}`, appointmentId: appointment._id, error: error.message,
      }));
    }
  }

  // ---- Admin ----
  const admin = express.Router();
  api.use('/admin', only('admin'), admin);

  admin.get('/doctors', async (req, res) => {
    const departments = new Map((await listDepartments()).map((d) => [d.id, d.name]));
    const rows = await db.users.find({ role: 'doctor', 'doctor.status': { $in: ['pending', 'approved', 'rejected'] } })
      .sort({ createdAt: -1 }).toArray();
    res.json(rows.map((u) => ({
      ...ownProfile(u), departmentName: departments.get(u.doctor.departmentId) || '',
    })));
  });

  admin.get('/doctors/:id/certificate', async (req, res) => {
    const user = await db.users.findOne({ _id: req.params.id, role: 'doctor' });
    const certificate = user?.doctor.certificate;
    if (!certificate) throw new HttpError(404, 'No certificate found', 'not_found');
    const body = await storage.get(certificate.key);
    res.set({
      'Content-Type': certificate.contentType,
      'Content-Disposition': 'attachment; filename="certificate"',
      'X-Content-Type-Options': 'nosniff',
    }).send(body);
  });

  admin.post('/doctors/:id/decision', async (req, res) => {
    const { approve } = req.body;
    if (typeof approve !== 'boolean') throw bad('Choose approve or reject');
    const revision = integer(req.body.revision, 'Revision', 0, Number.MAX_SAFE_INTEGER);
    const set = {
      'doctor.status': approve ? 'approved' : 'rejected',
      'doctor.decidedBy': req.user._id,
      'doctor.decidedAt': now(),
    };
    if (!approve) set['doctor.rejectReason'] = text(req.body.reason, 'Reason', { max: 500 });
    // The revision proves the admin is approving exactly what they looked at.
    const user = await db.users.findOneAndUpdate(
      { _id: req.params.id, role: 'doctor', 'doctor.status': 'pending', 'doctor.revision': revision },
      { $set: set },
      { returnDocument: 'after' },
    );
    if (!user) throw new HttpError(409, 'This profile has changed. Reload and check it again', 'changed');
    res.json(ownProfile(user));
  });

  admin.post('/departments', async (req, res) => {
    const name = text(req.body.name, 'Department name', { max: 60 });
    const id = slug(name);
    if (!id) throw bad('Use letters or numbers in the department name');
    try {
      await db.departments.insertOne({ _id: id, name });
    } catch (error) {
      if (error.code === 11000) throw new HttpError(409, 'That department already exists', 'exists');
      throw error;
    }
    res.status(201).json({ id, name });
  });

  admin.delete('/departments/:id', async (req, res) => {
    if (await db.users.findOne({ role: 'doctor', 'doctor.departmentId': req.params.id })) {
      throw new HttpError(409, 'Doctors still belong to this department', 'in_use');
    }
    await db.departments.deleteOne({ _id: req.params.id });
    res.status(204).end();
  });

  admin.get('/users', async (req, res) => {
    const rows = await db.users.find().sort({ createdAt: -1 }).limit(500).toArray();
    res.json(rows.map((u) => ({
      id: u._id, email: u.email, role: u.role, name: u.name || '', disabled: Boolean(u.disabled),
    })));
  });

  admin.put('/users/:id/disabled', async (req, res) => {
    const { disabled } = req.body;
    if (typeof disabled !== 'boolean') throw bad('Choose on or off');
    if (req.params.id === req.user._id) throw bad('You cannot turn off your own account');
    const result = await db.users.updateOne({ _id: req.params.id }, { $set: { disabled } });
    if (!result.matchedCount) throw new HttpError(404, 'User not found', 'not_found');
    res.json({ id: req.params.id, disabled });
  });

  // ---- Errors ----
  api.use(() => {
    throw new HttpError(404, 'Not found', 'not_found');
  });
  app.use((error, req, res, next) => { // eslint-disable-line no-unused-vars
    let { status, message } = error;
    if (error.type === 'entity.too.large') message = 'The file or text is too large (certificates: 5 MB at most)';
    if (!status || status >= 500) {
      log.error(JSON.stringify({ level: 'ERROR', message: error.message, path: req.path, stack: error.stack }));
      status = 500;
      message = 'Something went wrong. Please try again';
    }
    res.status(status).json({ error: message, code: error.code || 'error' });
  });
  return app;
}

function ownProfile(u) {
  const profile = {
    id: u._id, email: u.email, role: u.role, name: u.name || '', phone: u.phone || '', birthDate: u.birthDate || '',
  };
  if (u.doctor) {
    const { certificate, decidedBy, ...doctor } = u.doctor;
    profile.doctor = { ...doctor, hasCertificate: Boolean(certificate) };
  }
  return profile;
}

function appointmentFor(user, a) {
  const view = {
    id: a._id, start: a.start, status: a.status, cancelledBy: a.cancelledBy, need: a.need, doctor: a.doctor,
  };
  if (user.role === 'doctor') view.patient = a.patient;
  return view;
}

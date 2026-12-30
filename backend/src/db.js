import { MongoClient } from 'mongodb';

const DEFAULT_DEPARTMENTS = [
  'General Medicine', 'Cardiology', 'Dermatology', 'Orthopedics',
  'Pediatrics', 'Gynecology', 'ENT', 'Neurology',
];

export function slug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function documentDbClient({ host, port, user, password, caFile }) {
  return new MongoClient(`mongodb://${host}:${port}/`, {
    auth: { username: user, password },
    tls: true,
    tlsCAFile: caFile,
    replicaSet: 'rs0',
    readPreference: 'primary',
    retryWrites: false, // DocumentDB does not support retryable writes
    serverSelectionTimeoutMS: 20_000,
  });
}

export async function openDb(client, name = 'doctor_app') {
  await client.connect();
  const db = client.db(name);
  const users = db.collection('users');
  const departments = db.collection('departments');
  const appointments = db.collection('appointments');

  // These two indexes are what make double booking impossible. A booked
  // appointment has both keys; cancelling removes them, which frees the slot.
  await appointments.createIndex({ slotKey: 1 }, { unique: true, sparse: true, name: 'one_booking_per_slot' });
  await appointments.createIndex({ patientKey: 1 }, { unique: true, sparse: true, name: 'one_booking_per_patient_time' });
  await appointments.createIndex({ doctorId: 1, start: 1 });
  await appointments.createIndex({ patientId: 1, start: 1 });
  await users.createIndex({ role: 1, 'doctor.status': 1, 'doctor.departmentId': 1 });

  if ((await departments.countDocuments()) === 0) {
    await departments.bulkWrite(DEFAULT_DEPARTMENTS.map((name) => ({
      updateOne: { filter: { _id: slug(name) }, update: { $setOnInsert: { name } }, upsert: true },
    })));
  }
  return { client, users, departments, appointments };
}

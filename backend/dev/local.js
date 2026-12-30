// Stand-ins for the AWS services, for local development and tests only.
// This folder is not copied into the production image.
import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { MongoMemoryServer } from 'mongodb-memory-server-core';

export function startMongo(instance) {
  // 5.0 is the version that the deployed DocumentDB cluster is compatible with.
  return MongoMemoryServer.create({ binary: { version: '5.0.31' }, instance: { launchTimeout: 90_000, ...instance } });
}

export function localAuth(secret = randomBytes(32)) {
  const sign = (body) => createHmac('sha256', secret).update(body).digest();
  return {
    issue(email, role) {
      const id = createHash('sha256').update(`${role}:${email}`).digest('hex').slice(0, 24);
      const body = Buffer.from(JSON.stringify({ id, email, role })).toString('base64url');
      return `${body}.${sign(body).toString('base64url')}`;
    },
    async verify(token) {
      const [body, signature = ''] = token.split('.');
      const given = Buffer.from(signature, 'base64url');
      const expected = sign(body);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('Bad token');
      return JSON.parse(Buffer.from(body, 'base64url'));
    },
  };
}

export function diskStorage(root) {
  const file = (key) => path.join(root, key.replaceAll('/', '_'));
  return {
    async put(key, body) {
      await mkdir(root, { recursive: true });
      await writeFile(file(key), body);
    },
    get: (key) => readFile(file(key)),
  };
}

export const consoleNotifier = {
  async booked(a) { console.log(`[email] to ${a.patient.email}: booked with ${a.doctor.name}, ${a.start.toISOString()}`); },
  async removeReminder() {},
  async cancelled(a, by) { console.log(`[email] to ${a.patient.email}: cancelled by the ${by}, ${a.start.toISOString()}`); },
};

export function localRoutes({ auth, timeZone, frontendDir }) {
  return (app) => {
    app.get('/config.js', (req, res) => {
      res.type('js').send(`window.APP_CONFIG = ${JSON.stringify({ local: true, timeZone })};`);
    });
    app.post('/dev/login', express.json(), (req, res) => {
      const { email, role } = req.body;
      if (typeof email !== 'string' || !email.includes('@') || !['admin', 'doctor', 'patient'].includes(role)) {
        res.status(400).json({ error: 'Enter an email and a role' });
        return;
      }
      res.json({ token: auth.issue(email.trim().toLowerCase(), role) });
    });
    app.use(express.static(frontendDir));
  };
}

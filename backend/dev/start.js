// Runs the whole app on this computer, without AWS: npm run dev
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import {
  consoleNotifier, diskStorage, localAuth, localRoutes, startMongo,
} from './local.js';

process.env.APP_MODE = 'local';
const config = loadConfig();
const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '..', config.dataDir);
const dbPath = path.join(dataDir, 'db');
await mkdir(dbPath, { recursive: true });

console.log('Starting the local database (the first run downloads it)...');
const mongo = await startMongo({ dbPath, storageEngine: 'wiredTiger' });
const db = await openDb(new MongoClient(mongo.getUri()));
const auth = localAuth();

const app = createApp({
  db,
  verifyToken: auth.verify,
  storage: diskStorage(path.join(dataDir, 'certificates')),
  notifier: consoleNotifier,
  timeZone: config.timeZone,
  extend: localRoutes({ auth, timeZone: config.timeZone, frontendDir: path.resolve(here, '../../frontend') }),
});
// Only this computer can connect, because local sign-in has no password.
const server = app.listen(config.port, '127.0.0.1', (error) => {
  if (error) throw error;
  console.log(`Open http://localhost:${config.port}`);
});

process.on('SIGINT', async () => {
  server.close();
  await db.client.close();
  await mongo.stop({ doCleanup: false });
  process.exit(0);
});

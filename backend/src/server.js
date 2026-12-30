import { createApp } from './app.js';
import { cognitoVerifier } from './auth.js';
import { loadConfig } from './config.js';
import { documentDbClient, openDb } from './db.js';
import { awsNotifier } from './notify.js';
import { s3Storage } from './storage.js';

const config = loadConfig();
if (config.local) throw new Error('Use "npm run dev" for local mode');

const db = await openDb(documentDbClient(config.db));
const app = createApp({
  db,
  verifyToken: cognitoVerifier(config),
  storage: s3Storage(config.certificateBucket),
  notifier: awsNotifier(config),
  timeZone: config.timeZone,
});
const server = app.listen(config.port, () => console.log(`Listening on ${config.port}`));
// Stay open longer than the load balancer's 60-second idle timeout.
server.keepAliveTimeout = 65_000;

process.on('SIGTERM', () => {
  server.close(async () => {
    await db.client.close();
    process.exit(0);
  });
  server.closeIdleConnections();
});

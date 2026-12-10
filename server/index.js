import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createMessenger } from './reminders.js';

const config = loadConfig();
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');
if (!config.databaseUrl) mkdirSync(dataDir, { recursive: true });

const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: path.join(dataDir, 'db') });
const { app, remind } = createApp({ db, config, messenger: createMessenger(config), publicDir: path.join(root, 'public') });

const server = app.listen(config.port, () => {
  console.log(`Evenly is running at ${config.publicUrl}`);
  console.log(`Database: ${config.databaseUrl ? 'Postgres' : 'local files in ./data'}`);
  console.log(`Bill scan: ${config.ai ? `${config.ai.provider} (${config.ai.model})` : 'off (no AI key set)'}`);
  console.log(`Automatic reminders: ${config.whatsapp ? 'WhatsApp' : 'off (payers get a message to forward)'}`);
});

const tick = () => remind().catch((err) => console.error('Reminder check failed:', err.message));
const timer = setInterval(tick, 15 * 60e3);
tick();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearInterval(timer);
    server.close(() => db.close().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}

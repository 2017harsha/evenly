// Starts Evenly inside a Netlify function. Netlify serves the pages in public/ itself.

import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createMessenger } from './reminders.js';

export function netlifyConfig(env = process.env) {
  const settings = { ...env, NODE_ENV: 'production', PUBLIC_URL: env.PUBLIC_URL || env.URL };
  // Netlify adds its own AI keys, which only work at its own address, when you haven't
  // set yours. It adds the two together, so an address here means the key isn't yours.
  for (const [key, address] of [['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'], ['OPENAI_API_KEY', 'OPENAI_BASE_URL'], ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL']]) {
    if (env[address]) delete settings[key];
  }
  return loadConfig(settings);
}

let started;

// Set up once per function copy. If that fails, the next request tries again.
export function start() {
  started ??= (async () => {
    const config = netlifyConfig();
    // Functions are paused between requests, which can leave a kept connection dead,
    // so each one is used once.
    const db = await openDb({ databaseUrl: config.databaseUrl, pool: { maxUses: 1 } });
    return createApp({ db, config, messenger: createMessenger(config) });
  })().catch((err) => { started = undefined; throw err; });
  return started;
}

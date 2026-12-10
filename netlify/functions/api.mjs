// Answers /api/* and personal links (/p/*) on Netlify. See netlify.toml.
import serverless from 'serverless-http';
import { start } from '../../server/netlify.js';

let handle;

export const handler = async (event, context) => {
  try {
    handle ??= serverless((await start()).app);
  } catch (err) {
    console.error('Evenly could not start:', err.message);
    return { statusCode: 503, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'Evenly is not available right now. Try again in a minute.' }) };
  }
  // The visitor's real address, for the limits on repeated tries.
  const ip = event.headers['x-nf-client-connection-ip'];
  return handle(ip ? { ...event, headers: { ...event.headers, 'x-forwarded-for': ip } } : event, context);
};

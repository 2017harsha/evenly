// Sends due WhatsApp reminders on Netlify. Render uses a timer in server/index.js instead.
import { netlifyConfig, start } from '../../server/netlify.js';

export default async () => {
  if (!netlifyConfig().whatsapp) return; // not set up: leave the database asleep
  const { remind } = await start();
  console.log('Reminders:', await remind());
};

// Every 15 minutes, 02:00 to 16:45 UTC. That covers 8 am to 10 pm in India, and
// reminders.js skips the quiet minutes at each end.
export const config = { schedule: '*/15 2-16 * * *' };

// Private reminders: at most 2 per share, never at night, never in the group.
//
// If WhatsApp is set up, the server sends them. If not, nothing is sent
// automatically: the payer's tracker offers a ready, neutral message to forward
// 1:1 at the same times, and it counts towards the same limit of 2.

import { rupees } from '../public/split.js';

const HOUR = 3600e3;
const IST = 5.5 * HOUR; // India has one time zone and no daylight saving
export const FIRST_AFTER_H = 12;
export const SECOND_AFTER_H = 60; // day 3: two days after the first one
const STOP_AFTER_H = 168;
const MIN_GAP_H = 24;
const MAX_ATTEMPTS = 3;

export function isQuiet(date) {
  const hour = new Date(date.getTime() + IST).getUTCHours();
  return hour >= 22 || hour < 8;
}

// When reminder n is due, moved to 8 am if it would fall between 10 pm and 8 am.
export function dueAt(createdAt, n) {
  const due = new Date(new Date(createdAt).getTime() + (n === 1 ? FIRST_AFTER_H : SECOND_AFTER_H) * HOUR);
  if (!isQuiet(due)) return due;
  const local = new Date(due.getTime() + IST);
  if (local.getUTCHours() >= 22) local.setUTCDate(local.getUTCDate() + 1);
  local.setUTCHours(8, 0, 0, 0);
  return new Date(local.getTime() - IST);
}

// Which reminder is next for a share, given those already used: { n, at } or null.
export function nextReminder(createdAt, used) {
  const done = used.filter((r) => r.status !== 'failed');
  const n = done.length + 1;
  if (n > 2) return null;
  let at = dueAt(createdAt, n);
  const last = done.at(-1);
  if (last) {
    const gap = new Date(new Date(last.at).getTime() + MIN_GAP_H * HOUR);
    if (gap > at) at = gap;
  }
  return { n, at };
}

export function createMessenger(config) {
  const w = config.whatsapp;
  if (!w) return null;
  return {
    channel: 'whatsapp',
    // The approved template's body has five placeholders, in this order:
    // friend's name, amount, what it was for, who paid, private link.
    async send({ phone, name, amount, title, payer, link }) {
      const res = await fetch(`${w.baseUrl}/${w.apiVersion}/${w.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${w.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: phone,
          type: 'template',
          template: {
            name: w.template,
            language: { code: w.language },
            components: [{ type: 'body', parameters: [name, rupees(amount), title, payer, link].map((text) => ({ type: 'text', text })) }],
          },
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`WhatsApp answered ${res.status}`);
    },
  };
}

let running = false;

// Sends every reminder that is due now. Safe to call as often as you like.
export async function runReminders({ db, messenger, now, privateLink }) {
  if (!messenger || running || isQuiet(now())) return { sent: 0, failed: 0 };
  running = true;
  let sent = 0;
  let failed = 0;
  try {
    const t = now();
    const due = await db.query(
      `SELECT s.id, s.amount, e.id AS expense_id, e.title, e.created_at, e.group_id,
              m.id AS member_id, m.name, m.phone, m.link_version, p.name AS payer
         FROM shares s
         JOIN expenses e ON e.id = s.expense_id
         JOIN members m ON m.id = s.member_id
         JOIN members p ON p.id = e.payer_id
        WHERE s.status = 'open' AND (s.question IS NULL OR s.answer IS NOT NULL) AND e.deleted_at IS NULL
          AND m.claimed_at IS NOT NULL AND m.phone IS NOT NULL AND m.remind_ok
          AND e.created_at > $1 AND e.created_at <= $2`,
      [new Date(t.getTime() - STOP_AFTER_H * HOUR), new Date(t.getTime() - FIRST_AFTER_H * HOUR)],
    );
    for (const s of due) {
      const used = await db.query('SELECT n, status, attempts, at FROM reminders WHERE share_id = $1 ORDER BY n', [s.id]);
      const next = nextReminder(s.created_at, used);
      if (!next || next.at > t) continue;
      // Claim it first, so two runs at once can never send the same reminder twice.
      const claimed = await db.query(
        `INSERT INTO reminders (share_id, n, channel, status, at)
         SELECT $1, $2, $3, 'sending', $4
          WHERE EXISTS (SELECT 1 FROM shares WHERE id = $1 AND status = 'open' AND (question IS NULL OR answer IS NOT NULL))
         ON CONFLICT (share_id, n) DO UPDATE SET status = 'sending', attempts = reminders.attempts + 1, at = $4
           WHERE reminders.status = 'failed' AND reminders.attempts < $5
         RETURNING n`,
        [s.id, next.n, messenger.channel, t, MAX_ATTEMPTS],
      );
      if (!claimed.length) continue;
      let status = 'sent';
      try {
        await messenger.send({
          phone: s.phone, name: s.name, amount: s.amount, title: s.title, payer: s.payer,
          link: privateLink({ id: s.member_id, link_version: s.link_version }, s.expense_id),
        });
        sent += 1;
      } catch (err) {
        status = 'failed';
        failed += 1;
        console.error('Reminder not sent:', err.message);
      }
      await db.query('UPDATE reminders SET status = $3 WHERE share_id = $1 AND n = $2', [s.id, next.n, status]);
      await db.query('INSERT INTO events (type, group_id, member_id, ref, at) VALUES ($1, $2, $3, $4, $5)',
        [`reminder_${status}`, s.group_id, s.member_id, s.id, t]);
    }
  } finally {
    running = false;
  }
  return { sent, failed };
}

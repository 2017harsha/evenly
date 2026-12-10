// The web server: pages, and the API the pages use.
// The privacy rule everything here follows: what a person owes is returned only
// to that person and to the friend who paid.

import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { computeSplit, rupees } from '../public/split.js';
import { scanBill, ScanError } from './ai.js';
import { scoreboard } from './metrics.js';
import { nextReminder, runReminders } from './reminders.js';

const HOUR = 3600e3;
const MAX_TOTAL = 5e7; // ₹5,00,000 in paise

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const newId = (bytes = 16) => crypto.randomBytes(bytes).toString('base64url');
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(hash(String(a))), Buffer.from(hash(String(b))));

function text(value, label, max) {
  const v = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!v) fail(400, `${label} is missing.`);
  if (v.length > max) fail(400, `${label} is too long (${max} characters at most).`);
  return v;
}

// Indian mobile numbers, stored as 91XXXXXXXXXX.
function phoneNumber(value) {
  const digits = String(value || '').replace(/\D/g, '').replace(/^(0|91)(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(digits)) fail(400, 'Enter a 10-digit mobile number.');
  return `91${digits}`;
}

function upiId(value) {
  const v = String(value || '').trim();
  if (!/^[a-zA-Z0-9._-]{2,100}@[a-zA-Z][a-zA-Z0-9]{1,50}$/.test(v)) fail(400, 'That UPI ID doesn\'t look right. It should look like name@bank.');
  return v;
}

function cleanLines(input, memberIds) {
  if (!Array.isArray(input) || input.length > 100) fail(400, 'A bill can have up to 100 lines.');
  const person = (id) => (memberIds.has(id) ? id : fail(400, 'Someone in this split is not in the group.'));
  const list = (ids) => [...new Set(Array.isArray(ids) ? ids : [])].map(person);
  const amountOf = (n) => (Number.isInteger(n) && Math.abs(n) <= MAX_TOTAL ? n : fail(400, 'One of the amounts is not valid.'));
  return input.map((l) => {
    const line = { name: text(l?.name, 'A line name', 80), amount: amountOf(l.amount), kind: l.kind === 'charge' ? 'charge' : 'item' };
    if (line.kind === 'charge') return line;
    const s = l.split || {};
    if (s.mode === 'covered') line.split = { mode: 'covered', by: person(s.by), people: list(s.people) };
    else if (s.mode === 'custom') {
      line.split = { mode: 'custom', amounts: Object.fromEntries(Object.entries(s.amounts || {}).map(([id, a]) => [person(id), amountOf(a)])) };
    } else line.split = { mode: 'equal', people: list(s.people) };
    return line;
  });
}

function readExpense(body, members) {
  const lines = cleanLines(body.lines, new Set(members.map((m) => m.id)));
  const total = body.total;
  if (!Number.isInteger(total) || total <= 0 || total > MAX_TOTAL) fail(400, 'The bill total must be between ₹1 and ₹5,00,000.');
  const split = computeSplit(lines, total);
  if (!split.ok) fail(400, split.problems[0]);
  const date = String(body.spendDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) fail(400, 'Choose the date of the spend.');
  return { title: text(body.title, 'A name for this spend', 60), total, date, lines, shares: split.shares };
}

function limiter(now) {
  const hits = new Map();
  return (key, max, windowMs) => {
    const t = now().getTime();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.until < t) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.until < t) { hits.set(key, { n: 1, until: t + windowMs }); return; }
    h.n += 1;
    if (h.n > max) fail(429, 'Too many tries. Wait a while and try again.');
  };
}

// publicDir: where the pages are. Leave it out when the host serves them itself.
export function createApp({ db, config, messenger = null, now = () => new Date(), publicDir = null }) {
  const app = express();
  const limit = limiter(now);
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      ...(config.production ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    });
    next();
  });

  const sign = (m) => crypto.createHmac('sha256', config.secret).update(`${m.id}.${m.link_version}`).digest('base64url').slice(0, 32);
  const privateLink = (m, expenseId) => `${config.publicUrl}/p/${m.id}/${sign(m)}${expenseId ? `?e=${expenseId}` : ''}`;
  const log = (q, type, groupId, memberId, ref = null) => q('INSERT INTO events (type, group_id, member_id, ref, at) VALUES ($1, $2, $3, $4, $5)', [type, groupId, memberId, ref, now()]);

  // ---- who is asking ----
  const tokenOf = (req) => /(?:^|;\s*)ev=([\w-]{20,})/.exec(req.headers.cookie || '')?.[1];
  async function signIn(q, req, res, memberId) {
    const token = tokenOf(req) || newId(32);
    await q('INSERT INTO sessions (token_hash, member_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [hash(token), memberId, now()]);
    res.cookie('ev', token, { httpOnly: true, sameSite: 'lax', secure: config.production, maxAge: 390 * 24 * HOUR, path: '/' });
  }
  async function memberIn(req, groupId) {
    const token = tokenOf(req);
    if (!token) return null;
    return (await db.query('SELECT m.* FROM sessions s JOIN members m ON m.id = s.member_id WHERE s.token_hash = $1 AND m.group_id = $2', [hash(token), groupId]))[0] || null;
  }
  async function groupBy(code) {
    return (await db.query('SELECT * FROM groups WHERE code = $1', [code]))[0] || fail(404, "We can't find that group. Check the link.");
  }
  async function groupAndMe(req) {
    const group = await groupBy(req.params.code);
    const me = await memberIn(req, group.id) || fail(401, 'Open the group link and tap your name first.');
    return { group, me };
  }
  async function expenseAndMe(req) {
    const expense = (await db.query('SELECT e.*, g.code, g.name AS group_name FROM expenses e JOIN groups g ON g.id = e.group_id WHERE e.id = $1 AND e.deleted_at IS NULL', [req.params.id]))[0]
      || fail(404, 'This bill is no longer here. The person who paid may have removed it.');
    const me = await memberIn(req, expense.group_id) || fail(401, 'Open the group link and tap your name first.');
    return { expense, me };
  }
  async function shareAndMe(req, role) {
    const share = (await db.query(
      `SELECT s.*, e.payer_id, e.group_id, e.created_at AS logged_at FROM shares s JOIN expenses e ON e.id = s.expense_id
        WHERE s.id = $1 AND e.deleted_at IS NULL`, [req.params.id]))[0];
    const me = share && await memberIn(req, share.group_id);
    if (!me || me.id !== (role === 'payer' ? share.payer_id : share.member_id) || share.member_id === share.payer_id) fail(404, "We can't find that share.");
    return { share, me };
  }
  const membersOf = (groupId, q = db.query) => q('SELECT id, name, is_creator, claimed_at FROM members WHERE group_id = $1 ORDER BY created_at, name', [groupId]);

  const api = express.Router();
  api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use('/groups/:code/scan', express.json({ limit: '7mb' }));
  api.use(express.json({ limit: '200kb' }));
  api.use((req, res, next) => { req.body ??= {}; next(); });

  // ---- groups and people ----
  api.get('/me', async (req, res) => {
    const token = tokenOf(req);
    const groups = token ? await db.query(
      `SELECT g.code, g.name, m.name AS me FROM sessions s JOIN members m ON m.id = s.member_id JOIN groups g ON g.id = m.group_id
        WHERE s.token_hash = $1 ORDER BY s.created_at DESC`, [hash(token)]) : [];
    res.json({ groups });
  });

  api.post('/groups', async (req, res) => {
    limit(`create:${req.ip}`, 20, HOUR);
    const name = text(req.body.name, 'A group name', 40);
    const myName = text(req.body.myName, 'Your name', 30);
    const phone = phoneNumber(req.body.phone);
    const friends = (Array.isArray(req.body.friends) ? req.body.friends : []).map((f) => text(f, "A friend's name", 30));
    if (friends.length > 30) fail(400, 'A group can have up to 30 friends.');
    const names = [myName, ...friends];
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) fail(400, 'Two people have the same name. Add an initial so friends can tell which one is theirs.');
    const group = { id: newId(), code: newId(9) };
    await db.tx(async (q) => {
      await q('INSERT INTO groups (id, code, name, is_test, created_at) VALUES ($1, $2, $3, $4, $5)', [group.id, group.code, name, req.body.isTest === true, now()]);
      let i = 0;
      for (const n of names) {
        const id = newId();
        const creator = i === 0;
        await q(
          'INSERT INTO members (id, group_id, name, is_creator, claimed_at, phone, remind_ok, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [id, group.id, n, creator, creator ? now() : null, creator ? phone : null, creator && req.body.remindOk === true, new Date(now().getTime() + i)],
        );
        if (creator) { await signIn(q, req, res, id); await log(q, 'group_created', group.id, id); }
        i += 1;
      }
    });
    res.status(201).json({ code: group.code });
  });

  // Without a claimed name this returns only names, so a friend can pick theirs.
  api.get('/groups/:code', async (req, res) => {
    const group = await groupBy(req.params.code);
    const me = await memberIn(req, group.id);
    const members = (await membersOf(group.id)).map((m) => ({ id: m.id, name: m.name, joined: Boolean(m.claimed_at), creator: m.is_creator }));
    const base = { code: group.code, name: group.name, isTest: group.is_test, members, link: `${config.publicUrl}/g/${group.code}` };
    if (!me) {
      const expense = req.query.e ? (await db.query(
        'SELECT e.title, p.name AS payer FROM expenses e JOIN members p ON p.id = e.payer_id WHERE e.id = $1 AND e.group_id = $2 AND e.deleted_at IS NULL', [String(req.query.e), group.id]))[0] : null;
      return res.json({ ...base, me: null, expense: expense || null });
    }
    const paidByMe = await db.query(
      `SELECT e.id, e.title, e.spend_date AS date, e.total,
              COALESCE(SUM(s.amount) FILTER (WHERE s.status IN ('open','paid','settled','written_off')), 0)::int AS owed,
              COALESCE(SUM(s.amount) FILTER (WHERE s.status = 'settled'), 0)::int AS back,
              COALESCE(SUM(s.amount) FILTER (WHERE s.status IN ('open','paid')), 0)::int AS waiting,
              COUNT(*) FILTER (WHERE s.status = 'paid' OR (s.question IS NOT NULL AND s.answer IS NULL AND s.status = 'open'))::int AS needs_me
         FROM expenses e LEFT JOIN shares s ON s.expense_id = e.id AND s.member_id <> e.payer_id
        WHERE e.payer_id = $1 AND e.deleted_at IS NULL GROUP BY e.id ORDER BY e.created_at DESC`, [me.id]);
    const paidByOthers = await db.query(
      `SELECT e.id, e.title, e.spend_date AS date, p.name AS payer, s.amount, s.status
         FROM shares s JOIN expenses e ON e.id = s.expense_id JOIN members p ON p.id = e.payer_id
        WHERE s.member_id = $1 AND e.payer_id <> $1 AND e.deleted_at IS NULL AND (s.status <> 'none' OR jsonb_array_length(s.rows) > 0)
        ORDER BY e.created_at DESC`, [me.id]);
    res.json({
      ...base,
      me: { id: me.id, name: me.name, creator: me.is_creator, upiId: me.upi_id, remindOk: me.remind_ok },
      canScan: Boolean(config.ai),
      scanProvider: config.ai ? { claude: 'Anthropic (Claude)', gemini: 'Google (Gemini)', openai: 'OpenAI', groq: 'Groq' }[config.ai.provider] : null,
      paidByMe,
      paidByOthers,
    });
  });

  api.post('/groups/:code/members', async (req, res) => {
    const { group, me } = await groupAndMe(req);
    const name = text(req.body.name, 'A name', 30);
    if ((await membersOf(group.id)).length >= 31) fail(400, 'This group is full (31 people).');
    const id = newId();
    const added = await db.query('INSERT INTO members (id, group_id, name, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id', [id, group.id, name, now()]);
    if (!added.length) fail(409, `${name} is already in this group.`);
    await log(db.query, 'member_added', group.id, me.id, id);
    res.status(201).json({ id, name });
  });

  api.post('/groups/:code/claim', async (req, res) => {
    limit(`claim:${req.ip}`, 60, HOUR);
    const group = await groupBy(req.params.code);
    const current = await memberIn(req, group.id);
    if (current) fail(409, `You're already in this group as ${current.name}.`);
    const phone = phoneNumber(req.body.phone);
    await db.tx(async (q) => {
      const rows = await q(
        'UPDATE members SET claimed_at = $3, phone = $4, remind_ok = $5 WHERE id = $1 AND group_id = $2 AND claimed_at IS NULL RETURNING id',
        [String(req.body.memberId || ''), group.id, now(), phone, req.body.remindOk === true],
      );
      if (!rows.length) fail(409, 'That name is already taken. If it\'s yours, ask the person who paid to free it up.');
      await signIn(q, req, res, rows[0].id);
      await log(q, 'member_joined', group.id, rows[0].id);
    });
    res.json({ ok: true });
  });

  // Frees a name claimed by the wrong person. Their device loses access.
  api.post('/groups/:code/members/:memberId/release', async (req, res) => {
    const { group, me } = await groupAndMe(req);
    const target = req.params.memberId;
    const allowed = me.is_creator || me.id === target
      || (await db.query('SELECT 1 FROM shares s JOIN expenses e ON e.id = s.expense_id WHERE e.payer_id = $1 AND s.member_id = $2 AND e.deleted_at IS NULL LIMIT 1', [me.id, target])).length;
    if (!allowed) fail(403, 'Only the group creator or someone who paid for this person can free up a name.');
    await db.tx(async (q) => {
      const rows = await q(
        `UPDATE members SET claimed_at = NULL, phone = NULL, remind_ok = FALSE, upi_id = NULL, link_version = link_version + 1
          WHERE id = $1 AND group_id = $2 AND NOT is_creator AND claimed_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM expenses WHERE payer_id = $1 AND deleted_at IS NULL) RETURNING id`, [target, group.id]);
      if (!rows.length) fail(409, "This name can't be freed up: they created the group, have logged a bill, or haven't joined.");
      await q('DELETE FROM sessions WHERE member_id = $1', [target]);
      await log(q, 'member_released', group.id, me.id, target);
    });
    res.json({ ok: true });
  });

  api.post('/groups/:code/settings', async (req, res) => {
    const { me } = await groupAndMe(req);
    if (req.body.upiId !== undefined) await db.query('UPDATE members SET upi_id = $2 WHERE id = $1', [me.id, upiId(req.body.upiId)]);
    if (typeof req.body.remindOk === 'boolean') await db.query('UPDATE members SET remind_ok = $2 WHERE id = $1', [me.id, req.body.remindOk]);
    res.json({ ok: true });
  });

  api.get('/groups/:code/my-link', async (req, res) => {
    const { me } = await groupAndMe(req);
    res.json({ link: privateLink(me) });
  });

  // ---- bills ----
  api.post('/groups/:code/scan', async (req, res) => {
    const { group, me } = await groupAndMe(req);
    if (!config.ai) fail(503, "Bill scanning isn't switched on yet. Add the items by hand.");
    const data = String(req.body.data || '');
    const bytes = Buffer.from(data.slice(0, 24), 'base64');
    const type = bytes.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg'
      : bytes.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png' : null;
    if (!type || !/^[A-Za-z0-9+/]+=*$/.test(data)) fail(400, 'Choose a JPG or PNG photo of the bill.');
    const since = new Date(now().getTime() - 24 * HOUR);
    const [{ mine, everyone }] = await db.query(
      "SELECT COUNT(*) FILTER (WHERE member_id = $2)::int AS mine, COUNT(*)::int AS everyone FROM events WHERE type = 'scan_started' AND at > $1", [since, me.id]);
    if (mine >= config.scansPerMemberPerDay || everyone >= config.scansPerDay) fail(429, "That's all the bill scans for today. Add the items by hand.");
    await log(db.query, 'scan_started', group.id, me.id);
    try {
      const draft = await scanBill(config.ai, { type, data });
      await log(db.query, draft.matches ? 'scan_matched' : 'scan_needs_check', group.id, me.id);
      res.json(draft);
    } catch (err) {
      await log(db.query, 'scan_failed', group.id, me.id);
      if (err instanceof ScanError) fail(422, err.message);
      throw err;
    }
  });

  const statusFor = (s, payerId) => (s.memberId === payerId ? 'own' : s.amount > 0 ? 'open' : 'none');

  api.post('/groups/:code/expenses', async (req, res) => {
    const { group, me } = await groupAndMe(req);
    const clientKey = text(req.body.clientKey, 'The save key', 60);
    const e = readExpense(req.body, await membersOf(group.id));
    const upi = upiId(req.body.upiId || me.upi_id);
    const id = await db.tx(async (q) => {
      const rows = await q(
        `INSERT INTO expenses (id, group_id, payer_id, title, total, spend_date, lines, scanned, client_key, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10) ON CONFLICT (payer_id, client_key) DO NOTHING RETURNING id`,
        [newId(9), group.id, me.id, e.title, e.total, e.date, JSON.stringify(e.lines), req.body.scanned === true, clientKey, now()]);
      // Tapping twice on a slow network must not create the bill twice.
      if (!rows.length) return (await q('SELECT id FROM expenses WHERE payer_id = $1 AND client_key = $2', [me.id, clientKey]))[0].id;
      await q('UPDATE members SET upi_id = $2 WHERE id = $1', [me.id, upi]);
      for (const s of e.shares) {
        await q('INSERT INTO shares (id, expense_id, member_id, amount, amount_24h, rows, status) VALUES ($1, $2, $3, $4, $4, $5::jsonb, $6)',
          [newId(), rows[0].id, s.memberId, s.amount, JSON.stringify(s.rows), statusFor(s, me.id)]);
      }
      await log(q, 'expense_logged', group.id, me.id, rows[0].id);
      return rows[0].id;
    });
    res.status(201).json({ id });
  });

  api.put('/expenses/:id', async (req, res) => {
    const { expense, me } = await expenseAndMe(req);
    if (me.id !== expense.payer_id) fail(403, 'Only the person who paid can change this bill.');
    const members = await membersOf(expense.group_id);
    const e = readExpense(req.body, members);
    const early = now() - new Date(expense.created_at) < 24 * HOUR;
    await db.tx(async (q) => {
      const old = await q('SELECT * FROM shares WHERE expense_id = $1 FOR UPDATE', [expense.id]);
      const next = new Map(e.shares.map((s) => [s.memberId, s]));
      for (const o of old) {
        const s = next.get(o.member_id) || { memberId: o.member_id, amount: 0, rows: [] };
        next.delete(o.member_id);
        if (['paid', 'settled', 'written_off'].includes(o.status)) {
          if (s.amount !== o.amount) {
            const { name } = members.find((m) => m.id === o.member_id);
            const why = { paid: `${name} says they've already paid ${rupees(o.amount)}`, settled: `${name} has already paid ${rupees(o.amount)}`, written_off: `You let ${name}'s ${rupees(o.amount)} go` }[o.status];
            fail(409, `${why}, so their share can't change to ${rupees(s.amount)}. Forgot an item? Add it as a new bill instead.`);
          }
          await q('UPDATE shares SET rows = $2::jsonb WHERE id = $1', [o.id, JSON.stringify(s.rows)]);
          continue;
        }
        await q(
          `UPDATE shares SET amount = $2, amount_24h = CASE WHEN $3 THEN $2 ELSE amount_24h END, rows = $4::jsonb, status = $5,
                  answer = CASE WHEN question IS NOT NULL AND answer IS NULL THEN 'The split was updated.' ELSE answer END WHERE id = $1`,
          [o.id, s.amount, early, JSON.stringify(s.rows), statusFor(s, me.id)]);
      }
      for (const s of next.values()) {
        await q('INSERT INTO shares (id, expense_id, member_id, amount, amount_24h, rows, status) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)',
          [newId(), expense.id, s.memberId, s.amount, early ? s.amount : 0, JSON.stringify(s.rows), statusFor(s, me.id)]);
      }
      await q('UPDATE expenses SET title = $2, total = $3, spend_date = $4, lines = $5::jsonb WHERE id = $1', [expense.id, e.title, e.total, e.date, JSON.stringify(e.lines)]);
      await log(q, 'expense_edited', expense.group_id, me.id, expense.id);
    });
    res.json({ id: expense.id });
  });

  api.delete('/expenses/:id', async (req, res) => {
    const { expense, me } = await expenseAndMe(req);
    if (me.id !== expense.payer_id) fail(403, 'Only the person who paid can remove this bill.');
    const rows = await db.query(
      `UPDATE expenses SET deleted_at = $2 WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM shares WHERE expense_id = $1 AND status IN ('paid','settled')) RETURNING id`, [expense.id, now()]);
    if (!rows.length) fail(409, 'Someone has already paid for this, so it has to stay on record.');
    await log(db.query, 'expense_deleted', expense.group_id, me.id, expense.id);
    res.json({ ok: true });
  });

  api.get('/expenses/:id', async (req, res) => {
    const { expense, me } = await expenseAndMe(req);
    const names = new Map((await membersOf(expense.group_id)).map((m) => [m.id, m]));
    const base = { id: expense.id, title: expense.title, date: expense.spend_date, group: { code: expense.code, name: expense.group_name }, link: `${config.publicUrl}/g/${expense.code}/${expense.id}` };
    const withNames = (rows) => rows.map((r) => (r.by ? { ...r, by: names.get(r.by).name } : r));

    if (me.id !== expense.payer_id) {
      const s = (await db.query('SELECT * FROM shares WHERE expense_id = $1 AND member_id = $2', [expense.id, me.id]))[0];
      const payer = (await db.query('SELECT name, upi_id FROM members WHERE id = $1', [expense.payer_id]))[0];
      if (!s) return res.json({ ...base, role: 'none', payer: { name: payer.name } });
      if (!s.opened_at) {
        await db.query('UPDATE shares SET opened_at = $2 WHERE id = $1 AND opened_at IS NULL', [s.id, now()]);
        await log(db.query, 'share_opened', expense.group_id, me.id, s.id);
      }
      const q = new Map([['pa', payer.upi_id], ['pn', payer.name], ['am', (s.amount / 100).toFixed(2)], ['cu', 'INR'], ['tn', `${expense.title} (Evenly)`.replace(/[^\w ()-]/g, '').slice(0, 50)]]);
      return res.json({
        ...base,
        role: 'friend',
        payer: { name: payer.name, upiId: payer.upi_id },
        share: { id: s.id, amount: s.amount, status: s.status, rows: withNames(s.rows), question: s.question, answer: s.answer, notReceived: s.not_received, receivedAt: s.received_at },
        upiLink: s.status === 'open' && payer.upi_id ? `upi://pay?${[...q].map(([k, v]) => `${k}=${k === 'pa' ? v : encodeURIComponent(v)}`).join('&')}` : null,
      });
    }

    const shares = await db.query('SELECT * FROM shares WHERE expense_id = $1', [expense.id]);
    const reminders = shares.length ? await db.query('SELECT * FROM reminders WHERE share_id = ANY($1::text[]) ORDER BY n', [shares.map((s) => s.id)]) : [];
    const phones = new Map((await db.query('SELECT id, (phone IS NOT NULL AND remind_ok) AS ok FROM members WHERE group_id = $1', [expense.group_id])).map((m) => [m.id, m.ok]));
    const needsMe = (s) => s.status === 'paid' || (s.status === 'open' && s.question && !s.answer);
    const rank = (s) => (needsMe(s) ? 0 : s.status === 'open' ? 1 : s.status === 'settled' ? 2 : 3);
    const friends = shares.filter((s) => s.member_id !== me.id);
    res.json({
      ...base,
      role: 'payer',
      total: expense.total,
      lines: expense.lines,
      members: [...names.values()].map((m) => ({ id: m.id, name: m.name })),
      me: { id: me.id, upiId: me.upi_id },
      myShare: shares.find((s) => s.member_id === me.id)?.amount || 0,
      owed: friends.reduce((a, s) => a + s.amount, 0),
      back: friends.filter((s) => s.status === 'settled').reduce((a, s) => a + s.amount, 0),
      shares: friends
        .filter((s) => s.status !== 'none' || s.rows.length)
        .sort((a, b) => rank(a) - rank(b) || names.get(a.member_id).name.localeCompare(names.get(b.member_id).name))
        .map((s) => {
          const used = reminders.filter((r) => r.share_id === s.id);
          const upcoming = nextReminder(expense.created_at, used);
          const auto = Boolean(messenger && names.get(s.member_id).claimed_at && phones.get(s.member_id));
          const gaveUp = used.some((r) => r.status === 'failed' && r.attempts >= 3);
          const due = Boolean(upcoming && upcoming.at <= now());
          return {
            id: s.id, memberId: s.member_id, name: names.get(s.member_id).name, amount: s.amount, status: s.status,
            joined: Boolean(names.get(s.member_id).claimed_at), opened: Boolean(s.opened_at),
            question: s.question, answer: s.answer, notReceived: s.not_received,
            paidAt: s.paid_at, receivedAt: s.received_at, payerOnly: s.status === 'settled' && !s.paid_at,
            reminders: {
              sent: used.filter((r) => r.status !== 'failed').map((r) => ({ at: r.at, by: r.channel === 'payer' ? 'you' : 'evenly' })),
              auto: auto && !gaveUp,
              nextAt: upcoming?.at || null,
              canForward: s.status === 'open' && due && (!auto || gaveUp) && !(s.question && !s.answer),
            },
          };
        }),
    });
  });

  // ---- settling: each step moves a share only from the state it expects ----
  async function move(share, me, event, sql, params = []) {
    const rows = await db.query(`${sql} RETURNING id`, [share.id, ...params]);
    if (!rows.length) fail(409, 'This share has changed since you opened the page. Reload to see the latest.');
    await log(db.query, event, share.group_id, me.id, share.id);
  }
  const step = (name, role, run) => api.post(`/shares/:id/${name}`, async (req, res) => {
    const { share, me } = await shareAndMe(req, role);
    await run(share, me, req);
    res.json({ ok: true });
  });

  step('paid', 'friend', (s, me, req) => {
    // The amount is sent back so a friend never confirms a figure the payer has just changed.
    if (req.body.amount !== s.amount) fail(409, 'Your share has just changed. Reload to see the new amount before you confirm.');
    return move(s, me, 'marked_paid', "UPDATE shares SET status = 'paid', paid_at = $2, not_received = FALSE WHERE id = $1 AND status = 'open' AND amount = $3", [now(), s.amount]);
  });
  step('undo-paid', 'friend', (s, me) => move(s, me, 'paid_undone', "UPDATE shares SET status = 'open', paid_at = NULL WHERE id = $1 AND status = 'paid'"));
  step('question', 'friend', (s, me, req) => move(s, me, 'question_asked', "UPDATE shares SET question = $2, answer = NULL WHERE id = $1 AND status = 'open'", [text(req.body.text, 'Your note', 300)]));
  step('answer', 'payer', (s, me, req) => move(s, me, 'question_answered', 'UPDATE shares SET answer = $2 WHERE id = $1 AND question IS NOT NULL', [text(req.body.text, 'Your reply', 300)]));
  step('received', 'payer', (s, me) => move(s, me, s.status === 'paid' ? 'confirmed_received' : 'settled_outside', "UPDATE shares SET status = 'settled', received_at = $2 WHERE id = $1 AND status = $3 AND status IN ('open','paid')", [now(), s.status]));
  step('undo-received', 'payer', (s, me) => move(s, me, 'received_undone', "UPDATE shares SET status = CASE WHEN paid_at IS NULL THEN 'open' ELSE 'paid' END, received_at = NULL WHERE id = $1 AND status = 'settled'"));
  step('not-received', 'payer', (s, me) => move(s, me, 'not_received', "UPDATE shares SET status = 'open', paid_at = NULL, not_received = TRUE WHERE id = $1 AND status = 'paid'"));
  step('write-off', 'payer', (s, me) => move(s, me, 'written_off', "UPDATE shares SET status = 'written_off' WHERE id = $1 AND status = 'open'"));
  step('undo-write-off', 'payer', (s, me) => move(s, me, 'write_off_undone', "UPDATE shares SET status = 'open' WHERE id = $1 AND status = 'written_off'"));
  // The payer sent the prepared message themselves. It uses up one of the two reminders.
  step('forwarded', 'payer', async (s, me) => {
    const used = await db.query('SELECT * FROM reminders WHERE share_id = $1 ORDER BY n', [s.id]);
    const next = nextReminder(s.logged_at, used);
    if (s.status !== 'open' || !next || next.at > now()) fail(409, 'No reminder is due for this share right now.');
    const rows = await db.query(
      `INSERT INTO reminders (share_id, n, channel, status, at) VALUES ($1, $2, 'payer', 'sent', $3)
       ON CONFLICT (share_id, n) DO UPDATE SET channel = 'payer', status = 'sent', at = $3 WHERE reminders.status = 'failed' RETURNING n`,
      [s.id, next.n, now()]);
    if (rows.length) await log(db.query, 'reminder_forwarded', s.group_id, me.id, s.id);
  });

  // ---- running the product ----
  const keyed = (req, key) => { if (!key || !same(req.get('x-key') || '', key)) fail(404, 'Not found.'); };
  api.get('/admin/scoreboard', async (req, res) => {
    limit(`admin:${req.ip}`, 60, HOUR);
    keyed(req, config.adminKey);
    res.json(await scoreboard({ db, excludedPhones: config.excludedPhones, now }));
  });
  const remind = () => runReminders({ db, messenger, now, privateLink });
  api.post('/cron', async (req, res) => { keyed(req, config.cronKey); res.json(await remind()); });
  // No database call, so an uptime check doesn't keep a free database awake all month.
  api.get('/health', (req, res) => res.json({ ok: true }));
  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use('/api', api);

  // A personal link signs this device in as one member. It never replaces
  // another member of the same group who is already using the device.
  app.get('/p/:memberId/:sig', async (req, res) => {
    const m = (await db.query('SELECT m.*, g.code FROM members m JOIN groups g ON g.id = m.group_id WHERE m.id = $1 AND m.claimed_at IS NOT NULL', [req.params.memberId]))[0];
    if (!m || !same(req.params.sig, sign(m))) return res.redirect('/?link=old');
    if (!await memberIn(req, m.group_id)) await signIn(db.query, req, res, m.id);
    res.set('Cache-Control', 'no-store');
    const e = /^[\w-]{10,40}$/.test(String(req.query.e || '')) ? `/${req.query.e}` : '';
    return res.redirect(`/g/${m.code}${e}`);
  });

  if (publicDir) {
    const index = path.join(publicDir, 'index.html');
    app.use(express.static(publicDir, { maxAge: 0, index: false }));
    app.get(['/', '/new', '/admin', '/g/:code', '/g/:code/:view', '/g/:code/:view/edit'], (req, res) => res.set('Cache-Control', 'no-cache').sendFile(index));
    app.use((req, res) => res.status(404).sendFile(index));
  }

  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || 500;
    if (status >= 500 && !(err instanceof HttpError)) console.error(err);
    const message = err instanceof HttpError ? err.message
      : status === 413 ? 'That photo is too large. Try a smaller one.'
        : status < 500 ? 'That request was not valid.' : 'Something went wrong on our side. Try again in a minute.';
    res.status(status).json({ error: message });
  });

  return { app, remind };
}

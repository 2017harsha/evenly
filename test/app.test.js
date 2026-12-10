// Runs the real server against an in-memory Postgres, with a clock the test controls
// and stand-ins for the AI and WhatsApp services.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { scanBill, toDraft } from '../server/ai.js';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { netlifyConfig } from '../server/netlify.js';
import { dueAt, isQuiet } from '../server/reminders.js';

const HOUR = 3600e3;
let clock = new Date('2026-12-05T15:30:00Z'); // Sat 5 Dec, 9 pm IST
const pass = (h) => { clock = new Date(clock.getTime() + h * HOUR); };
const sent = [];
let sendFails = false;
const messenger = { channel: 'whatsapp', send: async (m) => { if (sendFails) throw new Error('down'); sent.push(m); } };
const config = { ...loadConfig({ ADMIN_KEY: 'admin', CRON_KEY: 'cron', EXCLUDED_PHONES: '9000000099' }), publicUrl: 'https://evenly.test' };

let db; let server; let base; let remind;
before(async () => {
  db = await openDb({ databaseUrl: process.env.TEST_DATABASE_URL }); // in memory unless set
  const built = createApp({ db, config, messenger, now: () => new Date(clock) });
  remind = built.remind;
  server = built.app.listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(async () => { server.close(); await db.close(); });

function device() {
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, { method, redirect: 'manual', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, location: res.headers.get('location'), body: type.includes('json') ? await res.json() : await res.text() };
  };
  return { get: (u, h) => call('GET', u, null, h), post: (u, b = {}, h) => call('POST', u, b, h), put: (u, b) => call('PUT', u, b), del: (u) => call('DELETE', u) };
}

let phones = 9000000000;
async function setUp({ friends = ['Meera', 'Riya', 'Dev', 'Sam'], join = friends, isTest = false } = {}) {
  const kiran = device();
  const { body: { code } } = await kiran.post('/api/groups', { name: 'College gang', myName: 'Kiran', friends, phone: String(phones += 1), isTest });
  const { body: group } = await kiran.get(`/api/groups/${code}`);
  const ids = Object.fromEntries(group.members.map((m) => [m.name, m.id]));
  const people = { Kiran: kiran };
  for (const name of join) {
    people[name] = device();
    const r = await people[name].post(`/api/groups/${code}/claim`, { memberId: ids[name], phone: String(phones += 1), remindOk: true });
    assert.equal(r.status, 200, r.body.error);
  }
  return { code, ids, people };
}
let keys = 0;
const bill = (ids, names, rupees, extra = {}) => ({
  title: 'Saturday dinner', total: rupees * 100, spendDate: '2026-12-05', upiId: 'kiran@upi', clientKey: `k${keys += 1}`,
  lines: [{ name: 'Dinner', amount: rupees * 100, kind: 'item', split: { mode: 'equal', people: names.map((n) => ids[n]) } }], ...extra,
});

test('the full loop: log, see a private share, pay, confirm', async () => {
  const { code, ids, people } = await setUp({ join: ['Meera', 'Riya'] });
  const made = await people.Kiran.post(`/api/groups/${code}/expenses`, bill(ids, Object.keys(ids), 5000));
  assert.equal(made.status, 201, made.body.error);
  const url = `/api/expenses/${made.body.id}`;

  const stranger = device();
  assert.equal((await stranger.get(url)).status, 401);
  const outside = (await stranger.get(`/api/groups/${code}?e=${made.body.id}`)).body;
  assert.equal(outside.expense.title, 'Saturday dinner');
  assert.doesNotMatch(JSON.stringify(outside), /500000|100000|upi|phone/i);

  const mine = (await people.Meera.get(url)).body;
  assert.equal(mine.share.amount, 100000);
  assert.equal(mine.upiLink, 'upi://pay?pa=kiran@upi&pn=Kiran&am=1000.00&cu=INR&tn=Saturday%20dinner%20(Evenly)');
  assert.doesNotMatch(JSON.stringify(mine), /Riya|Dev|Sam|500000/, 'a friend never sees anyone else');

  const tracker = (await people.Kiran.get(url)).body;
  assert.equal(tracker.owed, 400000);
  const share = (name) => tracker.shares.find((s) => s.name === name);
  assert.equal((await people.Riya.post(`/api/shares/${share('Meera').id}/paid`, { amount: 100000 })).status, 404, "can't act on another friend's share");
  assert.equal((await people.Meera.post(`/api/shares/${share('Meera').id}/received`)).status, 404, "a friend can't confirm their own payment");
  assert.equal((await people.Meera.post(`/api/shares/${share('Meera').id}/paid`, { amount: 100000 })).status, 200);
  let now = (await people.Kiran.get(url)).body;
  assert.equal(now.back, 0, 'nothing is settled until the payer confirms');
  assert.equal(now.shares[0].name, 'Meera', 'what needs the payer comes first');
  assert.equal((await people.Kiran.post(`/api/shares/${share('Meera').id}/received`)).status, 200);
  now = (await people.Kiran.get(url)).body;
  assert.equal(now.back, 100000);
  assert.equal((await people.Meera.get(url)).body.share.status, 'settled');
  assert.equal((await people.Kiran.del(url)).status, 409, 'a paid bill stays on record');
});

test('a name can be claimed once, one per device, and freed by the creator', async () => {
  const { code, ids, people } = await setUp({ join: ['Meera'] });
  assert.equal((await device().post(`/api/groups/${code}/claim`, { memberId: ids.Meera, phone: '9111111111' })).status, 409);
  assert.equal((await people.Meera.post(`/api/groups/${code}/claim`, { memberId: ids.Sam, phone: '9111111111' })).status, 409);
  assert.equal((await device().post(`/api/groups/${code}/claim`, { memberId: ids.Sam, phone: '12345' })).status, 400);
  assert.equal((await people.Kiran.post(`/api/groups/${code}/members/${ids.Meera}/release`)).status, 200);
  assert.equal((await people.Meera.get(`/api/groups/${code}`)).body.me, null, 'the old device loses access');
});

test('a personal link works on a new phone, until the name is freed', async () => {
  const { code, ids, people } = await setUp({ join: ['Meera'] });
  const { link } = (await people.Meera.get(`/api/groups/${code}/my-link`)).body;
  const path = new URL(link).pathname;
  const phone2 = device();
  assert.equal((await phone2.get(path)).location, `/g/${code}`);
  assert.equal((await phone2.get(`/api/groups/${code}`)).body.me.name, 'Meera');
  await people.Kiran.get(path);
  assert.equal((await people.Kiran.get(`/api/groups/${code}`)).body.me.name, 'Kiran', "opening a friend's link never replaces you");
  await people.Kiran.post(`/api/groups/${code}/members/${ids.Meera}/release`);
  assert.equal((await device().get(path)).location, '/?link=old');
});

test('saving twice makes one bill; bad bills are refused', async () => {
  const { code, ids, people } = await setUp({ join: [] });
  const b = bill(ids, ['Kiran', 'Sam'], 400);
  const [a1, a2] = [await people.Kiran.post(`/api/groups/${code}/expenses`, b), await people.Kiran.post(`/api/groups/${code}/expenses`, b)];
  assert.equal(a1.body.id, a2.body.id);
  assert.equal((await people.Kiran.post(`/api/groups/${code}/expenses`, bill(ids, ['Sam'], 400, { total: 50000 }))).status, 400);
  assert.equal((await people.Kiran.post(`/api/groups/${code}/expenses`, bill({ Sam: 'nobody' }, ['Sam'], 400))).status, 400);
  assert.equal((await people.Kiran.post(`/api/groups/${code}/expenses`, bill(ids, ['Sam'], 400, { upiId: 'kiran' }))).status, 400);
});

test('a question pauses things, and fixing the split updates the share', async () => {
  const { code, ids, people } = await setUp();
  const { body: { id } } = await people.Kiran.post(`/api/groups/${code}/expenses`, bill(ids, ['Meera', 'Sam'], 1000));
  const shareOf = async (n) => (await people[n].get(`/api/expenses/${id}`)).body.share;
  const meera = await shareOf('Meera');
  await people.Meera.post(`/api/shares/${meera.id}/question`, { text: 'I skipped the starters' });
  pass(13);
  const before = sent.length;
  await remind();
  assert.deepEqual(sent.slice(before).filter((m) => m.link.includes(id)).map((m) => m.name), ['Sam'], 'no reminder while a question is open');
  const fix = bill(ids, [], 1000, { lines: [{ name: 'Dinner', amount: 100000, kind: 'item', split: { mode: 'custom', amounts: { [ids.Meera]: 30000, [ids.Sam]: 70000 } } }] });
  assert.equal((await people.Kiran.put(`/api/expenses/${id}`, fix)).status, 200);
  const updated = await shareOf('Meera');
  assert.equal(updated.amount, 30000);
  assert.equal(updated.answer, 'The split was updated.');
  assert.equal((await people.Meera.post(`/api/shares/${meera.id}/paid`, { amount: 50000 })).status, 409, "can't confirm an old amount");
  await people.Meera.post(`/api/shares/${meera.id}/paid`, { amount: 30000 });
  const refused = await people.Kiran.put(`/api/expenses/${id}`, bill(ids, ['Meera', 'Sam'], 1000));
  assert.equal(refused.status, 409, "can't change a share that was paid");
  assert.match(refused.body.error, /already paid ₹.* can't change to ₹500\. .*new bill/);
});

test('reminders: 12 hours and day 3, at most 2, never at night, only with consent', async () => {
  assert.ok(isQuiet(new Date('2026-12-05T16:30:00Z')) && isQuiet(new Date('2026-12-06T02:29:00Z')));
  assert.ok(!isQuiet(new Date('2026-12-06T02:30:00Z')));
  assert.equal(dueAt('2026-12-05T08:30:00Z', 1).toISOString(), '2026-12-06T02:30:00.000Z', 'due at 2 am, held to 8 am');

  clock = new Date('2026-12-12T08:30:00Z'); // Sat, 2 pm
  const { code, ids, people } = await setUp({ join: ['Meera', 'Sam'] });
  await people.Meera.post(`/api/groups/${code}/settings`, { remindOk: false });
  const { body: { id } } = await people.Kiran.post(`/api/groups/${code}/expenses`, bill(ids, ['Meera', 'Sam', 'Dev'], 900));
  sent.length = 0;
  const here = () => sent.filter((m) => m.link.includes(id)).length;
  pass(11); await remind(); assert.equal(here(), 0);
  pass(1.1); await remind(); assert.equal(here(), 0, '2 am is quiet');
  pass(6); sendFails = true; await remind(); sendFails = false; assert.equal(here(), 0);
  await Promise.all([remind(), remind()]); assert.equal(here(), 1, 'a failed send is tried again, once');
  assert.equal(sent.at(-1).name, 'Sam');
  pass(1); await remind(); assert.equal(here(), 1);

  const row = async (n) => (await people.Kiran.get(`/api/expenses/${id}`)).body.shares.find((s) => s.name === n);
  assert.equal((await row('Dev')).reminders.canForward, true, 'never joined: the payer gets a message to forward');
  assert.equal((await row('Sam')).reminders.canForward, false);
  assert.equal((await people.Kiran.post(`/api/shares/${(await row('Dev')).id}/forwarded`)).status, 200);
  assert.equal((await people.Kiran.post(`/api/shares/${(await row('Dev')).id}/forwarded`)).status, 409, 'the second is not due yet');

  pass(48); await remind(); assert.equal(here(), 2);
  for (let i = 0; i < 5; i += 1) { pass(24); await remind(); }
  assert.equal(here(), 2, 'never a third');
});

test('scoreboard follows the Step 2 rules', async () => {
  await db.query('DELETE FROM groups');
  clock = new Date('2027-01-02T08:30:00Z');
  const { code, ids, people } = await setUp();
  const board = async () => (await device().get('/api/admin/scoreboard', { 'x-key': 'admin' })).body;
  assert.equal((await device().get('/api/admin/scoreboard', { 'x-key': 'wrong' })).status, 404);
  const { body: { id } } = await people.Kiran.post(`/api/groups/${code}/expenses`, bill(ids, Object.keys(ids), 5000, { spendDate: '2027-01-02' }));
  const shareId = async (n) => (await people[n].get(`/api/expenses/${id}`)).body.share.id;
  const settle = async (n) => { const s = await shareId(n); await people[n].post(`/api/shares/${s}/paid`, { amount: 100000 }); await people.Kiran.post(`/api/shares/${s}/received`); };
  await settle('Meera');
  await people.Kiran.post(`/api/shares/${await shareId('Sam')}/write-off`);
  await people.Kiran.post(`/api/shares/${await shareId('Riya')}/received`); // without "I paid"
  assert.equal((await board()).settlementRate, null, 'nothing is 7 days old yet');
  await setUp({ isTest: true });
  // Same outing logged again the next day is not a repeat.
  pass(24); await people.Kiran.post(`/api/groups/${code}/expenses`, bill(ids, ['Sam'], 100, { spendDate: '2027-01-02' }));
  assert.equal((await board()).repeatGroups, 0);
  pass(24 * 6 + 1); await settle('Dev'); // day 7 and an hour: late
  await people.Kiran.post(`/api/groups/${code}/expenses`, bill(ids, ['Sam'], 100, { spendDate: '2027-01-09' }));
  const b = await board();
  assert.equal(b.usersOnboarded, 5);
  assert.deepEqual([b.realGroups, b.repeatGroups], [1, 1]);
  assert.equal(b.money.owed, 400000, 'bills under 7 days old are not counted yet');
  assert.equal(b.money.notYetSevenDays, 20000);
  assert.deepEqual([b.money.settled, b.money.late, b.money.payerOnly, b.money.writtenOff], [100000, 100000, 100000, 100000]);
});

test('bill scan: checks the total, marks unsure lines, refuses non-bills', async () => {
  const answer = { is_bill: true, title: 'Cafe', bill_date: '2026-12-05', printed_total: 420, lines: [
    { name: 'Coffee', quantity: 2, amount: 300, kind: 'item', sure: true }, { name: 'Cake', quantity: 1, amount: 100, kind: 'item', sure: false },
    { name: 'GST', quantity: 1, amount: 30, kind: 'charge', sure: true }, { name: 'Offer', quantity: 1, amount: 10, kind: 'discount', sure: true }] };
  const d = toDraft(answer);
  assert.equal(d.matches, true);
  assert.deepEqual(d.lines.map((l) => [l.name, l.amount, l.sure]), [['Coffee ×2', 30000, true], ['Cake', 10000, false], ['GST', 3000, true], ['Offer', -1000, true]]);
  assert.equal(toDraft({ ...answer, printed_total: 500 }).matches, false);
  const loose = toDraft({ ...answer, printed_total: '₹420', lines: [null, ...answer.lines.map((l) => ({ ...l, amount: `₹${l.amount}.00` }))] });
  assert.deepEqual([loose.matches, loose.linesTotal], [true, 42000], 'amounts sent as text still count');
  assert.equal(loadConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'k' }).ai.model, 'qwen/qwen3.8-27b');
  assert.throws(() => toDraft({ is_bill: false, lines: [] }), /doesn't look like a bill/);

  // Each provider's request, against a local stand-in that answers in that provider's format.
  const seen = [];
  const json = JSON.stringify(answer);
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url.startsWith('/v1/messages') ? { id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', content: [{ type: 'text', text: json }], usage: { input_tokens: 1, output_tokens: 1 } }
        : req.url.startsWith('/v1/responses') ? { output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: json }] }] }
          : req.url.startsWith('/v1/chat/completions') ? { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: json } }] }
          : { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: json }] }] }));
    });
  }).listen(0);
  const baseUrl = `http://localhost:${fake.address().port}`;
  for (const [provider, model] of [['claude', 'claude-opus-5-5'], ['gemini', 'g'], ['openai', 'o'], ['groq', 'qwen/q']]) {
    assert.equal((await scanBill({ provider, model, key: 'k', baseUrl }, { type: 'image/jpeg', data: 'AAAA' })).lines.length, 4);
    assert.equal(seen.at(-1).body.model, model);
    assert.match(JSON.stringify(seen.at(-1).body), /AAAA/);
  }
  fake.close();
});

test('Netlify: uses the site address, and only AI keys the team set', () => {
  const env = { DATABASE_URL: 'postgresql://x', APP_SECRET: 's', URL: 'https://evenly.netlify.app' };
  assert.equal(netlifyConfig(env).publicUrl, 'https://evenly.netlify.app');
  assert.equal(netlifyConfig(env).production, true);
  assert.equal(netlifyConfig({ ...env, ANTHROPIC_API_KEY: 'mine' }).ai.key, 'mine');
  assert.equal(netlifyConfig({ ...env, ANTHROPIC_API_KEY: 'theirs', ANTHROPIC_BASE_URL: 'https://gateway' }).ai, null);
  assert.throws(() => netlifyConfig({ ...env, DATABASE_URL: '' }), /DATABASE_URL is not set/);
});

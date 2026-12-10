// The three scoreboard numbers, following the Step 2 definitions.
// Test groups and the phone numbers in EXCLUDED_PHONES never count.

const HOUR = 3600e3;
const IST = 5.5 * HOUR;
const MIN_TOTAL = 5000; // ₹50, in paise
const istDate = (d) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
const tail = (phone) => (phone || '').slice(-10);
const hours = (from, to) => (new Date(to) - new Date(from)) / HOUR;

export async function scoreboard({ db, excludedPhones, now }) {
  const groups = await db.query('SELECT id FROM groups WHERE NOT is_test');
  const members = await db.query('SELECT id, group_id, is_creator, claimed_at, phone FROM members');
  const expenses = await db.query('SELECT id, group_id, payer_id, total, spend_date, created_at, deleted_at FROM expenses');
  const shares = await db.query('SELECT expense_id, member_id, amount, amount_24h, status, paid_at, received_at FROM shares');

  const excluded = new Set(excludedPhones);
  const isReal = (m) => m.claimed_at && m.phone && !excluded.has(tail(m.phone));
  const sharesOf = Map.groupBy(shares, (s) => s.expense_id);
  const membersOf = Map.groupBy(members, (m) => m.group_id);
  const expensesOf = Map.groupBy(expenses, (e) => e.group_id);

  const people = new Set();
  let addedNotJoined = 0;
  let realGroups = 0;
  let repeatGroups = 0;
  const money = { owed: 0, settled: 0, late: 0, payerOnly: 0, writtenOff: 0, notYetSevenDays: 0 };

  for (const g of groups) {
    const all = membersOf.get(g.id) || [];
    const phones = new Set(all.filter(isReal).map((m) => tail(m.phone)));
    const hasSecondPerson = phones.size >= 2;
    // ₹50 or more, shared with someone else, and not removed within 24 hours.
    const qualifying = (expensesOf.get(g.id) || []).filter((e) => e.total >= MIN_TOTAL
      && !(e.deleted_at && hours(e.created_at, e.deleted_at) < 24)
      && (sharesOf.get(e.id) || []).some((s) => s.member_id !== e.payer_id && (s.amount > 0 || s.amount_24h > 0)));

    const involved = new Set();
    for (const e of qualifying) {
      if (e.deleted_at) continue;
      involved.add(e.payer_id);
      for (const s of sharesOf.get(e.id)) if (s.amount > 0) involved.add(s.member_id);
    }
    for (const m of all) {
      if (!involved.has(m.id)) continue;
      if (!m.claimed_at) addedNotJoined += 1;
      else if (isReal(m) && (!m.is_creator || hasSecondPerson)) people.add(tail(m.phone));
    }

    const live = qualifying.filter((e) => !e.deleted_at);
    if (hasSecondPerson && live.length) {
      realGroups += 1;
      if (new Set(live.map((e) => istDate(e.created_at))).size >= 2 && new Set(live.map((e) => e.spend_date)).size >= 2) repeatGroups += 1;
    }

    // A group made up only of our own numbers is a dummy group. Otherwise its
    // money counts, including what is owed by friends who never joined.
    const joined = all.filter((m) => m.claimed_at);
    if (joined.every((m) => !isReal(m))) continue;
    for (const e of qualifying) {
      const matured = hours(e.created_at, now()) >= 168;
      for (const s of sharesOf.get(e.id)) {
        if (s.member_id === e.payer_id || !s.amount_24h) continue;
        if (!matured) { money.notYetSevenDays += s.amount_24h; continue; }
        money.owed += s.amount_24h;
        if (e.deleted_at) continue;
        if (s.status === 'written_off') money.writtenOff += s.amount_24h;
        if (s.status !== 'settled') continue;
        const confirmed = Math.min(s.amount, s.amount_24h);
        if (!s.paid_at) money.payerOnly += confirmed;
        else if (hours(e.created_at, s.received_at) <= 168) money.settled += confirmed;
        else money.late += confirmed;
      }
    }
  }

  return {
    asOf: now().toISOString(),
    usersOnboarded: people.size,
    addedNotJoined,
    realGroups,
    repeatGroups,
    money,
    settlementRate: money.owed ? money.settled / money.owed : null,
  };
}

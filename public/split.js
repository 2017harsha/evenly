// The split maths. Used by the browser (live preview) and by the server (the
// numbers that are saved), so both always agree. All money is in whole paise.
//
// A line is { name, amount, kind, split }:
//   kind 'item'   -> split is one of
//       { mode: 'equal',   people: [id, ...] }             one person, or shared
//       { mode: 'covered', by: id, people: [id, ...] }     one person treats the others
//       { mode: 'custom',  amounts: { id: paise, ... } }   exact amounts
//   kind 'charge' -> tax, service charge, tip, or a discount (negative amount).
//                    Always shared in proportion to what each person had.

export const rupees = (paise) => {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return sign + '₹' + (abs / 100).toLocaleString('en-IN', {
    minimumFractionDigits: abs % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

// Shares out `total` by weight so the parts add up to exactly `total`.
// Whole-rupee bills give whole-rupee shares, which are easier to pay.
export function allocate(total, weights) {
  const unit = total % 100 === 0 ? 100 : 1;
  const units = total / unit;
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (units * w) / sum);
  const parts = raw.map((r) => Math.floor(r + 1e-7));
  let left = units - parts.reduce((a, b) => a + b, 0);
  const byFraction = raw
    .map((r, i) => ({ i, frac: Math.round((r - parts[i]) * 1e6) }))
    .filter((x) => weights[x.i] > 0)
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % byFraction.length, left -= 1) parts[byFraction[k].i] += 1;
  return parts.map((p) => p * unit);
}

// What is wrong with one line, or null if it is ready.
export function lineProblem(line) {
  if (!line.name || !line.name.trim()) return 'needs a name';
  if (!Number.isInteger(line.amount) || line.amount === 0) return 'needs a price';
  if (line.kind === 'charge') return null;
  if (line.amount < 0) return 'has a price below zero';
  const s = line.split;
  if (!s) return 'is not assigned to anyone';
  if (s.mode === 'equal') return s.people.length ? null : 'is not assigned to anyone';
  if (s.mode === 'covered') return s.by ? null : 'needs someone to cover it';
  if (s.mode === 'custom') {
    const values = Object.values(s.amounts);
    if (values.some((v) => !Number.isInteger(v) || v < 0)) return 'has an amount that is not valid';
    const sum = values.reduce((a, b) => a + b, 0);
    return sum === line.amount ? null : `has amounts adding up to ${rupees(sum)}, not ${rupees(line.amount)}`;
  }
  return 'is not assigned to anyone';
}

// Returns { ok, problems, linesTotal, shares: [{ memberId, amount, rows }] }.
export function computeSplit(lines, total) {
  const problems = [];
  for (const line of lines) {
    const p = lineProblem(line);
    const name = (line.name || '').trim();
    if (p) problems.push(`${name ? `“${name}”` : line.kind === 'charge' ? 'A tax or tip' : 'An item'} ${p}.`);
  }
  const linesTotal = lines.reduce((a, l) => a + (l.amount || 0), 0);
  if (!lines.length) problems.push('Add at least one item.');
  if (!Number.isInteger(total) || total <= 0) problems.push('Add the bill total.');
  else if (linesTotal !== total) {
    const gap = total - linesTotal;
    problems.push(`Everything listed adds up to ${rupees(linesTotal)}, but the bill total is ${rupees(total)}. That's ${rupees(Math.abs(gap))} too ${gap > 0 ? 'little' : 'much'}.`);
  }
  if (problems.length) return { ok: false, problems, linesTotal, shares: [] };

  const people = new Map(); // id -> { exact, rows }
  const get = (id) => {
    if (!people.has(id)) people.set(id, { exact: 0, rows: [] });
    return people.get(id);
  };
  for (const line of lines) {
    if (line.kind === 'charge') continue;
    const s = line.split;
    if (s.mode === 'equal') {
      const each = line.amount / s.people.length;
      for (const id of s.people) {
        const p = get(id);
        p.exact += each;
        p.rows.push({ type: s.people.length === 1 ? 'own' : 'shared', name: line.name, n: s.people.length, amount: Math.round(each) });
      }
    } else if (s.mode === 'covered') {
      const p = get(s.by);
      p.exact += line.amount;
      p.rows.push({ type: 'treat', name: line.name, amount: line.amount });
      for (const id of s.people) if (id !== s.by) get(id).rows.push({ type: 'covered', name: line.name, by: s.by, amount: 0 });
    } else {
      for (const [id, amount] of Object.entries(s.amounts)) {
        if (!amount) continue;
        const p = get(id);
        p.exact += amount;
        p.rows.push({ type: 'own', name: line.name, amount });
      }
    }
  }
  const ids = [...people.keys()];
  const base = ids.reduce((a, id) => a + people.get(id).exact, 0);
  if (base <= 0) return { ok: false, problems: ['Add at least one item that is not a tax or charge.'], linesTotal, shares: [] };

  const amounts = allocate(total, ids.map((id) => people.get(id).exact));
  const hasCharges = lines.some((l) => l.kind === 'charge');
  const shares = ids.map((memberId, i) => {
    const { rows } = people.get(memberId);
    const rest = amounts[i] - rows.reduce((a, r) => a + r.amount, 0);
    // Rounding goes into the tax row when there is one, so rows always add up.
    if (rest !== 0) rows.push({ type: hasCharges ? 'charge' : 'rounding', amount: rest });
    return { memberId, amount: amounts[i], rows };
  });
  return { ok: true, problems: [], linesTotal, shares };
}

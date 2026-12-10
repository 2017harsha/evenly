// Adding or changing a bill: scan, lines, who had what, live check, save.

import { computeSplit, lineProblem, rupees } from './split.js';
import { api, check, field, form, fromPaise, h, sheet, toast, toPaise } from './ui.js';

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 10);

// Phones take 5–10 MB photos. 1800 px is plenty to read a bill and uploads fast on 4G.
async function shrink(file) {
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error("We couldn't open that photo. Try taking it again."); }
  const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
  const canvas = h('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
}

function splitLabel(line, members, meId) {
  const name = (id) => (id === meId ? 'You' : members.find((m) => m.id === id)?.name || '?');
  const s = line.split;
  if (lineProblem({ ...line, name: 'x', amount: line.amount || 100 }) && s?.mode !== 'custom') return 'Who had this?';
  if (s.mode === 'covered') return `Covered by ${name(s.by)}`;
  if (s.mode === 'custom') return 'Exact amounts';
  if (s.people.length === members.length && members.length > 1) return `Shared by all ${members.length}`;
  return s.people.length === 1 ? name(s.people[0]) : s.people.length === 2 ? s.people.map(name).join(' & ') : `Shared by ${s.people.length}`;
}

function chooseSplit(line, members, meId, done) {
  const everyone = members.map((m) => m.id);
  const s = line.split || { mode: 'equal', people: [] };
  let mode = s.mode;
  const picked = new Set(s.people || []);
  let by = s.by || null;
  const amounts = { ...(s.amounts || {}) };
  const label = (m) => (m.id === meId ? `${m.name} (you)` : m.name);

  sheet(line.name.trim() || 'Who had this?', (close) => {
    const body = h('div', { class: 'stack' });
    const draw = () => {
      if (mode === 'equal') {
        body.replaceChildren(
          h('button', { type: 'button', onclick: () => { if (picked.size === everyone.length) picked.clear(); else everyone.forEach((id) => picked.add(id)); draw(); } }, picked.size === everyone.length ? 'Clear all' : 'Everyone'),
          h('ul', { class: 'list' }, members.map((m) => h('li', {}, check(label(m), { checked: picked.has(m.id), onchange: (e) => { if (e.target.checked) picked.add(m.id); else picked.delete(m.id); } })))),
        );
      } else if (mode === 'covered') {
        body.replaceChildren(
          h('p', { class: 'muted' }, 'One person treats the group to this. Who?'),
          h('ul', { class: 'list' }, members.map((m) => h('li', {}, h('label', { class: 'check' }, h('input', { type: 'radio', name: 'by', checked: by === m.id, onchange: () => { by = m.id; } }), label(m))))),
        );
      } else {
        const left = h('p', { class: 'muted', role: 'status' });
        const count = () => {
          const sum = Object.values(amounts).reduce((a, b) => a + (b || 0), 0);
          left.textContent = Number.isNaN(sum) ? 'Check the amounts.' : sum === line.amount ? 'Adds up.' : `${rupees(Math.abs(line.amount - sum))} ${sum < line.amount ? 'left to assign' : 'too much'}`;
        };
        body.replaceChildren(
          h('ul', { class: 'list' }, members.map((m) => h('li', {}, h('label', { class: 'person' }, label(m), h('span', { class: 'money' }, h('input', {
            inputmode: 'decimal', value: amounts[m.id] ? fromPaise(amounts[m.id]) : '', oninput: (e) => { if (e.target.value.trim()) amounts[m.id] = toPaise(e.target.value); else delete amounts[m.id]; count(); },
          })))))),
          left,
        );
        count();
      }
    };
    draw();
    const radio = (value, text) => h('label', {}, h('input', { type: 'radio', name: 'mode', checked: mode === value, onchange: () => { mode = value; draw(); } }), h('span', {}, text));
    return form('Done', [h('fieldset', { class: 'modes', 'aria-label': 'How to split this line' }, radio('equal', 'Split equally'), radio('covered', 'Covered by'), radio('custom', 'Exact amounts')), body], () => {
      let next;
      if (mode === 'equal') {
        if (!picked.size) throw new Error('Tick at least one person.');
        next = { mode, people: everyone.filter((id) => picked.has(id)) };
      } else if (mode === 'covered') {
        if (!by) throw new Error('Choose who is covering it.');
        next = { mode, by, people: s.people?.length ? s.people : everyone };
      } else {
        next = { mode, amounts };
        const problem = lineProblem({ ...line, name: 'This line', split: next });
        if (problem) throw new Error(`This line ${problem}.`);
      }
      done(next);
      close();
    });
  });
}

// group: from /api/groups/:code. existing: a saved bill when editing.
export function billScreen({ group, existing, startWithScan, onSaved }) {
  const { members, me } = group;
  const everyone = members.map((m) => m.id);
  const clientKey = crypto.randomUUID?.() || String(Math.random()).slice(2) + Date.now();
  let scanned = false;
  let dirty = false;
  let autoTotal = !existing; // until someone types or scans a total, it follows the lines
  let lines = existing ? structuredClone(existing.lines) : [{ name: '', amount: NaN, kind: 'item', split: { mode: 'equal', people: everyone } }];

  const title = h('input', { value: existing?.title || '', maxlength: '60', placeholder: 'Saturday dinner', autocomplete: 'off', oninput: () => { dirty = true; } });
  const date = h('input', { type: 'date', value: existing?.date || today(), max: today() });
  const total = h('input', { inputmode: 'decimal', value: existing ? fromPaise(existing.total) : '', placeholder: '0', oninput: () => { dirty = true; autoTotal = false; review(); } });
  const upi = h('input', { value: me.upiId || '', placeholder: 'name@bank', autocapitalize: 'none', autocomplete: 'off', spellcheck: 'false' });
  const list = h('ul', { class: 'list' });
  const summary = h('div', { class: 'totals', 'aria-live': 'polite' });
  const scanNote = h('p', { hidden: true });

  function review() {
    const error = summary.closest('form')?.querySelector('.error');
    if (error) error.hidden = true;
    if (autoTotal) total.value = fromPaise(lines.reduce((a, l) => a + (Number.isInteger(l.amount) ? l.amount : 0), 0)).replace(/^0$/, '');
    const bill = toPaise(total.value);
    const r = computeSplit(lines.map((l) => ({ ...l, amount: Number.isInteger(l.amount) ? l.amount : 0 })), bill);
    if (r.ok) {
      summary.replaceChildren(h('b', {}, `Shares add up to ${rupees(bill)}`), ...everyone.map((id) => {
        const s = r.shares.find((x) => x.memberId === id);
        return s && h('div', {}, h('span', {}, id === me.id ? 'You' : members.find((m) => m.id === id).name), h('span', { class: 'amount' }, rupees(s.amount)));
      }).filter(Boolean));
    } else {
      const shown = r.problems.slice(0, 3);
      summary.replaceChildren(h('b', {}, 'Before you can share'), ...shown.map((p) => h('p', {}, p)), r.problems.length > 3 ? h('p', {}, `And ${r.problems.length - 3} more.`) : '');
      // Only the total is left to sort out: say how, and offer the usual fix for an added tip.
      if (r.problems.length === 1 && bill > 0 && r.linesTotal > bill) {
        summary.append(
          h('p', {}, "Check the prices above. If they're right, for example because you added a tip, update the total."),
          h('button', { type: 'button', onclick: () => { total.value = fromPaise(r.linesTotal); dirty = true; autoTotal = false; review(); } }, `Change bill total to ${rupees(r.linesTotal)}`));
      } else if (r.problems.length === 1 && bill > 0 && r.linesTotal < bill) {
        summary.append(h('p', {}, 'Is an item, tax or tip missing? Add it above, or correct the bill total.'));
      }
    }
    return r;
  }

  function draw() {
    list.replaceChildren(...lines.map((line, i) => {
      const chip = line.kind === 'charge'
        ? h('span', { class: 'chip' }, 'By share')
        : h('button', { type: 'button', class: `chip ${line.split?.people?.length || line.split?.by || line.split?.amounts ? 'set' : 'todo'}`, onclick: () => {
          if (!Number.isInteger(line.amount) || line.amount <= 0) { toast('Add the price first.'); return; }
          chooseSplit(line, members, me.id, (next) => { line.split = next; dirty = true; draw(); });
        } }, splitLabel(line, members, me.id));
      const what = line.kind === 'charge' ? 'Tax or charge' : 'Item';
      return h('li', { class: `line${line.unsure ? ' unsure' : ''}` },
        line.unsure && h('p', { class: 'flag' }, "We weren't sure about this one. Check it against the bill."),
        h('input', { 'aria-label': `${what} name`, placeholder: line.kind === 'charge' ? 'GST, service charge…' : 'Item', maxlength: '80', value: line.name, oninput: (e) => { line.name = e.target.value; line.unsure = false; dirty = true; review(); } }),
        h('span', { class: 'money' }, h('input', { 'aria-label': `${what} price`, inputmode: line.kind === 'charge' ? 'text' : 'decimal', value: fromPaise(line.amount), oninput: (e) => { line.amount = toPaise(e.target.value); line.unsure = false; dirty = true; review(); } })),
        chip,
        h('button', { type: 'button', class: 'plain drop', 'aria-label': `Remove ${line.name || 'this line'}`, onclick: () => { lines.splice(i, 1); dirty = true; draw(); } }, 'Remove'));
    }));
    review();
  }

  const add = (kind) => () => {
    lines.push(kind === 'charge' ? { name: '', amount: NaN, kind } : { name: '', amount: NaN, kind, split: { mode: 'equal', people: [] } });
    draw();
    list.lastElementChild.querySelector('input').focus();
  };

  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const scanButton = h('button', { type: 'button', class: existing ? '' : 'primary', onclick: () => picker.click() }, 'Scan a bill');
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file) return;
    scanButton.disabled = true;
    scanButton.textContent = 'Reading the bill…';
    scanNote.hidden = true;
    try {
      const draft = await api('POST', `/groups/${group.code}/scan`, { data: await shrink(file) });
      // Items start unassigned so that exceptions are a choice, not an accident.
      lines = draft.lines.map((l) => ({ name: l.name, amount: l.amount, kind: l.kind, unsure: !l.sure, ...(l.kind === 'item' ? { split: { mode: 'equal', people: [] } } : {}) }));
      if (draft.title && !title.value) title.value = draft.title;
      if (draft.date && draft.date <= today()) date.value = draft.date;
      total.value = draft.printedTotal ? fromPaise(draft.printedTotal) : '';
      scanned = true;
      autoTotal = false;
      dirty = true;
      scanNote.className = draft.matches ? 'muted' : 'note';
      const n = `Read ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}.`;
      scanNote.textContent = draft.matches ? `${n} They match the printed total of ${rupees(draft.printedTotal)}.`
        : draft.printedTotal ? `${n} They add up to ${rupees(draft.linesTotal)}, but the bill says ${rupees(draft.printedTotal)}. Check the prices.`
          : `${n} We couldn't see the total. Type it in from the bill.`;
      draw();
    } catch (err) {
      scanNote.className = 'error';
      scanNote.textContent = err.message;
    }
    scanNote.hidden = false;
    scanButton.disabled = false;
    scanButton.textContent = 'Scan again';
  });

  const assignRest = h('button', { type: 'button', class: 'plain left', onclick: () => {
    for (const l of lines) if (l.kind === 'item' && l.split.mode === 'equal' && !l.split.people.length) l.split = { mode: 'equal', people: everyone };
    draw();
  } }, 'Share the unassigned items between everyone');

  draw();
  const leaving = (e) => { if (dirty) e.preventDefault(); };
  window.addEventListener('beforeunload', leaving);

  // Say up front whose share is fixed, not after the changes have been typed in.
  const fixed = (existing?.shares || []).filter((s) => ['paid', 'settled', 'written_off'].includes(s.status)).map((s) => s.name);
  const screen = [
    h('div', { class: 'head' }, h('h1', {}, existing ? 'Change the bill' : 'Add a bill you paid')),
    fixed.length > 0 && h('div', { class: 'note' }, `${new Intl.ListFormat('en-IN').format(fixed)}: already paid or closed, so ${fixed.length === 1 ? 'this share' : 'these shares'} can't change. Forgot an item? `, h('a', { href: `/g/${group.code}/add`, 'data-link': '' }, 'Add it as a new bill'), '.'),
    group.canScan && !existing && h('div', { class: 'stack' }, scanButton, picker, scanNote, h('p', { class: 'muted' }, `The photo goes to ${group.scanProvider} to be read. Evenly doesn't keep it, and no names are sent.`)),
    form(existing ? 'Save changes' : 'Create and share', [
      field('What was it for?', title),
      h('div', { class: 'pair' }, field('Bill total', h('span', { class: 'money' }, total)), field('Date', date)),
      h('div', { class: 'stack' }, h('h2', {}, 'What was on it'), list,
        h('div', { class: 'pair' }, h('button', { type: 'button', onclick: add('item') }, 'Add item'), h('button', { type: 'button', onclick: add('charge') }, 'Add tax or tip')), assignRest),
      field('Your UPI ID', upi, 'Friends pay you directly. Evenly never touches the money.'),
      summary,
    ], async () => {
      if (!title.value.trim()) { title.focus(); throw new Error('Say what it was for.'); }
      const r = review();
      if (!r.ok) throw new Error(r.problems[0]);
      const body = { title: title.value, total: toPaise(total.value), spendDate: date.value, scanned, clientKey, upiId: upi.value,
        lines: lines.map(({ name, amount, kind, split }) => ({ name, amount, kind, split })) };
      const saved = existing ? await api('PUT', `/expenses/${existing.id}`, body) : await api('POST', `/groups/${group.code}/expenses`, body);
      if (existing && upi.value.trim() !== me.upiId) await api('POST', `/groups/${group.code}/settings`, { upiId: upi.value });
      dirty = false;
      window.removeEventListener('beforeunload', leaving);
      onSaved(saved.id);
    }),
  ];
  if (startWithScan) queueMicrotask(() => scanButton.focus());
  return screen;
}

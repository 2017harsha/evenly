// Screens and navigation.

import { billScreen } from './bill.js';
import { installButton, openWithLink } from './install.js';
import { rupees } from './split.js';
import { act, api, check, copy, day, field, form, h, sheet, toast, when, whatsapp } from './ui.js';

const main = document.getElementById('main');
const where = document.getElementById('where');

function show(title, group, ...content) {
  document.title = title ? `${title} · Evenly` : 'Evenly';
  where.replaceChildren(group ? h('a', { href: `/g/${group.code}`, 'data-link': '' }, group.name) : '');
  main.replaceChildren(...content.flat(Infinity).filter(Boolean));
}
function go(url, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  window.scrollTo(0, 0);
  return route().then(() => main.focus({ preventScroll: true }));
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});
window.addEventListener('popstate', () => route());
// Coming back from the UPI app or WhatsApp: show the latest state.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && refreshable && !document.querySelector('dialog') && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) route();
});
let refreshable = false;
let payStarted = null; // the share whose UPI link was tapped

const phoneField = () => h('input', { name: 'phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel-national', placeholder: '10-digit mobile number', required: true });
const remindBox = () => check('If I forget to pay, Evenly may remind me privately on WhatsApp (twice at most, never at night).', { name: 'remindOk' });
const PHONE_HINT = 'Never shown to anyone in the group.';

// What to do now, and the way out, so no screen is a dead end.
const nextCard = (...content) => h('section', { class: 'next', 'aria-label': "What's next" }, h('h2', {}, "What's next"), content);
const homeButton = () => h('a', { class: 'btn', href: '/', 'data-link': '' }, 'Back to home');
const wayBack = (group) => h('nav', { class: 'stack', 'aria-label': 'Go back' }, h('a', { class: 'btn', href: `/g/${group.code}`, 'data-link': '' }, `Back to ${group.name}`), homeButton());

// ---- home and new group ----
async function home() {
  const { groups } = await api('GET', '/me');
  const old = new URLSearchParams(location.search).has('link');
  show('', null,
    h('div', { class: 'head' }, h('h1', {}, 'Paid for everyone? Get it back without chasing.'),
      h('p', {}, 'Log the bill once. Each friend privately sees their own share and pays you by UPI. Nothing to install.')),
    old && h('p', { class: 'note' }, 'That personal link no longer works. Open your group link and tap your name.'),
    h('a', { class: 'btn primary', href: '/new', 'data-link': '' }, 'Start a group'),
    groups.length > 0 && h('div', { class: 'stack' }, h('h2', {}, 'Your groups'), h('ul', { class: 'list' }, groups.map((g) => h('li', {}, h('a', { class: 'item', href: `/g/${g.code}`, 'data-link': '' }, h('span', {}, h('b', {}, g.name), h('small', {}, `You're ${g.me}`)), h('span', { class: 'go' }, 'Open')))))),
    openWithLink(groups.length > 0),
    installButton());
}

function newGroup() {
  const friends = [];
  const list = h('ul', { class: 'list', hidden: true });
  const input = h('input', { 'aria-label': "Friend's name", placeholder: "Friend's name", maxlength: '30', autocomplete: 'off', enterkeyhint: 'enter', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } } });
  function draw() {
    list.hidden = !friends.length;
    list.replaceChildren(...friends.map((f, i) => h('li', {}, h('div', { class: 'item' }, h('span', {}, f), h('button', { type: 'button', class: 'plain', 'aria-label': `Remove ${f}`, onclick: () => { friends.splice(i, 1); draw(); } }, 'Remove')))));
  }
  function add() {
    const names = input.value.split(',').map((n) => n.trim()).filter(Boolean);
    for (const n of names) if (!friends.some((f) => f.toLowerCase() === n.toLowerCase())) friends.push(n);
    input.value = '';
    input.focus();
    draw();
  }
  show('Start a group', null,
    h('h1', {}, 'Start a group'),
    form('Create group', [
      field('Group name', h('input', { name: 'name', maxlength: '40', placeholder: 'College gang', required: true, autocomplete: 'off' })),
      field('Your name', h('input', { name: 'myName', maxlength: '30', required: true, autocomplete: 'given-name' }), 'The name your friends know you by.'),
      field('Your phone number', phoneField(), PHONE_HINT),
      h('div', { class: 'stack' }, h('h2', {}, "Who's in it?"), list, h('div', { class: 'row' }, input, h('button', { type: 'button', onclick: add }, 'Add')), h('p', { class: 'muted' }, 'They can join later from a link. You can add more people any time.')),
      check('This is only a test group', { name: 'isTest' }),
    ], async (f) => {
      if (input.value.trim()) add();
      const { code } = await api('POST', '/groups', { name: f.elements.name.value, myName: f.elements.myName.value, phone: f.elements.phone.value, friends, isTest: f.elements.isTest.checked });
      await go(`/g/${code}`, true);
    }));
}

// ---- joining ----
function claim(group, expenseId) {
  const open = group.members.filter((m) => !m.joined);
  const head = h('div', { class: 'head' },
    h('h1', {}, group.expense ? group.expense.title : group.name),
    h('p', { class: 'muted' }, group.expense ? `Paid by ${group.expense.payer}. Which one are you?` : 'Which one are you?'));
  if (!open.length) {
    show(group.name, group, head, h('p', { class: 'note' }, 'Every name here has been taken. If one of them is yours, use your own personal link, or ask the person who shared this to free up your name.'));
    return;
  }
  show(group.name, group, head, form("That's me, show my share", [
    h('ul', { class: 'list' }, group.members.map((m) => h('li', {}, h('label', { class: 'check' }, h('input', { type: 'radio', name: 'memberId', value: m.id, required: true, disabled: m.joined }), h('span', {}, m.name, m.joined && h('span', { class: 'muted' }, ' · joined')))))),
    h('p', { class: 'muted' }, 'Not listed? Ask the person who shared this link to add you.'),
    field('Your phone number', phoneField(), PHONE_HINT),
    remindBox(),
  ], async (f) => {
    await api('POST', `/groups/${group.code}/claim`, { memberId: f.elements.memberId.value, phone: f.elements.phone.value, remindOk: f.elements.remindOk.checked });
    await go(expenseId ? `/g/${group.code}/${expenseId}` : `/g/${group.code}`, true);
  }));
}

// ---- group home ----
const STATUS = { open: 'Not paid yet', paid: 'Waiting for confirmation', settled: 'Settled', written_off: 'Nothing to pay', none: 'Nothing to pay' };

function addFriend(group) {
  sheet('Add a friend', (close) => form('Add', [field('Name', h('input', { name: 'name', maxlength: '30', required: true, autocomplete: 'off' }))], async (f) => {
    await api('POST', `/groups/${group.code}/members`, { name: f.elements.name.value });
    close();
    await route();
  }));
}

function groupNext(group) {
  const url = (e) => `/g/${group.code}/${e.id}`;
  const open = (e, label) => h('a', { class: 'btn', href: url(e), 'data-link': '' }, label);
  const toPay = group.paidByOthers.find((e) => e.status === 'open');
  if (toPay) return nextCard(h('p', {}, `You owe ${toPay.payer} ${rupees(toPay.amount)} for ${toPay.title}.`), open(toPay, 'See my share and pay'));
  const reply = group.paidByMe.find((e) => e.needs_me > 0);
  if (reply) return nextCard(h('p', {}, `${reply.needs_me === 1 ? 'A friend needs' : `${reply.needs_me} friends need`} your reply about ${reply.title}.`), open(reply, 'Open and reply'));
  const waiting = group.paidByMe.find((e) => e.waiting > 0);
  if (waiting) return nextCard(h('p', {}, `You're waiting to get ${rupees(waiting.waiting)} back for ${waiting.title}. Check who has paid, or send the link again.`), open(waiting, 'See who has paid'));
  return null;
}

function groupHome(group) {
  refreshable = true;
  const url = `/g/${group.code}`;
  const owe = group.paidByOthers.filter((e) => e.status === 'open' || e.status === 'paid');
  const waiting = group.paidByMe.filter((e) => e.waiting > 0);
  const doneMine = group.paidByMe.filter((e) => e.waiting === 0);
  const doneOthers = group.paidByOthers.filter((e) => !owe.includes(e));
  const alone = !group.members.some((m) => m.joined && m.id !== group.me.id);
  const row = (e, sub, amount) => h('li', {}, h('a', { class: 'item', href: `${url}/${e.id}`, 'data-link': '' }, h('span', {}, h('b', {}, e.title), h('small', {}, sub)), h('b', {}, amount)));
  const invite = `Join ${group.name} on Evenly. Tap your name, nothing to install: ${group.link}`;
  const empty = !group.paidByMe.length && !group.paidByOthers.length;

  show(group.name, group,
    h('div', { class: 'head' }, h('h1', {}, group.name), h('p', { class: 'muted' }, `${group.members.length} ${group.members.length === 1 ? 'person' : 'people'} · you're ${group.me.name}${group.isTest ? ' · test group' : ''}`)),
    groupNext(group),
    group.members.length === 1
      ? h('button', { class: 'primary', onclick: () => addFriend(group) }, 'Add a friend')
      : [group.canScan && h('a', { class: 'btn primary', href: `${url}/scan`, 'data-link': '' }, 'Scan a bill'),
        h('a', { class: `btn${group.canScan ? '' : ' primary'}`, href: `${url}/add`, 'data-link': '' }, group.canScan ? 'Add items by hand' : 'Add a bill')],
    empty && h('p', { class: 'empty' }, 'No bills yet. Paid for something? Log it and share one link. Each friend sees only their own share.'),
    owe.length > 0 && h('div', { class: 'stack' }, h('h2', {}, 'You owe'), h('ul', { class: 'list' }, owe.map((e) => row(e, `To ${e.payer} · ${STATUS[e.status]}`, rupees(e.amount))))),
    waiting.length > 0 && h('div', { class: 'stack' }, h('h2', {}, "You're owed"), h('ul', { class: 'list' }, waiting.map((e) => row(e, e.needs_me ? `${e.needs_me} ${e.needs_me === 1 ? 'friend needs' : 'friends need'} your reply` : `${rupees(e.back)} of ${rupees(e.owed)} back`, rupees(e.waiting))))),
    doneMine.length + doneOthers.length > 0 && h('div', { class: 'stack' }, h('h2', {}, 'Done'), h('ul', { class: 'list' }, doneMine.map((e) => row(e, `You paid · ${day(e.date)}`, rupees(e.total))), doneOthers.map((e) => row(e, `${e.payer} paid · ${STATUS[e.status]}`, rupees(e.amount))))),
    h('div', { class: 'stack' }, h('h2', {}, 'People'),
      alone && group.members.length > 1 && h('p', { class: 'muted' }, 'No one else has joined yet. You can still log bills; friends join when they open the link.'),
      h('ul', { class: 'list' }, group.members.map((m) => {
        const canFree = group.me.creator && m.joined && !m.creator;
        return h('li', {}, h('div', { class: 'item' }, h('span', {}, m.id === group.me.id ? `${m.name} (you)` : m.name, h('small', {}, m.joined ? 'Joined' : 'Not joined yet')),
          canFree && h('button', { class: 'plain', onclick: () => sheet(`Wrong person using “${m.name}”?`, (close) => h('div', { class: 'stack' }, h('p', {}, `This signs out whoever took the name, so the right person can tap it from the group link.`), h('button', { class: 'primary', onclick: act(async () => { await api('POST', `/groups/${group.code}/members/${m.id}/release`); close(); await route(); }) }, `Free up ${m.name}`))) }, 'Wrong person?')));
      })),
      h('div', { class: 'pair' }, group.members.length > 1 && h('button', { onclick: () => addFriend(group) }, 'Add a friend'), h('a', { class: 'btn', href: whatsapp(invite), target: '_blank', rel: 'noopener' }, 'Invite on WhatsApp'))),
    h('details', {}, h('summary', {}, 'Your settings'), h('div', { class: 'stack' },
      form('Save UPI ID', [field('Your UPI ID', h('input', { name: 'upiId', value: group.me.upiId || '', placeholder: 'name@bank', autocapitalize: 'none', autocomplete: 'off', required: true }), 'Friends you paid for use it to pay you back.')], async (f) => { await api('POST', `/groups/${group.code}/settings`, { upiId: f.elements.upiId.value }); toast('Saved'); }),
      check('Evenly may remind me privately on WhatsApp', { checked: group.me.remindOk, onchange: async (e) => { const b = e.target; try { await api('POST', `/groups/${group.code}/settings`, { remindOk: b.checked }); toast('Saved'); } catch (err) { b.checked = !b.checked; toast(err.message); } } }),
      h('button', { onclick: act(async () => { const { link } = await api('GET', `/groups/${group.code}/my-link`); await copy(link, 'Copied. Keep it to yourself: it opens Evenly as you.'); }) }, 'Copy my personal link'),
      h('p', { class: 'muted' }, 'Use it to open this group on another phone. Anyone who has it can act as you.'))),
    homeButton());
}

// ---- a friend's share ----
function rowText(r) {
  return { own: r.name, shared: `${r.name}, shared by ${r.n}`, treat: `${r.name}, your treat`, covered: `${r.name}, covered by ${r.by}`, charge: r.amount < 0 ? 'Discount and tax, your part' : 'Tax and service, your part', rounding: 'Rounding' }[r.type];
}

function friendShare(e) {
  refreshable = true;
  const { share: s, payer } = e;
  const post = (step, body) => api('POST', `/shares/${s.id}/${step}`, body);
  const amount = rupees(s.amount);
  const status = {
    open: 'Not paid yet', paid: `You said paid. Waiting for ${payer.name} to confirm.`, settled: `Settled. ${payer.name} confirmed${s.receivedAt ? ` on ${day(s.receivedAt)}` : ''}.`,
    written_off: `${payer.name} closed this. Nothing to pay.`, none: 'Nothing to pay.',
  }[s.status];
  const ask = () => sheet(`Ask ${payer.name} privately`, (close) => form(`Send to ${payer.name}`, [field('What looks wrong?', h('textarea', { name: 'text', maxlength: '300', required: true, placeholder: 'I skipped the starters, I think.' }), `Only ${payer.name} will see this.`)], async (f) => {
    await post('question', { text: f.elements.text.value }); close(); await route();
  }));
  const started = payStarted === s.id && s.status === 'open';
  const payButton = h('a', { class: `btn${started ? '' : ' primary'}`, href: e.upiLink || '#', onclick: () => { payStarted = s.id; setTimeout(() => { if (document.visibilityState === 'visible') route(); }, 2500); } }, `Pay ${amount} by UPI`);
  const paidButton = h('button', { class: started ? 'primary' : '', onclick: act(async () => { await post('paid', { amount: s.amount }); payStarted = null; await route(); }) }, "I've paid");

  show(e.title, e.group,
    h('div', { class: 'head' }, h('h1', {}, e.title), h('p', { class: 'muted' }, `Paid by ${payer.name} · ${day(e.date)}`)),
    h('div', { class: 'hero' }, h('p', {}, 'Your share'), h('p', { class: 'amount' }, amount), h('p', { role: 'status' }, status)),
    s.status === 'open' && s.notReceived && h('p', { class: 'note' }, `${payer.name} couldn't find your payment. Check your UPI app, then tap “I've paid” again once it has gone through.`),
    h('ul', { class: 'list' }, s.rows.map((r) => h('li', {}, h('div', { class: 'item' }, h('span', {}, rowText(r)), h('b', {}, rupees(r.amount)))))),
    s.status === 'open' && [
      started && h('p', { class: 'note' }, `Paid in your UPI app? Tap “I've paid” so ${payer.name} knows.`),
      started ? [paidButton, payButton] : [payButton, paidButton],
      h('button', { class: 'plain', onclick: () => copy(payer.upiId, 'UPI ID copied') }, `App didn't open? Copy ${payer.upiId}`),
    ],
    s.status === 'paid' && h('button', { class: 'plain', onclick: act(async () => { await post('undo-paid'); await route(); }) }, "I haven't paid yet, undo"),
    s.question && h('div', { class: 'card' }, h('p', { class: 'muted' }, `You asked ${payer.name}`), h('p', { class: 'quote' }, s.question), s.answer ? [h('p', { class: 'muted' }, `${payer.name} replied`), h('p', { class: 'quote' }, s.answer)] : h('p', { class: 'muted' }, 'No reply yet.')),
    s.status === 'open' && (!s.question || s.answer) && h('button', { class: 'plain', onclick: ask }, `Something's off? Ask ${payer.name} privately`),
    h('p', { class: 'muted' }, `Only you and ${payer.name} can see this amount.`),
    wayBack(e.group));
}

// ---- the payer's tracker ----
function shareMessage(e) { return `${e.title} on Evenly. Tap your name to see your share and pay: ${e.link}`; }

function payerTracker(e, justSaved) {
  refreshable = true;
  const post = async (s, step, body) => { await api('POST', `/shares/${s.id}/${step}`, body); await route(); };
  const btn = (label, fn, cls = '') => h('button', { class: cls, onclick: act(fn) }, label);

  const note = (s) => {
    if (s.status === 'settled') return s.payerOnly ? `You marked this received on ${day(s.receivedAt)}` : `Confirmed by you on ${day(s.receivedAt)}`;
    if (s.status === 'written_off') return 'You let this one go';
    if (s.status === 'none') return 'Nothing to pay';
    if (s.status === 'paid') return `Says paid, ${when(s.paidAt)}. Check your UPI app, then confirm.`;
    const seen = s.opened ? 'Has seen the share, not paid yet' : s.joined ? "Joined, hasn't opened this yet" : "Hasn't opened the link yet";
    const sent = s.reminders.sent.length;
    const last = s.reminders.sent.at(-1);
    const reminded = sent ? `. ${last.by === 'you' ? 'You sent a reminder' : 'Evenly reminded them privately'} on ${day(last.at)}${sent === 2 ? ', the last one' : ''}` : '';
    const next = s.reminders.auto && s.reminders.nextAt && !(s.question && !s.answer) ? `. Next private reminder: ${when(s.reminders.nextAt)}` : '';
    return seen + reminded + next;
  };

  const actions = (s) => {
    if (s.status === 'paid') return h('div', { class: 'pair' }, btn('Received', () => post(s, 'received'), 'primary'), btn("Can't find it", () => post(s, 'not-received')));
    if (s.status === 'settled') return btn('Undo', () => post(s, 'undo-received'), 'plain left');
    if (s.status === 'written_off') return btn('Undo', () => post(s, 'undo-write-off'), 'plain left');
    if (s.status !== 'open') return null;
    const gentle = `Hi ${s.name}, here's your share of ${e.title}. You can check it and pay from here: ${e.link}`;
    const personal = `Hey ${s.name}, could you settle ${e.title} when you get a minute? If something looks wrong or now isn't a good time, just tell me. ${e.link}`;
    const usedUp = s.reminders.sent.length >= 2;
    return [
      s.question && !s.answer && [h('p', { class: 'quote' }, s.question), h('div', { class: 'pair' },
        h('a', { class: 'btn primary', href: `/g/${e.group.code}/${e.id}/edit`, 'data-link': '' }, 'Fix the split'),
        h('button', { onclick: () => sheet(`Reply to ${s.name}`, (close) => form('Send reply', [field('Your reply', h('textarea', { name: 'text', maxlength: '300', required: true }), `Only ${s.name} will see this.`)], async (f) => { await api('POST', `/shares/${s.id}/answer`, { text: f.elements.text.value }); close(); await route(); })) }, 'Reply'))],
      s.reminders.canForward && h('a', { class: 'btn', href: whatsapp(gentle), target: '_blank', rel: 'noopener', onclick: () => { api('POST', `/shares/${s.id}/forwarded`).catch((err) => toast(err.message)); } }, `Send ${s.name} a private reminder`),
      usedUp && h('a', { class: 'btn', href: whatsapp(personal), target: '_blank', rel: 'noopener' }, `Message ${s.name} yourself`),
      h('details', {}, h('summary', {}, 'More'), h('div', { class: 'stack' }, btn('I already got this money', () => post(s, 'received')), btn('Let this one go', () => post(s, 'write-off')), h('p', { class: 'muted' }, `Letting it go means ${s.name} no longer owes you for this.`))),
    ];
  };

  const inviteCard = h('div', { class: 'card' },
    h('p', { class: 'muted' }, justSaved ? 'Saved. Now send this to your group:' : 'The message for your group:'),
    h('p', { class: 'message' }, shareMessage(e)),
    h('a', { class: `btn${justSaved ? ' primary' : ''}`, href: whatsapp(shareMessage(e)), target: '_blank', rel: 'noopener' }, 'Share on WhatsApp'),
    h('button', { class: 'plain', onclick: () => copy(shareMessage(e), 'Message copied') }, 'Copy the message'),
    h('p', { class: 'muted' }, 'No amounts go into the group chat. Each friend sees only their own share.'));

  const paid = e.shares.find((s) => s.status === 'paid' || s.status === 'settled');
  const remove = () => (paid
    ? sheet("This bill can't be removed", () => h('div', { class: 'stack' },
      h('p', {}, paid.status === 'settled' ? `You've confirmed getting ${rupees(paid.amount)} from ${paid.name}, so the bill stays on record for both of you.` : `${paid.name} says they've paid you ${rupees(paid.amount)}, so the bill stays on record for both of you.`),
      h('p', { class: 'muted' }, `Not actually paid? Close this, then tap ${paid.status === 'paid' ? '“Can\'t find it”' : paid.payerOnly ? '“Undo”' : '“Undo” and then “Can\'t find it”'} under ${paid.name}'s name. After that you can remove the bill.`)), 'Close')
    : sheet('Remove this bill?', (close) => h('div', { class: 'stack' }, h('p', {}, 'Friends will no longer see a share for it. This can\'t be undone.'), h('button', { class: 'primary', onclick: act(async () => { await api('DELETE', `/expenses/${e.id}`); close(); await go(`/g/${e.group.code}`, true); toast('Bill removed'); }) }, 'Remove bill'))));
  const needsReply = e.shares.filter((s) => s.status === 'paid' || (s.status === 'open' && s.question && !s.answer));
  const unpaid = e.shares.filter((s) => s.status === 'open');
  const next = needsReply.length ? nextCard(h('p', {}, needsReply[0].status === 'paid'
    ? `${needsReply[0].name} says they've paid. Check your UPI app, then tap “Received” below.`
    : `${needsReply[0].name} has a question about their share. Reply or fix the split below.`))
    : unpaid.length ? nextCard(h('ol', {},
      h('li', {}, justSaved ? 'Send the message above to your friends.' : 'Friends open your link, tap their name and pay you by UPI.'),
      justSaved && h('li', {}, 'They tap their name, see their share and pay you by UPI.'),
      h('li', {}, 'Come back here to see who says they\'ve paid, and tap “Received” once the money is in your account.')),
    h('p', { class: 'muted' }, "You can close Evenly now. It won't alert you, so check back in a day or so."))
      : nextCard(h('p', {}, 'All done. There\'s nothing left to collect for this bill.'));

  show(e.title, e.group,
    h('div', { class: 'head' }, h('h1', {}, e.title), h('p', { class: 'muted' }, `You paid ${rupees(e.total)} on ${day(e.date)} · your share ${rupees(e.myShare)}`)),
    justSaved && inviteCard,
    next,
    h('div', { class: 'hero' }, h('p', {}, 'Back with you'), h('p', {}, h('span', { class: 'amount' }, rupees(e.back)), ` of ${rupees(e.owed)}`), h('progress', { max: e.owed || 1, value: e.owed ? e.back : 1, 'aria-label': `${rupees(e.back)} of ${rupees(e.owed)} back` })),
    e.shares.map((s) => h('section', { class: `card${s.status === 'paid' || (s.status === 'open' && s.question && !s.answer) ? ' act' : ''}`, 'aria-label': s.name },
      h('div', { class: 'top-line' }, h('b', {}, s.name), h('b', { class: 'amount' }, rupees(s.amount))), h('p', { class: 'muted' }, note(s)), actions(s))),
    !justSaved && h('details', {}, h('summary', {}, 'Share this bill again'), inviteCard),
    h('div', { class: 'pair' },
      h('a', { class: 'btn', href: `/g/${e.group.code}/${e.id}/edit`, 'data-link': '' }, 'Change the bill'),
      h('button', { onclick: remove }, 'Remove')),
    wayBack(e.group));
}

// ---- scoreboard, for whoever runs Evenly ----
function admin() {
  const out = h('div', { class: 'stack' });
  show('Scoreboard', null, h('h1', {}, 'Scoreboard'), form('Show', [field('Admin key', h('input', { name: 'key', type: 'password', required: true, autocomplete: 'off' }))], async (f) => {
    const res = await fetch('/api/admin/scoreboard', { headers: { 'x-key': f.elements.key.value } });
    if (!res.ok) throw new Error('That key is not right.');
    const b = await res.json();
    const line = (label, value, sub) => h('li', {}, h('div', { class: 'item' }, h('span', {}, label, sub && h('small', {}, sub)), h('b', {}, value)));
    out.replaceChildren(h('p', { class: 'muted' }, `Real groups only, as of ${when(b.asOf)}`), h('ul', { class: 'list' },
      line('Users onboarded', String(b.usersOnboarded), `${b.addedNotJoined} more added but not joined`),
      line('Repeat groups', `${b.repeatGroups} of ${b.realGroups}`, 'Bills on 2 or more different days'),
      line('Settled within 7 days', b.settlementRate === null ? 'No data yet' : `${(b.settlementRate * 100).toFixed(1)}%`, `${rupees(b.money.settled)} of ${rupees(b.money.owed)} owed`)),
    h('ul', { class: 'list' }, line('Settled late', rupees(b.money.late)), line('Confirmed by the payer only', rupees(b.money.payerOnly)), line('Written off', rupees(b.money.writtenOff)), line('Less than 7 days old', rupees(b.money.notYetSevenDays), 'Not counted yet')));
  }), out);
}

// ---- navigation ----
let latest = 0;
async function route() {
  const mine = latest += 1;
  refreshable = false;
  const [, a, code, view, edit] = location.pathname.split('/');
  const params = new URLSearchParams(location.search);
  try {
    if (!a) return await home();
    if (a === 'new') return newGroup();
    if (a === 'admin') return admin();
    if (a !== 'g' || !code) throw new Error("We can't find that page.");
    const expenseId = view && view !== 'add' && view !== 'scan' ? view : null;
    const group = await api('GET', `/groups/${code}${expenseId ? `?e=${encodeURIComponent(expenseId)}` : ''}`);
    if (mine !== latest) return undefined;
    if (!group.me) return claim(group, expenseId);
    if (!view) return groupHome(group);
    if (!expenseId) return show('Add a bill', group, billScreen({ group, startWithScan: view === 'scan', onSaved: (id) => go(`/g/${code}/${id}?new=1`, true) }));
    const e = await api('GET', `/expenses/${expenseId}`);
    if (mine !== latest) return undefined;
    if (e.role === 'payer' && edit) return show('Change the bill', group, billScreen({ group, existing: e, onSaved: (id) => { toast('Saved. Friends see the new split.'); go(`/g/${code}/${id}`, true); } }));
    if (e.role === 'payer') return payerTracker(e, params.has('new'));
    if (e.role === 'friend') return friendShare(e);
    return show(e.title, e.group, h('h1', {}, e.title), h('p', {}, `${e.payer.name} paid for this, and you're not part of the split. Nothing to pay.`), wayBack(e.group));
  } catch (err) {
    if (mine !== latest) return undefined;
    return show('', null, h('h1', {}, "That didn't work"), h('p', {}, err.message), h('button', { onclick: () => route() }, 'Try again'), h('a', { href: '/', 'data-link': '' }, 'Go to the start'));
  }
}
route();

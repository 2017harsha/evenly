// Putting Evenly on the phone's home screen.

import { act, form, field, h, sheet, toast } from './ui.js';

const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const android = /Android/.test(navigator.userAgent);
const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// Android browsers that can install in one tap hand us this event. Others, and
// every iPhone, need the steps done by hand.
let offer = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e; });
window.addEventListener('appinstalled', () => { offer = null; toast('Evenly is on your home screen'); });

const steps = () => sheet('Add Evenly to your home screen', () => h('div', { class: 'stack' },
  h('ol', { class: 'steps' }, iphone ? [
    h('li', {}, 'Open this page in Safari.'),
    h('li', {}, 'Tap Share, the square with an arrow pointing up. If you can\'t see it, tap ••• first.'),
    h('li', {}, 'Scroll down and tap “Add to Home Screen”, then “Add”.'),
  ] : [
    h('li', {}, 'Open this page in Chrome.'),
    h('li', {}, 'Tap the ⋮ menu.'),
    h('li', {}, 'Tap “Add to Home screen” or “Install app”, then confirm.'),
  ]),
  iphone && h('p', { class: 'muted' }, 'If your groups are missing when you open the icon: in Safari, open the group, tap “Your settings”, then “Copy my personal link”. Paste it on the first screen of the new app.')), 'Close');

export const installButton = () => (iphone || android) && !installed() && h('button', {
  onclick: act(async () => {
    if (!offer) return void steps();
    const prompt = offer;
    offer = null; // each offer works once
    await prompt.prompt();
  }),
}, 'Add Evenly to your home screen');

// On iPhones the home screen app can have its own sign-in, separate from
// Safari's, and links always open in Safari. Pasting one is the way in.
export const openWithLink = (hasGroups) => installed() && h('details', { open: !hasGroups }, h('summary', {}, hasGroups ? 'Missing a group?' : 'Already in a group?'),
  form('Open my group', [field('Your personal link', h('input', { name: 'link', type: 'url', inputmode: 'url', autocomplete: 'off', required: true }), 'In your browser, open the group, tap “Your settings”, then “Copy my personal link”. New to the group? Paste the group link instead.')], async (f) => {
    const url = new URL(f.elements.link.value.trim()); // the url box has already refused anything malformed
    if (url.origin !== location.origin || !/^\/[gp]\/./.test(url.pathname)) throw new Error("That isn't an Evenly link. Copy it again and paste it here.");
    location.assign(url.pathname + url.search);
  }));

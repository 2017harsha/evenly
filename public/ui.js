// Small helpers shared by the screens. Text is always added as text, never as
// HTML, so a name or note can't inject anything into someone else's page.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(`/api${url}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch {
    throw new Error("You seem to be offline. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: res.status });
  return data;
}

let timer;
export function toast(message) {
  const el = document.getElementById('toast');
  // An open sheet covers the rest of the page, so the message has to be inside it.
  const home = document.querySelector('dialog[open]') || document.body;
  if (el.parentNode !== home) home.append(el);
  el.textContent = message;
  clearTimeout(timer);
  timer = setTimeout(() => { el.textContent = ''; }, 4500);
}

// Runs an action once at a time: the button is disabled until it finishes.
export const act = (fn) => async (event) => {
  const b = event.currentTarget;
  if (b.disabled) return;
  b.disabled = true;
  try { await fn(event); } catch (err) { toast(err.message); } finally { b.disabled = false; }
};

export const field = (label, input, hint) => h('label', { class: 'field' }, label, input, hint && h('span', { class: 'hint' }, hint));
export const check = (label, props = {}) => h('label', { class: 'check' }, h('input', { type: 'checkbox', ...props }), h('span', {}, label));

// A form that shows its own errors and can't be sent twice.
export function form(submitLabel, fields, onsubmit) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { class: 'primary' }, submitLabel);
  return h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      error.hidden = true;
      try { await onsubmit(e.currentTarget); } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        error.scrollIntoView({ block: 'nearest' });
      } finally { button.disabled = false; }
    },
  }, fields, error, button);
}

export function sheet(title, build, closeLabel = 'Cancel') {
  const dialog = h('dialog', { 'aria-label': title });
  const close = () => dialog.close();
  dialog.append(h('div', { class: 'stack' }, h('h1', {}, title), build(close), h('button', { type: 'button', class: 'plain', onclick: close }, closeLabel)));
  dialog.addEventListener('close', () => {
    const el = document.getElementById('toast');
    if (dialog.contains(el)) document.body.append(el);
    dialog.remove();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export async function copy(value, done = 'Copied') {
  try { await navigator.clipboard.writeText(value); toast(done); } catch { window.prompt('Copy this:', value); }
}

export const whatsapp = (message) => `https://wa.me/?text=${encodeURIComponent(message)}`;
export const day = (d) => new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
export const when = (d) => new Date(d).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const toPaise = (v) => {
  const s = String(v).replace(/[,\s₹]/g, '');
  return /^-?\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : NaN;
};
export const fromPaise = (p) => (Number.isInteger(p) ? String(p / 100) : '');

// Small helpers shared by the page's scripts.
const IST = 'Asia/Kolkata';
export const $ = (id) => document.getElementById(id);
// Builds elements with text only, so nothing from a feed is read as HTML.
export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'style') for (const [p, x] of Object.entries(v)) p.startsWith('--') ? n.style.setProperty(p, x) : (n.style[p] = x);
    else if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((x) => x != null && x !== false));
  return n;
}
async function call(path, options) {
  const res = await fetch(path, options).catch(() => null), body = await res?.json().catch(() => null);
  if (res?.ok && body) return body;
  throw Object.assign(new Error(body?.error ?? 'The server did not answer. Try again in a minute.'), { status: res?.status });
}
export const get = (path, params = {}) => call(`${path}?${new URLSearchParams(params)}`);
export const post = (path, data = {}) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
export const num = (v, d = 2) => (v == null ? '–' : v.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const signed = (v, d = 2) => (v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}`);
export const pct = (v, d = 2) => (v == null ? '–' : `${signed(v, d)}%`);
export const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
export const clock = (sec) => new Date(sec * 1000).toLocaleTimeString('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: false });
export const day = (sec) => new Date(sec * 1000).toLocaleDateString('en-IN', { timeZone: IST, day: 'numeric', month: 'short' });
export const isoDay = (d, year = false) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) });
export const code = (s) => s.replace(/\.(NS|BO)$/, '');
export const store = {
  get(k, fallback) { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
};
export const pairs = (rows, cls = 'kv') => el('dl', { class: cls }, ...rows.map(([k, v, c]) => el('div', { class: c }, el('dt', {}, k), el('dd', {}, v))));
// Replaces content without taking keyboard focus away from an unchanged button.
export function fill(node, kids) {
  const key = node.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  node.replaceChildren(...kids.filter((x) => x != null && x !== false));
  if (key) [...node.querySelectorAll('[data-key]')].find((b) => b.dataset.key === key)?.focus({ preventScroll: true });
}

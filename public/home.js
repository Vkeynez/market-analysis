// The board of cards, and the full view a card grows into when tapped.
import { $, el, fill, store } from '/dom.js';
import { PICTURES, s } from '/pictures.js';

// id: [title, the section it opens, the kind of call shown there]
export const TILES = {
  hero: ['Expiry day: hero or zero', 'calls', 'hero'], paper: ['Paper account', 'agent'], market: ['Market today', 'market'], chain: ['Option chain and big money', 'signals'], ratings: ['Backtest ratings', 'ratings'],
  options: ['Index options', 'calls', 'options'], intraday: ['Intraday shares', 'calls', 'intraday'], swing: ['Swing trades', 'calls', 'swing'], long: ['Long term', 'calls', 'long'],
  smc: ['Smart Money Concepts', 'smc'], scan: ['NIFTY 50 scanner', 'scan'], share: ['Share analysis', 'share'], news: ['Market news', 'news-view'],
};
// The menu: [heading, [card, short name]...]. Phones show the ones marked true.
const MENU = [['', ['', 'Home', true]], ['Trade', ['hero', 'Expiry day', true], ['options', 'Options', true], ['intraday', 'Intraday'], ['swing', 'Swing'], ['smc', 'SMC'], ['long', 'Long term']], ['Market', ['market', 'Heatmap', true], ['chain', 'Option chain'], ['scan', 'Scanner'], ['share', 'Share analysis'], ['news', 'News']], ['Practice', ['paper', 'Paper', true], ['ratings', 'Ratings']]];
const ICONS = {
  '': 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', hero: 'M13 3L5 14h6l-1 7 8-11h-6z', options: 'M4 7h10M4 17h6M18 7h2M14 17h6M14 5v4M10 15v4', intraday: 'M12 4a8 8 0 100 16 8 8 0 000-16zM12 8v4l3 2', swing: 'M3 15c3-9 6-9 9 0s6 3 9-6', long: 'M4 20V13M10 20V9M16 20V5M21 20H3',
  smc: 'M3 17l5-5 3 3 4-8M15 7h5v5M3 21h18', market: 'M4 4h9v9H4zM16 4h4v5h-4zM16 12h4v8h-4zM4 16h9v4H4z', chain: 'M4 6h16M4 12h16M4 18h16M12 4v16', scan: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5', share: 'M7 4v3M7 15v4M5 7h4v8H5zM17 5v4M17 16v3M15 9h4v7h-4z', news: 'M4 5h13v14H6a2 2 0 01-2-2zM17 9h3v8a2 2 0 01-2 2M7 9h7M7 13h7',
  paper: 'M4 7h14a2 2 0 012 2v9a2 2 0 01-2 2H6a2 2 0 01-2-2zM4 7l11-3v3M15 13.5h2', ratings: 'M12 4l2.4 5 5.6.8-4 4 1 5.6-5-2.7-5 2.7 1-5.6-4-4 5.600-.8z',
  pause: 'M9 6v12M15 6v12', play: 'M8 5l11 7-11 7z', dark: 'M19 14A8 8 0 0110 5a8 8 0 109 9z', light: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M5.600 18.400L7 17M17 7l1.400-1.400', less: 'M5 9l7 7 7-7M5 4h14', more: 'M5 15l7-7 7 7M5 20h14',
};
const icon = (id) => s('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, s('path', { d: ICONS[id] }));
const tool = (id, name, text) => { $(id).replaceChildren(icon(name)); $(id).title = text; $(id).setAttribute('aria-label', text); };
const ids = Object.keys(TILES), content = new Map(), still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// Phones start with small cards.
let small = new Set(store.get('folded', matchMedia('(max-width:760px)').matches ? ids.filter((x) => !['hero', 'paper', 'market'].includes(x)) : []).filter((x) => ids.includes(x)));

function toggle(list, on) {
  for (const id of list) on ? small.add(id) : small.delete(id);
  store.set('folded', [...small]); for (const id of list) draw(id); label();
}
const label = () => { const all = small.size === ids.length; tool('fold', all ? 'less' : 'more', all ? 'Expand all cards' : 'Collapse all cards'); };
$('fold').addEventListener('click', () => toggle(ids, small.size !== ids.length));

const counts = new Map(), links = new Map();
$('menu').append(el('b', { class: 'brand' }, 'Market analysis'), ...MENU.map(([head, ...items]) => el('div', { class: 'menu-part' }, head && el('p', {}, head), items.map(([id, name, phone]) => {
  const n = el('span', { class: 'count' }), a = el('a', { title: name, 'aria-label': name, href: id ? `#${id}` : '/', class: phone ? null : 'wide', onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); if (id) go(id, true); else if (at) { history.pushState(null, '', location.pathname); move(null); } else scrollTo({ top: 0, behavior: 'smooth' }); } }, icon(id), el('span', {}, name), n);
  counts.set(id, n); links.set(id, a); return a;
}))));
const parts = new Map(), drawn = new Map();
for (const id of ids) {
  // The two buttons are made once: a tap is lost if its button is replaced halfway.
  const p = { main: el('div', { class: 'tile-main' }), sub: el('p', { class: 'sub' }), fold: el('button', { type: 'button', class: 'fold', onclick: () => toggle([id], !small.has(id)) }), art: el('div', { class: 'art' }), foot: el('div', { class: 'tile-foot' }) };
  parts.set(id, p); $('home').append(el('article', { class: 'tile', id: `t-${id}` }, el('div', { class: 'tile-top' }, icon(id), el('h2', {}, el('button', { type: 'button', class: 'hit', onclick: () => go(id) }, TILES[id][0])), p.fold), p.main, p.sub, p.art, p.foot));
}
// c: { pill: [text, tone], big, sub, art, rows: [[left, right, tone, mark]], more }, where art is the picture's data.
export function tile(id, c) {
  content.set(id, c); counts.get(id).textContent = c.nav ?? '';
  links.get(id).setAttribute('aria-label', `${links.get(id).title}${c.nav ? `, ${c.nav}` : ''}`);
  if (!$('home').hidden) draw(id);
}
function draw(id) {
  const node = $(`t-${id}`), p = parts.get(id), c = content.get(id) ?? { sub: 'Loading…' }, tiny = small.has(id);
  node.classList.toggle('small', tiny);
  p.fold.setAttribute('aria-expanded', String(!tiny)); p.fold.setAttribute('aria-label', `${tiny ? 'Expand' : 'Collapse'} ${TILES[id][0]}`);
  fill(p.main, [c.big != null && el('b', { class: 'big' }, c.big), c.pill && el('span', { class: `pill ${c.pill[1] ?? ''}` }, c.pill[0])]);
  p.sub.textContent = c.sub ?? '';
  const key = c.art ? JSON.stringify(c.art) : '';
  if (drawn.get(id) !== key) { // the picture is left alone, and keeps moving, until its numbers change
    if (key && !drawn.get(id)) { node.classList.add('fresh'); setTimeout(() => node.classList.remove('fresh'), 2200); }
    drawn.set(id, key); p.art.replaceChildren(...(key ? [PICTURES[id](c.art, c.onpick)] : []));
  }
  p.art.hidden = !key;
  fill(p.foot, tiny ? [] : [c.rows?.length > 0 && el('ul', {}, c.rows.map(([a, b, t, mark]) => el('li', {}, el('span', {}, mark && el('i', { class: `key ${mark}` }), a), b != null && el('b', { class: t }, b)))), c.more && el('p', { class: 'tile-more' }, c.more)]);
}

// ---- moving pictures can be paused ----
let paused = store.get('paused', false);
function motion() { document.documentElement.classList.toggle('paused', paused); tool('motion', paused ? 'play' : 'pause', paused ? 'Play motion' : 'Pause motion'); }
$('motion').hidden = still(); motion();
$('motion').addEventListener('click', () => { paused = !paused; store.set('paused', paused); motion(); });

// ---- light or dark ----
let theme = store.get('theme', 'light');
function paint() { document.documentElement.dataset.theme = theme; tool('theme', theme === 'light' ? 'dark' : 'light', theme === 'light' ? 'Dark colours' : 'Light colours'); }
paint();
$('theme').addEventListener('click', () => { theme = theme === 'light' ? 'dark' : 'light'; store.set('theme', theme); paint(); document.dispatchEvent(new CustomEvent('theme')); });

// ---- opening and closing ----
let at = null, scrolled = 0;
function show(id) {
  const was = at; at = id;
  for (const [k, a] of links) if (k === (id ?? '')) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  $('home').hidden = $('fold').hidden = Boolean(id); $('sheet').hidden = !id; $('sheet').dataset.card = id ?? '';
  if (!id) { ids.forEach(draw); scrollTo(0, scrolled); if (was) $(`t-${was}`).querySelector('.hit').focus({ preventScroll: true }); return; }
  const [name, section, kind] = TILES[id];
  $('sheet-title').textContent = name;
  for (const s of $('sheet-body').children) s.hidden = s.id !== section;
  if (kind) $('calls').dataset.only = kind;
  scrollTo(0, 0); $('sheet-title').focus({ preventScroll: true });
  document.dispatchEvent(new CustomEvent('view', { detail: id }));
}
function move(id) {
  if (id === at) return;
  if (!at) scrolled = scrollY;
  const from = at ? $('sheet') : $(`t-${id}`), back = at;
  if (!document.startViewTransition || still() || document.hidden) return show(id);
  from.style.viewTransitionName = 'card';
  let to;
  const t = document.startViewTransition(() => { from.style.viewTransitionName = ''; show(id); to = id ? $('sheet') : $(`t-${back}`); to.style.viewTransitionName = 'card'; });
  t.finished.finally(() => { if (to) to.style.viewTransitionName = ''; });
}
const wanted = () => { const id = location.hash.slice(1); return Object.hasOwn(TILES, id) ? id : null; };
// Moving between cards from the menu keeps Back pointing at the home view.
export function go(id, menu) { if (wanted() === id) return; if (menu && at) history.replaceState(history.state, '', `#${id}`); else history.pushState({ card: true }, '', `#${id}`); move(id); }
function close() { if (history.state?.card) history.back(); else { history.replaceState(null, '', location.pathname); move(null); } }
addEventListener('popstate', () => move(wanted()));
$('close').addEventListener('click', close);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && at && !e.defaultPrevented && !/^(INPUT|SELECT)$/.test(document.activeElement?.tagName)) close(); });
ids.forEach(draw); label();
show(wanted());

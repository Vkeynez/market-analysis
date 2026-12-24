// The board of cards, and the full view a card grows into when tapped.
import { $, el, fill, store } from '/dom.js';

// id: [title, the section it opens, the kind of call shown there]
export const TILES = {
  paper: ['Paper account', 'agent'], hero: ['Expiry day: hero or zero', 'calls', 'hero'], options: ['Index options', 'calls', 'options'], intraday: ['Intraday shares', 'calls', 'intraday'],
  swing: ['Swing trades', 'calls', 'swing'], long: ['Long term', 'calls', 'long'], chain: ['Option chain and big money', 'signals'], share: ['Share analysis', 'share'],
  market: ['Market today', 'market'], scan: ['NIFTY 50 scanner', 'scan'], ratings: ['Backtest ratings', 'ratings'], news: ['Market news', 'news-view'],
};
const ids = Object.keys(TILES), content = new Map(), still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// Phones start with small cards.
let small = new Set(store.get('smallTiles', matchMedia('(max-width:760px)').matches ? ids : []).filter((x) => ids.includes(x)));

function toggle(list, on) {
  for (const id of list) on ? small.add(id) : small.delete(id);
  store.set('smallTiles', [...small]); for (const id of list) draw(id); label();
}
const label = () => { const all = small.size === ids.length; $('fold').textContent = all ? 'Expand all' : 'Collapse all'; };
$('fold').addEventListener('click', () => toggle(ids, small.size !== ids.length));

for (const id of ids) $('home').append(el('article', { class: 'tile', id: `t-${id}` }));
// c: { pill: [text, tone], big, sub, art, rows: [[left, right, tone]], more }
export function tile(id, c) { content.set(id, c); if (!$('home').hidden) draw(id); }
function draw(id) {
  const node = $(`t-${id}`), c = content.get(id) ?? { sub: 'Loading…' }, tiny = small.has(id), name = TILES[id][0], body = !tiny && (c.art || c.rows?.length || c.more);
  node.classList.toggle('small', tiny);
  fill(node, [
    el('div', { class: 'tile-top' }, el('h2', {}, el('button', { type: 'button', class: 'hit', 'data-key': `o${id}`, onclick: () => go(id) }, name)),
      el('button', { type: 'button', class: 'fold', 'data-key': `f${id}`, 'aria-expanded': String(!tiny), 'aria-label': `${tiny ? 'Expand' : 'Collapse'} ${name}`, onclick: () => toggle([id], !tiny) })),
    el('div', { class: 'tile-main' }, c.big != null && el('b', { class: 'big' }, c.big), c.pill && el('span', { class: `pill ${c.pill[1] ?? ''}` }, c.pill[0])),
    c.sub && el('p', { class: `sub ${c.subTone ?? ''}` }, c.sub),
    body && el('div', { class: 'tile-body' }, c.art, c.rows?.length > 0 && el('ul', {}, c.rows.map(([a, b, t]) => el('li', {}, el('span', {}, a), b != null && el('b', { class: t }, b)))), c.more && el('p', { class: 'tile-more' }, c.more)),
  ]);
}

// ---- opening and closing ----
let at = null, scrolled = 0;
function show(id) {
  const was = at; at = id;
  $('home').hidden = $('fold').hidden = Boolean(id); $('sheet').hidden = !id;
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
export function go(id) { if (wanted() !== id) { history.pushState({ card: true }, '', `#${id}`); move(id); } }
function close() { if (history.state?.card) history.back(); else { history.replaceState(null, '', location.pathname); move(null); } }
addEventListener('popstate', () => move(wanted()));
$('close').addEventListener('click', close);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && at && !e.defaultPrevented && !/^(INPUT|SELECT)$/.test(document.activeElement?.tagName)) close(); });
ids.forEach(draw); label();
if (wanted()) show(wanted());

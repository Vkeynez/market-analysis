// The market signal, the data sources, and the switch between India and the world.
import { $, el, get, num, pct, tone, clock, day, store, fill } from '/dom.js';

const at = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
const dot = (state) => el('i', { class: `dot-${state}`, 'aria-hidden': 'true' });
let status = null, groups = [], quotes = new Map(), gift = null, onSwitch = () => {}, onPick = () => {}, picked = null;
export let market = store.get('market', 'india') === 'world' ? 'world' : 'india';

const isOpen = () => { const i = status?.india; return Boolean(i) && i.state === 'open' && Date.now() < i.closes; };
// A market counts as live when it has traded in the last few minutes, allowing
// for the delay of the price itself. Stock markets must also say they are open.
export function isLive(q, stocks) { return Boolean(q?.time) && Date.now() / 1000 - q.time < ((q.delayMin ?? 0) + 12) * 60 && (!stocks || q.marketState === 'REGULAR'); }

function left(ms) { const m = Math.max(1, Math.round(ms / 60_000)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; }
function signal() {
  const i = status?.india, n = quotes.get('^NSEI');
  if (!i) return;
  const open = isOpen(), wait = i.opens - Date.now(), late = open && n?.delayMin ? `, prices ${n.delayMin} min late` : '';
  const when = wait < 12 * 3600_000 ? `in ${left(wait)}` : new Date(i.opens).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
  const text = open ? `closes in ${left(i.closes - Date.now())}${late}` : `${i.holiday ? 'Holiday, ' : ''}${i.known ? `opens ${when}, ${at(i.opens)}` : 'the list of holidays did not load'}`, key = `${open}${text}`;
  if ($('status').dataset.key === key) return;
  $('status').dataset.key = key;
  const [light, note] = $('status').children, name = open ? 'Market live' : 'Market closed';
  if (light.textContent !== name) { light.className = `signal ${open ? 'on' : 'off'}`; light.replaceChildren(dot(open ? 'on' : 'off'), name); }
  note.textContent = text;
}

// ---- where the data comes from ----
const stateOf = (x) => (!x.on ? 'none' : x.error ? 'bad' : x.time ? 'on' : 'wait');
const words = (x) => ({ none: 'Not connected', bad: 'Not answering', on: x.id === 'kite' && isOpen() ? 'Live' : 'Working', wait: 'Not asked yet' })[stateOf(x)];
function badges() {
  if (!status) return;
  fill($('sources'), status.sources.map((x) => el('span', { class: `mark ${x.id} ${stateOf(x)}` }, x.name[0])));
  $('sources').title = 'Where the data comes from';
  $('sources').setAttribute('aria-label', `Data sources. ${status.sources.map((x) => `${x.name}: ${words(x).toLowerCase()}`).join(', ')}`);
  if (!$('sources-box').hidden) fill($('sources-box'), [el('h2', {}, 'Where the data comes from'), el('ul', {}, status.sources.map((x) => el('li', {}, el('span', { class: `mark ${x.id} ${stateOf(x)}` }, x.name[0]),
    el('div', {}, el('b', {}, x.name), el('span', { class: `how ${stateOf(x)}` }, words(x), x.time && x.on ? `, ${at(x.time)}` : ''), el('p', {}, `${x.gives}.`),
      x.error && el('p', { class: 'say' }, x.error), x.id === 'kite' && x.on && x.error && el('p', {}, 'If your sign-in has expired, run ', el('code', {}, 'kite auth login'), ' in a new terminal window. No restart is needed.'), !x.on && el('p', {}, 'Stop the app and start it with ', el('code', {}, 'npm run start:kite'), ', after signing in with ', el('code', {}, 'kite auth login'), '.')))))]);
}
function box(open) { $('sources-box').hidden = !open; $('sources').setAttribute('aria-expanded', String(open)); badges(); }
$('sources').addEventListener('click', () => box($('sources-box').hidden));
addEventListener('click', (e) => { if (!$('sources-box').hidden && !e.target.closest('.feeds')) box(false); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sources-box').hidden) { e.preventDefault(); box(false); $('sources').focus(); } }, true);

// ---- India or the world ----
function switcher() {
  const some = groups.slice(0, 4).some((g) => g.items.some((x) => isLive(quotes.get(x.symbol))));
  fill($('market-switch'), [['india', 'India', isOpen()], ['world', 'World, 24 hours', market === 'world' ? some : null]].map(([k, t, live]) => el('button', { type: 'button', 'data-key': `s${k}`, 'aria-pressed': String(k === market), onclick: () => choose(k) }, live != null && dot(live ? 'on' : 'off'), t)));
  $('market-note').textContent = market === 'world' ? 'A green light means it is trading now. For information: the trading calls are for India only.' : '';
}
function choose(k) { if (k === market) return; market = k; store.set('market', k); $('home').dataset.market = k; picked = null; switcher(); world(); onSwitch(k); loadGift(); }
function row(x, stocks) {
  const q = quotes.get(x.symbol), live = isLive(q, stocks), old = q?.time && !live;
  return el('li', {}, el('button', { type: 'button', 'data-key': `w${x.symbol}`, 'aria-pressed': String(x.symbol === picked), onclick: () => { picked = x.symbol; onPick(x); world(); scrollTo({ top: 0, behavior: 'smooth' }); } },
    dot(live ? 'on' : 'off'), el('span', { class: 'who' }, x.name, el('small', {}, !q ? 'Loading…' : live ? (q.delayMin ? `Trading, ${q.delayMin} min late` : 'Trading now') : old ? `Closed ${day(q.time)}, ${clock(q.time)}` : 'Closed')), el('b', {}, num(q?.price, q?.price < 10 ? 4 : 2)), el('span', { class: `move ${tone(q?.change)}` }, pct(q?.changePct))));
}
function world() {
  if (market !== 'world') return;
  const fresh = gift?.time && Date.now() / 1000 - gift.time < 20 * 60;
  fill($('world'), [el('article', {}, el('h2', {}, 'GIFT Nifty'), el('p', { class: 'note' }, 'NIFTY futures at GIFT City, open about 21 hours a day. It hints at where NIFTY may open.'),
    gift?.price ? el('ul', {}, el('li', {}, el('div', { class: 'line' }, dot(fresh ? 'on' : 'off'), el('span', { class: 'who' }, 'GIFT Nifty', el('small', {}, gift.time ? `${fresh ? 'Trading' : 'Closed'}. Last ${day(gift.time)}, ${clock(gift.time)}` : 'From NSE')), el('b', {}, num(gift.price)), el('span', { class: `move ${tone(gift.changePct)}` }, pct(gift.changePct))))) : el('p', { class: 'none' }, 'NSE is not giving a price right now.')),
  ...groups.map((g, i) => el('article', {}, el('h2', {}, g.name), el('p', { class: 'note' }, `${g.hours}.`), el('ul', {}, g.items.map((x) => row(x, i === groups.length - 1)))))]);
}
async function loadGift() { if (market !== 'world' || document.hidden) return; gift = await get('/api/gift').catch(() => null); world(); }

export function setLive(q) { quotes = q; signal(); switcher(); world(); }
async function load() { status = await get('/api/status').catch(() => status); signal(); badges(); switcher(); }
export function startLive(config, { onswitch, onpick }) {
  groups = config.world; onSwitch = onswitch; onPick = onpick; $('home').dataset.market = market;
  switcher(); world(); load(); loadGift();
  setTimeout(load, 4000); setInterval(() => { if (!document.hidden) load(); }, 15_000); setInterval(loadGift, 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
}

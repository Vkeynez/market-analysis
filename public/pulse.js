// The strip of indices with their day so far, and the large chart below it.
import { $, el, get, num, signed, pct, tone, clock, day, store, fill } from '/dom.js';
import { s } from '/pictures.js';
import { istDate } from '/lib/analysis.js';

const RANGES = [['1d', '1D'], ['5d', '5D'], ['1mo', '1M'], ['daily', '1Y']], days = new Map();
const INDIA = /^\^(NSEI|BSESN|NSEBANK|INDIAVIX)$/;
let where = 'pulse', chosen = '^NSEI', range = '1d', data = null, asked = 0, list = [], quotes = new Map(), openChart = () => {}, seen = new Map(), shown = null, hovering = false, other = null;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('paused');

export function startPulse(indices, onopen, key) { openChart = onopen; use(indices, key); $('pulse-open').addEventListener('click', () => openChart(chosen)); loadDays(); load(); new ResizeObserver(() => draw()).observe($('pulse-chart')); }
// The strip and the chart follow the market chosen above them.
function use(indices, key) { list = indices; where = key; chosen = store.get(key, null); if (!list.some((x) => x.symbol === chosen)) chosen = list[0].symbol; }
export function switchPulse(indices, key) { use(indices, key); shown = null; strip(); head(); loadDays(); load(); }
// Shows one that is not in the strip.
export function pick(x) { chosen = x.symbol; other = x; shown = null; strip(); head(); load(); }
export async function loadDays() {
  await Promise.all(list.map(async ({ symbol }) => { const r = await get('/api/chart', { symbol, range: '1d' }).catch(() => null); if (r?.candles.length) days.set(symbol, r.candles.map((c) => c.close)); }));
  strip();
}
export async function load(quiet) {
  const mine = ++asked, [symbol, r] = [chosen, range];
  if (!quiet) { data = null; draw(); }
  const got = await get('/api/chart', { symbol, range: r }).catch(() => null);
  if (mine !== asked || (!got && quiet)) return;
  data = got ? got.candles.filter((c) => c.close != null).slice(r === 'daily' ? -250 : 0) : false; draw(!quiet);
  catchUp();
  if (!got) setTimeout(() => { if (mine === asked) load(); }, 60_000);
}
// New prices past the last candle mean the candles are out of date, for instance after the tab was hidden.
let tried = 0, triedFor = null;
function catchUp() {
  const t = quotes.get(chosen)?.time;
  if (range !== '1d' || !data || !t || document.hidden || t - (data.at(-1)?.time ?? 0) < 180 || Date.now() - tried < 60_000 || t === triedFor) return;
  tried = Date.now(); triedFor = t; load(true);
}

export function setQuotes(q) { quotes = q; strip(); head(); catchUp(); if (range === '1d' && !hovering) draw(); }

function spark(symbol, way) {
  const v = days.get(symbol); if (!v || v.length < 2) return null;
  const low = Math.min(...v), high = Math.max(...v), d = v.map((c, i) => `${i ? 'L' : 'M'}${((i / (v.length - 1)) * 80).toFixed(1)} ${(22 - ((c - low) / (high - low || 1)) * 20).toFixed(1)}`).join('');
  return s('svg', { viewBox: '0 0 80 24', class: `spark ${way}`, 'aria-hidden': 'true', preserveAspectRatio: 'none' }, s('path', { d }));
}
function strip() {
  fill($('indices'), list.map(({ symbol, name }) => {
    const q = quotes.get(symbol), was = seen.get(symbol), moved = was && q?.price !== was ? (q.price > was ? 'went-up' : 'went-down') : null;
    if (q) seen.set(symbol, q.price);
    return el('button', { type: 'button', class: moved, 'data-key': symbol, 'aria-pressed': String(symbol === chosen), onclick: () => { if ($('home').hidden) return openChart(symbol); chosen = symbol; store.set(where, symbol); shown = null; strip(); head(); load(); } },
      el('span', {}, name), el('b', {}, num(q?.price)), el('small', { class: tone(q?.change) }, pct(q?.changePct)), spark(symbol, tone(q?.change)));
  }));
}

// The price counts to its new value.
let counting;
function count(to) {
  const node = $('pulse-price'), from = shown;
  cancelAnimationFrame(counting); shown = to;
  if (to == null || from == null || from === to || still() || document.hidden) { node.textContent = num(to); return; }
  const began = performance.now(), step = (t) => { const k = Math.min(1, (t - began) / 600); node.textContent = num(from + (to - from) * (1 - (1 - k) ** 3)); if (k < 1) counting = requestAnimationFrame(step); };
  counting = requestAnimationFrame(step);
}
function head() {
  const q = quotes.get(chosen), name = list.find((x) => x.symbol === chosen)?.name ?? other?.name ?? chosen;
  $('pulse-name').textContent = name; if (q?.price !== shown) count(q?.price);
  $('pulse-change').className = `change ${tone(q?.change)}`; $('pulse-change').textContent = q ? `${signed(q.change)} (${pct(q.changePct)})` : '';
  fill($('pulse-facts'), q ? [['Open', q.open], ['High', q.high], ['Low', q.low], ['Prev. close', q.prevClose]].map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, num(v)))) : []);
  fill($('pulse-ranges'), RANGES.map(([k, t]) => el('button', { type: 'button', 'data-key': k, 'aria-pressed': String(k === range), onclick: () => { range = k; head(); load(); } }, t)));
}

function draw(fresh) {
  const box = $('pulse-chart'), wide = box.clientWidth, H = box.clientHeight;
  if (!wide || !H) return;
  if (!data?.length) { box.replaceChildren(el('p', { class: 'none' }, data === null ? 'Loading chart…' : data === false ? 'The chart could not be loaded. Trying again in a minute.' : 'No prices for this range yet.')); return; }
  const q = quotes.get(chosen), pts = data.map((c) => [c.time, c.close]), one = range === '1d', late = q?.price ? q.time - pts.at(-1)[0] : 0;
  if (one && INDIA.test(chosen) && late > 0 && istDate(q.time) !== istDate(pts.at(-1)[0])) { box.replaceChildren(el('p', { class: 'none' }, 'Waiting for today’s first prices.')); return; }
  if (one && late > 0 && late < 1800) pts.push([q.time, q.price]);
  const base = one ? q?.prevClose ?? pts[0][1] : pts[0][1], values = pts.map((p) => p[1]), low = Math.min(...values, one ? base : Infinity), high = Math.max(...values, one ? base : -Infinity), room = (high - low || 1) * 0.08;
  // A trading day fills its width only when it is over.
  const session = one && INDIA.test(chosen), slots = session ? 375 * 60 : null, right = 62, top = 10, foot = 24, px = wide - right;
  const X = (i) => (slots ? Math.min(1, (pts[i][0] - pts[0][0]) / slots) : i / Math.max(1, pts.length - 1)) * (px - 8), Y = (v) => top + ((high + room - v) / (high - low + room * 2)) * (H - top - foot);
  const way = pts.at(-1)[1] >= base ? 'up' : 'down', d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(''), end = pts.length - 1, label = (t) => (one ? clock(t) : day(t));
  const ticks = [0, 1, 2, 3].map((k) => low + ((high - low) * k) / 3), dp = high < 200 ? 2 : 0;
  const cross = s('g', { class: 'cross', visibility: 'hidden' }, s('path', {}), s('circle', { r: 4.5 })), tip = el('output', { class: 'tip-box', hidden: true });
  const times = slots ? [0, 0.24, 0.48, 0.72, 0.96].map((k) => [k * (px - 8), clock(pts[0][0] + k * slots)]) : [0, 0.25, 0.5, 0.75, 1].map((k) => { const i = Math.round(k * end); return [X(i), label(pts[i][0])]; });
  const pic = s('svg', { viewBox: `0 0 ${wide} ${H}`, width: wide, height: H, role: 'img', class: `${way}${fresh && !still() ? ' fresh' : ''}`, 'aria-label': `${$('pulse-name').textContent} from ${num(pts[0][1])} to ${num(pts.at(-1)[1])}` },
    s('defs', {}, s('linearGradient', { id: 'pulse-fill', x1: 0, y1: 0, x2: 0, y2: 1 }, s('stop', { offset: 0, class: 'from' }), s('stop', { offset: 1, class: 'to' }))),
    ticks.map((v) => [s('path', { class: 'rule', d: `M0 ${Y(v).toFixed(1)}H${px}` }), s('text', { x: wide, y: Y(v) + 4, 'text-anchor': 'end' }, num(v, dp))]), times.map(([x, t], i) => s('text', { x, y: H - 4, 'text-anchor': i ? (i === times.length - 1 && !slots ? 'end' : 'middle') : 'start' }, t)),
    s('path', { class: 'area', d: `${d}V${H - foot}H0Z` }), one && q?.prevClose != null && [s('path', { class: 'prev', d: `M0 ${Y(base).toFixed(1)}H${px}` }), s('text', { class: 'prev-name', x: px - 6, y: Y(base) + (Y(base) > 30 ? -6 : 14), 'text-anchor': 'end' }, 'Previous close')], s('path', { class: 'curve', d, pathLength: 100 }),
    s('circle', { class: 'halo', cx: X(end), cy: Y(values.at(-1)), r: 5 }), s('circle', { class: 'last', cx: X(end), cy: Y(values.at(-1)), r: 4.5 }), cross);
  const move = (e) => {
    hovering = true;
    const x = e.clientX - box.getBoundingClientRect().left; let i = 0, near = Infinity;
    for (let k = 0; k <= end; k++) { const far = Math.abs(X(k) - x); if (far < near) { near = far; i = k; } }
    cross.setAttribute('visibility', 'visible'); cross.firstChild.setAttribute('d', `M${X(i)} ${top}V${H - foot}`); cross.lastChild.setAttribute('cx', X(i)); cross.lastChild.setAttribute('cy', Y(pts[i][1]));
    tip.hidden = false; tip.replaceChildren(el('b', {}, num(pts[i][1])), ` ${pct((pts[i][1] / base - 1) * 100)}`, el('span', {}, one ? clock(pts[i][0]) : range === 'daily' ? day(pts[i][0]) : `${day(pts[i][0])}, ${clock(pts[i][0])}`));
    tip.style.left = `${Math.min(Math.max(X(i), 70), wide - 80)}px`;
  };
  pic.addEventListener('pointermove', move); pic.addEventListener('pointerleave', () => { hovering = false; cross.setAttribute('visibility', 'hidden'); tip.hidden = true; });
  hovering = false; box.replaceChildren(pic, tip);
}

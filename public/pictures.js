// One moving picture for each card, drawn from that card's live numbers.
// Each takes plain data and returns an element. Loops continue where they were
// when a picture is redrawn, because their delay follows the page's own clock.
import { el, num } from '/dom.js';

const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...kids) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (k === 'style') for (const [p, x] of Object.entries(v)) node.style.setProperty(p, x); else if (v != null) node.setAttribute(k, v);
  node.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return node;
}
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), f = (v) => Math.round(v * 10) / 10;
const text = (x, y, words, extra = {}) => s('text', { x: f(x), y, ...extra }, String(words));
const svg = (w, h, label, ...kids) => s('svg', { viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': label }, kids);

// A paper plane that flies above or below the line where the account started.
function plane({ start, points }) {
  const change = points.map((p) => p / start - 1), size = Math.max(0.004, ...change.map(Math.abs)), y = (c) => 62 - (c / size) * 34;
  const xs = change.length > 1 ? change : [0, change[0] ?? 0], at = xs.map((c, i) => [16 + (i / (xs.length - 1)) * 330, y(c)]), [x1, y1] = at.at(-1), [x0, y0] = at.at(-2);
  const trail = at.map(([x, v], i) => (i ? `S${f(x - (x - at[i - 1][0]) / 2)} ${f(v)} ${f(x)} ${f(v)}` : `M${x} ${f(v)}`)).join('');
  const cloud = (x, v, k, n) => s('g', { class: 'drift', style: { '--n': n } }, s('path', { class: 'pale', transform: `translate(${x} ${v}) scale(${k})`, d: 'M0 14a9 9 0 0 1 9-9 13 13 0 0 1 24-3 9 9 0 0 1 14 12z' }));
  return svg(440, 124, `Account ${change.at(-1) < 0 ? 'below' : 'at or above'} its starting value`, cloud(60, 8, 1, 0), cloud(250, 88, 0.8, 1), cloud(372, 14, 0.7, 2),
    s('path', { class: 'line dash', d: 'M16 62H424' }), text(16, change.at(-1) > 0 ? 82 : 50, 'Where you started'), s('path', { class: 'line trail', d: trail, pathLength: 100 }),
    s('g', { transform: `translate(${f(x1)} ${f(y1)}) rotate(${f(clamp(Math.atan2(y1 - y0, x1 - x0) * 57, -28, 28))})` }, s('g', { class: 'bob' }, s('path', { class: 'white', d: 'M-6 0 58-24 26 22 14 8z' }), s('path', { class: 'shade', d: 'M58-24 14 8 16 26 26 14z' }), s('path', { class: 'fold-line', d: 'M58-24 14 8' }))));
}

// A fuse that burns through the day until the signal window, then fireworks.
function fuse({ expiry, at, open, next }) {
  const X = (m) => 14 + (m / 375) * 412, [a, b] = [X(195), X(340)], now = X(at), wave = (from, to) => { let d = `M${f(from)} ${f(66 + 7 * Math.sin(from / 26))}`; for (let x = from + 6; x < to; x += 6) d += `L${f(x)} ${f(66 + 7 * Math.sin(x / 26))}`; return d; };
  const lit = expiry && open && at < 195, live = expiry && open && at >= 195 && at < 340, done = expiry && at >= 340;
  const rays = (x, y, r, n) => s('g', { class: 'burst', style: { '--n': n, 'transform-origin': `${f(x)}px ${y}px` } }, Array.from({ length: 12 }, (_, i) => { const w = (i / 12) * 6.283; return s('path', { class: i % 2 ? 'ray' : 'ray two', d: `M${f(x + Math.cos(w) * r * 0.35)} ${f(y + Math.sin(w) * r * 0.35)}L${f(x + Math.cos(w) * r)} ${f(y + Math.sin(w) * r)}` }); }));
  return svg(440, 124, expiry ? 'A fuse burning towards the 12:30 to 14:55 signal window' : 'An unlit rocket, waiting for the next expiry day',
    s('rect', { class: 'window', x: f(a), y: 16, width: f(b - a), height: 82, rx: 4 }),
    s('path', { class: 'line ash', d: wave(14, expiry ? Math.min(now, a) : 14) }), !done && !live && s('path', { class: 'line cord', d: wave(expiry ? Math.min(now, a) : 14, a) }),
    s('g', { class: live ? 'shake' : null }, s('path', { class: 'white', d: `M${f(a + 13)} 44l12-20 12 20z` }), s('rect', { class: 'body', x: f(a + 15), y: 44, width: 20, height: 34 }), s('path', { class: 'stripe', d: `M${f(a + 15)} 54l20-6v7l-20 6zM${f(a + 15)} 68l20-6v7l-20 6z` }), s('path', { class: 'line stick', d: `M${f(a + 25)} 78v18` })),
    lit && s('g', { transform: `translate(${f(now)} ${f(66 + 7 * Math.sin(now / 26))})` }, s('g', { class: 'spark' }, Array.from({ length: 9 }, (_, i) => s('path', { class: 'ray', d: 'M0-6V-17', transform: `rotate(${i * 40})` })), s('circle', { class: 'glow', r: 6 }))),
    live && [rays(a - 34, 44, 34, 0), rays(a + 78 > 420 ? 408 : a + 78, 34, 26, 1), rays(a - 100, 60, 22, 2)],
    [['9:15', 14, 'start'], ['12:30', a, 'middle'], ['14:55', b, 'middle']].map(([t, x, w]) => text(x, 118, t, { 'text-anchor': w })), !expiry && next && text(14, 34, `Not lit today. Next: ${next}`));
}

// Each option call runs along a lane from its stop to its target.
function lanes({ list }) {
  if (!list.length) list = ['Waiting for a call', '', ''].map((name, i) => ({ name, state: i ? 'empty' : 'open', from: 1 / 3, at: 1 / 3, result: '' }));
  return el('div', { class: 'lanes' }, el('div', { class: 'lane head' }, el('span', {}, ''), el('span', { class: 'ends' }, el('span', {}, 'Stop'), el('span', {}, 'Target')), el('span', {})),
    ...list.map((c, i) => el('div', { class: `lane ${c.state}` }, el('span', { class: 'who' }, c.name), el('span', { class: 'road', role: 'img', 'aria-label': `${Math.round(c.at * 100)}% of the way from stop to target` }, el('i', { class: 'begin', style: { left: `${c.from * 100}%` } }), el('i', { class: 'runner', style: { left: `${c.at * 100}%`, '--n': i } })), el('b', {}, c.result))));
}

// One lamp for every signal of the day.
function lamps({ target, stop, open, time }) {
  const all = [...Array(target).fill('won'), ...Array(open).fill('on'), ...Array(time).fill('time'), ...Array(stop).fill('lost')], cols = Math.max(14, Math.ceil(Math.sqrt(all.length * 2.2))), step = 220 / cols, rows = Math.max(1, Math.ceil(all.length / cols));
  return svg(220, Math.max(60, f(rows * step)), `${target} reached target, ${open} still open, ${time} closed on time, ${stop} hit their stop`, ['won', 'on', 'time', 'lost'].flatMap((k) => [0, 1, 2].map((g) => s('g', { class: `lamp ${k}`, style: { '--n': g } }, all.flatMap((x, i) => (x === k && i % 3 === g ? [s('circle', { cx: f((i % cols + 0.5) * step), cy: f((Math.floor(i / cols) + 0.5) * step), r: f(step * 0.34) })] : []))))));
}

// Open swing trades hang like pendulums: right is towards target, left towards stop.
function pendulums({ list }) {
  if (!list.length) return svg(220, 118, 'No open swing trade yet', s('path', { class: 'beam', d: 'M14 8H206' }), s('g', { class: 'swing', style: { 'transform-origin': '110px 8px', '--n': 0 } }, s('path', { class: 'line', d: 'M110 8V78' }), s('circle', { class: 'ball none', cx: 110, cy: 89, r: 11 })), text(110, 116, 'Waiting for a trade', { 'text-anchor': 'middle' }));
  const n = list.length, gap = Math.min(40, 170 / n);
  return svg(220, 118, 'Open swing trades, leaning right towards target or left towards stop', s('path', { class: 'beam', d: 'M14 8H206' }),
    list.map((r, i) => { const x = 110 + (i - (n - 1) / 2) * gap; return s('g', { transform: `rotate(${f(clamp(r / 2, -1, 1) * -24)} ${f(x)} 8)` }, s('g', { class: 'swing', style: { 'transform-origin': `${f(x)}px 8px`, '--n': i } }, s('path', { class: 'line', d: `M${f(x)} 8V${84 - (i % 2) * 14}` }), s('circle', { class: r < 0 ? 'ball low' : 'ball', cx: f(x), cy: 92 - (i % 2) * 14, r: 11 }))); }),
    text(14, 114, 'to stop'), text(206, 114, 'to target', { 'text-anchor': 'end' }));
}

// One plant for each share in the long-term list, as tall as its rise.
function garden({ list }) {
  const top = Math.max(...list, 0.01), step = 208 / list.length;
  return svg(220, 118, `${list.length} shares drawn as plants, taller for a larger rise`, s('path', { class: 'soil', d: 'M0 108q55-8 110 0t110 0v10H0z' }),
    list.map((v, i) => { const x = f(6 + (i + 0.5) * step), h = f(14 + (Math.max(0, v) / top) * 82), y = f(108 - h), w = f(Math.min(9, step * 0.55)); return s('g', { class: 'plant', style: { 'transform-origin': `${x}px 108px`, '--n': i } }, s('path', { class: 'line', d: `M${x} 110V${y}` }), Array.from({ length: Math.max(1, Math.floor(h / 18)) }, (_, k) => { const at = f(108 - 10 - k * 18), d = k % 2 ? 1 : -1; return s('path', { class: 'leaf', d: `M${x} ${at}q${d * w} ${-w * 1.2} ${d * w * 1.5} ${-w * 0.4}q${-d * w * 0.4} ${w * 1.1} ${-d * w * 1.5} ${w * 0.4}` }); }), i < 5 && s('circle', { class: 'bud', cx: x, cy: y, r: 4.5 })); }));
}

// The price bounces between the walls that option writers have built.
function walls({ put, call, spot, pain }) {
  const low = Math.min(put, spot, pain), high = Math.max(call, spot, pain), X = (v) => 60 + ((v - low) / (high - low || 1)) * 320;
  const wall = (x, k) => s('g', { class: `wall ${k}` }, Array.from({ length: 6 }, (_, r) => [0, 1].map((c) => s('rect', { x: f(x - 22 + c * 23 - (r % 2) * 5), y: 22 + r * 12, width: 21, height: 10, rx: 1.5 }))));
  return svg(440, 124, `NIFTY at ${num(spot, 0)}, between most put interest at ${num(put, 0)} and most call interest at ${num(call, 0)}`,
    wall(X(put) - 14, 'put'), wall(X(call) + 14, 'call'), s('path', { class: 'line', d: 'M8 95H432' }), s('path', { class: 'line pin', d: `M${f(X(pain))} 95V40` }), s('path', { class: 'pennant', d: `M${f(X(pain))} 40h26l-7 7 7 7h-26z` }),
    s('g', { transform: `translate(${f(X(spot))} 0)` }, s('ellipse', { class: 'shadow', cx: 0, cy: 96, rx: 11, ry: 2.5 }), s('g', { class: 'bounce' }, s('circle', { class: 'ball', cx: 0, cy: 83, r: 11 }), s('path', { class: 'seam', d: 'M-9 78q9 8 18 0' }))),
    text(X(put) - 14, 114, num(put, 0), { 'text-anchor': 'middle' }), text(X(call) + 14, 114, num(call, 0), { 'text-anchor': 'middle' }), text(X(put) - 14, 14, 'Put writers', { 'text-anchor': 'middle' }), text(X(call) + 14, 14, 'Call writers', { 'text-anchor': 'middle' }));
}

// The chosen share's last 26 daily candles.
function candles({ bars }) {
  const low = Math.min(...bars.map((b) => b[2])), high = Math.max(...bars.map((b) => b[1])), Y = (v) => f(110 - ((v - low) / (high - low || 1)) * 102), step = 212 / bars.length;
  return svg(220, 118, `Daily candles for the last ${bars.length} trading days`, bars.map(([o, h, l, c], i) => { const x = f(4 + (i + 0.5) * step), up = c >= o; return s('g', { class: `candle ${up ? 'rise' : 'drop'}${i === bars.length - 1 ? ' today' : ''}`, style: { '--n': i } }, s('path', { class: 'line', d: `M${x} ${Y(h)}V${Y(l)}` }), s('rect', { x: f(x - step * 0.33), y: Y(Math.max(o, c)), width: f(step * 0.66), height: Math.max(1.5, f(Math.abs(Y(o) - Y(c)))) })); }));
}

// Weather vanes: one arrow for each NIFTY 50 share.
function vanes({ list }) {
  return svg(220, 118, `${list.filter((v) => v > 0).length} shares up and ${list.filter((v) => v < 0).length} down`, list.map((v, i) => { const x = 11 + (i % 10) * 22, y = 12 + Math.floor(i / 10) * 23.5; return s('g', { transform: `translate(${x} ${f(y)}) rotate(${f(clamp(v / 2, -1, 1) * -90)})` }, s('path', { class: `vane ${v > 0 ? 'rise' : v < 0 ? 'drop' : 'flat'}`, style: { '--n': i % 7 }, d: 'M-8-1.6H2V-6L9 0 2 6V1.6H-8z' })); }));
}

// Best and worst shares pull from the middle.
function pull({ list }) {
  const top = Math.max(0.5, ...list.map((x) => Math.abs(x.v)));
  return el('div', { class: 'pull' }, ...list.map((x, i) => el('div', { class: x.v >= 0 ? 'rise' : 'drop' }, el('span', {}, x.name), el('i', { style: { width: `${clamp(Math.abs(x.v) / top) * 100}%`, '--n': i } }, el('b', {}, x.show)))));
}

// Rubber stamps: the larger the stamp, the more setups got that grade.
function stamps({ counts }) {
  const top = Math.max(1, ...counts), x = [30, 82, 134, 187], tilt = [-9, 7, -5, 8];
  return svg(220, 118, counts.map((n, i) => `${n} rated ${'ABCD'[i]}`).join(', '), counts.map((n, i) => { const r = 14 + Math.sqrt(n / top) * 11; return s('g', { class: `stamp${n ? '' : ' none'}`, style: { '--n': i, 'transform-origin': `${x[i]}px 48px` } }, s('g', { transform: `rotate(${tilt[i]} ${x[i]} 48)` }, s('circle', { class: 'ring', cx: x[i], cy: 48, r: f(r) }), s('circle', { class: 'ring thin', cx: x[i], cy: 48, r: f(r - 4) }), text(x[i], f(48 + r * 0.36), 'ABCD'[i], { 'text-anchor': 'middle', class: 'letter', style: { 'font-size': `${f(r)}px` } })), text(x[i], 104, n, { 'text-anchor': 'middle', class: 'count' })); }));
}

// A newspaper's masthead with the headlines running below it.
function paperboy({ date, lines }) {
  const strip = () => el('span', { 'aria-hidden': 'true' }, lines.map((l) => `${l}   •   `).join(''));
  return el('div', { class: 'press' }, el('b', {}, 'The Market'), el('small', {}, date), el('div', { class: 'ticker', style: { '--len': `${Math.max(30, lines.join('').length / 5)}s` } }, strip(), strip()));
}

export const PICTURES = { paper: plane, hero: fuse, options: lanes, intraday: lamps, swing: pendulums, long: garden, chain: walls, share: candles, market: vanes, scan: pull, ratings: stamps, news: paperboy };

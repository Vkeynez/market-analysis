// One small chart for each card, drawn from that card's live numbers.
// Each takes plain data and returns an element.
import { el, num } from '/dom.js';

const NS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...kids) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (k === 'style') for (const [p, x] of Object.entries(v)) node.style.setProperty(p, x); else if (v != null) node.setAttribute(k, v);
  node.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return node;
}
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), f = (v) => Math.round(v * 10) / 10, at = (v) => `${f(clamp(v) * 100)}%`;
const svg = (w, h, label, ...kids) => s('svg', { viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': label }, kids);
const path = (points) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${f(x)} ${f(y)}`).join('');

// The account's value against the money it started with.
function equity({ start, points }) {
  const all = points.length > 1 ? points : [start, points[0] ?? start], size = Math.max(start * 0.004, ...all.map((p) => Math.abs(p - start))), W = 320, H = 64;
  const line = all.map((p, i) => [(i / (all.length - 1)) * (W - 8), H / 2 - ((p - start) / size) * (H / 2 - 6)]), last = line.at(-1), way = all.at(-1) < start ? 'down' : all.at(-1) > start ? 'up' : 'flat';
  return s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', class: `equity ${way}`, 'aria-label': `Account ${way === 'down' ? 'below' : way === 'up' ? 'above' : 'at'} its starting value` },
    s('path', { class: 'base', d: `M0 ${H / 2}H${W}` }), s('path', { class: 'fillin', d: `${path(line)}V${H / 2}H0Z` }), s('path', { class: 'curve', d: path(line), pathLength: 100 }), s('circle', { class: 'tip', cx: f(last[0]), cy: f(last[1]), r: 4 }));
}

// The trading day, with the hours in which expiry signals can come.
function dayline({ expiry, at: now, open }) {
  const x = (m) => at(m / 375), live = expiry && open && now >= 195 && now < 340;
  return el('div', { class: `dayline${expiry ? '' : ' off'}${live ? ' live' : ''}`, role: 'img', 'aria-label': 'Expiry signals come between 12:30 and 14:55' },
    el('div', { class: 'rail-day' }, el('i', { class: 'gone', style: { width: expiry ? x(now) : '0%' } }), el('i', { class: 'zone', style: { left: x(195), width: at(145 / 375) } }), expiry && now > 0 && el('i', { class: 'here', style: { left: x(now) } })),
    el('div', { class: 'hours' }, [['9:15', 0], ['12:30', 195], ['14:55', 340]].map(([t, m]) => el('span', { style: { left: x(m) } }, t))));
}

// Each option call on its way from its stop to its target.
function lanes({ list }) {
  if (!list.length) return el('p', { class: 'none' }, 'The next call will appear here.');
  return el('div', { class: 'lanes' }, list.map((c) => el('div', { class: `lane ${c.state}` }, el('span', { class: 'who' }, c.name), el('b', {}, c.result), meter(c.from, c.at))),
    el('div', { class: 'ends' }, el('span', {}, 'Stop'), el('span', {}, 'Target')));
}
// from and at: where the price started and where it is, 0 at the stop and 1 at the target.
export const meter = (from, now) => el('span', { class: `meter ${now >= from ? 'up' : 'down'}`, role: 'img', 'aria-label': `${Math.round(clamp(now) * 100)}% of the way from stop to target` },
  el('i', { class: 'run', style: { left: at(Math.min(from, now)), width: at(Math.abs(clamp(now) - clamp(from))) } }), el('i', { class: 'from', style: { left: at(from) } }), el('i', { class: 'dot', style: { left: at(now) } }));

// How the day's share signals ended.
function ring({ target, stop, open, time }) {
  const all = target + stop + open + time, r = 52, round = 2 * Math.PI * r; let sum = 0;
  return svg(140, 140, `${target} reached target, ${open} still open, ${time} closed on time, ${stop} hit their stop`, s('circle', { class: 'arc', cx: 70, cy: 70, r }),
    [['won', target], ['on', open], ['time', time], ['lost', stop]].filter(([, n]) => n).map(([k, n]) => { const from = sum; sum += n / all; return s('circle', { class: `arc ${k}`, cx: 70, cy: 70, r, 'stroke-dasharray': `${f(Math.max(2, (n / all) * round - 3))} ${f(round)}`, transform: `rotate(${f(from * 360 - 90)} 70 70)` }); }),
    s('text', { x: 70, y: 74, 'text-anchor': 'middle', class: 'mid' }, String(Math.round((target / all) * 100)), '%'), s('text', { x: 70, y: 92, 'text-anchor': 'middle' }, 'hit target'));
}

// One square for each SMC signal, in the order they came.
function squares({ list }) {
  const words = { target: 'hit target', stop: 'hit stop', time: 'closed on time', open: 'still open' };
  return el('div', { class: 'squares', role: 'img', 'aria-label': Object.entries(words).map(([k, t]) => `${list.filter((x) => x === k).length} ${t}`).join(', ') }, list.map((k, i) => el('i', { class: k, style: { '--n': Math.min(i, 40) } })));
}

// Open swing trades: right of the line is towards target, left towards stop.
function swings({ list }) {
  if (!list.length) return el('p', { class: 'none' }, 'No open swing trade yet.');
  return el('div', { class: 'swings', role: 'img', 'aria-label': 'Open swing trades, from stop on the left to target on the right' }, list.map((r) => el('div', { class: r < 0 ? 'down' : 'up' }, el('i', { style: r < 0 ? { right: '50%', width: at(clamp(-r) / 2) } : { left: '50%', width: at(clamp(r / 2) / 2) } }))),
    el('div', { class: 'ends' }, el('span', {}, 'Stop'), el('span', {}, 'Target')));
}

// The rise of each share on the long-term list.
function climbs({ list }) {
  const top = Math.max(...list, 0.01);
  return el('div', { class: 'climbs', role: 'img', 'aria-label': `Rises of ${list.length} shares, largest first` }, list.map((v, i) => el('i', { style: { height: at(Math.max(0.04, v / top)), '--n': i } })));
}

// NIFTY between the prices where option sellers hold the most.
function between({ put, call, spot, pain }) {
  const low = Math.min(put, spot, pain), high = Math.max(call, spot, pain), x = (v) => at(0.06 + ((v - low) / (high - low || 1)) * 0.88);
  return el('div', { class: 'between', role: 'img', 'aria-label': `NIFTY at ${num(spot, 0)}, between most put interest at ${num(put, 0)} and most call interest at ${num(call, 0)}. Max pain ${num(pain, 0)}` },
    el('div', { class: 'beam' }, el('i', { class: 'floor', style: { left: x(put) } }), el('i', { class: 'roof', style: { left: x(call) } }), el('i', { class: 'pain', style: { left: x(pain) } }), el('i', { class: 'spot', style: { left: x(spot) } })),
    el('div', { class: 'ends' }, el('span', {}, el('b', {}, num(put, 0)), 'Most puts'), el('span', {}, el('b', {}, num(call, 0)), 'Most calls')));
}

// The chosen share's last 26 daily candles.
function candles({ bars }) {
  const low = Math.min(...bars.map((b) => b[2])), high = Math.max(...bars.map((b) => b[1])), Y = (v) => f(104 - ((v - low) / (high - low || 1)) * 98), step = 320 / bars.length;
  return svg(320, 110, `Daily candles for the last ${bars.length} trading days`, bars.map(([o, h, l, c], i) => { const x = f((i + 0.5) * step); return s('g', { class: `candle ${c >= o ? 'up' : 'down'}`, style: { '--n': i } }, s('path', { d: `M${x} ${Y(h)}V${Y(l)}` }), s('rect', { x: f(x - step * 0.32), y: Y(Math.max(o, c)), width: f(step * 0.64), height: Math.max(1.5, f(Math.abs(Y(o) - Y(c)))), rx: 1 })); }));
}

// The 50 shares as a map: the more money traded today, the larger the box.
export function heatmap({ list }, onpick) {
  const sum = list.reduce((t, x) => t + x.w, 0) || 1, items = list.toSorted((a, b) => b.w - a.w).map((x) => ({ ...x, part: x.w / sum }));
  const box = el('div', { class: 'heat', role: 'img', 'aria-label': `${list.filter((x) => x.v > 0).length} shares up and ${list.filter((x) => x.v < 0).length} down. The scanner lists each one.` }), cells = items.map((x) => {
    const deep = Math.round(18 + clamp(Math.abs(x.v) / 3) * 82);
    return el('div', { class: `cell ${x.v >= 0 ? 'up' : 'down'}`, title: `${x.name}: ${x.show}`, style: { '--deep': `${deep}%` }, onclick: onpick && (() => onpick(x.id)) }, el('b', {}, x.code), el('span', {}, x.show));
  });
  box.append(...cells);
  // Squarified layout: rows are filled along the shorter side while boxes get squarer.
  const place = () => {
    const W = box.clientWidth, H = box.clientHeight; if (!W || !H) return;
    let x = 0, y = 0, w = W, h = H, i = 0;
    while (i < items.length) {
      const side = Math.min(w, h), area = (k) => items[k].part * W * H; let row = [i], total = area(i);
      const worst = (r, t) => Math.max(...r.map((k) => { const b = t / side, a = area(k) / b; return Math.max(a / b, b / a); }));
      for (let k = i + 1; k < items.length && worst([...row, k], total + area(k)) <= worst(row, total); k++) { row.push(k); total += area(k); }
      const thick = total / side; let along = 0;
      for (const k of row) {
        const long = area(k) / thick, wide = w < h ? long : thick, tall = w < h ? thick : long, size = Math.min(24, (wide - 8) / (0.67 * Math.max(5, items[k].code.length)), (tall - 4) / 1.3), c = w < h ? [x + along, y, long, thick] : [x, y + along, thick, long]; along += long;
        Object.assign(cells[k].style, { left: `${f(c[0])}px`, top: `${f(c[1])}px`, width: `${f(c[2])}px`, height: `${f(c[3])}px`, fontSize: `${f(size)}px` });
        cells[k].classList.toggle('tiny', size < 11 || c[3] < size * 2.4); cells[k].classList.toggle('mute', size < 8.5);
      }
      if (w < h) { y += thick; h -= thick; } else { x += thick; w -= thick; }
      i += row.length;
    }
  };
  new ResizeObserver(place).observe(box);
  return box;
}

// Best and worst shares, left and right of the middle.
function pull({ list }) {
  const top = Math.max(0.5, ...list.map((x) => Math.abs(x.v)));
  return el('div', { class: 'pull' }, list.map((x) => el('div', { class: x.v >= 0 ? 'up' : 'down' }, el('span', {}, x.name), el('span', { class: 'bar2' }, el('i', { style: { width: at(Math.abs(x.v) / top) } })), el('b', {}, x.show))));
}

// How many tested setups got each grade.
function grades({ counts }) {
  return el('div', { class: 'grades', role: 'img', 'aria-label': counts.map((n, i) => `${n} rated ${'ABCD'[i]}`).join(', ') }, counts.map((n, i) => el('div', { class: `g${'ABCD'[i]}`, style: { flex: Math.max(n, 3) } }, el('i'), el('b', {}, 'ABCD'[i]), el('span', {}, n))));
}

export const PICTURES = { paper: equity, hero: dayline, options: lanes, intraday: ring, swing: swings, long: climbs, smc: squares, chain: between, share: candles, market: heatmap, scan: pull, ratings: grades };

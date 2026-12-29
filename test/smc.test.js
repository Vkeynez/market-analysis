// The SMC rules must never use a bar that has not happened yet, and selling
// must be the exact mirror of buying.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SMC_DAY, SMC_SWING, smcDay, smcSwing } from '../lib/smc.js';
import { SWING_SETUPS, DAY_SETUPS, INDEX_SETUPS, swingFeatures, history, features } from '../lib/setups.js';

function dice(seed) { let x = seed; return () => { x = (x * 16807) % 2147483647; return x / 2147483647; }; }
function bars(n, r, start = 1000, size = 0.002) {
  const d = { o: [], h: [], l: [], c: [], v: [] }; let p = start, drift = 0;
  for (let i = 0; i < n; i++) {
    if (r() < 0.12) drift = (r() - 0.5) * size * 1.5;
    const o = p, c = o * (1 + drift + (r() - 0.5) * size * (r() < 0.08 ? 5 : 1.6)), h = Math.max(o, c) * (1 + r() * size * 0.6), l = Math.min(o, c) * (1 - r() * size * 0.6);
    d.o.push(o); d.h.push(h); d.l.push(l); d.c.push(c); d.v.push(1000 + r() * 3000); p = c;
  }
  return d;
}
const day = (d, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, ...d });
const cut = (d, n) => ({ ...d, ...Object.fromEntries('ohlcv'.split('').map((k) => [k, d[k].map((x, i) => (i < n ? x : NaN))])) });

test('an intraday rule gives the same answer when later bars are unknown', () => {
  const fired = new Set();
  for (let seed = 1; seed <= 90; seed++) {
    const r = dice(seed * 7919), days = Array.from({ length: 16 }, (_, i) => day(bars(75, r), i)), hist = history(days.slice(0, 15)), full = features(days[15], hist, null);
    for (let i = 6; i < 57; i += 2) {
      const part = features(cut(days[15], i + 1), hist, null);
      for (const [id] of SMC_DAY) for (const s of [1, -1]) {
        const k = id.slice(4), a = smcDay(k, full, i, s), b = smcDay(k, part, i, s);
        assert.deepEqual(a, b, `${id} at ${i} changed`); if (a) fired.add(k);
      }
    }
  }
  assert.ok(fired.size >= SMC_DAY.length - 4, `only ${[...fired]} fired`);
});
test('a stop is always on the losing side of the price', () => {
  for (let seed = 1; seed <= 80; seed++) {
    const r = dice(seed * 104729), days = Array.from({ length: 16 }, (_, i) => day(bars(75, r), i)), f = features(days[15], history(days.slice(0, 15)), null);
    for (const [id, , , , rule] of SMC_DAY) for (const s of [1, -1]) for (let i = 6; i < 57; i++) { const stop = rule(f, i, s); if (Number.isFinite(stop)) assert.ok(s * (f.c[i] - stop) > 0, `${id} ${s} ${i}`); }
  }
});
test('selling is the mirror of buying', () => {
  let seen = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const r = dice(seed * 31), days = Array.from({ length: 16 }, (_, i) => day(bars(75, r), i)), f = features(days[15], history(days.slice(0, 15)), null), m = (a) => a.map((x) => 5000 - x);
    const g = { ...f, o: m(f.o), h: m(f.l), l: m(f.h), c: m(f.c), pdh: 5000 - f.pdl, pdl: 5000 - f.pdh, vwap: m(f.vwap), above20: !f.above20, cache: {} };
    for (const [id] of SMC_DAY) for (let i = 6; i < 57; i++) { const a = smcDay(id.slice(4), f, i, 1), b = smcDay(id.slice(4), g, i, -1); assert.equal(Boolean(a), Boolean(b), `${id} at ${i}`); if (a) { seen++; assert.ok(Math.abs(a.stop - (5000 + b.stop)) < 1e-6); } }
  }
  assert.ok(seen > 200);
});
test('a swing rule gives the same answer when later days are unknown', () => {
  let seen = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const d = bars(420, dice(seed * 6421), 500, 0.02), all = swingFeatures(d);
    for (let i = 205; i < 420; i += 4) {
      const part = swingFeatures(Object.fromEntries('ohlcv'.split('').map((k) => [k, d[k].slice(0, i + 1)])));
      for (const [id] of SMC_SWING) { const a = smcSwing(id.slice(4), all, i); assert.deepEqual(a, smcSwing(id.slice(4), part, i), `${id} at ${i}`); seen += Boolean(a); }
    }
  }
  assert.ok(seen > 50);
});
test('every SMC rule has a group and a name of its own', () => {
  for (const list of [DAY_SETUPS, INDEX_SETUPS, SWING_SETUPS]) { for (const s of list) if (s.concept === 'SMC') assert.ok(s.group, s.id); assert.equal(new Set(list.map((s) => s.id)).size, list.length); }
});
test('a zone rule fires only when price is in the zone it names, and a sweep only when price closes back', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 400; seed++) {
    const r = dice(seed * 6151), days = Array.from({ length: 16 }, (_, i) => day(bars(75, r), i)), f = features(days[15], history(days.slice(0, 15)), null);
    for (const [id] of SMC_DAY) for (let i = 6; i < 57; i++) {
      const k = id.slice(4), x = smcDay(k, f, i, 1); if (!x) continue;
      if (x.zone) { assert.ok(x.zone.near > x.zone.far && f.l[i] <= x.zone.near && f.c[i] > x.zone.far, `${id} ${i}`); seen.add(k); }
      if (/^(sweep-(eq|swing|open)|induce|trend-sweep)$/.test(k)) { assert.ok(f.l[i] < x.level && f.c[i] > x.level, `${id} ${i}`); seen.add(k); }
    }
  }
  for (const k of ['unicorn', 'induce', 'sweep-swing', 'ob', 'fvg-first']) assert.ok(seen.has(k), `${k} never fired`);
});

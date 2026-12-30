import { test } from 'node:test';
import assert from 'node:assert/strict';
import { features, history, BARS } from '../lib/setups.js';
import { levels, PATTERN_SETUPS } from '../research/patterns.mjs';

// Made-up index days: a random walk that is the same on every run.
let seed = 11; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const day = (date, start) => { const d = { date, o: [], h: [], l: [], c: [], v: [] }; let p = start; for (let i = 0; i < BARS; i++) { const o = p, c = o + (rnd() - 0.5) * 40, wick = () => rnd() * (rnd() < 0.15 ? 60 : 8); d.o.push(o); d.c.push(c); d.h.push(Math.max(o, c) + wick()); d.l.push(Math.min(o, c) - wick()); d.v.push(0); p = c + (rnd() - 0.5) * 3; } return d; };
const walk = () => { const out = []; for (let k = 0; k < 22; k++) out.push(day(`2026-01-${String(k + 1).padStart(2, '0')}`, out.at(-1)?.c.at(-1) ?? 25000)); out.at(-2).c[BARS - 1] = 25000; return out; };
const fires = (days, upto = BARS) => { const last = days.at(-1), cut = Object.fromEntries(Object.entries(last).map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, upto) : v])), f = features(cut, history(days.slice(0, -1)), null); return PATTERN_SETUPS.map((s) => Array.from({ length: upto - 1 }, (_, i) => s.rule(f, i + 1, s.side))); };
const same = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) < 1e-6;

test('candle and level rules use nothing after the bar they fire on', () => {
  let seen = 0;
  for (let n = 0; n < 6; n++) { const days = walk(), full = fires(days); for (const upto of [12, 24, 33, 45, 57]) fires(days, upto).forEach((row, k) => { const i = upto - 2; if (Number.isFinite(row[i])) seen++; assert.ok(same(row[i], full[k][i]), `${PATTERN_SETUPS[k].id} on bar ${i + 1}`); }); }
  assert.ok(seen > 20, `only ${seen} signals`);
});

test('buying and selling rules mirror each other', () => {
  const used = new Set();
  for (let n = 0; n < 60; n++) {
    const days = walk(), flip = (a) => a.map((x) => 50000 - x), upside = days.map((d) => ({ ...d, o: flip(d.o), h: flip(d.l), l: flip(d.h), c: flip(d.c) })), a = fires(days), b = fires(upside);
    for (let k = 0; k < a.length; k += 2) for (let i = 0; i < a[k].length; i++) { if (Number.isFinite(a[k][i])) used.add(k); assert.ok(same(a[k][i], 50000 - b[k + 1][i]), `${PATTERN_SETUPS[k].id} on bar ${i + 1}`); }
  }
  assert.deepEqual(PATTERN_SETUPS.filter((s, k) => k % 2 === 0 && !used.has(k)).map((s) => s.id), []); // every rule can fire
});

test('a level needs three turns on more than one day', () => {
  const at = (low) => { const l = Array(BARS).fill(110); for (const [k, v] of low) for (let i = k * 3; i < k * 3 + 3; i++) l[i] = v; return { o: l, h: Array(BARS).fill(200), l, c: l }; };
  assert.deepEqual(levels([at([[5, 100], [12, 100.2], [19, 100.1]])], 10), []);
  assert.equal(levels([at([[5, 100], [12, 100.2]]), at([[9, 100.1]])], 10)[0].toFixed(1), '100.1');
  assert.deepEqual(levels([at([[5, 100]]), at([[9, 103]]), at([[9, 106]])], 10), []);
});

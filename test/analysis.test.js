import test from 'node:test';
import assert from 'node:assert/strict';
import * as a from '../lib/analysis.js';

const near = (x, y, tol = 0.01) => assert.ok(Math.abs(x - y) <= tol, `${x} is not ${y}`);
const bar = (time, close, extra = {}) => ({ time, open: close, high: close + 1, low: close - 1, close, volume: 100, ...extra });

test('sma and ema', () => {
  assert.deepEqual(a.sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  assert.deepEqual(a.ema([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
});

test('rsi matches the published Wilder worked example', () => {
  const c = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03];
  const r = a.rsi(c);
  assert.equal(r[13], null);
  near(r[14], 70.46, 0.1); near(r[15], 66.25, 0.1); near(r[16], 66.48, 0.1);
  assert.equal(a.rsi(Array(20).fill(5)).at(-1), 50);
  assert.equal(a.rsi(Array.from({ length: 20 }, (_, i) => i + 1)).at(-1), 100);
});

test('macd signal starts nine values after the line', () => {
  const m = a.macd(Array.from({ length: 60 }, (_, i) => 100 + i));
  assert.equal(m.line[24], null); near(m.line[25], 7);
  assert.equal(m.signal[32], null); near(m.signal[33], 7);
  assert.equal(m.signal.length, 60);
});

test('atr includes gaps from the previous close', () => {
  const c = [bar(0, 10), bar(1, 20), bar(2, 20)];
  assert.deepEqual(a.atr(c, 2), [null, null, 6.5]);
});

test('vwap restarts each IST session and is null without volume', () => {
  const d1 = Date.UTC(2026, 11, 22, 4) / 1000, d2 = d1 + 86400;
  assert.deepEqual(a.vwap([bar(d1, 10), bar(d1 + 60, 20, { volume: 300 }), bar(d2, 50)]), [10, 17.5, 50]);
  assert.deepEqual(a.vwap([bar(d1, 10, { volume: 0 })]), [null]);
});

test('levels use the last finished session', () => {
  const daily = Array.from({ length: 30 }, (_, i) => bar(i * 86400, 100 + i));
  assert.equal(a.technicals(daily, 129, true).levels.p, 128);
  assert.equal(a.technicals(daily, 129, false).levels.p, 129);
});

test('missing history is left out of the count, not failed', () => {
  const t = a.technicals(Array.from({ length: 60 }, (_, i) => bar(i * 86400, 100 + i)), null, false);
  assert.equal(t.checks[2].pass, null);
  assert.equal(t.total, 5);
  assert.equal(a.technicals([], null, false), null);
});

test('annual return needs the full period', () => {
  const week = 7 * 86400;
  const c = Array.from({ length: 157 }, (_, i) => bar(i * week, i === 0 ? 100 : 133.1));
  near(a.annualReturn(c, 3), 0.1, 0.005);
  assert.equal(a.annualReturn(c, 5), null);
});

test('position size respects both risk and capital', () => {
  const p = a.positionSize({ capital: 100000, riskPct: 1, entry: 500, stop: 480, reward: 2 });
  assert.deepEqual([p.shares, p.cost, p.loss, p.target, p.limitedByCapital], [50, 25000, 1000, 540, false]);
  const tight = a.positionSize({ capital: 100000, riskPct: 1, entry: 500, stop: 499, reward: 2 });
  assert.deepEqual([tight.shares, tight.limitedByCapital], [200, true]);
  const short = a.positionSize({ capital: 100000, riskPct: 1, entry: 500, stop: 520, reward: 2 });
  assert.deepEqual([short.short, short.target], [true, 460]);
  assert.equal(a.positionSize({ capital: 1, riskPct: 1, entry: 5, stop: 5, reward: 2 }), null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { dropPartialBar, parseConstituents, parseRss, toCandles, toQuote } from '../lib/provider.js';
import { QuoteHub } from '../lib/hub.js';

test('previous close comes from the change, not the stale field', () => {
  const q = toQuote({ symbol: '^NSEI', regularMarketPrice: 25526, regularMarketChange: 60.8, regularMarketPreviousClose: 25728.6 });
  assert.equal(q.prevClose.toFixed(1), '25465.2');
});

test('bars with missing prices are skipped', () => {
  const r = { timestamp: [1, 2], indicators: { quote: [{ open: [1, null], high: [1, null], low: [1, null], close: [1, null], volume: [5, null] }] } };
  assert.equal(toCandles(r).length, 1);
  assert.deepEqual(toCandles({ indicators: { quote: [{}] } }), []);
});

test('the extra latest-day bar is dropped from weekly and monthly charts', () => {
  const week = { time: Date.parse('2026-12-20T18:30:00Z') / 1000 }, extra = { time: Date.parse('2026-12-23T10:09:30Z') / 1000 };
  assert.deepEqual(dropPartialBar([week, extra]), [week]);
  assert.deepEqual(dropPartialBar([week, week]), [week, week]);
});

test('constituents and news parse; unsafe links are dropped', () => {
  assert.deepEqual(parseConstituents('h\nMahindra & Mahindra Ltd.,Auto,M&M,EQ,X\n'), [{ symbol: 'M&M.NS', name: 'Mahindra & Mahindra', sector: 'Auto', isin: 'X' }]);
  const item = (l) => `<item><title><![CDATA[A &amp; B]]></title><link>${l}</link><pubDate>Wed, 23 Dec 2026 21:52:09 +0530</pubDate></item>`;
  const n = parseRss(item('https://x.in/a') + item('javascript:alert(1)'));
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'A & B');
});

test('hub polls once for all pages, reports failures and stops when empty', async () => {
  const calls = [], got = [];
  let fail = false;
  const hub = new QuoteHub({ baseSymbols: ['A'], fetchQuotes: async (s) => { calls.push(s); if (fail) throw new Error('429'); return s.map((symbol) => ({ symbol })); } });
  const off1 = hub.add((e, d) => got.push([1, e, d]), []);
  const off2 = hub.add((e, d) => got.push([2, e, d]), []);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 1);
  assert.deepEqual(got.map((g) => g[0]), [1, 2]);
  fail = true;
  await hub.poll();
  assert.equal(got.at(-1)[1], 'problem');
  assert.equal(hub.delay(), 20_000);
  off1(); off2();
  assert.equal(hub.timer, undefined);
});

// Runs past days through the live engine and the paper agent, minute by minute,
// using downloaded prices and modelled option quotes. Checks that the app acts
// as the backtest assumes. Usage: node research/replay.mjs <data folder> [YYYY-MM-DD ...]
import fs from 'node:fs';
import { Engine } from '../lib/engine.js';
import { Paper, START } from '../lib/paper.js';
import { Agent } from '../lib/agent.js';
import { INDEX as TRADED, EXPIRY_ONLY } from '../lib/feeds.js';
import { price } from '../lib/options.js';
import { toMs } from '../lib/clock.js';
import { parseConstituents } from '../lib/provider.js';

const INDEX = { ...TRADED, ...EXPIRY_ONLY };
const [dir, ...dates] = process.argv.slice(2);
const ratings = JSON.parse(fs.readFileSync(new URL('../data/ratings.json', import.meta.url)));
const shares = parseConstituents(fs.readFileSync(new URL('../data/nifty50.csv', import.meta.url), 'utf8')).slice(0, 20);
const names = new Map([...shares.map((s) => [`NSE_EQ|${s.isin}`, s.symbol.replace('.NS', '')]), ...Object.entries(INDEX).map(([k, x]) => [x.key, k])]);
const cache = new Map();
const bars = (key) => {
  const n = names.get(key);
  if (!cache.has(n)) cache.set(n, ['m5', 'x5'].flatMap((p) => fs.readdirSync(`${dir}/${p}`).filter((f) => f.startsWith(`${n}_2026`)).flatMap((f) => JSON.parse(fs.readFileSync(`${dir}/${p}/${f}`)).data.candles)));
  return cache.get(n);
};
let clock = 0;
const iso = () => new Date(clock + 19800e3).toISOString();
const onDay = (k) => { const d = iso().slice(0, 10), id = `${k} ${d}`; if (!cache.has(id)) cache.set(id, bars(k).filter((c) => c[0].slice(0, 10) === d)); return cache.get(id); };
const spot = (s) => (onDay(INDEX[s].key).filter((c) => Date.parse(c[0]) + 300e3 <= clock).reduce((m, c) => (!m || c[0] > m[0] ? c : m), null) ?? onDay(INDEX[s].key).at(-1))[4];
const nextDays = (day) => { const out = []; for (let d = Date.parse(iso().slice(0, 10)); out.length < 10; d += 86400e3) if (new Date(d).getUTCDay() === day) out.push(new Date(d).toISOString().slice(0, 10)); return out; };
const source = {
  holidays: async () => [], lotSizes: async () => ({}), fiiDii: async () => ({}), participants: async () => ({}), buildUp: async () => ({}),
  past5: async (k, from, to) => bars(k).filter((c) => c[0].slice(0, 10) >= from && c[0].slice(0, 10) <= to),
  // The bar being formed is given only its opening price, as nothing more is known yet.
  today5: async (k) => onDay(k).filter((c) => c[0].slice(0, 16) <= iso().slice(0, 16)).map((c) => (Date.parse(c[0]) + 300e3 > clock ? [c[0], c[1], c[1], c[1], c[1], 0] : c)),
  expiries: async (s) => (s === 'NIFTY' ? nextDays(2) : nextDays(2).filter((d) => new Date(Date.parse(d) + 7 * 86400e3).getUTCMonth() !== new Date(d).getUTCMonth())),
  sensexOptions: async () => ({ expiry: nextDays(4)[0], lot: 20, keys: new Map() }),
  sensexChain: (x) => source.chain('SENSEX', x.expiry),
  chain: async (s, expiry) => {
    const x = spot(s), st = INDEX[s].step, y = Math.max(60e3, toMs(expiry, 930) - clock) / (365 * 86400e3), quote = (t, k) => { const p = Math.max(0.05, price(t, x, k, y, 0.13)); return { oi: 1000, doi: 10, bid: p * 0.997, ask: p * 1.003, last: p, volume: 9 }; };
    return { symbol: s, expiry, time: clock, spot: x, rows: Array.from({ length: 81 }, (_, i) => (Math.round(x / st) + i - 40) * st).map((k) => ({ strike: k, CE: quote('CE', k), PE: quote('PE', k) })) };
  },
};
const all = dates.length ? dates : [...new Set(bars(INDEX.NIFTY.key).map((c) => c[0].slice(0, 10)))].sort().slice(-5);
const memory = {}, store = { get: (k) => memory[k], set: async (k, v) => { memory[k] = v; }, place: 'memory' };
clock = toMs(all[0], 540);
const engine = new Engine({ shares, universe: [], ratings, source, now: () => clock });
const paper = new Paper(store, engine, { now: () => clock, quote: async () => ({}) });
await paper.settings({ on: true, kinds: ['intraday', 'options', 'hero'], minGrade: 'D' });
const agent = new Agent({ engine, paper, ratings, now: () => clock });
engine.keepOn = true;
for (const d of all) {
  const seen = new Map(); let changed = 0;
  for (let m = 550; m <= 940; m++) {
    clock = toMs(d, m) + 10_000;
    await engine.tick(); await agent.run();
    // A call must never change its entry, stop or a finished result.
    for (const c of engine.calls.intraday) { const o = seen.get(c.id); if (o && (o.stop !== c.stop || (m % 5 > 1 && o.entry !== c.entry && o.fixed) || (o.status !== 'open' && o.status !== c.status))) changed++; seen.set(c.id, { stop: c.stop, entry: c.entry, status: c.status, fixed: true }); }
  }
  const sum = START + paper.s.closed.reduce((s, p) => s + p.pnl, 0), v = paper.view(), today = paper.s.closed.filter((p) => p.date === d);
  console.log(d, 'calls', engine.calls.intraday.length, engine.calls.options.length, 'hero', engine.calls.hero.calls.map((c) => `${c.symbol} ${c.setupId.slice(5)} ${c.time} ${c.option.strike}${c.option.type} ${c.status}`).join('; ') || 0, '| trades', today.length, 'left open', v.positions.length, '| account', v.equity.toFixed(0), Math.abs(sum - v.equity) < 0.01 ? 'adds up' : `DOES NOT ADD UP ${sum}`, changed ? `CHANGED ${changed}` : '', Object.keys(engine.problems).join());
}
const why = {}; for (const p of paper.s.closed) (why[`${p.kind} ${p.why}`] ??= []).push(p.pnl);
for (const [k, a] of Object.entries(why)) console.log(k, a.length, (a.reduce((s, x) => s + x, 0) / a.length).toFixed(0));
console.log(paper.s.log.slice(0, 6).map((l) => `${new Date(l.time + 19800e3).toISOString().slice(0, 16)} ${l.text} | ${l.reason ?? ''}`).join('\n'));

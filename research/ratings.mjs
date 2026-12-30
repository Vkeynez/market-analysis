// Rates every setup on the downloaded history and writes data/ratings.json.
// Usage: node research/ratings.mjs <data folder> [day|options|swing|long|hero|expiry ...]
// `patterns` tests candle patterns and support and resistance on options, next to the
// option rules of the app, on 2022-2023 (m5old/) and on the years since. It only prints.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { PATTERN_SETUPS } from './patterns.mjs';
import { INDEX_SETUPS } from '../lib/setups.js';
import { optionTrades, result, testDay, testOptions, testSwing, testLong, testExpiry, toDays } from '../lib/backtest.js';

const [dir, ...only] = process.argv.slice(2);
const parts = only.length ? only : ['day', 'options', 'swing', 'long', 'hero', 'expiry'];
const out = new URL('../data/ratings.json', import.meta.url);
const intraday = (...folders) => {
  const by = new Map();
  for (const folder of folders.length ? folders : ['m5']) for (const f of fs.existsSync(`${dir}/${folder}`) ? fs.readdirSync(`${dir}/${folder}`).sort() : []) {
    const s = f.replace(/_\d+\.json$/, '');
    by.set(s, [...(by.get(s) ?? []), ...JSON.parse(fs.readFileSync(`${dir}/${folder}/${f}`)).data.candles]);
  }
  return new Map([...by].map(([s, c]) => [s, toDays(c)]));
};
const daily = () => JSON.parse(zlib.gunzipSync(fs.readFileSync(`${dir}/panel.json.gz`)));
// NIFTY and BANK NIFTY with their option contracts, and India VIX by date.
const indices = (...folders) => {
  const m = intraday(...folders), r = JSON.parse(fs.readFileSync(`${dir}/INDIAVIX.json`)).chart.result[0];
  const vix = new Map(r.timestamp.map((t, i) => [new Date((t + 19800) * 1000).toISOString().slice(0, 10), r.indicators.quote[0].close[i]]));
  return [[{ days: m.get('NIFTY'), step: 50, lot: 65, monthly: false, ivScale: 1 }, { days: m.get('BANKNIFTY'), step: 100, lot: 30, monthly: true, ivScale: 1.15 }], vix];
};
const run = {
  // m5b/ holds the other shares of the NIFTY 200, for the rules on busy shares.
  day: () => { const m = intraday(), nifty = m.get('NIFTY'); m.delete('NIFTY'); m.delete('BANKNIFTY'); return testDay(m, nifty, intraday('m5b')); },
  // m5old/ holds 2022 and 2023, from `download.mjs older`. Without it the ratings would
  // quietly go back to fewer years, so it must be there.
  options: () => {
    if (!fs.existsSync(`${dir}/m5old`)) throw new Error('m5old/ is missing. Run: node research/download.mjs <data folder> older');
    return testOptions(...indices('m5old', 'm5'));
  },
  patterns: async () => {
    const all = [...INDEX_SETUPS, ...PATTERN_SETUPS], [before, since] = [await optionTrades(...indices('m5old'), all), await optionTrades(...indices(), all)];
    const show = (x) => (x.trades ? `${String(x.trades).padStart(5)} trades ${(x.win * 100).toFixed(1)}% won, average ${(x.avg * 100).toFixed(2)}%` : 'no trades').padEnd(42);
    for (const s of all) { const [a, b, c] = [before.get(s.id), since.get(s.id), [...before.get(s.id), ...since.get(s.id)]].map((t) => result(s, t, undefined, 60)); console.log(s.id.padEnd(38), show(a), '|', show(b), '|', c.grade, `t ${c.t?.toFixed(2)}`); }
    return [];
  },
  swing: () => testSwing(daily()),
  long: () => testLong(daily()),
  // Needs x5/ (5-minute SENSEX, FINNIFTY, MIDCPNIFTY prices) and expdays.json, from expiry-model.py.
  expiry: () => {
    const m = intraday(), dates = JSON.parse(fs.readFileSync(`${dir}/expdays.json`)), model = JSON.parse(fs.readFileSync(new URL('../data/expiry-model.json', import.meta.url)));
    const extra = (s) => toDays(fs.readdirSync(`${dir}/x5`).filter((f) => f.startsWith(`${s}_`)).flatMap((f) => JSON.parse(fs.readFileSync(`${dir}/x5/${f}`)).data.candles));
    const r = JSON.parse(fs.readFileSync(`${dir}/INDIAVIX.json`)).chart.result[0], vix = r.timestamp.map((t, i) => [new Date((t + 19800) * 1000).toISOString().slice(0, 10), r.indicators.quote[0].close[i]]).filter((x) => x[1]);
    const monthEnd = new Set(dates.NIFTY.filter((d, i, a) => d >= '2025' && a[i + 1] && d.slice(0, 7) !== a[i + 1].slice(0, 7)));
    return testExpiry([
      { days: m.get('NIFTY'), dates: new Set(dates.NIFTY), step: 50, lot: 65, k: 1 }, { days: m.get('BANKNIFTY'), dates: new Set(dates.BANKNIFTY), step: 100, lot: 30, k: 1.29 },
      { days: extra('SENSEX'), dates: new Set(dates.SENSEX), step: 100, lot: 20, k: 1 }, { days: extra('FINNIFTY'), dates: monthEnd, step: 50, lot: 60, k: 1.29 }, { days: extra('MIDCPNIFTY'), dates: monthEnd, step: 25, lot: 120, k: 1.4 },
    ], (d) => vix.findLast(([x]) => x < d)?.[1], model);
  },
  hero: () => [JSON.parse(fs.readFileSync(`${dir}/expiry.json`)).hero], // from expiry.py
};
for (const p of parts) {
  const rows = await run[p]();
  if (!rows.length) continue;
  const saved = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out)) : { setups: {} };
  for (const r of rows) saved.setups[r.id] = JSON.parse(JSON.stringify(r, (k, v) => (typeof v === 'number' ? Number(v.toPrecision(4)) : v)));
  fs.writeFileSync(out, JSON.stringify(saved, null, 1) + '\n');
  for (const r of rows) console.log(r.grade, r.id.padEnd(34), String(r.trades).padStart(6), ...[r, r.first, r.second].map((x) => (x.trades ? `${(x.win * 100).toFixed(0)}% avg ${(x.avg * 100).toFixed(3)} edge ${(x.edge * 100).toFixed(3)} pf ${x.pf?.toFixed(2)} t ${x.t?.toFixed(2)} |` : '-')), r.from, r.to, r.yearly ? `${(r.yearly * 100).toFixed(1)} vs ${(r.market * 100).toFixed(1)} fall ${(r.worstFall * 100).toFixed(0)}` : '');
}

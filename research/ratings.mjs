// Rates every setup on the downloaded history and writes data/ratings.json.
// Usage: node research/ratings.mjs <data folder> [day|options|swing|long|hero ...]
import fs from 'node:fs';
import zlib from 'node:zlib';
import { testDay, testOptions, testSwing, testLong, toDays } from '../lib/backtest.js';

const [dir, ...only] = process.argv.slice(2);
const parts = only.length ? only : ['day', 'options', 'swing', 'long', 'hero'];
const out = new URL('../data/ratings.json', import.meta.url);
const intraday = () => {
  const by = new Map();
  for (const f of fs.readdirSync(`${dir}/m5`).sort()) {
    const s = f.replace(/_\d+\.json$/, '');
    by.set(s, [...(by.get(s) ?? []), ...JSON.parse(fs.readFileSync(`${dir}/m5/${f}`)).data.candles]);
  }
  return new Map([...by].map(([s, c]) => [s, toDays(c)]));
};
const daily = () => JSON.parse(zlib.gunzipSync(fs.readFileSync(`${dir}/panel.json.gz`)));
const run = {
  day: () => { const m = intraday(), nifty = m.get('NIFTY'); m.delete('NIFTY'); m.delete('BANKNIFTY'); return testDay(m, nifty); },
  options: () => {
    const m = intraday(), r = JSON.parse(fs.readFileSync(`${dir}/INDIAVIX.json`)).chart.result[0];
    const vix = new Map(r.timestamp.map((t, i) => [new Date((t + 19800) * 1000).toISOString().slice(0, 10), r.indicators.quote[0].close[i]]));
    return testOptions([{ days: m.get('NIFTY'), step: 50, lot: 65, monthly: false, ivScale: 1 }, { days: m.get('BANKNIFTY'), step: 100, lot: 30, monthly: true, ivScale: 1.15 }], vix);
  },
  swing: () => testSwing(daily()),
  long: () => testLong(daily()),
  hero: () => [JSON.parse(fs.readFileSync(`${dir}/expiry.json`)).hero], // from expiry.py
};
for (const p of parts) {
  const rows = await run[p]();
  const saved = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out)) : { setups: {} };
  for (const r of rows) saved.setups[r.id] = JSON.parse(JSON.stringify(r, (k, v) => (typeof v === 'number' ? Number(v.toPrecision(4)) : v)));
  fs.writeFileSync(out, JSON.stringify(saved, null, 1) + '\n');
  for (const r of rows) console.log(r.grade, r.id.padEnd(34), String(r.trades).padStart(6), ...[r, r.first, r.second].map((x) => (x.trades ? `${(x.win * 100).toFixed(0)}% avg ${(x.avg * 100).toFixed(3)} edge ${(x.edge * 100).toFixed(3)} pf ${x.pf?.toFixed(2)} t ${x.t?.toFixed(2)} |` : '-')), r.from, r.to, r.yearly ? `${(r.yearly * 100).toFixed(1)} vs ${(r.market * 100).toFixed(1)} fall ${(r.worstFall * 100).toFixed(0)}` : '');
}

// Downloads the public data the backtests use. Usage:
//   node research/download.mjs <folder> nse|candles|busy|older
// `busy` gets twelve months of the NIFTY 200 shares outside the NIFTY 50.
// `older` gets the two indices for 2022 and 2023, into m5old/.
// Files already present are skipped, so an interrupted run can be repeated.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { parseConstituents } from '../lib/provider.js';
import { EXPIRY_ONLY } from '../lib/feeds.js';

const [dir, what] = process.argv.slice(2);
const H = { 'User-Agent': 'market-analysis/0.1' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (d) => d.toISOString().slice(0, 10);

async function save(url, file) {
  if (fs.existsSync(file)) return;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, { headers: H, signal: AbortSignal.timeout(30_000) });
      if (r.status === 404) return; // a holiday
      if (r.ok) { fs.writeFileSync(file, Buffer.from(await r.arrayBuffer())); return; }
      if (r.status === 429 || r.status === 403) await sleep(60_000);
    } catch { /* try again */ }
    await sleep(2000 * (i + 1));
  }
  console.error('gave up on', url);
}

if (what === 'nse') {
  const A = 'https://nsearchives.nseindia.com';
  const jobs = [];
  for (let d = new Date('2026-12-23'); d >= new Date('2020-01-01'); d = new Date(d - 86400000)) {
    if ([0, 6].includes(d.getUTCDay())) continue;
    const [y, m, day] = iso(d).split('-'), dmy = `${day}${m}${y}`, ymd = `${y}${m}${day}`;
    jobs.push([`${A}/products/content/sec_bhavdata_full_${dmy}.csv`, `${dir}/cm/${ymd}.csv`]);
    jobs.push([`${A}/content/nsccl/fao_participant_oi_${dmy}.csv`, `${dir}/poi/${ymd}.csv`]);
    if (ymd >= '20240708') jobs.push([`${A}/content/fo/BhavCopy_NSE_FO_0_0_0_${ymd}_F_0000.csv.zip`, `${dir}/fo/${ymd}.zip`]);
  }
  await Promise.all([0, 1, 2].map(async (w) => { for (let i = w; i < jobs.length; i += 3) { await save(...jobs[i]); await sleep(250); } }));
} else {
  const keys = parseConstituents(fs.readFileSync(new URL('../data/nifty50.csv', import.meta.url), 'utf8'));
  const all = (n) => fs.readFileSync(new URL(`../data/nifty${n}.csv`, import.meta.url), 'utf8').trim().split('\n').slice(1).map((l) => { const c = l.trim().split(','); return [c[2], c[4]]; }), top = new Set(all(50).map((x) => x[0]));
  const isin = new Map(fs.readFileSync(new URL('../data/nifty50.csv', import.meta.url), 'utf8').trim().split('\n').slice(1).map((l) => { const c = l.trim().split(','); return [c[2], c[4]]; }));
  const list = what === 'older' ? [['NIFTY', 'NSE_INDEX|Nifty 50', 'm5old'], ['BANKNIFTY', 'NSE_INDEX|Nifty Bank', 'm5old']] : what === 'busy' ? all(200).filter(([s]) => !top.has(s)).map(([s, i]) => [s, `NSE_EQ|${i}`, 'm5b']) : [['NIFTY', 'NSE_INDEX|Nifty 50'], ...keys.map((k) => { const s = k.symbol.replace('.NS', ''); return [s, `NSE_EQ|${isin.get(s)}`]; })];
  if (what === 'candles') list.push(['BANKNIFTY', 'NSE_INDEX|Nifty Bank'], ...Object.entries(EXPIRY_ONLY).map(([s, x]) => [s, x.key, 'x5']));
  // Newest first, so a partial download still covers every share.
  for (let y = what === 'older' ? 2023 : 2026, m = 12; y > ({ busy: 2025, older: 2021 }[what] ?? 2023); m === 1 ? (y--, m = 12) : m--) {
    const mm = String(m).padStart(2, '0');
    const end = y === 2026 && m === 12 ? '23' : new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (const [name, key, folder = 'm5'] of list) {
      fs.mkdirSync(`${dir}/${folder}`, { recursive: true });
      await save(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(key)}/minutes/5/${y}-${mm}-${end}/${y}-${mm}-01`, `${dir}/${folder}/${name}_${y}${mm}.json`);
      await sleep(850);
    }
  }
}
console.log('done', what);

// Checks that Zerodha's `kite` program gives this app the prices it needs:
// KITE_CLI=kite npm run kite. It asks for prices only.
import { explain } from '../lib/net.js';
import { ask, kiteOption } from '../lib/kite.js';
import * as feeds from '../lib/feeds.js';
import { ist } from '../lib/clock.js';

try {
  const today = ist().date, names = new Map([['NSE:NIFTY 50', 'NIFTY 50'], ['BSE:SENSEX', 'SENSEX']]);
  let got = await ask(names);
  for (const n of names.values()) console.log(`${n}: ${got.get(n)?.last_price ?? 'no price'}`);
  const spot = { NIFTY: got.get('NIFTY 50')?.last_price, SENSEX: got.get('SENSEX')?.last_price }, options = new Map();
  for (const s of ['NIFTY', 'SENSEX']) {
    const strike = Math.round(spot[s] / 100) * 100;
    let expiry;
    try { expiry = s === 'SENSEX' ? (await feeds.sensexOptions(today)).expiry : (await feeds.expiries(s)).find((e) => e >= today); }
    catch (e) { console.log(`Kite gave the index prices, but the ${s} expiry date could not be loaded from ${s === 'SENSEX' ? 'Upstox' : 'NSE'} (${explain(e)}). That is not a Kite problem.`); }
    if (strike && expiry) options.set(kiteOption(s, { type: 'PE', strike, expiry }), `${s} ${strike} put, ${expiry}`);
  }
  const start = Date.now(); got = await ask(options);
  let good = options.size > 0;
  for (const [name, label] of options) {
    const q = got.get(label), bid = q?.depth?.buy?.[0]?.price, ask = q?.depth?.sell?.[0]?.price;
    if (!q || !q.depth) good = false;
    console.log(`${label} (${name}): ${q ? `${q.last_price}, buyers ${bid || '-'}, sellers ${ask || '-'}` : 'no price'}`);
  }
  console.log(good ? `Kite works. The option prices took ${((Date.now() - start) / 1000).toFixed(1)} seconds, waiting included. Buyers and sellers show only while the market is open.` : 'Kite answered, but some option prices are missing.');
  process.exitCode = good ? 0 : 1;
} catch (e) { console.error(`Kite is not working: ${e.message}`); process.exitCode = 1; }

// npm run check: shows whether this computer can reach each data source, and why not.
import { explain, proxySet, proxyUsed } from '../lib/net.js';
import * as feeds from '../lib/feeds.js';
import * as provider from '../lib/provider.js';

console.log(`Node ${process.version} on ${process.platform}. Proxy setting: ${proxySet ? (proxyUsed ? 'yes, used' : 'yes, but not used by Node') : 'none'}.\n`);
const tests = {
  'Yahoo quotes': async () => (await provider.quotes(['^NSEI']))[0].price,
  'Yahoo charts': async () => (await provider.candles('RELIANCE.NS', 'daily')).candles.length,
  'Upstox prices': async () => (await feeds.today5(feeds.INDEX.NIFTY.key)).length,
  'NSE option chain': async () => (await feeds.expiries('NIFTY')).length,
  'NSE reports': async () => (await feeds.lotSizes()).NIFTY,
};
const lines = await Promise.all(Object.entries(tests).map(async ([name, job]) => {
  try { const got = await job(); return [got !== undefined, `${name}: ${got !== undefined ? 'OK' : 'answered, but with no data'}`]; }
  catch (e) { return [false, `${name}: FAILED. ${explain(e)}`]; }
}));
for (const [, text] of lines) console.log(text);
const ok = lines.every(([good]) => good);
console.log(ok ? '\nEverything is reachable.' : '\nSome sources failed. The reason is on each line.');
process.exitCode = ok ? 0 : 1;

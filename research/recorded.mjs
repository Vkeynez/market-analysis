// Tests the "return to the option's major low" rule on the real option prices the
// app saved on expiry days. Usage: node research/recorded.mjs [folder]
import { recorder } from '../lib/recorder.js';
import { BOUNCE, bounce } from '../lib/expiry.js';
import { roundTrip } from '../lib/costs.js';
import { fileURLToPath } from 'node:url';

// The app watches only the options priced nearest the best price: three a side when
// four NSE indices expire together, twelve for one, twenty for SENSEX.
const watched = (date, symbol) => (symbol === 'SENSEX' ? 20 : Math.max(1, Math.floor(12 / days.filter((d) => d.date === date && d.symbol !== 'SENSEX').length)));
const SLIP = 0.015, days = await recorder(process.argv[2] ?? fileURLToPath(new URL('../data/options', import.meta.url))).all(), out = [];
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
for (const { date, symbol, lot, index, options } of days) for (const type of ['CE', 'PE']) {
  let first = null;
  for (const [name, c] of Object.entries(options)) {
    if (!name.endsWith(type)) continue;
    const at = c.map((b) => mins(b[0])), [low, high, close] = [3, 2, 4].map((k) => c.map((b) => b[k]));
    for (let i = 31; i < c.length - 1 && at[i] < 895; i++) {
      const spot = index.c[Math.floor((at[i] - 555) / 5) - 1], p = c[i + 1][1], off = Math.abs(p - BOUNCE.best * spot);
      if (at[i] < BOUNCE.start || p < BOUNCE.from * spot || p > BOUNCE.to * spot) continue;
      const closer = Object.entries(options).filter(([k, x]) => { const q = k.endsWith(type) && x.findLast((b) => b[0] <= c[i][0])?.[4]; return q >= BOUNCE.from * spot && q <= BOUNCE.to * spot && Math.abs(q - BOUNCE.best * spot) < Math.abs(close[i] - BOUNCE.best * spot); }).length;
      const g = closer < watched(date, symbol) && bounce(low, high, close, i, 1);
      if (!g || p > 2.1 * g.near || p <= g.near) continue;
      if (!first || at[i] < first.when || (at[i] === first.when && off < first.off)) first = { when: at[i], off, name, c, at, i, g };
      break;
    }
  }
  if (!first) continue;
  const { c, at, i, g, name } = first, buy = c[i + 1][1] * (1 + SLIP), stop = g.near * BOUNCE.under, qty = Math.max(1, Math.floor(5000 / buy / lot)) * lot;
  let sell = null, k = i + 1, why = '15:15';
  for (; k < c.length && at[k] < 915; k++) { if (c[k][3] <= stop) { sell = Math.min(stop, c[k][1]); why = 'stop'; break; } if (c[k][2] >= buy * BOUNCE.target) { sell = buy * BOUNCE.target; why = 'target'; break; } }
  sell = (sell ?? c[Math.min(k, c.length - 1)][1]) * (1 - SLIP);
  const ret = (qty * (sell - buy) - roundTrip('options', qty * buy, qty * sell)) / (qty * buy);
  out.push(ret); console.log(date, symbol, name, `low ${g.major}, held ${g.near}, bought ${c[i + 1][0]} at ${buy.toFixed(2)}, sold ${c[Math.min(k, c.length - 1)][0]} at ${sell.toFixed(2)} (${why}), ${(ret * 100).toFixed(0)}%`);
}
console.log(out.length ? `${days.length} files, ${out.length} trades, ${out.filter((x) => x > 0).length} made money, average ${((out.reduce((a, b) => a + b, 0) / out.length) * 100).toFixed(0)}%` : 'No trades. Files are saved after the close on expiry days.');

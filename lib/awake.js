// Render's free plan stops a service after 15 minutes without visitors, and with it
// the paper agent and its stop losses. While there is something to look after, the app
// visits its own public address, only around market hours to spare the free hours.
import { OPEN, FNO_CLOSE } from './clock.js';

const EVERY = 10 * 60_000;
export function needed(session, { settings, positions }) {
  return session.tradingDay && session.minutes >= OPEN - 15 && session.minutes < FNO_CLOSE + 5 && (settings.on || positions.some((p) => ['intraday', 'options', 'hero'].includes(p.kind)));
}
export function stayAwake({ url, engine, paper, get = fetch }) {
  if (!url) return null;
  const visit = async () => {
    if (!needed(engine.session(), paper.s)) return false;
    try { await (await get(new URL('/health', url), { signal: AbortSignal.timeout(20_000) })).arrayBuffer(); } catch (e) { console.error('Keep awake:', e.message); }
    return true;
  };
  setInterval(visit, EVERY).unref();
  return visit;
}

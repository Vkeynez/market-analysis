import './lib/env.js';
import { explain } from './lib/net.js'; // first: it sets up the network
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as provider from './lib/provider.js';
import { QuoteHub } from './lib/hub.js';
import { createAuth, loginPage } from './lib/auth.js';
import { Engine, liveKey } from './lib/engine.js';
import { Paper } from './lib/paper.js';
import { Agent } from './lib/agent.js';
import { stayAwake } from './lib/awake.js';
import { Checker } from './lib/checker.js';
import { openStore } from './lib/store.js';
import { Sharing } from './lib/share.js';
import { ALL_SETUPS } from './lib/setups.js';
import { recorder } from './lib/recorder.js';
import { EXPIRY_SETUPS, PAIR_SETUPS, BOUNCE_SETUP } from './lib/expiry.js';
import { CONTEXT_IDEAS } from './lib/playbook.js';
import { giftNifty, nseShut, pool } from './lib/feeds.js';
import { nextTradingDay, toMs, ist, OPEN, CLOSE } from './lib/clock.js';
import { kiteQuotes, kiteName, kiteOption, kiteAll, withKite } from './lib/kite.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1'; // set 0.0.0.0 to allow other devices
const LOCAL = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
const PASSWORD = process.env.APP_PASSWORD ?? '';
if (!LOCAL && PASSWORD.length < 10) {
  console.error('Set APP_PASSWORD (at least 10 characters) before opening this app to other devices.');
  process.exit(1);
}
const auth = PASSWORD ? createAuth(PASSWORD, { secure: Boolean(process.env.RENDER) }) : null;
const MIN = 60_000;
const SYMBOL = /^[A-Z0-9^&=._-]{1,30}$/;
const MAX_SYMBOLS = 120;

const constituents = await provider.indexList(50);
// With KITE_CLI set, prices come live from the Zerodha account signed in on this computer.
// Yahoo then adds only what Kite does not have, such as the 52-week range, so it
// is asked less often. If Yahoo fails, Kite's prices still come through.
let engine = null, paper = null, sharing = null;
const kite = { on: Boolean(process.env.KITE_CLI), error: null, time: 0, failed: 0, asked: new Set(), quotes: new Map() };
const live = { on: Boolean(process.env.KITE_CLI), down: 0, time: 0, error: null }, yahoo = { time: 0, error: null, down: 0, failed: 0 }, base = new Map();
async function askYahoo(symbols) {
  try {
    const got = new Map((await provider.quotes(symbols)).map((q) => [q.symbol, q])), at = Date.now();
    // Yahoo's plain prices have no company figures, so those from before are kept.
    for (const s of symbols) { const q = got.get(s), was = base.get(s)?.q; base.set(s, { q: q ? (engine?.withHistory(q) ?? q) : was ?? null, at }); if (q && was) for (const k of ['pe', 'marketCap', 'dividendYield']) base.get(s).q[k] ??= was[k]; }
    Object.assign(yahoo, { time: at, error: null, down: 0, failed: 0 });
  } catch (e) { yahoo.error = explain(e); yahoo.down = Date.now() + Math.min(300_000, 15_000 * 2 ** yahoo.failed++); throw e; }
}
// Yahoo says its NSE prices are 15 minutes late, but they are often only seconds
// behind. The newest trade among many busy shares shows how late they really are.
function realDelay(list, open) {
  const market = (q) => (/\.BO$/.test(q.symbol) || q.symbol === '^BSESN' ? 'BSE' : /\.NS$/.test(q.symbol) || kiteName(q.symbol) ? 'NSE' : null), newest = { BSE: 0, NSE: 0 };
  for (const q of list) if (market(q)) newest[market(q)] = Math.max(newest[market(q)], q.time ?? 0);
  return open ? list.map((q) => (q.delayMin && Date.now() / 1000 - newest[market(q)] < 90 ? { ...q, delayMin: 0 } : q)) : list;
}
// maxAge: how old an answer from Yahoo may be, in ms, when Kite is not used.
async function quotes(symbols, maxAge = 2500) {
  const now = Date.now(), useKite = live.on && live.down < now, open = engine?.session().state === 'open';
  const old = symbols.filter((s) => !(now - base.get(s)?.at < (!useKite ? maxAge : open && kiteName(s) ? 45_000 : 15_000)));
  // Without Kite the hub itself waits longer after each failure.
  const asking = !old.length || (useKite && yahoo.down > now) ? null : !useKite ? askYahoo(old) : (yahoo.flight ??= askYahoo(old).finally(() => { yahoo.flight = null; }));
  if (!useKite) { await asking; return keep(realDelay(symbols.map((s) => base.get(s)?.q).filter(Boolean), open)); }
  let failed = null;
  const known = asking?.catch((e) => { failed = e; });
  try {
    // The loop below asks Kite for all of these every second; its answer is used if new.
    const named = symbols.filter(kiteName), got = Date.now() - kite.time < 4000 && named.every((s) => kite.asked.has(s)) ? new Map(named.filter((s) => kite.quotes.has(s)).map((s) => [s, kite.quotes.get(s)])) : await kiteQuotes(symbols);
    if (!got.size) throw new Error('Kite sent no prices');
    // Yahoo is waited for only when it is needed for a first answer.
    if (symbols.some((s) => !base.has(s))) await known;
    Object.assign(live, { time: Date.now(), error: null });
    const list = symbols.map((s) => base.get(s)?.q ?? (got.has(s) ? { symbol: s, name: s.replace(/\.(NS|BO)$/, '') } : null)).filter(Boolean);
    return keep(withKite(list, got).map((q) => (q.source === 'Kite' ? { ...q, marketState: open ? 'REGULAR' : 'CLOSED' } : q)));
  } catch (e) {
    live.down = Date.now() + 60_000; live.error = e.message; console.error('Kite:', e.message);
    await known; if (failed) throw failed;
    return keep(realDelay(symbols.map((s) => base.get(s)?.q).filter(Boolean), open));
  }
}
// Yahoo's plain prices lack the day's opening price. It is asked for by itself, for the
// swing calls to be bought today, kept for the day, and after a failure not asked again for 30 seconds.
const opens = new Map(); // symbol -> { date, open, at }
async function findOpens(symbols) {
  const { date, minutes } = engine.session(), known = (s) => { const x = opens.get(s); return x?.date === date && (x.open != null || Date.now() - x.at < 30_000); };
  if (minutes < OPEN) return;
  await pool([...new Set(symbols)].filter((s) => !known(s)), 4, async (s) => {
    opens.set(s, { date, open: null, at: Date.now() });
    const x = await provider.openOf(s); if (x?.date === date) opens.set(s, { date, open: x.open, at: Date.now() });
  }).catch((e) => console.error('Opening prices:', explain(e)));
}
function withOpen(q) { const x = q.open == null && q.time ? opens.get(q.symbol) : null; return x?.open != null && x.date === ist(q.time * 1000).date ? { ...q, open: x.open } : q; }
function keep(all) { const list = all.map(withOpen); for (const q of list) engine?.prices.set(q.symbol, q); paper?.touchShares(engine.prices); return list; }
const heldShares = () => [...(paper?.s.positions ?? []).filter((p) => !p.option).map((p) => p.symbol), ...(sharing?.symbols() ?? [])];
const hub = new QuoteHub({
  // Shares held in the paper account, and in those shared by others, are asked for in the same request.
  fetchQuotes: (symbols) => quotes([...new Set([...symbols, ...heldShares()])]),
  pace: (world) => (engine?.session().state !== 'open' ? (world ? 15_000 : null) : live.on && live.down < Date.now() ? 1500 : provider.plain() ? 6000 : 3000), // the plain prices take five times as many requests
  baseSymbols: [...provider.INDICES, ...provider.SECTORS, ...constituents].map((s) => s.symbol),
});

// ---- trading calls, paper account and the two agents ----
const store = await openStore();
const ratings = JSON.parse(await readFile(join(ROOT, 'data/ratings.json'), 'utf8'));
engine = new Engine({ quotes: provider.quotes, openOf: provider.openOf, fiveMinutes: provider.fiveMinutes, shares: constituents, universe: await provider.indexList(200), ratings, store, recorder: process.env.RENDER ? null : recorder(join(ROOT, 'data/options')) });
paper = new Paper(store, engine, { quote: async (symbols, toBuy = []) => {
  const list = await quotes([...new Set(symbols)], 8000), lack = list.filter((q) => q.open == null && toBuy.includes(q.symbol) && ist(q.time * 1000).date === engine.session().date).map((q) => q.symbol);
  if (lack.length) await findOpens(lack);
  return Object.fromEntries(list.map(withOpen).map((q) => [q.symbol, { price: q.price, open: q.open, time: q.time * 1000 }]));
} });
const agent = await Agent.create({ engine, paper, ratings });
const checker = new Checker({ engine, store, vix: async () => new Map((await provider.candles('^INDIAVIX', 'daily')).candles.map((c) => [new Date((c.time + 19800) * 1000).toISOString().slice(0, 10), c.close])) });
paper.others = sharing = new Sharing({ dir: ROOT, store, paper, engine, hosted: Boolean(process.env.RENDER) });
sharing.setup(); // notes which version of the code is running
engine.held = () => paper.s.positions;
engine.start();
stayAwake({ url: process.env.RENDER_EXTERNAL_URL, engine, paper });
// With Kite signed in, one request a second brings the prices of everything on the
// page and in the account. A new signal or a reached exit is acted on at once.
if (kite.on) (async function follow() {
  let wait = 0;
  if (engine.session().state === 'open') {
    const options = [...paper.s.positions, ...engine.calls.hero.calls.filter((c) => c.status === 'open'), ...engine.watched(), ...engine.calls.options.filter((c) => c.status === 'open')].filter((p) => p.option);
    const seen = [...hub.clients].flatMap((c) => [...c.symbols]), symbols = [...new Set([...seen, ...heldShares(), ...(Date.now() - engine.seen < 5 * MIN ? engine.wanted() : [])])].filter(kiteName);
    if (options.length || symbols.length) try {
      const got = await kiteAll(symbols, new Map(options.map((p) => [kiteOption(p.symbol, p.option), liveKey(p.symbol, p.option)])));
      if (!got.quotes.size && !got.options.size) throw new Error('Kite sent no prices');
      for (const [k, q] of got.options) engine.live.set(k, q);
      const back = Boolean(kite.error);
      Object.assign(kite, { error: null, time: Date.now(), failed: 0, asked: new Set(symbols), quotes: got.quotes }); Object.assign(live, { error: null, down: 0, time: Date.now() });
      if (back && hub.clients.size) hub.poll();
      paper.touch();
      keep(withKite([...got.quotes.keys()].map((s) => base.get(s)?.q ?? { symbol: s, name: s.replace(/\.(NS|BO)$/, '') }), got.quotes));
      await paper.sellLive();
      if (engine.quick()) agent.run().catch((e) => console.error('Agent:', e.message));
    } catch (e) {
      if (kite.error !== e.message) console.error('Kite:', e.message);
      kite.error = live.error = e.message; kite.failed++;
      // Signing in again needs no restart: it is tried every 15 seconds.
      if (kite.failed > 2 || /session|login|sign/i.test(e.message)) { live.down = Date.now() + 20_000; wait = 15_000; } else wait = 2000;
    }
  }
  setTimeout(follow, wait || 200);
})();
// Shares with an open call are followed too, so their cards show the price now.
(async function follow() {
  const list = engine.wanted();
  if (!(Date.now() - kite.time < 5000) && list.length && engine.session().state === 'open' && Date.now() - engine.seen < 5 * MIN) {
    if (provider.plain()) await findOpens(engine.calls.swing.filter((c) => c.status === 'new' && !c.extra).map((c) => c.symbol));
    await quotes(list).catch(() => {});
  }
  setTimeout(follow, 60_000);
})();
(async function work() {
  if (store.broken && await store.connect()) { paper.load(); checker.load(); }
  engine.keepOn = paper.s.settings.on || paper.s.positions.length > 0;
  await agent.run().catch((e) => console.error('Agent:', e.message));
  if (checker.due()) checker.run();
  setTimeout(work, 10_000);
})();
const paperView = () => ({ ...paper.view(), mode: agent.mode, hasClaude: Boolean(agent.client), usage: agent.usage, kite: { on: kite.on, error: kite.error, live: Date.now() - kite.time < 15_000 }, now: Date.now(), reasons: agent.reasons(), shared: sharing.view() });

// Shares one upstream request between callers and keeps the answer for ttl.
const cache = new Map();
function cached(key, ttlMs, load) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = load();
  cache.delete(key);
  cache.set(key, { value, until: Date.now() + ttlMs });
  value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}

class BadRequest extends Error {}
class Refused extends Error {}
function symbolParam(url) {
  const s = url.searchParams.get('symbol') ?? '';
  if (!SYMBOL.test(s)) throw new BadRequest('Unknown symbol');
  return s;
}

const api = {
  '/api/config': async () => ({ indices: provider.INDICES, sectors: provider.SECTORS, nifty50: constituents, world: provider.WORLD, worldStrip: provider.WORLD_STRIP }),
  '/api/status': async () => { if (!engine.holidays.size) await engine.loadHolidays(); return status(); },
  '/api/gift': () => cached('gift', MIN, giftNifty),
  '/api/chart': async (url) => {
    const symbol = symbolParam(url);
    const range = url.searchParams.get('range') ?? '';
    if (!provider.isRange(range)) throw new BadRequest('Unknown range');
    const ttl = { '1d': 20_000, '5d': MIN, '1mo': MIN, daily: MIN }[range] ?? 30 * MIN;
    return cached(`chart ${symbol} ${range}`, ttl, () => provider.candles(symbol, range));
  },
  '/api/fundamentals': async (url) => {
    const symbol = symbolParam(url);
    return cached(`fund ${symbol}`, 360 * MIN, () => provider.fundamentals(symbol));
  },
  '/api/search': async (url) => {
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 60);
    return q ? cached(`search ${q}`, 60 * MIN, () => provider.search(q)) : [];
  },
  '/api/news': () => cached('news', 5 * MIN, provider.news),
  '/api/calls': async () => { engine.watch(); return engine.snapshot(); },
  '/api/smc': async (url) => { const kind = url.searchParams.get('kind'); if (!['intraday', 'options', 'swing'].includes(kind)) throw new BadRequest('Unknown kind'); return engine.smc(kind); },
  '/api/paper': async () => paperView(),
  '/api/shared': async (url) => { await sharing.sync(url.searchParams.has('refresh') ? 2000 : undefined); return paperView(); },
  '/api/ratings': async () => ({ setups: [...ALL_SETUPS, ...EXPIRY_SETUPS, ...PAIR_SETUPS, BOUNCE_SETUP].map(({ rule, score, ...s }) => ({ ...s, rating: ratings.setups[s.id] ?? null })), hero: ratings.setups['hero:cheap'], ideas: CONTEXT_IDEAS, check: checker.view(), record: paper.record() }),
};
// Whether the Indian market is open, and where the data on the page comes from.
function status() {
  const s = engine.session(), day = s.state === 'before' ? s.date : nextTradingDay(s.date, engine.holidays), at = (symbol) => engine.fetched.get(symbol) ?? null, p = engine.problems;
  const newest = [...engine.chains.values()].filter((c) => c.symbol !== 'SENSEX').sort((a, b) => b.fetched - a.fetched)[0], swap = newest ? newest.from === 'Upstox' : nseShut();
  const chain = Math.max(0, ...[...engine.chains.values()].filter((c) => c.symbol !== 'SENSEX').map((c) => c.fetched)) || null, bad = (...names) => names.map((n) => p[n]).find(Boolean) ?? null;
  return {
    now: Date.now(), india: { state: s.state, holiday: !s.tradingDay && engine.holidays.has(s.date), known: engine.holidays.size > 0, closes: toMs(s.date, CLOSE), opens: toMs(day, OPEN) },
    sources: [
      { id: 'kite', name: 'Kite', on: live.on, time: live.time || null, error: live.on ? live.error : null, gives: 'Share and index prices, and options on expiry days' },
      { id: 'yahoo', name: 'Yahoo Finance', on: true, time: yahoo.time || null, error: yahoo.error, gives: `${provider.plain() ? 'Yahoo gives this network fewer figures, so company figures such as P/E can be missing. ' : ''}${live.on && !live.error ? '' : 'Share and index prices, usually a few seconds late. '}Charts, daily history, company figures and world markets` },
      { id: 'upstox', name: 'Upstox', on: true, time: at('NIFTY'), error: bad('Prices', 'Earlier prices'), gives: `The 5-minute prices that the trading calls are worked out from${swap ? ', and in place of NSE the option chain, expiry dates, lot sizes and holidays' : ''}` },
      { id: 'nse', name: 'NSE', on: true, time: swap ? null : chain, error: swap ? 'NSE does not answer this network, so option prices come from Upstox. The daily figures of institutions and share futures, and GIFT Nifty, are not available here.' : bad('Option chain', 'Market reports'), gives: 'Option chain, institutions, holidays and GIFT Nifty' },
    ],
  };
}
const done = (r) => { if (r?.ok === false) throw new Refused(r.error); return paperView(); };
const actions = {
  '/api/paper/settings': async (b) => done(await paper.settings(b)),
  '/api/paper/trade': async (b) => {
    const call = engine.list().find((c) => c.id === b.call);
    return done(call ? await paper.open(call, { by: 'you', reason: 'You chose this call' }) : { ok: false, error: 'This call is no longer on the list.' });
  },
  '/api/paper/close': async (b) => done(await paper.closeNow(String(b.id))),
  '/api/paper/reset': async () => done(await paper.reset()),
  '/api/usage/balance': async (b) => { const r = agent.setBalance(b.amount); if (r.ok) await r.saved; return done(r); },
  '/api/share': async (b) => { const r = await sharing.push(b.name); if (r.ok) await sharing.sync(0); return done(r); },
  '/api/ratings/check': async () => { checker.run(); return checker.view(); },
};

function stream(url, req, res) {
  const symbols = (url.searchParams.get('symbols') ?? '').split(',').filter((s) => SYMBOL.test(s)).slice(0, MAX_SYMBOLS);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
  res.write('retry: 3000\n\n');
  const remove = hub.add((event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`), symbols);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { clearInterval(ping); remove(); });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const MOUNTS = [
  ['/vendor/charts/', 'node_modules/lightweight-charts/dist/'],
  ['/lib/analysis.js', 'lib/analysis.js'],
  ['/', 'public/'],
];
async function serveStatic(pathname, res) {
  const path = pathname === '/' ? '/index.html' : pathname;
  const [prefix, dir] = MOUNTS.find(([p]) => path.startsWith(p));
  const base = join(ROOT, dir);
  const file = normalize(join(base, path.slice(prefix.length)));
  const inside = file === base || file.startsWith(base.endsWith(sep) ? base : base + sep);
  const body = inside && TYPES[extname(file)] ? await readFile(file).catch(() => null) : null;
  if (!body) return sendJson(res, 404, { error: 'Not found' });
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)], 'Cache-Control': path.startsWith('/vendor/') ? 'max-age=86400' : 'no-cache' });
  res.end(body);
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1000) throw new BadRequest('Too much data');
  }
  return body;
}
// On Render every visitor arrives through its proxy, which names the real address.
const visitor = (req) => (process.env.RENDER && (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']?.split(',').at(-1).trim())) || req.socket.remoteAddress;
async function login(req, res) {
  const body = await readBody(req);
  const { result, cookie } = auth.login(new URLSearchParams(body).get('password') ?? '', visitor(req));
  if (result === 'ok') { res.writeHead(303, { Location: '/', 'Set-Cookie': cookie }).end(); return; }
  sendLogin(res, result === 'wait' ? 429 : 401, result === 'wait' ? 'Too many attempts. Try again in 15 minutes.' : 'That password is not right.');
}
function sendLogin(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(loginPage(message));
}

const web = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'");
  try {
    const path = req.url.split('?')[0];
    if (path === '/health') return sendJson(res, 200, { ok: true });
    // Without a password, answer only this computer's own names, so another
    // website cannot reach the app by pointing its name here.
    if (LOCAL && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '')) return sendJson(res, 403, { error: 'Open this page as localhost.' });
    if (auth) {
      if (path === '/login' && req.method === 'POST') return await login(req, res);
      if (!auth.allowed(req.headers.cookie)) return path.startsWith('/api/') ? sendJson(res, 401, { error: 'Sign in again.' }) : sendLogin(res, 200);
    }
    if (req.method === 'POST' && Object.hasOwn(actions, path)) {
      // Browsers cannot send JSON to another site without asking first, so this
      // stops other websites from using the account.
      if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new BadRequest('Expected JSON');
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { throw e instanceof BadRequest ? e : new BadRequest('Not valid JSON'); }
      if (!body || typeof body !== 'object') throw new BadRequest('Expected an object');
      return sendJson(res, 200, await actions[path](body));
    }
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Not supported' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/stream') return stream(url, req, res);
    if (Object.hasOwn(api, url.pathname)) return sendJson(res, 200, await api[url.pathname](url));
    await serveStatic(decodeURIComponent(url.pathname), res);
  } catch (e) {
    if (e instanceof Refused) return sendJson(res, 409, { error: e.message });
    if (e instanceof BadRequest || e instanceof URIError) return sendJson(res, 400, { error: e.message });
    console.error(req.url, explain(e));
    sendJson(res, 502, { error: 'The data source did not answer. Try again in a minute.' });
  }
});
// Render's proxy keeps its connections to the app open. By default Node closes them after
// 5 seconds, and a request sent at that moment ends in a 502 error.
web.keepAliveTimeout = 120_000; web.headersTimeout = 125_000;
web.listen(PORT, HOST, () => {
  console.log(`Market analysis: http://${['0.0.0.0', '::'].includes(HOST) ? 'localhost' : HOST}:${PORT}`);
  if (LOCAL || process.env.RENDER) return;
  for (const a of Object.values(networkInterfaces()).flat()) if (a.family === 'IPv4' && !a.internal) console.log(`On a phone on the same Wi-Fi: http://${a.address}:${PORT}`);
});

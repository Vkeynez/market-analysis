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
import { Checker } from './lib/checker.js';
import { openStore } from './lib/store.js';
import { ALL_SETUPS } from './lib/setups.js';
import { recorder } from './lib/recorder.js';
import { EXPIRY_SETUPS, PAIR_SETUPS, BOUNCE_SETUP } from './lib/expiry.js';
import { CONTEXT_IDEAS } from './lib/playbook.js';
import { kiteQuotes, kiteOption, kiteOptions, withKite } from './lib/kite.js';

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
const SYMBOL = /^[A-Z0-9^&=._-]{1,30}$/;
const MAX_SYMBOLS = 60;

const constituents = await provider.indexList(50);
// With KITE_CLI set, prices come live from the Zerodha account signed in on this computer.
let kiteDown = 0;
async function quotes(symbols) {
  const list = await provider.quotes(symbols);
  if (!process.env.KITE_CLI || kiteDown > Date.now()) return list;
  try { return withKite(list, await kiteQuotes(symbols)); }
  catch (e) { kiteDown = Date.now() + 60_000; console.error('Kite:', e.message); return list; }
}
const hub = new QuoteHub({
  fetchQuotes: quotes,
  baseSymbols: [...provider.INDICES, ...provider.SECTORS, ...constituents].map((s) => s.symbol),
});

// ---- trading calls, paper account and the two agents ----
const store = await openStore();
const ratings = JSON.parse(await readFile(join(ROOT, 'data/ratings.json'), 'utf8'));
const engine = new Engine({ shares: constituents, universe: await provider.indexList(200), ratings, store, recorder: process.env.DATABASE_URL ? null : recorder(join(ROOT, 'data/options')) });
const paper = new Paper(store, engine, { quote: async (symbols) => Object.fromEntries((await quotes([...new Set(symbols)])).map((q) => [q.symbol, { price: q.price, open: q.open, time: q.time * 1000 }])) });
const agent = await Agent.create({ engine, paper, ratings });
const checker = new Checker({ engine, store, vix: async () => new Map((await provider.candles('^INDIAVIX', 'daily')).candles.map((c) => [new Date((c.time + 19800) * 1000).toISOString().slice(0, 10), c.close])) });
engine.held = () => paper.s.positions;
engine.start();
// Live prices for the options being held, shown or close to a signal, when Kite is
// signed in here. A new signal or a reached exit is acted on at once.
const kite = { on: Boolean(process.env.KITE_CLI), error: null, time: 0, failed: 0 };
if (kite.on) (async function follow() {
  const began = Date.now(); let wait = 2000;
  const open = [...paper.s.positions, ...engine.calls.hero.calls.filter((c) => c.status === 'open'), ...engine.watched()].filter((p) => p.option);
  if (open.length && engine.session().state === 'open') {
    try {
      for (const [k, q] of await kiteOptions(new Map(open.map((p) => [kiteOption(p.symbol, p.option), liveKey(p.symbol, p.option)])))) engine.live.set(k, q);
      Object.assign(kite, { error: null, time: Date.now(), failed: 0 }); paper.touch();
      await paper.sellLive();
      if (engine.quick()) agent.run().catch((e) => console.error('Agent:', e.message));
    } catch (e) {
      if (kite.error !== e.message) console.error('Kite options:', e.message);
      kite.error = e.message; wait = ++kite.failed > 3 ? 60_000 : 5000;
    }
  }
  setTimeout(follow, Math.max(200, wait - (Date.now() - began)));
})();
(async function work() {
  if (store.broken && await store.connect()) { paper.load(); checker.load(); }
  engine.keepOn = paper.s.settings.on || paper.s.positions.length > 0;
  await agent.run().catch((e) => console.error('Agent:', e.message));
  if (checker.due()) checker.run();
  setTimeout(work, 10_000);
})();
const paperView = () => ({ ...paper.view(), mode: agent.mode, kite: { on: kite.on, error: kite.error, live: Date.now() - kite.time < 15_000 } });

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

const MIN = 60_000;
const api = {
  '/api/config': async () => ({ indices: provider.INDICES, sectors: provider.SECTORS, nifty50: constituents }),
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
  '/api/paper': async () => paperView(),
  '/api/ratings': async () => ({ setups: [...ALL_SETUPS, ...EXPIRY_SETUPS, ...PAIR_SETUPS, BOUNCE_SETUP].map(({ rule, score, ...s }) => ({ ...s, rating: ratings.setups[s.id] ?? null })), hero: ratings.setups['hero:cheap'], ideas: CONTEXT_IDEAS, check: checker.view(), record: paper.record() }),
};
const done = (r) => { if (r?.ok === false) throw new Refused(r.error); return paperView(); };
const actions = {
  '/api/paper/settings': async (b) => done(await paper.settings(b)),
  '/api/paper/trade': async (b) => {
    const call = engine.list().find((c) => c.id === b.call);
    return done(call ? await paper.open(call, { by: 'you', reason: 'You chose this call' }) : { ok: false, error: 'This call is no longer on the list.' });
  },
  '/api/paper/close': async (b) => done(await paper.closeNow(String(b.id))),
  '/api/paper/reset': async () => done(await paper.reset()),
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
  ['/vendor/font/', 'node_modules/@fontsource-variable/ibm-plex-sans/'],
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

createServer(async (req, res) => {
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
}).listen(PORT, HOST, () => {
  console.log(`Market analysis: http://${['0.0.0.0', '::'].includes(HOST) ? 'localhost' : HOST}:${PORT}`);
  if (LOCAL || process.env.RENDER) return;
  for (const a of Object.values(networkInterfaces()).flat()) if (a.family === 'IPv4' && !a.internal) console.log(`On a phone on the same Wi-Fi: http://${a.address}:${PORT}`);
});

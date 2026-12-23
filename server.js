import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as provider from './lib/provider.js';
import { QuoteHub } from './lib/hub.js';
import { createAuth, loginPage } from './lib/auth.js';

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

const constituents = await provider.nifty50();
const hub = new QuoteHub({
  fetchQuotes: provider.quotes,
  baseSymbols: [...provider.INDICES, ...provider.SECTORS, ...constituents].map((s) => s.symbol),
});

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

async function login(req, res) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1000) { res.writeHead(413).end(); return; }
  }
  const { result, cookie } = auth.login(new URLSearchParams(body).get('password') ?? '');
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
    if (auth) {
      if (path === '/login' && req.method === 'POST') return await login(req, res);
      if (!auth.allowed(req.headers.cookie)) return path.startsWith('/api/') ? sendJson(res, 401, { error: 'Sign in again.' }) : sendLogin(res, 200);
    }
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Only GET is supported' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/stream') return stream(url, req, res);
    if (Object.hasOwn(api, url.pathname)) return sendJson(res, 200, await api[url.pathname](url));
    await serveStatic(decodeURIComponent(url.pathname), res);
  } catch (e) {
    if (e instanceof BadRequest || e instanceof URIError) return sendJson(res, 400, { error: e.message });
    console.error(req.url, e.message);
    sendJson(res, 502, { error: 'The data source did not answer. Try again in a minute.' });
  }
}).listen(PORT, HOST, () => console.log(`Market analysis: http://${HOST}:${PORT}`));

import { $, el, get, num, signed, pct, tone, clock, day, code, store, pairs, fill } from '/dom.js';
import { tile, go } from '/home.js';
import { startLive, setLive, market } from '/live.js';
import { startPulse, switchPulse, pick, setQuotes, load as loadPulse, loadDays } from '/pulse.js';
import { heatmap } from '/pictures.js';
import { sma, rsi, vwap, istDate, technicals, fundamentalsView, annualReturn, positionSize } from '/lib/analysis.js';

const LC = window.LightweightCharts;
const IST = 'Asia/Kolkata';
const crore = (v) => (v == null ? '–' : v >= 1e12 ? `₹${num(v / 1e12)} lakh cr` : `₹${num(v / 1e7, 0)} cr`);
const lots = (v) => (v == null ? '–' : v >= 1e7 ? `${num(v / 1e7)} cr` : v >= 1e5 ? `${num(v / 1e5)} lakh` : num(v, 0));

// ---- state ---------------------------------------------------------------
const RANGES = [['1d', '1D'], ['5d', '5D'], ['1mo', '1M'], ['6mo', '6M'], ['1y', '1Y'], ['5y', '5Y'], ['10y', '10Y']];
const config = await get('/api/config').catch(() => null);
if (!config) {
  $('status').textContent = 'The server did not answer. Reload to try again.';
  throw new Error('No config');
}
const names = new Map([...config.world.flatMap((g) => g.items), ...config.indices, ...config.sectors, ...config.nifty50].map((x) => [x.symbol, x.name]));
const quotes = new Map();
let watch = store.get('watchlist', ['RELIANCE.NS', 'HDFCBANK.NS', 'TCS.NS', 'INFY.NS', 'SBIN.NS', 'ITC.NS'].map((symbol) => ({ symbol, name: names.get(symbol) ?? code(symbol) })));
let current = store.get('symbol', 'RELIANCE.NS');
let range = store.get('range', '1y');
let daily = null, longTerm = null, funds = null, chartData = null;
let sizeFor = null, problem = null;
for (const w of watch) names.set(w.symbol, names.get(w.symbol) ?? w.name);

const nameOf = (s) => names.get(s) ?? quotes.get(s)?.name ?? code(s);
const isShare = () => ['EQUITY', 'ETF'].includes(quotes.get(current)?.type) || /\.(NS|BO)$/.test(current) && !/^NIFTY_/.test(current);
const nifty = () => quotes.get('^NSEI');
const isOpen = () => nifty()?.marketState === 'REGULAR' && Date.now() / 1000 - nifty().time < 45 * 60;

// ---- quote stream --------------------------------------------------------
let source, listening, retry, waitSec = 5;
function connect() {
  const extra = [...new Set([current, ...watch.map((w) => w.symbol), ...(market === 'world' ? config.world.flatMap((g) => g.items.map((x) => x.symbol)) : [])])].sort().join(',');
  if (extra === listening && source?.readyState !== 2) return;
  listening = extra;
  source?.close();
  source = new EventSource(`/api/stream?${new URLSearchParams({ symbols: extra })}`);
  source.addEventListener('quotes', (e) => {
    problem = null; waitSec = 5;
    for (const q of JSON.parse(e.data)) quotes.set(q.symbol, q);
    renderQuotes();
  });
  source.addEventListener('problem', (e) => {
    const { message, retryInSec } = JSON.parse(e.data);
    problem = `Prices are not updating. ${message} Trying again in ${retryInSec} seconds.`;
    renderStatus();
  });
  source.onerror = () => {
    problem = 'Lost the connection to the server. Reconnecting…'; renderStatus();
    // The browser retries a dropped connection itself, but not a refused one.
    if (source.readyState !== EventSource.CLOSED) return;
    clearTimeout(retry); retry = setTimeout(reconnect, waitSec * 1000); waitSec = Math.min(waitSec * 2, 60);
  };
}
async function reconnect() {
  if (source?.readyState !== EventSource.CLOSED) return;
  clearTimeout(retry);
  const e = await get('/api/config').catch((x) => x);
  if (e.status === 401) location.reload(); // shows the sign-in page
  else connect();
}
addEventListener('online', reconnect);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { reconnect(); loadDays(); loadPulse(true); } });

function renderStatus() {
  $('problem').hidden = !problem;
  if ($('problem').textContent !== (problem ?? '')) $('problem').textContent = problem ?? '';
  setLive(quotes);
}

function renderQuotes() {
  renderStatus(); setQuotes(quotes); renderWatch(); renderHead(); renderTech(); renderInvest(); renderScan(); renderSectors(); renderTiles();
}

function renderWatch() {
  if (!watch.length) return fill($('watchlist'), [el('li', { class: 'dim', style: { padding: '0 20px' } }, 'Search for a share, open it, then choose Add to watchlist.')]);
  fill($('watchlist'), watch.map(({ symbol }) => {
    const q = quotes.get(symbol);
    return el('li', { class: symbol === current ? 'on' : null },
      el('button', { class: 'pick', type: 'button', 'data-key': symbol, 'aria-current': symbol === current ? 'true' : null, onclick: () => select(symbol) },
        el('b', {}, code(symbol)), el('span', { class: 'r' }, num(q?.price)),
        el('small', { class: 'dim' }, nameOf(symbol)), el('small', { class: `r ${tone(q?.change)}` }, pct(q?.changePct))),
      el('button', { class: 'del', type: 'button', 'data-key': `x${symbol}`, 'aria-label': `Remove ${nameOf(symbol)} from watchlist`, title: 'Remove', onclick: () => toggleWatch(symbol) }, '×'));
  }));
}
function toggleWatch(symbol) {
  const had = watch.some((w) => w.symbol === symbol);
  watch = had ? watch.filter((w) => w.symbol !== symbol) : [...watch, { symbol, name: nameOf(symbol) }].slice(-50);
  store.set('watchlist', watch);
  renderWatch(); renderHead(); connect();
}

function renderHead() {
  const q = quotes.get(current);
  $('name').textContent = nameOf(current);
  document.title = q?.price != null ? `${code(current)} ${num(q.price)} (${pct(q.changePct)})` : 'Indian market analysis';
  $('code').textContent = [isShare() ? code(current) : null, current.endsWith('.BO') ? 'BSE' : isShare() ? 'NSE' : null, funds?.industry].filter(Boolean).join(' · ');
  const on = watch.some((w) => w.symbol === current);
  $('star').textContent = on ? 'Remove from watchlist' : 'Add to watchlist';
  $('star').setAttribute('aria-pressed', on);
  $('price').replaceChildren(el('b', {}, num(q?.price)), el('span', { class: tone(q?.change) }, `${signed(q?.change)} (${pct(q?.changePct)})`));
  const cells = [['Open', num(q?.open)], ['High', num(q?.high)], ['Low', num(q?.low)], ['Prev. close', num(q?.prevClose)]];
  if (q?.volume) cells.push(['Volume', lots(q.volume)]);
  $('day').replaceChildren(...pairs(cells).children);
}

// ---- chart ---------------------------------------------------------------
const css = (name) => { // resolves light-dark() to a colour the canvas can use
  const probe = el('i', { style: { color: `var(${name})` } });
  document.body.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c;
};
const faded = (rgb, a) => rgb.replace(/^rgb\((.*)\)$/, `rgba($1, ${a})`);
let chart, shown = [];
const isIntraday = (r) => ['1d', '5d', '1mo'].includes(r);
// The library draws times as UTC, so intraday bars are moved to IST by hand.
const chartTime = (sec) => (isIntraday(range) ? sec + 19800 : istDate(sec));

function overlays(candles) {
  const closes = candles.map((c) => c.close);
  if (range === '1d' || range === '5d') {
    const v = vwap(candles);
    return v.some((x) => x != null) ? [['VWAP', '--s1', v]] : [];
  }
  if (range === '6mo' || range === '1y') return [['20-day avg', '--s1', sma(closes, 20)], ['50-day avg', '--s2', sma(closes, 50)], ['200-day avg', '--s3', sma(closes, 200)]];
  return [];
}

function drawChart(keepView) {
  const view = keepView ? chart?.timeScale().getVisibleLogicalRange() : null;
  chart?.remove(); chart = null; shown = [];
  $('legend').replaceChildren();
  if (!chartData) return;
  const candles = chartData;
  if (!candles.length) { $('chart-note').textContent = 'There are no prices for this range.'; return; }
  const [ink, dim, line, up, down] = ['--ink', '--dim', '--line', '--up', '--down'].map(css);
  chart = LC.createChart($('chart'), {
    autoSize: true,
    layout: { background: { color: 'transparent' }, textColor: dim, fontFamily: getComputedStyle(document.body).fontFamily, fontSize: 12, panes: { separatorColor: line } },
    grid: { vertLines: { visible: false }, horzLines: { color: faded(line, 0.6) } },
    rightPriceScale: { borderColor: line },
    timeScale: { borderColor: line, timeVisible: isIntraday(range), secondsVisible: false },
    crosshair: { mode: LC.CrosshairMode.Normal },
    handleScroll: { vertTouchDrag: false, mouseWheel: false },
    handleScale: { mouseWheel: false },
    localization: { locale: 'en-IN' },
  });
  const time = candles.map((c) => chartTime(c.time));
  const price = chart.addSeries(LC.CandlestickSeries, { upColor: up, borderUpColor: up, wickUpColor: up, downColor: down, borderDownColor: down, wickDownColor: down, priceLineColor: dim, priceFormat: { type: 'custom', formatter: (p) => num(p), minMove: 0.01 } });
  price.setData(candles.map((c, i) => ({ ...c, time: time[i] })));
  for (const [label, colour, values] of overlays(candles)) {
    const s = chart.addSeries(LC.LineSeries, { color: css(colour), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    s.setData(values.flatMap((value, i) => (value == null ? [] : [{ time: time[i], value }])));
    shown.push({ label, colour, values });
  }
  let pane = 1;
  if (candles.some((c) => c.volume)) {
    const s = chart.addSeries(LC.HistogramSeries, { priceFormat: { type: 'custom', formatter: lots, minMove: 1 }, priceLineVisible: false, lastValueVisible: false }, pane++);
    s.setData(candles.map((c, i) => ({ time: time[i], value: c.volume, color: faded(c.close >= c.open ? up : down, 0.5) })));
    s.priceScale().applyOptions({ scaleMargins: { top: 0.15, bottom: 0 } });
  }
  const r = rsi(candles.map((c) => c.close));
  if (r.some((v) => v != null)) {
    const s = chart.addSeries(LC.LineSeries, { color: ink, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'custom', formatter: (v) => v.toFixed(0), minMove: 1 }, autoscaleInfoProvider: () => ({ priceRange: { minValue: 10, maxValue: 90 } }) }, pane++);
    s.setData(r.flatMap((value, i) => (value == null ? [] : [{ time: time[i], value }])));
    for (const level of [30, 70]) s.createPriceLine({ price: level, color: dim, lineWidth: 1, lineStyle: LC.LineStyle.Solid, axisLabelVisible: false, title: '' });
    shown.push({ label: 'RSI (14)', colour: '--ink', values: r, digits: 0 });
  }
  chart.panes().forEach((p, i) => p.setStretchFactor(i ? 1 : 4));
  const span = { '6mo': 182, '1y': 365 }[range];
  if (view) chart.timeScale().setVisibleLogicalRange(view);
  else if (span) {
    const from = candles.findIndex((c) => c.time >= candles.at(-1).time - span * 86400);
    chart.timeScale().setVisibleLogicalRange({ from, to: candles.length + 1 });
  } else chart.timeScale().fitContent();
  const at = (i) => {
    const c = candles[i];
    const when = isIntraday(range) ? `${day(c.time)}, ${clock(c.time)}` : new Date(c.time * 1000).toLocaleDateString('en-IN', { timeZone: IST, day: 'numeric', month: 'short', year: 'numeric' });
    $('legend').replaceChildren(
      el('span', {}, when), el('span', {}, `O ${num(c.open)}  H ${num(c.high)}  L ${num(c.low)}  C ${num(c.close)}`),
      ...shown.map((s) => el('span', {}, el('i', { style: { background: `var(${s.colour})` } }), `${s.label} ${num(s.values[i], s.digits ?? 2)}`)));
  };
  const index = new Map(time.map((t, i) => [t, i]));
  chart.subscribeCrosshairMove((p) => at(index.get(p.time) ?? candles.length - 1));
  at(candles.length - 1);
  $('chart-note').textContent = `${{ '1d': '2-minute', '5d': '15-minute', '1mo': 'Hourly', '5y': 'Weekly', '10y': 'Monthly' }[range] ?? 'Daily'} candles. Green closed above its open, red below. Lower panels: ${pane === 3 ? 'volume and RSI' : 'RSI, with lines at 30 and 70'}.`;
}

// `symbol` guards: an answer for a share the user has already left is ignored.
async function loadChart({ quiet = false } = {}) {
  const [symbol, asked] = [current, range];
  if (!quiet) { chartData = null; drawChart(); $('chart-note').textContent = 'Loading chart…'; }
  try {
    const { candles } = await get('/api/chart', { symbol, range: ['6mo', '1y'].includes(asked) ? 'daily' : asked });
    if (symbol !== current || asked !== range) return;
    chartData = candles;
    drawChart(quiet);
  } catch (e) {
    if (symbol === current && asked === range && !quiet) $('chart-note').textContent = `Could not load the chart. ${e.message}`;
  }
}
async function loadAnalysis({ quiet = false } = {}) {
  const symbol = current;
  if (!quiet) { daily = longTerm = funds = null; }
  const part = async (promise, set) => {
    const v = await promise.catch(() => undefined);
    if (symbol !== current || (quiet && v === undefined)) return;
    set(v ?? false); // false: could not be loaded
    renderHead(); renderTech(); renderInvest(); renderTiles();
  };
  part(get('/api/chart', { symbol, range: 'daily' }), (v) => { daily = v && v.candles; });
  if (quiet) return;
  part(get('/api/chart', { symbol, range: '5y' }), (v) => { longTerm = v && v.candles; });
  if (isShare()) part(get('/api/fundamentals', { symbol }), (v) => { funds = v; });
}

// ---- analysis panels -----------------------------------------------------
const checklist = (r) => [
  el('p', { class: 'verdict' }, r.label),
  el('p', { class: 'dim' }, `${r.passed} of ${r.total} checks positive`),
  el('ul', { class: 'checks' }, ...r.checks.map((c) => el('li', {},
    el('span', { class: c.pass == null ? 'dim' : c.pass ? 'up' : 'down', role: 'img', 'aria-label': c.pass == null ? 'No data' : c.pass ? 'Yes' : 'No' }, c.pass == null ? '–' : c.pass ? '✓' : '✕'),
    el('span', {}, c.label), el('small', {}, c.detail)))),
];
const span = (title, low, high, value, lowText, highText) => el('div', { class: 'range' }, el('h3', {}, title),
  el('div', { class: 'track' }, el('i', { style: { left: `${Math.min(100, Math.max(0, ((value - low) / (high - low)) * 100))}%` } })),
  el('div', { class: 'ends' }, el('span', {}, lowText), el('span', {}, highText)));

function renderTech() {
  $('size').hidden = !isShare();
  const q = quotes.get(current);
  if (daily === null) return $('tech').replaceChildren(el('p', { class: 'dim' }, 'Loading daily prices…'));
  const t = daily && technicals(daily, q?.price, isOpen());
  if (!t) return $('tech').replaceChildren(el('p', { class: 'dim' }, 'Daily prices could not be loaded.'));
  const price = q?.price ?? daily.at(-1).close;
  const out = checklist(t);
  if (t.levels) {
    const l = t.levels;
    const rows = [['Resistance 2', l.r2], ['Resistance 1', l.r1], ['Pivot', l.p], ['Support 1', l.s1], ['Support 2', l.s2], ['Price now', price, 'now']]
      .sort((a, b) => b[1] - a[1]).map(([k, v, c]) => [k, num(v), c]);
    out.push(el('h3', {}, `Price levels from ${day(Date.parse(l.date) / 1000)}`), pairs(rows));
  }
  if (t.atr) out.push(el('h3', {}, 'Volatility'), pairs([['Typical daily move (14-day ATR)', `${num(t.atr)} (${num((t.atr / price) * 100, 1)}%)`]]));
  $('tech').replaceChildren(...out);
  if (sizeFor !== current && isShare() && q?.price) { // starting point, once per share
    sizeFor = current;
    $('entry').value = price.toFixed(2);
    $('stop').value = t.atr && price > 1.5 * t.atr ? (price - 1.5 * t.atr).toFixed(2) : '';
    renderSize();
  }
}

const SAVED = ['capital', 'risk', 'reward'];
const saved = store.get('sizing', { capital: 100000, risk: 1, reward: 2 });
for (const id of SAVED) $(id).value = saved[id];
function renderSize() {
  const v = (id) => $(id).valueAsNumber;
  const p = positionSize({ capital: v('capital'), riskPct: v('risk'), entry: v('entry'), stop: v('stop'), reward: v('reward') });
  if (!p) return $('size-out').replaceChildren(el('p', { class: 'dim' }, 'Enter positive amounts, with a stop loss different from the entry.'));
  if (!p.shares) return $('size-out').replaceChildren(el('p', { class: 'dim' }, 'This capital and risk are too small for one share.'));
  $('size-out').replaceChildren(
    el('b', {}, `${num(p.shares, 0)} ${p.shares === 1 ? 'share' : 'shares'}${p.short ? ' (short)' : ''}`),
    pairs([['Amount needed', `₹${num(p.cost, 0)}`], ['Loss at stop', `₹${num(p.loss, 0)}`], [`Target ${num(p.target)}`, `₹${num(p.gain, 0)} gain`]]),
    el('p', { class: 'note' }, `${p.limitedByCapital ? 'Limited by your capital, without leverage. ' : ''}Before brokerage and taxes. The suggested stop is 1.5 × ATR below the price.`));
}
$('size').addEventListener('submit', (e) => e.preventDefault());
$('size').addEventListener('input', () => {
  store.set('sizing', Object.fromEntries(SAVED.map((id) => [id, $(id).value])));
  renderSize();
});

function renderInvest() {
  const q = quotes.get(current);
  const out = [];
  if (isShare()) {
    if (funds === null) out.push(el('p', { class: 'dim' }, 'Loading company figures…'));
    else if (!funds) out.push(el('p', { class: 'dim' }, 'Company figures could not be loaded.'));
    else out.push(...checklist(fundamentalsView(q, funds)));
  }
  const p = q?.price;
  if (p && q.high52 > q.low52) out.push(span('52-week range', q.low52, q.high52, p, `Low ${num(q.low52)}`, `High ${num(q.high52)}`));
  const t = funds && funds.target;
  if (p && t && t.low != null && t.high > t.low) {
    const low = Math.min(t.low, p), high = Math.max(t.high, p);
    out.push(span(`Price against ${t.analysts ?? ''} analyst targets`, low, high, p, low === p ? 'Price now' : `Lowest ${num(t.low)}`, high === p ? 'Price now' : `Highest ${num(t.high)}`));
    if (t.mean) out.push(el('p', { class: 'dim', style: { margin: '-12px 0 20px' } }, `Average target ${num(t.mean)}, ${pct((t.mean / p - 1) * 100, 1)} from the price`));
  }
  const ret = (c, y) => { const v = c && annualReturn(c, y, p); return v == null || v === false ? '–' : el('span', { class: tone(v) }, pct(v * 100, 1)); };
  out.push(el('h3', {}, 'Price return a year, before dividends'), pairs([['1 year', ret(daily, 1)], ['3 years', ret(longTerm, 3)], ['5 years', ret(longTerm, 4.98)]]));
  if (isShare() && q) {
    out.push(el('h3', {}, 'Valuation'), pairs([
      ['Market value', crore(q.marketCap)], ['P/E', num(q.pe, 1)], ['P/E on forecast earnings', num(funds?.forwardPE, 1)],
      ['Price to book', num(funds?.priceToBook, 1)], ['Dividend yield', q.dividendYield == null ? '–' : `${num(q.dividendYield)}%`],
      ['Held by insiders', funds?.promoterHeld == null ? '–' : `${num(funds.promoterHeld * 100, 1)}%`]]));
    if (funds?.latestQuarter) out.push(el('p', { class: 'note' }, `Company figures up to the quarter ended ${new Date(funds.latestQuarter * 1000).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: IST })}.`));
  }
  $('invest').replaceChildren(...out);
}

// ---- market sections -----------------------------------------------------
const vs = (price, avg) => (price && avg ? (price / avg - 1) * 100 : null);
const inRange = (q) => (q.price && q.high52 > q.low52 ? ((q.price - q.low52) / (q.high52 - q.low52)) * 100 : null);
const COLS = [
  ['name', 'Company', (q) => nameOf(q.symbol)],
  ['price', 'Price', (q) => q.price, num],
  ['chg', 'Today', (q) => q.changePct, pct, true],
  ['vol', 'Volume / avg', (q) => (q.volume && q.avgVolume ? q.volume / q.avgVolume : null), (v) => (v == null ? '–' : `${num(v, 1)}×`)],
  ['d50', 'vs 50-day', (q) => vs(q.price, q.avg50), (v) => pct(v, 1), true],
  ['d200', 'vs 200-day', (q) => vs(q.price, q.avg200), (v) => pct(v, 1), true],
  ['pos', '52-week position', inRange, (v) => (v == null ? '–' : `${num(v, 0)}%`)],
  ['pe', 'P/E', (q) => q.pe, (v) => num(v, 1)],
];
const VIEWS = [
  ['all', 'All', () => true],
  ['strong', 'Above both averages', (q) => q.avg50 && q.avg200 && q.price > q.avg50 && q.price > q.avg200],
  ['high', 'Near 52-week high', (q) => q.price >= q.high52 * 0.95],
  ['low', 'Near 52-week low', (q) => q.price <= q.low52 * 1.05],
  ['busy', 'Heavy volume', (q) => q.volume > q.avgVolume * 1.5 && q.avgVolume],
  ['value', 'P/E under 20', (q) => q.pe > 0 && q.pe < 20],
];
let sort = { key: 'chg', desc: true }, viewKey = 'all';

function renderScan() {
  fill($('views'), VIEWS.map(([key, label]) => el('button', { type: 'button', 'data-key': key, 'aria-pressed': String(key === viewKey), onclick: () => { viewKey = key; renderScan(); } }, label)));
  fill($('cols'), COLS.map(([key, label]) => el('th', { scope: 'col', 'aria-sort': sort.key === key ? (sort.desc ? 'descending' : 'ascending') : null },
    el('button', { type: 'button', 'data-key': key, onclick: () => { sort = { key, desc: sort.key === key ? !sort.desc : key !== 'name' }; renderScan(); } }, label + (sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : '')))));
  const all = config.nifty50.map((s) => quotes.get(s.symbol)).filter(Boolean);
  const value = COLS.find((c) => c[0] === sort.key)[2];
  const list = all.filter(VIEWS.find((v) => v[0] === viewKey)[2]).sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x == null || y == null) return (x == null) - (y == null); // blanks last
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * (sort.desc ? -1 : 1);
  });
  fill($('rows'), list.length ? list.map((q) => el('tr', {}, ...COLS.map(([key, , val, show, coloured]) => {
    if (key === 'name') return el('td', {}, el('button', { type: 'button', 'data-key': q.symbol, onclick: () => select(q.symbol, true) }, nameOf(q.symbol)));
    const v = val(q);
    return el('td', { class: coloured ? tone(v) : null }, show(v));
  }))) : [el('tr', {}, el('td', { class: 'empty', colspan: COLS.length }, all.length ? 'No NIFTY 50 share matches this filter right now.' : 'Loading prices…'))]);

  const up = all.filter((q) => q.change > 0).length, down = all.filter((q) => q.change < 0).length, flat = all.length - up - down;
  if (all.length) {
    const seg = (n, c) => (n ? el('i', { style: { flex: n, background: `var(${c})` } }) : null);
    $('breadth').replaceChildren(el('div', { class: 'bread', 'aria-hidden': 'true' }, ...[seg(up, '--up'), seg(flat, '--line'), seg(down, '--down')].filter(Boolean)),
      el('div', {}, el('span', { class: 'up' }, `${up} rising`), flat ? el('span', { class: 'dim' }, `${flat} unchanged`) : null, el('span', { class: 'down' }, `${down} falling`)));
  }
}

function renderSectors() {
  const list = config.sectors.map((s) => ({ ...s, v: quotes.get(s.symbol)?.changePct })).filter((s) => s.v != null).sort((a, b) => b.v - a.v);
  const max = Math.max(1, ...list.map((s) => Math.abs(s.v)));
  fill($('sectors'), list.map((s) => el('li', {}, el('button', { type: 'button', 'data-key': s.symbol, onclick: () => select(s.symbol, true) },
    el('span', {}, s.name), el('span', { class: 'dv', 'aria-hidden': 'true' }, el('i', { class: s.v >= 0 ? 'p' : 'n', style: { width: `${(Math.abs(s.v) / max) * 50}%` } })), el('span', { class: tone(s.v) }, pct(s.v))))));
}

// ---- cards on the board ----
let mapped = ''; // what the large map shows
function renderTiles() {
  const q = quotes.get(current), all = config.nifty50.map((s) => quotes.get(s.symbol)).filter((x) => x?.changePct != null).sort((a, b) => b.changePct - a.changePct);
  const line = (x) => [nameOf(x.symbol), pct(x.changePct), tone(x.changePct)];
  tile('share', { big: q?.price == null ? null : num(q.price), pill: q && [pct(q.changePct), tone(q.change)], sub: nameOf(current), art: daily?.length > 5 ? { bars: daily.slice(-26).map((b) => [b.open, b.high, b.low, b.close].map((v) => Math.round(v * 10) / 10)) } : null, rows: watch.map((w) => quotes.get(w.symbol)).filter(Boolean).slice(0, 4).map(line), more: 'Chart, checks, position size and watchlist' });
  if (!all.length) return;
  const up = all.filter((x) => x.changePct > 0).length, down = all.filter((x) => x.changePct < 0).length;
  tile('scan', { big: pct(all[0].changePct), sub: `${nameOf(all[0].symbol)}, best of the NIFTY 50 today`, art: { list: [...all.slice(0, 3), ...all.slice(-3)].map((x) => ({ name: nameOf(x.symbol), v: Math.round(x.changePct * 100) / 100, show: pct(x.changePct) })) } });
  const sectors = config.sectors.map((s) => quotes.get(s.symbol)).filter((x) => x?.changePct != null).sort((a, b) => b.changePct - a.changePct);
  // Rounded, so that the map is not laid out again for every small trade.
  const boxes = all.map((x) => ({ id: x.symbol, code: code(x.symbol), name: nameOf(x.symbol), v: Math.round(x.changePct * 10) / 10, show: pct(x.changePct, 1), w: Number(((x.price * x.volume) || 1e8).toPrecision(2)) }));
  tile('market', { big: `${up} up, ${down} down`, sub: 'NIFTY 50 shares today', art: { list: boxes }, onpick: (id) => select(id, true), rows: [...sectors.slice(0, 2), ...sectors.slice(-2)].map(line) });
  const map = JSON.stringify(boxes);
  if (!$('market').hidden && !$('sheet').hidden && map !== mapped) mapped = map, $('heat').replaceChildren(heatmap({ list: boxes }, (id) => select(id, true)));
}

async function loadNews() {
  const items = await get('/api/news').catch(() => null);
  if (items?.length || !$('news').children.length) tile('news', items?.length ? { sub: items[0].title, rows: items.slice(0, 6).map((n) => [n.title, n.time ? (istDate(n.time / 1000) === istDate(Date.now() / 1000) ? clock(n.time / 1000) : day(n.time / 1000)) : null]) } : { sub: 'News could not be loaded.' });
  if (items) $('news').replaceChildren(...items.map((n) => el('li', {}, el('a', { href: n.link, target: '_blank', rel: 'noopener noreferrer' }, n.title), n.time ? el('span', { class: 'dim' }, `${day(n.time / 1000)}, ${clock(n.time / 1000)}`) : null)));
  else if (!$('news').children.length) $('news').replaceChildren(el('li', { class: 'dim' }, 'News could not be loaded.'));
}

// ---- search --------------------------------------------------------------
let hits = [], active = -1, typing;
function showHits(message) {
  const box = $('hits');
  box.replaceChildren(...(message ? [el('li', { class: 'dim' }, message)] : hits.map((h, i) => el('li', { id: `hit${i}`, role: 'option', 'aria-selected': String(i === active), class: i === active ? 'on' : null, onpointerdown: (e) => { e.preventDefault(); choose(h); } },
    el('span', {}, h.name), el('span', { class: 'dim' }, `${code(h.symbol)} · ${h.exchange}`)))));
  box.hidden = false;
  $('q').setAttribute('aria-expanded', 'true');
  if (active >= 0) $('q').setAttribute('aria-activedescendant', `hit${active}`); else $('q').removeAttribute('aria-activedescendant');
}
function hideHits() { $('hits').hidden = true; $('q').setAttribute('aria-expanded', 'false'); $('q').removeAttribute('aria-activedescendant'); }
function choose(h) { names.set(h.symbol, names.get(h.symbol) ?? h.name); clearTimeout(typing); $('q').value = ''; hits = []; hideHits(); $('q').blur(); select(h.symbol); }
$('q').addEventListener('input', () => {
  clearTimeout(typing);
  hits = []; active = -1;
  const q = $('q').value.trim();
  if (!q) return hideHits();
  typing = setTimeout(async () => {
    const found = await get('/api/search', { q }).catch(() => null);
    if ($('q').value.trim() !== q) return;
    hits = found ?? []; active = hits.length ? 0 : -1;
    showHits(!found ? 'Search did not answer. Try again.' : hits.length ? null : 'No NSE or BSE share found.');
  }, 250);
});
$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') return hideHits();
  if (!hits.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length; showHits(); }
  if (e.key === 'Enter' && hits[active]) choose(hits[active]);
});
$('q').addEventListener('blur', hideHits);

// ---- controls ------------------------------------------------------------
function select(symbol, scroll) {
  if (symbol !== current) {
    current = symbol;
    store.set('symbol', symbol);
    connect(); loadChart(); loadAnalysis();
    renderWatch(); renderHead(); renderTech(); renderInvest(); renderTiles();
  }
  go('share');
  if (scroll) scrollTo(0, 0);
}
$('star').addEventListener('click', () => toggleWatch(current));

function renderRanges() {
  fill($('ranges'), RANGES.map(([key, label]) => el('button', { type: 'button', 'data-key': key, 'aria-pressed': String(key === range), onclick: () => { range = key; store.set('range', key); renderRanges(); loadChart(); } }, label)));
}
function showTab(tab) {
  for (const t of ['trade', 'invest']) { $(`tab-${t}`).setAttribute('aria-selected', String(t === tab)); $(`tab-${t}`).tabIndex = t === tab ? 0 : -1; $(t).hidden = t !== tab; }
  store.set('tab', tab);
}
for (const [t, other] of [['trade', 'invest'], ['invest', 'trade']]) {
  $(`tab-${t}`).addEventListener('click', () => showTab(t));
  $(`tab-${t}`).addEventListener('keydown', (e) => { if (/^Arrow(Left|Right)$/.test(e.key)) { showTab(other); $(`tab-${other}`).focus(); } });
}
document.addEventListener('theme', () => drawChart(true));

if (!RANGES.some(([k]) => k === range)) range = '1y';
renderRanges();
showTab(store.get('tab', 'trade') === 'invest' ? 'invest' : 'trade');
const strips = { india: [config.indices, 'pulse'], world: [config.worldStrip, 'pulse-world'] };
startLive(config, { onswitch: (m) => { switchPulse(...strips[m]); connect(); }, onpick: pick });
startPulse(strips[market][0], (symbol) => select(symbol, true), strips[market][1]); renderQuotes(); connect(); loadChart(); loadAnalysis(); loadNews();
setInterval(() => { if (!document.hidden && isOpen()) { loadChart({ quiet: true }); loadAnalysis({ quiet: true }); loadDays(); loadPulse(true); } }, 60_000);
setInterval(() => { if (!document.hidden) { loadNews(); loadDays(); } }, 10 * 60_000);
setInterval(() => { if (!document.hidden && market === 'world') loadPulse(true); }, 60_000);
// A chart drawn while its view was hidden has no size, so it is drawn again.
document.addEventListener('view', (e) => { if (e.detail === 'share') drawChart(); if (e.detail === 'market') renderTiles(); });
// The trading calls ask for a share's chart this way.
document.addEventListener('open-share', (e) => select(e.detail, true));

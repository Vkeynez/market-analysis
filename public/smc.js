// The Smart Money Concepts page: every concept as a rule, with today's calls
// under it and what the same rule did on past prices.
import { $, el, get, num, pct, tone, isoDay, store, fill } from '/dom.js';
import { tile } from '/home.js';

const GROUPS = [['liquidity', 'Liquidity'], ['structure', 'Structure'], ['zones', 'Order blocks and gaps'], ['price', 'Premium and discount'], ['combined', 'Combined']];
const KINDS = [['intraday', 'Intraday'], ['options', 'Options'], ['swing', 'Swing']];
const SHOWN = 6;
const plain = (name) => { const t = name.replace(/^SMC:? /, '').replace(/, busy shares$/, ''); return t[0].toUpperCase() + t.slice(1); };
const conceptOf = (id) => id.split(':')[1];

export function startSmc({ card, chip, share, state }) {
  let kind = store.get('smcKind', 'intraday'), group = store.get('smcGroup', 'all'), busy = store.get('smcBusy', false), data = null, failed = null, timer, asked = 0;
  if (!KINDS.some(([k]) => k === kind)) kind = 'intraday';
  if (group !== 'all' && !GROUPS.some(([k]) => k === group)) group = 'all';
  const open = new Set(), all = new Set(), body = $('smc-body'), seen = () => !$('sheet').hidden && !$('smc').hidden;
  const pick = (key, value, set) => () => { store.set(key, value); set(value); draw(); };

  async function load() {
    clearTimeout(timer);
    if (!seen()) return;
    const n = ++asked, want = kind;
    try { const d = await get('/api/smc', { kind: want }); if (n !== asked) return; data = d; failed = null; }
    catch (e) { if (n !== asked) return; failed = e.message; }
    draw();
    timer = setTimeout(load, failed ? 10_000 : !data.loaded ? (data.current ? 30_000 : 3000) : data.session.state === 'open' ? 15_000 : 60_000);
  }
  const seg = (label, list, on, change) => el('div', { class: 'seg', role: 'group', 'aria-label': label }, list.map(([k, t, n]) => el('button', { type: 'button', 'data-key': `${label} ${k}`, 'aria-pressed': String(on === k), onclick: () => change(k) }, t, n != null && el('span', { class: 'n' }, num(n, 0)))));

  // The rules of the chosen kind, one entry for each concept with its sides.
  function concepts(setups) {
    const by = new Map(), hot = kind === 'intraday' && busy;
    for (const s of setups) {
      const id = conceptOf(s.id);
      if (s.kind !== kind || !s.group || (kind === 'intraday' && id.endsWith('-hot') !== hot)) continue;
      const c = by.get(id) ?? { id, group: s.group, name: plain(s.name), how: s.how, sides: [] };
      c.sides.push(s); by.set(id, c);
    }
    return [...by.values()];
  }
  const count = (list) => ({ target: list.filter((c) => c.status === 'target').length, stop: list.filter((c) => c.status === 'stop').length, time: list.filter((c) => c.status === 'time').length, open: list.filter((c) => ['open', 'new'].includes(c.status)).length });
  const words = (n) => [n.target && `${n.target} hit target`, n.stop && `${n.stop} hit stop`, n.time && `${n.time} closed on time`, n.open && `${n.open} open`].filter(Boolean).join(', ');

  function testLine(s) {
    const r = s.rating;
    if (!r?.trades) return el('li', {}, el('b', {}, s.sideName), ' ', 'Too few trades to test.');
    const gain = kind === 'swing' ? r.edge : r.avg;
    return el('li', {}, el('b', {}, s.sideName), ' ', chip(r.grade, kind), ` ${num(r.trades, 0)} past trades, ${share(r.win)} made money, `, el('b', { class: tone(gain) }, pct(gain * 100)), kind === 'swing' ? ' a trade against the average share.' : ' a trade after costs.');
  }
  function row(c, calls, ready) {
    const key = `${kind} ${c.id}`, wide = open.has(key), mine = calls.filter((x) => conceptOf(x.setupId) === c.id), n = count(mine), full = all.has(key), list = [...mine].sort((a, b) => (['open', 'new'].includes(b.status) - ['open', 'new'].includes(a.status))), extra = { how: c.how, concept: 'SMC' };
    return el('li', { class: `concept${wide ? ' wide' : ''}` },
      el('button', { type: 'button', class: 'concept-top', 'data-key': `smc ${key}`, 'aria-expanded': String(wide), onclick: () => { wide ? open.delete(key) : open.add(key); draw(); } },
        el('span', { class: 'concept-name' }, el('b', {}, c.name), el('small', {}, !ready ? '' : mine.length ? words(n) : kind === 'swing' ? 'No signal in the last 5 days' : 'No signal yet')),
        el('span', { class: 'concept-chips' }, c.sides.map((s) => el('span', {}, c.sides.length > 1 && el('small', {}, s.side > 0 ? 'Buy' : 'Sell'), chip(s.rating?.grade ?? '-', kind))))),
      wide && el('div', { class: 'concept-body' }, el('p', {}, c.how), el('ul', { class: 'tested' }, c.sides.map(testLine)),
        list.length > 0 && el('ul', { class: 'cards' }, (full ? list : list.slice(0, SHOWN)).map((x) => card({ ...x, ...extra, setup: c.name }))),
        list.length > SHOWN && el('button', { type: 'button', class: 'more', 'data-key': `all ${key}`, onclick: () => { full ? all.delete(key) : all.add(key); draw(); } }, full ? 'Show fewer' : `Show all ${list.length}`)));
  }

  function draw() {
    const { ratings, calls, paper } = state();
    if (ratings && calls) drawTile(calls);
    if (!seen()) return;
    const ready = data?.kind === kind && data.loaded, list = ready ? data.calls.filter((c) => kind !== 'intraday' || c.setupId.includes('-hot:') === busy) : [];
    if (!ratings || !calls) { fill(body, [el('p', { class: 'empty' }, failed ? `${failed} Trying again.` : 'Loading…')]); return; }
    const late = data?.kind === kind && !data.loaded && data.current && kind === 'intraday' && data.session.state !== 'open';
    const rules = concepts(ratings.setups), sides = rules.flatMap((c) => c.sides), rated = sides.filter((s) => s.rating && s.rating.grade !== '-'), gain = (r) => (kind === 'swing' ? r.edge : r.avg) > 0, made = rated.filter((s) => gain(s.rating)).length, steady = rated.filter((s) => gain(s.rating) && gain(s.rating.first) && gain(s.rating.second)).length;
    const n = count(list), over = n.target + n.stop, day = data?.current && isoDay(data.current.date), when = kind === 'swing' ? 'last 5 days' : data?.current?.live ? 'today' : day;
    fill(body, [
      el('p', { class: 'lead' }, 'Each concept is an exact rule. Tap one to see how it works, its calls, and how it did on past prices.'),
      el('div', { class: 'smc-pick' }, seg('Type of trade', KINDS.map(([k, t]) => [k, t, data?.count?.[k]]), kind, (k) => { store.set('smcKind', k); kind = k; draw(); load(); }),
        kind === 'intraday' && seg('Shares', [[false, 'NIFTY 50'], [true, 'High volume and volatile']], busy, (k) => { store.set('smcBusy', k); busy = k; draw(); })),
      kind === 'intraday' && busy && ready && el('p', { class: 'note' }, 'Shares of the NIFTY 200 with 1.5 times their usual volume for the time of day and a usual daily move above 2%. ', data.busy.length ? `Picked outside the NIFTY 50 today: ${data.busy.slice(0, 12).map((b) => b.name).join(', ')}${data.busy.length > 12 ? ` and ${data.busy.length - 12} more` : ''}.` : 'None outside the NIFTY 50 right now. They are picked on market days from 09:40.'),
      failed ? el('p', { class: 'warn' }, `${failed} Trying again.`) : !ready ? el('p', { class: 'empty' }, late ? `The 5-minute share prices of ${isoDay(data.current.date)} come out some hours after midnight, so these calls are not shown until then.` : 'Loading calls…')
        : el('dl', { class: 'score' }, [['Hit target', n.target, 'up'], ['Hit stop', n.stop, 'down'], ['Still open', n.open, ''], ['Closed on time', n.time, '']].map(([t, v, c]) => el('div', {}, el('dt', {}, t), el('dd', { class: v ? c : '' }, num(v, 0))))),
      ready && over >= 10 && el('p', { class: 'note' }, `${share(n.target / over)} of the ${num(over, 0)} that ended at a level ${kind === 'swing' ? 'in the' : when === 'today' ? '' : 'on'} ${when} hit the target. A target is twice as far as the stop, so 34% is about break-even before costs. One share can count under several concepts.`.replace(/ {2,}/g, ' ')),
      rated.length > 0 && el('p', { class: 'warn' }, el('b', {}, `${made ? `${made} of` : 'None of'} ${made ? '' : 'the '}${rated.length} rules here ${kind === 'swing' ? 'beat the average share' : 'made money'} on past prices`), `${kind === 'swing' ? '' : ', after costs'}${steady ? `, and only ${steady} did so in both halves of the test` : ''}. ${kind === 'options' ? 'Past option prices are estimated. ' : ''}With this many rules, some do well by luck, and one good day does not change the result. Use them for practice.`),
      seg('Concepts', [['all', 'All'], ...GROUPS], group, (k) => { store.set('smcGroup', k); group = k; draw(); }),
      ...GROUPS.filter(([k]) => group === 'all' || group === k).map(([k, t]) => { const mine = rules.filter((c) => c.group === k); return mine.length > 0 && el('section', { class: 'concepts' }, el('h3', {}, t), el('ul', {}, mine.map((c) => row(c, list, ready)))); }),
      el('p', { class: 'note' }, !paper ? '' : kind === 'intraday' ? 'Paper trades: the agent takes none of these share trades at any rating, because none of these rules made money after costs in the backtest. You can still press Paper trade on a card.' : !paper.settings.on ? 'Paper trades: the agent is off, so it takes none of these. Turn it on in Paper, or press Paper trade on a card.' : !paper.settings.kinds.includes(kind) ? `Paper trades: ${KINDS.find(([k]) => k === kind)[1]} is not ticked in the Paper settings, so the agent takes none of these.` : `Paper trades: the agent takes calls from here by itself when they are rated ${paper.settings.minGrade} or better. That is your lowest rating in the Paper settings.`),
    ]);
  }
  // The card on the home page counts the index option calls, which are always loaded.
  function drawTile(calls) {
    const mine = calls.calls.options.filter((c) => c.concept === 'SMC'), n = count(mine);
    tile('smc', { big: mine.length ? `${n.target} of ${mine.length}` : 'None yet', pill: mine.length ? ['hit target', n.target ? 'up' : ''] : null, art: mine.length ? { list: [...mine].sort((a, b) => a.bar - b.bar).slice(-60).map((c) => (['target', 'stop', 'time'].includes(c.status) ? c.status : 'open')) } : null, sub: mine.length ? `${mine.length} index option ${mine.length === 1 ? 'signal' : 'signals'} ${calls.current?.live ? 'today' : `on ${isoDay(calls.current.date)}`}` : 'Sweeps, order blocks, gaps and more', rows: mine.length ? [['Hit target', String(n.target), '', 'won'], ['Hit stop', String(n.stop), '', 'lost'], ['Still open', String(n.open), '', 'on']] : [], more: 'Intraday, options and swing, by concept' });
  }
  document.addEventListener('view', (e) => { if (e.detail === 'smc') { draw(); load(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && seen()) load(); });
  if (seen()) load();
  return { draw };
}

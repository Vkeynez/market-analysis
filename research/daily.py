"""Backtests swing and long-term ideas on the panel from panel.py.

Signals use data up to the close; entry is the next open. Costs are charged on
every trade. "Edge" is the trade's return minus what the average share in the
same universe made over the same days, so a rising market is not mistaken for skill.
Usage: python research/daily.py <data folder> swing|long
"""
import json, sys
import numpy as np, pandas as pd

COST = 0.0025 + 0.0010   # delivery round trip: taxes and charges, plus slippage
SPLIT = pd.Timestamp('2024-01-01')  # judged before this date, checked after it

def load(d):
    P = pd.read_pickle(f'{d}/panel.pkl')
    return P, {k: v.values for k, v in P.items()}

def prep(P):
    C, O, H, L, V, T, D = (P[k] for k in ['close', 'open', 'high', 'low', 'vol', 'turn', 'deliv'])
    pc = C.shift(1)
    tr = np.maximum(H - L, np.maximum((H - pc).abs(), (L - pc).abs()))
    atr = tr.rolling(14, min_periods=14).mean()
    sma = lambda n: C.rolling(n, min_periods=n).mean()
    turn = T.rolling(60, min_periods=40).median().shift(1)
    rank = turn.rank(axis=1, ascending=False)
    uni = (rank <= 200) & (C > 30)
    d = C.diff(); up = d.clip(lower=0).rolling(2).mean(); dn = (-d.clip(upper=0)).rolling(2).mean()
    rsi2 = 100 - 100 / (1 + up / dn.replace(0, np.nan)); rsi2 = rsi2.where(dn > 0, 100)
    s20, s50, s200 = sma(20), sma(50), sma(200)
    hh = lambda n: H.rolling(n, min_periods=n).max().shift(1)
    ll = lambda n: L.rolling(n, min_periods=n).min().shift(1)
    vavg = V.rolling(20, min_periods=15).mean().shift(1); davg = D.rolling(20, min_periods=15).mean().shift(1)
    rng = H - L; pos = (C - L) / rng.replace(0, np.nan)
    ma_up = (C > s200) & (s50 > s200)
    dvol = V.where(C < pc, 0).rolling(10).max().shift(1)

    # Swing points: a bar lower than the 3 bars either side, known 3 bars later.
    k = 3
    sl = L.where(L == L.rolling(2 * k + 1, center=True, min_periods=2 * k + 1).min()).shift(k).ffill()
    sh = H.where(H == H.rolling(2 * k + 1, center=True, min_periods=2 * k + 1).max()).shift(k).ffill()
    trend_dn = (sh < sh.shift(10)) & (sl < sl.shift(10))
    bos = (C > sh) & (pc <= sh.shift(1))
    # Bullish fair value gap: low now above the high two bars ago, after a strong bar.
    strong = (C.shift(1) - O.shift(1)) > atr.shift(2)
    fvg = (L > H.shift(2)) & strong
    top = L.where(fvg).shift(1).ffill(limit=15); bot = H.shift(2).where(fvg).shift(1).ffill(limit=15)
    broke = (C.shift(1).rolling(15, min_periods=1).min() < bot)
    # Bullish order block: last down bar before a strong break of a swing high.
    downlo, downhi = L.where(C < O).ffill(limit=5), H.where(C < O).ffill(limit=5)
    ob = bos & ((C - O) > atr.shift(1))
    ohi = downhi.shift(1).where(ob).shift(1).ffill(limit=20); olo = downlo.shift(1).where(ob).shift(1).ffill(limit=20)

    S = {
      'Breakout: 20-day high, heavy volume': (C > hh(20)) & (V > 1.5 * vavg) & ma_up,
      'Breakout: 55-day high, heavy volume': (C > hh(55)) & (V > 1.5 * vavg) & ma_up,
      'New 52-week high': (C > hh(250)),
      'New 52-week high, heavy volume': (C > hh(250)) & (V > 2 * vavg),
      'Volatility contraction breakout': (C > hh(20)) & (atr.shift(1) / C.shift(1) < 0.75 * (atr / C).shift(1).rolling(60).max()) & ((hh(10) - ll(10)) / C < 0.08) & ma_up,
      'NR7 breakout in uptrend': (rng.shift(1) == rng.shift(1).rolling(7).min()) & (C > H.shift(1)) & ma_up,
      'Pullback to 20-day average': ma_up & (s20 > s50) & (L <= s20) & (C > s20) & (C > O) & (pc.rolling(5).min() > s50),
      'RSI(2) dip in uptrend': ma_up & (rsi2 < 10),
      'RSI(2) dip, any trend': (rsi2 < 5),
      'Delivery spike, up day': (D > 2 * davg) & (V > 1.5 * vavg) & (C > pc) & (pos > .6),
      'Delivery spike, up day, uptrend': (D > 2 * davg) & (V > 1.5 * vavg) & (C > pc) & (pos > .6) & ma_up,
      'Pocket pivot': ma_up & (C > pc) & (V > dvol) & (C > s50) & (L <= s20 * 1.01),
      'SMC: liquidity sweep of swing low': (L < sl) & (C > sl) & (pos > .6) & (pc > sl),
      'SMC: liquidity sweep in uptrend': (L < sl) & (C > sl) & (pos > .6) & (pc > sl) & ma_up,
      'SMC: change of character': trend_dn.shift(1).fillna(False).astype(bool) & bos,
      'SMC: break of structure in uptrend': bos & ma_up,
      'SMC: fair value gap retest': (L <= top) & (C > bot) & (C > O) & ~broke & ma_up,
      'SMC: order block retest': (L <= ohi) & (C > olo) & (C > O) & (pc > ohi) & ma_up,
      'Any day (baseline)': C.notna() & (np.add.outer(np.arange(len(C)), np.arange(C.shape[1])) % 20 == 0),
    }
    return uni, atr, S

def simulate(A, atr, sig, hold, stop_atr, target_r):
    O, H, L, C = A['open'], A['high'], A['low'], A['close']
    n = len(O)
    i, j = np.where(sig[:n - hold - 1])
    e = O[i + 1, j]; a = atr[i, j]
    ok = np.isfinite(e) & np.isfinite(a) & (e > 0); i, j, e, a = i[ok], j[ok], e[ok], a[ok]
    # Skip repeat signals in a share while a trade in it is still open.
    order = np.lexsort((i, j)); keep = []; last = (-1, -1)
    for q in order:
        if j[q] != last[0] or i[q] >= last[1]: keep.append(q); last = (j[q], i[q] + hold)
    i, j, e, a = i[keep], j[keep], e[keep], a[keep]
    stop = e - stop_atr * a; target = e + target_r * stop_atr * a
    out = np.full(len(i), np.nan); days = np.full(len(i), hold); live = np.ones(len(i), bool)
    for d in range(1, hold + 1):
        o, h, l, c = O[i + d, j], H[i + d, j], L[i + d, j], C[i + d, j]
        s = live & (l <= stop); out[s] = np.minimum(o, stop)[s] if d > 1 else stop[s]
        t = live & ~s & (h >= target); out[t] = np.maximum(o, target)[t] if d > 1 else target[t]
        z = live & ~s & ~t & (d == hold); out[z] = c[z]
        done = s | t | z; days[done] = d; live &= ~done
    ok = np.isfinite(out)
    return i[ok], j[ok], (out / e - 1)[ok], days[ok], (stop_atr * a / e)[ok]

def stats(i, ret, edge, risk):
    if len(i) < 30: return None
    net = ret - COST
    by_day = pd.Series(edge - COST).groupby(i // 5).mean()  # weekly means: trades overlap
    return dict(trades=len(i), win=round(float((net > 0).mean()) * 100, 1), avg=round(float(net.mean()) * 100, 2), avgR=round(float((net / risk).mean()), 3),
                pf=round(float(net[net > 0].sum() / max(1e-9, -net[net < 0].sum())), 2), edge=round(float((edge - COST).mean()) * 100, 2),
                t=round(float(by_day.mean() / (by_day.std() / np.sqrt(len(by_day)))), 2))

def swing(d):
    P, A = load(d); uni, atr, S = prep(P)
    dates = P['close'].index; cut = dates.searchsorted(SPLIT)
    u = uni.values
    # Average path of the universe, open to close, for the edge calculation.
    c2c = (P['close'] / P['close'].shift(1) - 1).clip(-.25, .25).where(uni).mean(axis=1).fillna(0).values
    o2c = (P['close'] / P['open'] - 1).clip(-.25, .25).where(uni).mean(axis=1).fillna(0).values
    cum = np.cumsum(np.log1p(c2c)); rows = []
    for name, s in S.items():
        sig = s.fillna(False).values.astype(bool) & u
        for hold, st, tg in [(5, 1.5, 2), (10, 2, 2), (20, 2.5, 2), (20, 2.5, 9)]:
            i, j, r, days, risk = simulate(A, atr.values, sig, hold, st, tg)
            mkt = np.exp(np.log1p(o2c[i + 1]) + cum[i + days] - cum[i + 1]) - 1
            row = dict(setup=name, hold=hold, stop=st, target=tg if tg < 9 else None)
            for label, m in [('train', i < cut), ('test', i >= cut)]:
                row[label] = stats(i[m], r[m], (r - mkt)[m], risk[m])
            rows.append(row)
    return rows

def long_term(d):
    P, _ = load(d); C = P['close']; T = P['turn']
    lm = pd.Series(C.index, index=C.index).groupby(C.index.to_period('M')).last().values
    M = C.loc[lm]; r = C.pct_change(fill_method=None).clip(-.25, .25)
    uni = (T.rolling(60, min_periods=40).median().rank(axis=1, ascending=False) <= 200).loc[lm]
    vol = r.rolling(250, min_periods=200).std().loc[lm]; vol6 = r.rolling(120, min_periods=100).std().loc[lm]
    s200 = C.rolling(200, min_periods=200).mean().loc[lm]; hi = P['high'].rolling(250, min_periods=200).max().loc[lm]
    m12, m6 = M.shift(1) / M.shift(12) - 1, M.shift(1) / M.shift(6) - 1
    z = lambda x: x.where(uni).sub(x.where(uni).mean(axis=1), axis=0).div(x.where(uni).std(axis=1), axis=0)
    score = {'All 200 shares (baseline)': None, 'Momentum 12-1': m12, 'Momentum, risk adjusted': z(m12 / vol) + z(m6 / vol),
             'Near 52-week high': M / hi, 'Low volatility': -vol, 'Momentum + low volatility': z(m12 / vol) + z(-vol), 'Losers (reversal)': -m12}
    fwd = (M.shift(-1) / M - 1).clip(-.6, 1.5); out = []
    for name, s in score.items():
        for filt in ([False, True] if s is not None else [False]):
            if s is None: w = uni.astype(float)
            else:
                ok = s.where(uni & s.notna() & (M > s200) if filt else uni & s.notna())
                w = (ok.rank(axis=1, ascending=False) <= 20).astype(float)
            w = w.where(fwd.notna(), 0); w = w.div(w.sum(axis=1).clip(lower=20 if filt else 1), axis=0)
            turn = (w - w.shift(1).fillna(0)).abs().sum(axis=1) / 2
            g = ((w * fwd.fillna(0)).sum(axis=1) - turn * COST * 1.0)[w.sum(axis=1) > 0].iloc[:-1]
            row = dict(name=name, trend_filter=filt)
            for label, x in [('all', g), ('train', g[g.index < SPLIT]), ('test', g[g.index >= SPLIT])]:
                eq = (1 + x).cumprod()
                row[label] = dict(months=len(x), cagr=round(float(eq.iloc[-1] ** (12 / len(x)) - 1) * 100, 1), maxdd=round(float((eq / eq.cummax() - 1).min()) * 100, 1),
                                  sharpe=round(float(x.mean() / x.std() * 12 ** .5), 2))
            row['turnover'] = round(float(turn.mean()) * 100); out.append(row)
    return out

if __name__ == '__main__':
    d, part = sys.argv[1:3]
    rows = {'swing': swing, 'long': long_term}[part](d)
    json.dump(rows, open(f'{d}/{part}.json', 'w'), indent=1)
    if part == 'swing':
        for r in rows: print(f"{r['setup'][:38]:38} {r['hold']:3} {r['target'] or '-':>2}", *[('%6d %5.1f%% %6.2f%% %6.3fR pf%5.2f edge%6.2f t%5.2f |' % tuple(x.values())) if x else 'too few |' for x in (r['train'], r['test'])])
    else:
        for r in rows: print(f"{r['name'][:30]:30} {str(r['trend_filter']):5}", r['all'], r['train'], r['test'], r['turnover'])

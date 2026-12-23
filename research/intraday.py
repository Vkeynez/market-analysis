"""Backtests intraday setups on 5-minute bars of the current NIFTY 50 shares.

A signal on a bar's close is entered at the next bar's open and closed by 15:10.
If stop and target fall in one bar, the stop is assumed. One trade per share,
setup and day. Usage: python research/intraday.py <data folder>
"""
import glob, json, os, sys
import numpy as np, pandas as pd

COST = 0.0010  # round trip on about Rs 1 lakh: taxes, charges, brokerage, slippage
SPLIT = '2025-07-01'
BARS = 75      # 09:15 to 15:25

def load(d):
    by = {}
    for p in sorted(glob.glob(f'{d}/m5/*.json')):
        s = os.path.basename(p).rsplit('_', 1)[0]
        by.setdefault(s, []).extend(json.load(open(p))['data']['candles'])
    syms = sorted(s for s in by if s != 'NIFTY'); fr = {}
    for s, c in by.items():
        x = pd.DataFrame(c, columns=['t', 'o', 'h', 'l', 'c', 'v', 'oi'])
        x['day'] = x.t.str[:10]; x['b'] = (x.t.str[11:13].astype(int) * 60 + x.t.str[14:16].astype(int) - 555) // 5
        fr[s] = x[(x.b >= 0) & (x.b < BARS)].drop_duplicates(['day', 'b'])
    days = sorted(set(fr['NIFTY'].day)); di = {x: i for i, x in enumerate(days)}
    X = np.full((5, len(days), BARS, len(syms) + 1), np.nan)
    for q, s in enumerate(syms + ['NIFTY']):
        x = fr[s]; x = x[x.day.isin(di)]
        X[:, x.day.map(di), x.b, q] = x[['o', 'h', 'l', 'c', 'v']].values.T
    return np.array(days), syms, X

def main(d):
    days, syms, X = load(d); N = len(syms)
    O, H, L, C, V = (X[k][..., :N] for k in range(5)); IDX = X[3][..., N]; IO = X[0][..., N]
    nd = len(days); bar = np.arange(BARS)[None, :, None]
    dayH, dayL, dayC, dayO = np.nanmax(H, 1), np.nanmin(L, 1), C[:, -1], O[:, 0]
    prev = lambda a: np.concatenate([np.full((1,) + a.shape[1:], np.nan), a[:-1]])
    PH, PL, PC = prev(dayH), prev(dayL), prev(dayC)
    tr = np.fmax(dayH - dayL, np.fmax(abs(dayH - PC), abs(dayL - PC)))
    ATR = prev(pd.DataFrame(tr).rolling(14, min_periods=10).mean().values)
    trend = prev((dayC > pd.DataFrame(dayC).rolling(20, min_periods=20).mean().values).astype(float))
    cv = np.nancumsum(V, 1); tp = (H + L + C) / 3; VW = np.nancumsum(tp * V, 1) / np.where(cv > 0, cv, np.nan)
    avgcv = prev(pd.DataFrame(cv.reshape(nd, -1)).rolling(14, min_periods=8).mean().values).reshape(cv.shape); RV = cv / avgcv
    avgv = prev(pd.DataFrame(V.reshape(nd, -1)).rolling(14, min_periods=8).mean().values).reshape(V.shape)
    P1 = lambda a, k=1: np.concatenate([np.full((nd, k, a.shape[2]), np.nan), a[:, :-k]], 1)
    chg = C / PC[:, None] - 1; ichg = (IDX / prev(IDX[:, -1])[:, None] - 1)[..., None]; rs = chg - ichg
    b5 = pd.DataFrame(np.abs(C - O).reshape(nd * BARS, N)).rolling(20, min_periods=10).mean().values.reshape(C.shape)
    A = ATR[:, None]; gap = (dayO / PC - 1)[:, None]
    S = {}
    def both(name, up, dn, su, sd): S[name + ', long'] = (up, su, 1); S[name + ', short'] = (dn, sd, -1)
    def rng(n): return np.nanmax(H[:, :n], 1)[:, None], np.nanmin(L[:, :n], 1)[:, None]
    for n, lab in [(1, '5-min'), (3, '15-min'), (6, '30-min')]:
        hi, lo = rng(n); w = (bar >= n) & (bar < 24)
        up, dn = w & (C > hi) & (P1(C) <= hi), w & (C < lo) & (P1(C) >= lo)
        both(f'Opening range {lab}', up, dn, lo, hi)
        both(f'Opening range {lab}, heavy volume', up & (RV > 1.5), dn & (RV > 1.5), lo, hi)
        if n == 3:
            both('Opening range 15-min, volume + relative strength', up & (RV > 1.5) & (rs > .005) & (C > VW), dn & (RV > 1.5) & (rs < -.005) & (C < VW), lo, hi)
            both('Opening range 15-min, volume 2.5x', up & (RV > 2.5), dn & (RV > 2.5), lo, hi)
    mid = (bar >= 6) & (bar < 57)
    pdh, pdl = PH[:, None], PL[:, None]
    both('Previous day high/low break, heavy volume', mid & (C > pdh) & (P1(C) <= pdh) & (V > 2 * avgv), mid & (C < pdl) & (P1(C) >= pdl) & (V > 2 * avgv), C - .4 * A, C + .4 * A)
    both('SMC: sweep of previous day low/high', mid & (L < pdl) & (C > pdl) & (C > O), mid & (H > pdh) & (C < pdh) & (C < O), L - .05 * A, H + .05 * A)
    both('SMC: sweep of previous day low/high, heavy volume', mid & (L < pdl) & (C > pdl) & (C > O) & (V > 2 * avgv), mid & (H > pdh) & (C < pdh) & (C < O) & (V > 2 * avgv), L - .05 * A, H + .05 * A)
    disp = (P1(C) - P1(O)) / b5
    fu, fd = mid & (L > P1(H, 2)) & (disp > 2), mid & (H < P1(L, 2)) & (disp < -2)
    def last(cond, val, lim=12):
        x = np.where(cond, val, np.nan); y = pd.DataFrame(x.transpose(1, 0, 2).reshape(BARS, -1)).ffill(limit=lim).shift(1).values
        return y.reshape(BARS, nd, N).transpose(1, 0, 2)
    ut, ub, dt, db = last(fu, L), last(fu, P1(H, 2)), last(fd, P1(L, 2)), last(fd, H)
    both('SMC: fair value gap retest', mid & (L <= ut) & (C > ub) & (C > O) & (C > VW), mid & (H >= db) & (C < dt) & (C < O) & (C < VW), ub - .05 * A, dt + .05 * A)
    both('VWAP pullback in a trend', mid & (rs > .005) & (L <= VW) & (C > VW) & (C > O) & (P1(C, 6) > P1(VW, 6)), mid & (rs < -.005) & (H >= VW) & (C < VW) & (C < O) & (P1(C, 6) < P1(VW, 6)), VW - .25 * A, VW + .25 * A)
    both('VWAP stretch reversal', mid & (C < VW - .6 * A) & (C > O), mid & (C > VW + .6 * A) & (C < O), L - .2 * A, H + .2 * A)
    both('Gap and go', (bar == 2) & (gap > .01) & (C > O[:, :1]) & (RV > 1.5), (bar == 2) & (gap < -.01) & (C < O[:, :1]) & (RV > 1.5), rng(3)[1], rng(3)[0])
    both('Gap fade', (bar == 2) & (gap < -.01) & (C > O[:, :1]), (bar == 2) & (gap > .01) & (C < O[:, :1]), rng(3)[1], rng(3)[0])
    both('Late momentum (from 14:30)', (bar == 62) & (chg > .015) & (rs > .01), (bar == 62) & (chg < -.015) & (rs < -.01), C - .3 * A, C + .3 * A)
    both('Leader/laggard at 10:15', (bar == 11) & (rs > .015) & (C > VW) & (trend[:, None] == 1), (bar == 11) & (rs < -.015) & (C < VW) & (trend[:, None] == 0), VW - .2 * A, VW + .2 * A)
    for name, k in [('Baseline at 10:15', 11)]: both(name, bar == k, bar == k, C - .4 * A, C + .4 * A)
    test = np.searchsorted(days, SPLIT); last_bar = 70; rows = []
    for name, (sig, stop, side) in S.items():
        sig = np.broadcast_to(sig, C.shape) & np.isfinite(C); stop = np.broadcast_to(stop, C.shape)
        first = sig.argmax(1); di, sj = np.where(sig.any(1)); b = first[di, sj]
        k = b + 1 < last_bar; di, sj, b = di[k], sj[k], b[k]
        e = O[di, b + 1, sj]; st = stop[di, b, sj]; risk = side * (e - st) / e
        k = np.isfinite(risk) & (risk > .002) & (risk < .03); di, sj, b, e, st, risk = (z[k] for z in (di, sj, b, e, st, risk))
        for tg in (1.5, 3, None):
            t = e + side * (tg or 99) * abs(e - st); out = np.full(len(e), np.nan); live = np.ones(len(e), bool)
            for q in range(1, BARS):
                x = b + q; on = live & (x <= last_bar)
                if not on.any(): break
                y = np.minimum(x, BARS - 1); o, h, l, c = O[di, y, sj], H[di, y, sj], L[di, y, sj], C[di, y, sj]
                s = on & ((l <= st) if side > 0 else (h >= st)); out[s] = (np.minimum(o, st) if side > 0 else np.maximum(o, st))[s] if q > 1 else st[s]
                w = on & ~s & ((h >= t) if side > 0 else (l <= t)); out[w] = t[w]
                z = on & ~s & ~w & (x == last_bar); out[z] = c[z]; live &= ~(s | w | z)
            ok = np.isfinite(out); net = side * (out / e - 1) - COST; row = dict(setup=name, target=tg)
            for lab, m in (('train', ok & (di < test)), ('test', ok & (di >= test))):
                n = m.sum()
                if n < 30: row[lab] = None; continue
                r = net[m]; g = pd.Series(r).groupby(di[m]).mean()
                row[lab] = dict(trades=int(n), win=round((r > 0).mean() * 100, 1), avg=round(r.mean() * 100, 3), avgR=round((r / risk[m]).mean(), 3),
                                pf=round(r[r > 0].sum() / max(1e-9, -r[r < 0].sum()), 2), gross=round((r + COST).mean() * 100, 3), t=round(g.mean() / (g.std() / len(g) ** .5), 2))
            rows.append(row)
    # First half hour against the last half hour, for the index.
    a, z = IDX[:, 5] / prev(IDX[:, -1]) - 1, IDX[:, 74] / IDX[:, 68] - 1; k = np.isfinite(a) & np.isfinite(z)
    extra = dict(days=[days[0], days[-1], nd], first_last_corr=round(float(np.corrcoef(a[k], z[k])[0, 1]), 3))
    json.dump(dict(rows=rows, extra=extra), open(f'{d}/intraday.json', 'w'), indent=1, default=float)
    print(extra)
    for r in rows: print(f"{r['setup'][:52]:52} {r['target'] or '-':>4}", *[('%6d %5.1f%% %7.3f%% %7.3fR pf%5.2f gross%7.3f t%6.2f |' % tuple(x.values())) if x else 'too few |' for x in (r['train'], r['test'])])

if __name__ == '__main__': main(sys.argv[1])

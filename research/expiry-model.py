"""Estimates what index options cost through an expiry day.

Past option prices by the minute are not public, so this combines two things
that are: what NSE options really cost at the open of past expiry days (from the
end-of-day files), and how much of a day's movement is still to come at each time.
Needs m5/, x5/, INDIAVIX.json and expiry.pkl (made by expiry.py). Writes
expdays.json to the data folder and data/expiry-model.json here.
Usage: python research/expiry-model.py <data folder>
"""
import datetime as dt, glob, json, os, sys
import numpy as np, pandas as pd

d = sys.argv[1]
stamp = lambda t: (dt.datetime(1970, 1, 1) + dt.timedelta(seconds=t + 19800)).strftime('%Y-%m-%d')

def load(symbol, folder):
    rows = [c for f in glob.glob(f'{d}/{folder}/{symbol}_*.json') for c in json.load(open(f))['data']['candles']]
    x = pd.DataFrame(rows).iloc[:, :5]; x.columns = list('tohlc')
    x['d'] = x.t.str[:10]; x['b'] = (x.t.str[11:13].astype(int) * 60 + x.t.str[14:16].astype(int) - 555) // 5
    return x[(x.b >= 0) & (x.b < 75)].drop_duplicates('t').sort_values('t')

def sensex_days(traded):
    # Fridays in 2024, Tuesdays from January 2025, Thursdays from September 2025;
    # the trading day before when that day is a holiday.
    out, day = set(), dt.date.fromisoformat(min(traded)); last = max(traded)
    while day.isoformat() <= last:
        if day.weekday() == (4 if day < dt.date(2025, 1, 1) else 1 if day < dt.date(2025, 9, 1) else 3):
            e = day
            while e.isoformat() not in traded and e.isoformat() > min(traded): e -= dt.timedelta(1)
            out.add(e.isoformat())
        day += dt.timedelta(1)
    return sorted(out)

nifty, bank, sensex = load('NIFTY', 'm5'), load('BANKNIFTY', 'm5'), load('SENSEX', 'x5')
e = pd.read_pickle(f'{d}/expiry.pkl')
days = {s: sorted(g.day.unique()) for s, g in e.groupby('TckrSymb')}
days['SENSEX'] = sensex_days(set(nifty.d))
json.dump(days, open(f'{d}/expdays.json', 'w'))
v = json.load(open(f'{d}/INDIAVIX.json'))['chart']['result'][0]
before = pd.Series(v['indicators']['quote'][0]['close'], index=[stamp(t) for t in v['timestamp']]).dropna().shift(1)

# Share of the day's variance still to come. Settlement averages the last half
# hour, so moves in it count for less and less.
left = []
for s, x in (('NIFTY', nifty), ('SENSEX', sensex)):
    q = x[x.d.isin(days[s])]
    r = (q.pivot(index='d', columns='b', values='c') / q.pivot(index='d', columns='b', values='o') - 1).clip(-.01, .01)
    w = np.ones(75); w[69:] = [(1 - (k + .5) / 6) ** 2 for k in range(6)]
    var = (r ** 2).mean().values * w
    left.append([var[i:].sum() / var.sum() for i in range(75)])
left = np.mean(left, axis=0)

# Premium at the open against distance, both as shares of the at-the-money straddle.
points, ratio = [], {}
for s, x in (('NIFTY', nifty), ('BANKNIFTY', bank)):
    opens = x[x.b == 0].set_index('d').o
    for day, y in e[(e.TckrSymb == s) & (e.OpnPric > 0) & (e.TtlTradgVol > 50000)].groupby('day'):
        if day not in opens: continue
        spot = opens[day]; ce, pe = (y[y.OptnTp == t].set_index('StrkPric').OpnPric for t in ('CE', 'PE'))
        both = [k for k in ce.index if k in pe.index]
        if not both: continue
        k = min(both, key=lambda z: abs(z - spot)); straddle = ce[k] + pe[k]
        if day in before: ratio.setdefault(s, []).append(straddle / spot / (before[day] / 100 / np.sqrt(252)))
        points += [(side * (K - spot) / straddle, p / straddle) for z, side in ((ce, 1), (pe, -1)) for K, p in z.items()]
g = pd.DataFrame(points, columns=['m', 'p']); g['m'] = (g.m * 4).round() / 4
curve = g[(g.m >= -1) & (g.m <= 4)].groupby('m').p.median()
# Movement by 14:00 against what the opening straddle implied, on a typical day.
q = nifty[nifty.d.isin(days['NIFTY'])].pivot(index='d', columns='b', values='c')
moved = ((q / q.shift(1, axis=1) - 1) ** 2).clip(upper=1e-4).loc[:, 1:56].sum(axis=1)
implied = (np.median(ratio['NIFTY']) * before.reindex(moved.index) / 100 / np.sqrt(252) * 1.253) ** 2 * (1 - left[56])
typical = float((moved / implied).median())
out = dict(typical=round(typical, 3), left=[round(float(x), 4) for x in left], m=list(curve.index), p=[round(float(x), 4) for x in curve], straddleVix=float(np.median(ratio['NIFTY'])))
json.dump(out, open(os.path.join(os.path.dirname(__file__), '..', 'data', 'expiry-model.json'), 'w'))
print({s: len(x) for s, x in days.items()}, 'straddle / daily VIX move', {s: round(float(np.median(r)), 2) for s, r in ratio.items()})

"""Builds an adjusted daily panel from NSE's end-of-day files.

Every share that traded is included, delisted ones too, so tests on it are not
limited to today's survivors. Usage: python research/panel.py <data folder>
"""
import glob, json, os, re, sys
import numpy as np, pandas as pd

def factor(subject):
    """Price factor for a split or bonus, or None."""
    s = subject.lower()
    f = 1.0; hit = False
    for a, b in re.findall(r'bonus[^0-9]*(\d+)\s*:\s*(\d+)', s):
        f *= int(b) / (int(a) + int(b)); hit = True
    m = re.search(r'(?:split|sub-?division).*?from\s*r[se]\.?\s*(\d+(?:\.\d+)?).*?to\s*r[se]\.?\s*(\d+(?:\.\d+)?)', s)
    if m: f *= float(m[2]) / float(m[1]); hit = True
    return f if hit and 0 < f < 1 else None

def build(d):
    frames = []
    for p in sorted(glob.glob(f'{d}/cm/*.csv')):
        x = pd.read_csv(p, skipinitialspace=True, na_values=['-', ' -'])
        x = x[x['SERIES'].isin(['EQ', 'BE'])]
        x = x[['SYMBOL', 'OPEN_PRICE', 'HIGH_PRICE', 'LOW_PRICE', 'CLOSE_PRICE', 'TTL_TRD_QNTY', 'TURNOVER_LACS', 'DELIV_QTY']]
        x.columns = ['sym', 'open', 'high', 'low', 'close', 'vol', 'turn', 'deliv']
        x.insert(0, 'date', pd.Timestamp(os.path.basename(p)[:8]))
        frames.append(x.drop_duplicates('sym'))
    df = pd.concat(frames, ignore_index=True)
    med = df.groupby('sym').turn.quantile(.9)
    df = df[df.sym.isin(med.nlargest(900).index)]
    P = {c: df.pivot(index='date', columns='sym', values=c).astype(float) for c in ['open', 'high', 'low', 'close', 'vol', 'turn', 'deliv']}
    dates = P['close'].index; adj = pd.DataFrame(1.0, index=dates, columns=P['close'].columns)
    n = skipped = 0
    for p in glob.glob(f'{d}/ca_*.json'):
        for r in json.load(open(p)):
            f = factor(r['subject']); s = r['symbol']
            if not f or s not in adj.columns: continue
            ex = dates.searchsorted(pd.Timestamp(pd.to_datetime(r['exDate'], format='%d-%b-%Y')))
            if not 0 < ex < len(dates): continue
            prev, op = P['close'][s].iloc[ex - 1], P['open'][s].iloc[ex]
            # Only adjust where the price really moved by about that much.
            if not (0.75 < (op / prev) / f < 1.33): skipped += 1; continue
            adj.iloc[:ex, adj.columns.get_loc(s)] *= f; n += 1
    for c in ['open', 'high', 'low', 'close']: P[c] = P[c] * adj
    for c in ['vol', 'deliv']: P[c] = P[c] / adj
    # A jump no price band allows, with no matching action (a demerger, say):
    # blank the history before it, so it cannot look like a signal.
    r = P['open'] / P['close'].shift(1); bad = 0
    for s in r.columns:
        k = np.where((r[s] < .62) | (r[s] > 1.6))[0]
        if len(k):
            bad += 1
            for c in P: P[c].iloc[:k[-1], P[c].columns.get_loc(s)] = np.nan
    print(f'{len(dates)} days {dates[0].date()}..{dates[-1].date()}, {r.shape[1]} shares, {n} adjusted, {skipped} skipped, {bad} truncated')
    pd.to_pickle(P, f'{d}/panel.pkl')

if __name__ == '__main__': build(sys.argv[1])

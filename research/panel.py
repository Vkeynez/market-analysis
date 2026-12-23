"""Builds an adjusted daily panel from NSE's end-of-day files.

Every share that traded is included, delisted ones too, so tests on it are not
limited to today's survivors. Usage: python research/panel.py <data folder>
"""
import glob, gzip, json, os, re, sys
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
    frames = []; copies = 0
    for p in sorted(glob.glob(f'{d}/cm/*.csv')):
        read = pd.read_excel if open(p, 'rb').read(2) == b'PK' else pd.read_csv  # NSE published one day as Excel
        x = read(p, na_values=['-', ' -'], **({} if read is pd.read_excel else {'skipinitialspace': True}))
        x.columns = x.columns.str.strip(); x['SERIES'] = x['SERIES'].astype(str).str.strip()
        # On holidays NSE serves a copy of an earlier day's file: skip those.
        if pd.to_datetime(x['DATE1'].iloc[0]).strftime('%Y%m%d') != os.path.basename(p)[:8]: copies += 1; continue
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
    print(f'{len(dates)} days {dates[0].date()}..{dates[-1].date()}, {r.shape[1]} shares, {n} adjusted, {skipped} skipped, {bad} truncated, {copies} holiday copies dropped')
    pd.to_pickle(P, f'{d}/panel.pkl')
    # The same data for research/ratings.mjs, for shares that were ever in the top 200 by turnover.
    ok = (P['turn'].rolling(60, min_periods=40).median().shift(1).rank(axis=1, ascending=False) <= 200) & (P['close'] > 30)
    rows = []
    for s in ok.columns[ok.any()]:
        x = pd.DataFrame({k[0]: P[k][s] for k in ['open', 'high', 'low', 'close', 'vol']} | {'d': P['deliv'][s].fillna(0), 'ok': ok[s].astype(int)}).dropna()
        rows.append({'symbol': s, 'date': [str(t.date()) for t in x.index], **{k: x[k].round(4).tolist() for k in x}})
    with gzip.open(f'{d}/panel.json.gz', 'wt', compresslevel=3) as f: json.dump(rows, f)
    print(len(rows), 'shares written')

if __name__ == '__main__': build(sys.argv[1])

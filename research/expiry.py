"""What buying cheap out-of-the-money options on expiry day has paid.

Uses NSE's end-of-day F&O files: each option's open, high, low and close on its
expiry day. Usage: python research/expiry.py <data folder>
"""
import glob, json, os, sys, zipfile
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pandas as pd

COLS = ['FinInstrmTp', 'TckrSymb', 'XpryDt', 'StrkPric', 'OptnTp', 'OpnPric', 'HghPric', 'LwPric', 'ClsPric', 'PrvsClsgPric', 'UndrlygPric', 'SttlmPric', 'OpnIntrst', 'ChngInOpnIntrst', 'TtlTradgVol', 'NewBrdLotQty']

def one(p):
    try:
        with zipfile.ZipFile(p) as z: x = pd.read_csv(z.open(z.namelist()[0]), usecols=COLS)
    except Exception as e: return p, str(e)
    day = pd.Timestamp(os.path.basename(p)[:8]).strftime('%Y-%m-%d')
    i = x[(x.FinInstrmTp == 'IDO') & x.TckrSymb.isin(['NIFTY', 'BANKNIFTY'])]
    e = i[(i.XpryDt == day) & (i.TtlTradgVol > 0)].copy(); e.insert(0, 'day', day)
    # Put/call and max pain of the nearest expiry, for the context tests.
    out = []
    for s, g in i.groupby('TckrSymb'):
        g = g[g.XpryDt > day]
        if g.empty: continue
        g = g[g.XpryDt == g.XpryDt.min()]; ce, pe = g[g.OptnTp == 'CE'], g[g.OptnTp == 'PE']
        ks = np.sort(g.StrkPric.unique()); cs, co, ps, po = ce.StrkPric.values, ce.OpnIntrst.values, pe.StrkPric.values, pe.OpnIntrst.values
        pain = [(np.maximum(k - cs, 0) * co).sum() + (np.maximum(ps - k, 0) * po).sum() for k in ks]
        u = g.UndrlygPric.iloc[0]
        out.append(dict(day=day, sym=s, expiry=g.XpryDt.iloc[0], spot=u, pcr=po.sum() / max(1, co.sum()), pain=ks[int(np.argmin(pain))], callwall=cs[co.argmax()] if len(cs) else None, putwall=ps[po.argmax()] if len(ps) else None))
    f = x[x.FinInstrmTp.isin(['STF', 'IDF'])].sort_values('XpryDt').groupby('TckrSymb').agg(oi=('OpnIntrst', 'sum'), doi=('ChngInOpnIntrst', 'sum'), c=('ClsPric', 'first'), pc=('PrvsClsgPric', 'first'), spot=('UndrlygPric', 'first')).reset_index(); f.insert(0, 'day', day)
    return e, pd.DataFrame(out), f

def summarize(b, buy, settle, high):
    x = b[settle] / b[buy]; h = b[high] / b[buy]
    fee = 1 - (0.005 + 0.0015)  # slippage, tax and charges on a cheap option
    return dict(n=len(b), expired_worthless=round((b[settle] < .05 * b[buy]).mean() * 100, 1), hold_return=round((x.mean() * fee - 1) * 100, 1), touched_2x=round((h >= 2).mean() * 100, 1),
                touched_3x=round((h >= 3).mean() * 100, 1), touched_5x=round((h >= 5).mean() * 100, 1), touched_10x=round((h >= 10).mean() * 100, 1), sell_at_2x_return=round((np.where(h >= 2, 2, x).mean() * fee - 1) * 100, 1), sell_at_3x_return=round((np.where(h >= 3, 3, x).mean() * fee - 1) * 100, 1), sell_at_5x_return=round((np.where(h >= 5, 5, x).mean() * fee - 1) * 100, 1))

if __name__ == '__main__':
    d = sys.argv[1]
    with ProcessPoolExecutor(3) as ex: r = [q for q in ex.map(one, sorted(glob.glob(f'{d}/fo/*.zip')), chunksize=8)]
    bad = [q for q in r if len(q) == 2]; r = [q for q in r if len(q) == 3]; print('files', len(r), 'unreadable', len(bad), bad[:2])
    e, c, f = (pd.concat([q[k] for q in r], ignore_index=True) for k in range(3)); e.to_pickle(f'{d}/expiry.pkl'); c.to_pickle(f'{d}/chainctx.pkl'); f.to_pickle(f'{d}/fut.pkl')
    e['intr'] = np.where(e.OptnTp == 'CE', e.UndrlygPric - e.StrkPric, e.StrkPric - e.UndrlygPric).clip(0)
    e = e[(e.OpnPric > 0) & (e.TtlTradgVol > 1000 * 50)]; res = {}
    print('expiry days', e.groupby('TckrSymb').day.nunique().to_dict())
    for s, g in e.groupby('TckrSymb'):
        for lo, hi in [(1, 3), (3, 6), (6, 12), (12, 25), (25, 60), (60, 150)]:
            b = g[(g.OpnPric >= lo) & (g.OpnPric < hi)]
            if len(b) > 40: res[f'{s} bought at open, Rs {lo}-{hi}'] = dict(days=int(b.day.nunique()), **summarize(b, 'OpnPric', 'intr', 'HghPric'))
    # The rating for the hero/zero rule: NIFTY options bought at Rs 5-20, held to expiry.
    b = e[(e.TckrSymb == 'NIFTY') & (e.OpnPric >= 5) & (e.OpnPric < 20)].copy()
    b['ret'] = b.intr / b.OpnPric * (1 - 0.0065) - 1; b['x'] = b.HghPric / b.OpnPric
    def row(q):
        g = q.groupby('day').ret.mean()
        return dict(trades=len(q), win=(q.ret > 0).mean(), avg=q.ret.mean(), edge=q.ret.mean(), pf=q.ret[q.ret > 0].sum() / -q.ret[q.ret < 0].sum(), t=g.mean() / (g.std() / len(g) ** .5))
    days = sorted(b.day.unique()); cut = days[len(days) // 2]
    res['hero'] = dict(id='hero:cheap', grade='D' if row(b)['edge'] < 0 else 'C', **{'from': days[0], 'to': days[-1]}, days=len(days), **row(b), first=row(b[b.day < cut]), second=row(b[b.day >= cut]),
                       odds=dict(worthless=(b.intr < .05 * b.OpnPric).mean(), x3=(b.x >= 3).mean(), x5=(b.x >= 5).mean()))
    json.dump(res, open(f'{d}/expiry.json', 'w'), indent=1, default=float)
    for k, v in res.items(): print(k, v)

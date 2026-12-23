# Market analysis

One page for following the Indian share market, for trading and for investing.

```
npm install
npm start        # http://127.0.0.1:3000
npm test
```

Needs Node 20 or later. No API key. `PORT` changes the port. `HOST=0.0.0.0` lets other
devices open the page, and then `APP_PASSWORD` (10 or more characters) is required.

## What is on the page

- **Market strip:** NIFTY 50, SENSEX, BANK NIFTY, India VIX, USD/INR, Brent.
- **Any NSE or BSE share:** search, a watchlist saved in the browser, candles from
  one day to ten years with volume, RSI, moving averages (6M, 1Y) and VWAP (1D, 5D).
- **Trading:** six trend checks, pivot levels, ATR and a position size calculator.
- **Investing:** six company checks, 52-week range, analyst targets, returns, valuation.
- **Market:** NIFTY 50 scanner with filters, sectors, and headlines.

The checks and their limits are in `lib/analysis.js`. They describe the numbers;
they are not advice to buy or sell.

## Where prices come from

Yahoo Finance's unofficial endpoints, suitable for personal use. **NSE and BSE prices
are 15 minutes delayed**, and the endpoints can change or refuse requests without
notice. The page refreshes every 10 seconds in market hours and every minute otherwise.

All of this is in `lib/provider.js`. For live prices, write a module with the same
exports on top of a broker API (Upstox, Zerodha Kite, Angel One) and import it in
`server.js`.

Known gap: Yahoo sometimes lacks a day's candle for an index (NIFTY 50 on
22 December 2026, for example). Averages then skip that day.

## Hosting on Render

`render.yaml` describes a free web service in Singapore. In Render choose **New, Blueprint**,
pick this repository, and type a password for `APP_PASSWORD` when asked.

Render's 750 free hours a month are shared by every free service in a workspace, and all
of them stop when the hours run out. Do not add a keep-awake ping to this app in a
workspace that already runs an always-on service. The free service sleeps after 15
minutes without visitors and takes about a minute to wake.

Keep it private: the price sources are for personal use.

## Files

| Path | Purpose |
|---|---|
| `server.js` | Web server, caching, live stream |
| `lib/provider.js` | Market data source |
| `lib/hub.js` | Polls quotes once for all open pages |
| `lib/auth.js` | Password login for a hosted copy |
| `lib/analysis.js` | Indicators, checks, position size |
| `public/` | The page |
| `data/nifty50.csv` | Fallback index list, used if NSE's current one cannot be fetched |

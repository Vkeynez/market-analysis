# Market analysis

One page for following the Indian share market, for trading and for investing.

```
npm install
npm start        # http://127.0.0.1:3000
npm test
npm run start:mac  # on a Mac whose security software replaces certificates
npm run start:kite # the same, with live prices from Kite (run `kite auth login` first, each morning)
npm run check    # can this computer reach the data sources?
```

Needs Node 20 or later. No API key needed. `PORT` changes the port. `HOST=0.0.0.0` lets other
devices open the page, and then `APP_PASSWORD` (10 or more characters) is required.


The first screen shows the indices, a large chart of the one you tap, today's expiry window and the
paper account; the heatmap, calls and ratings follow. The menu at the side (at the bottom on a phone)
opens each part in full, and so does tapping its card. Back, Esc or the browser's back button returns.
The arrow on a card makes it small or large. The buttons at the top right collapse every card, pause
motion, and switch between light and dark. Your choices are remembered in that browser.

## What is on the page

- **Market strip:** NIFTY 50, SENSEX, BANK NIFTY, India VIX, USD/INR, Brent.
- **Trading calls:** intraday shares, index options, expiry-day hero/zero, swing and
  long term, each with entry, stop, target and its backtest rating.
  Tap a card to see why the call was made, when, how to trade it, and the profit and loss in rupees and percent.
- **SMC:** a page for Smart Money Concepts, for intraday, options and swing. It has about 25 concepts for day trades and
  21 for swing (liquidity, structure, order blocks and gaps, premium and discount, and combinations), each with
  its rating, today's results and its calls. "High volume and volatile" applies them to the busiest shares of the NIFTY 200.
- **India or World:** the switch above the indices shows markets that trade through the night:
  crypto, index futures, metals, energy, currencies, and GIFT Nifty when NSE gives its price.
- **Market light and sources:** the top bar says if the Indian market is live or closed. The letters
  beside it (Kite, Yahoo, Upstox, NSE) show which sources are answering; tap them for details.
- **Paper-trading agent:** trades ₹5,00,000 of practice money on calls that meet your
  settings, and shows the money used for each one. It cannot place real orders.
- **Backtest agent and ratings:** every setup rated A to D after costs, and re-tested on the
  latest three months after each market day.
- **Option chain and big money:** open interest levels, put/call ratio, max pain, FII/DII
  flows and futures build-up.
- **Any NSE or BSE share:** search, a watchlist saved in the browser, candles from
  one day to ten years with volume, RSI, moving averages (6M, 1Y) and VWAP (1D, 5D).
- **Trading:** six trend checks, pivot levels, ATR and a position size calculator.
- **Investing:** six company checks, 52-week range, analyst targets, returns, valuation.
- **Market:** NIFTY 50 scanner with filters, sectors, and headlines.

The checks and their limits are in `lib/analysis.js`. They describe the numbers;
they are not advice to buy or sell.

## Trading calls and ratings

`lib/setups.js` holds every rule once. The live calls, the backtests and the paper agent all
use it, so a rating describes exactly the rule shown on the page.

| Rating | Meaning |
|---|---|
| A | Made money after costs in both halves of the test, and unlikely to be luck |
| B | Made money in both halves, but it could be luck |
| C | Mixed or close to zero |
| D | Lost money after costs. Hidden unless you ask to see them |

Swing and long-term setups are compared with the average share: D there means it did worse than that.

No setup is rated A. Every intraday share setup with enough trades is rated D, except one for busy shares that is close to zero (C). Limits to know:

- Option results use modelled prices, because past option prices by the minute are not public:
  Black-Scholes with India VIX for index options, and for expiry-day signals a curve fitted to
  NIFTY and BANK NIFTY opening prices, scaled by VIX and time left. SENSEX, FIN NIFTY and
  MIDCAP NIFTY use that curve without option prices of their own. Real SENSEX options were
  dearer than modelled on the one day checked, so trust the D grades more than the size of a loss.
- Candle patterns and support and resistance were tested on options too, with 62 rules (`research/patterns.mjs`,
  run with `node research/ratings.mjs <data folder> patterns`). The app does not use them. After costs, trades lost 0.6%
  on average on candle patterns, 0.8% on bounces off a level and 0.4% on retests, and made 0.6% on breaks of a level
  (2022 to 2026).
- The option ratings use five years, 2022 to 2026 (the intraday share ratings start in 2024). All years are priced as if
  today's expiry days applied. Rated on 2024 to 2026 alone, as they were first, the setups rated B and C made 0.5% a trade,
  but had lost 0.3% a trade in 2022 and 2023. Rated B now: both "strong first hour" setups, and buying a put on a gap fade,
  on the SMC "power of three" and on the SMC "sweep, then change of character". The last one made only 0.1% a trade.
- With C as the lowest rating, the agent takes few "strong first hour" trades: an opening range breakout has usually
  taken the place already, as it holds one such option trade per index.
- About 220 setups were tested, so some B and C ratings will be chance.
- The SMC rules are in `lib/smc.js`. A rule only uses bars that have closed, and a test checks that. On past prices the
  intraday ones lost money after costs, apart from selling on "power of three" in busy shares, which came out near zero.
- Busy shares are up to 30 from the NIFTY 200, outside the NIFTY 50, with 1.5 times their usual volume for the time of day and a usual
  daily move above 2%. They are picked every five minutes from 09:40 to 14:05,
  and once more if the app is opened later.
- The agent never takes SMC intraday share trades, whatever the lowest rating is. SMC option and swing calls are not affected.
- The agent can hold one SMC option trade and one from the other rules on the same index.
- Hero/zero covers NIFTY, SENSEX, BANK NIFTY, FIN NIFTY and MIDCAP NIFTY, each on its own expiry
  day. Signals come between 14:00 and 14:55, except bounces (below), and trades are sold by 15:15 (`lib/expiry.js`).
- "Return to the option's major low" watches the options' own one-minute charts from 12:30 and buys one
  option, with a stop 10% under the low it held. With Kite it watches live prices, else it checks once a minute. It lost money in testing, on estimated prices.
- After the close on expiry days the app saves the real one-minute option prices in `data/options/` (not on
  Render). It must be running between 15:35 and midnight; the page can be closed. `node research/recorded.mjs` tests the
  rule on them.
- Hero/zero paper trades, except bounces, also buy the opposite option unless you untick that in the agent's settings.
  Both are sold when together they are worth 2.5 times their cost, or at 15:15. This lost money in testing too.
- For SENSEX only the last traded price is free, so paper trades assume a 1% gap on each side of it.
- Open interest by the minute is not public for past days, so "writers leaving" is shown but not rated.
- The agent stops at a 2% loss in a day, holds at most 10 trades, and opens no day trade
  after 14:45 (14:58 for hero/zero).

`node research/replay.mjs <data folder>` runs past days through the live engine and agent.

Settings can go in a file named `.env` next to `server.js`, one `NAME=value` on each line. Git ignores it. Two
running copies of the app must not share one database: each would overwrite the other's account.

| Setting | Effect |
|---|---|
| `DATABASE_URL` | Keeps the paper account in Postgres (Neon). Otherwise `data/state.json`. A new database starts with a copy of that file |
| `ANTHROPIC_API_KEY` | Lets you tick "Let Claude turn calls down" in the agent's settings. Claude then picks which calls to take and gives reasons (paid, at most 40 requests a day). The Paper page shows the requests, tokens and approximate cost |
| `KITE_CLI` | Path to Zerodha's `kite` program, for live prices. Run `kite auth login` first, each morning |

With `KITE_CLI` set, share and index prices come from Kite about every second, and Yahoo only fills in what Kite
lacks. The options you hold, the open index-option calls, the open expiry calls and the options close to their low of
the day ("Get ready") update about every two seconds, and a bounce is bought on the live turn. The card also
shows what the one-minute check would have paid. If Claude picks the trades, its answer adds some seconds. `KITE_CLI=kite npm run kite` tests the connection.
Without it they are one to two minutes old, because free sources publish option prices once a minute.

Use `KITE_CLI` only on your own computer: its sign-in can place real orders and must not
sit on a hosted server. This app only ever runs `kite market quote`. It has not been
tested against a real Kite account yet.

## Sharing paper trades

**Share my trades** on the Paper page puts your paper trades in this repository, on the branch `paper-trades`: one
file for each person, never on the branch of the code. Others see them when they refresh their page (it also looks
every minute). Anyone who can open the repository can see them, and old versions stay in its history. To share,
your computer must be signed in to GitHub with an account that can push here; to look, being able to `git pull` is enough.

Before each new paper trade the app gets the latest shared trades, and does not take one that somebody else already
has: the same call, or an open trade of the same type in the same share or index and direction. It can only know about trades
that were shared. If others are known to share and GitHub does not answer, the trade waits.

The page also says when a newer version of the app is on GitHub, or was pulled but not yet started.

## Where prices come from

Yahoo Finance's unofficial endpoints, suitable for personal use. **NSE and BSE prices
are marked as 15 minutes delayed** (often they are only seconds behind), and the endpoints can change or refuse requests without
notice. The page refreshes every 3 seconds in market hours and every minute otherwise.

Day calls use Upstox's public five-minute candles; option chains and flows come from NSE
(`lib/feeds.js`). Where NSE refuses, option chains come from the page behind Upstox's own website, which is not a
documented service and can change.

All of the Yahoo part is in `lib/provider.js`. For live prices, write a module with the same
exports on top of a broker API (Upstox, Zerodha Kite, Angel One) and import it in
`server.js`.

If nothing loads, `npm run check` names the cause for each source. The app trusts the
certificates your computer trusts (Node 22.19 or later) and uses `HTTPS_PROXY` when Node allows it.

Known gap: Yahoo sometimes lacks a day's candle for an index (NIFTY 50 on
22 December 2026, for example). Averages then skip that day.

## On a phone

Hosting it (below) works anywhere. To use your own computer instead, start it with
`HOST=0.0.0.0` and `APP_PASSWORD`, then open the address it prints on a phone on the same Wi-Fi.

## Hosting on Render

`render.yaml` describes a free web service in Singapore, with the paper account in a free Neon database.

1. In Neon, create a project in the Singapore region, press **Connect** and copy the connection string.
2. To keep the paper trades of your computer: put `DATABASE_URL=<that string>` in `.env` there, start the app once,
   check that the Paper page says "saved in your cloud database", stop the app and take the line out again.
   If Render already has the string, suspend the service there first and resume it after you have stopped the app.
3. In Render choose **New, Blueprint**, pick this repository, and fill in `APP_PASSWORD` (10 characters or more) and
   `DATABASE_URL`. `ANTHROPIC_API_KEY` can stay empty. The Paper page says so when the database cannot be used, and why.

Supabase works in place of Neon. Use its **Session pooler** string: the Direct connection cannot be reached from Render.

NSE refuses cloud servers, and Yahoo gives them fewer figures. A hosted copy then takes the option chain, expiry dates,
lot sizes and holidays from Upstox, and prices from a Yahoo page without company figures. The daily figures of
institutions and share futures, GIFT Nifty and P/E ratios are missing there.

Everyone who signs in uses the same paper account. Do not run a second copy on the same database. A hosted copy
updates itself after each push to the branch, reads the trades shared on GitHub, and cannot share there. It has no Kite.

Render's 750 free hours a month are shared by every free service in a workspace, and all
of them stop when the hours run out. The free service sleeps after 15 minutes without
visitors, takes about a minute to wake, and the agents stop while it sleeps. So while the
paper agent is on, or a day trade is open, the app visits its own address every ten minutes
from 09:00 to 15:50 on trading days (`lib/awake.js`). That uses about 150 hours a month, which
does not fit next to an always-on service. Somebody has to open the page once in the morning to wake it.

Keep it private: the price sources are for personal use.

## Files

| Path | Purpose |
|---|---|
| `server.js` | Web server, caching, live stream |
| `lib/provider.js` | Market data source |
| `lib/hub.js` | Polls quotes once for all open pages |
| `lib/auth.js` | Password login for a hosted copy |
| `lib/analysis.js` | Indicators, checks, position size |
| `lib/setups.js` | Every trading rule |
| `lib/engine.js`, `lib/feeds.js` | Live calls and their data |
| `lib/backtest.js`, `lib/checker.js` | Backtests and the backtest agent |
| `lib/paper.js`, `lib/agent.js` | Paper account and its agent |
| `lib/share.js` | Shares paper trades through this repository |
| `data/ratings.json` | Backtest results, written by `research/ratings.mjs` |
| `public/` | The page |
| `data/nifty50.csv` | Fallback index list, used if NSE's current one cannot be fetched |

## Keeping the paper account

The paper account is saved in `data/state.json` after every change. Versions before 29 December 2026 could stop
saving, so before you stop one of those, run `npm run save-paper` while it is still running.

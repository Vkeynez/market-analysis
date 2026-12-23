// Taxes and charges on NSE since 1 April 2026, with Zerodha's brokerage.
// Rates are fractions of the value traded.
const RATES = {
  intraday: { brokerage: (v) => Math.min(20, v * 0.0003), sttBuy: 0, sttSell: 0.00025, exchange: 0.0000307, stamp: 0.00003, dp: 0 },
  delivery: { brokerage: () => 0, sttBuy: 0.001, sttSell: 0.001, exchange: 0.0000307, stamp: 0.00015, dp: 15.34 },
  options: { brokerage: () => 20, sttBuy: 0, sttSell: 0.0015, exchange: 0.0003553, stamp: 0.00003, dp: 0 },
};
const SEBI = 0.000001, GST = 0.18;

// Charge for one order. `kind` is intraday, delivery or options.
export function charge(kind, buy, value) {
  if (!(value > 0)) return 0;
  const r = RATES[kind], b = r.brokerage(value), x = value * r.exchange, s = value * SEBI;
  return b + x + s + GST * (b + x + s) + value * (buy ? r.sttBuy + r.stamp : r.sttSell) + (buy ? 0 : r.dp);
}
export const roundTrip = (kind, buyValue, sellValue) => charge(kind, true, buyValue) + charge(kind, false, sellValue);

// What a simulated fill gives up against the quoted price.
export const SLIP = { intraday: 0.0003, delivery: 0.0005, options: 0.0025 };

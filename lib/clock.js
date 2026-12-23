// Trading hours at NSE, in India time, under the rules in force since 7 Dec 2026.
export const OPEN = 9 * 60 + 15;
export const CLOSE = 15 * 60 + 30;      // cash shares, and index options on their expiry day
export const FNO_CLOSE = 15 * 60 + 45;  // all other futures and options

export function ist(ms = Date.now()) {
  const d = new Date(ms + 19800_000), iso = d.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), weekday: d.getUTCDay() };
}
export const toMs = (date, minutes) => Date.parse(`${date}T00:00:00Z`) - 19800_000 + minutes * 60_000;
export const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const barTime = (bar) => hhmm(OPEN + bar * 5);

export function session(now, holidays) {
  const t = ist(now);
  if (t.weekday === 0 || t.weekday === 6 || holidays.has(t.date)) return { ...t, state: 'closed', tradingDay: false };
  return { ...t, tradingDay: true, state: t.minutes < OPEN ? 'before' : t.minutes < CLOSE ? 'open' : 'after' };
}
export function prevTradingDay(date, holidays) {
  for (let ms = Date.parse(`${date}T00:00:00Z`) - 86400_000; ; ms -= 86400_000) {
    const d = new Date(ms), iso = d.toISOString().slice(0, 10);
    if (d.getUTCDay() % 6 && !holidays.has(iso)) return iso;
  }
}
export function nextTradingDay(date, holidays) {
  for (let ms = Date.parse(`${date}T00:00:00Z`) + 86400_000; ; ms += 86400_000) {
    const d = new Date(ms), iso = d.toISOString().slice(0, 10);
    if (d.getUTCDay() % 6 && !holidays.has(iso)) return iso;
  }
}

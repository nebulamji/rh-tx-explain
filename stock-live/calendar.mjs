// Vendored from github.com/newjazzcity/stock-token-live @ 49b72b9 (MIT, New Jazz City). Change it there, then copy here.
// US exchange calendar for 2026-2028, from NYSE's own page: https://www.nyse.com/trade/hours-calendars (read 2026-11-28).
// Holidays: every NYSE market is closed. Early closes: the core session ends at 1:00 p.m. ET and the late sessions
// (NYSE Arca, NYSE American, NYSE National, NYSE Texas) end at 5:00 p.m. ET.
// Sessions (NYSE Arca Equities, the widest NYSE schedule): early 4:00-9:30 a.m., core 9:30 a.m.-4:00 p.m., late 4:00-8:00 p.m. ET.
// Outside those hours no NYSE market trades. Overnight venues may (Chainlink's 24/5 streams have an "overnight" session),
// but Chainlink doesn't publish their hours, so this file never claims them: it calls that window "off-hours".
// Dates outside 2026-2028 return state "unknown" (this table is not extended by guessing).

export const SOURCE = 'https://www.nyse.com/trade/hours-calendars';
export const HOLIDAYS = {
  '2026-01-01': "New Year's Day", '2026-01-19': 'Martin Luther King, Jr. Day', '2026-02-16': "Washington's Birthday", '2026-04-03': 'Good Friday',
  '2026-05-25': 'Memorial Day', '2026-06-19': 'Juneteenth', '2026-07-03': 'Independence Day (observed)', '2026-09-07': 'Labor Day',
  '2026-11-26': 'Thanksgiving Day', '2026-12-25': 'Christmas Day',
  '2027-01-01': "New Year's Day", '2027-01-18': 'Martin Luther King, Jr. Day', '2027-02-15': "Washington's Birthday", '2027-03-26': 'Good Friday',
  '2027-05-31': 'Memorial Day', '2027-06-18': 'Juneteenth (observed)', '2027-07-05': 'Independence Day (observed)', '2027-09-06': 'Labor Day',
  '2027-11-25': 'Thanksgiving Day', '2027-12-24': 'Christmas Day (observed)',
  // 2028: New Year's Day falls on a Saturday, so NYSE observes no New Year's holiday that year.
  '2028-01-17': 'Martin Luther King, Jr. Day', '2028-02-21': "Washington's Birthday", '2028-04-14': 'Good Friday', '2028-05-29': 'Memorial Day',
  '2028-06-19': 'Juneteenth', '2028-07-04': 'Independence Day', '2028-09-04': 'Labor Day', '2028-11-23': 'Thanksgiving Day', '2028-12-25': 'Christmas Day',
};
export const EARLY_CLOSES = new Set(['2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24']);
const FIRST = 2026, LAST = 2028;
const H = (h, m = 0) => h * 60 + m;

const fmt = new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short'});
// The Eastern Time wall clock for a UTC instant (DST handled by the platform's time zone data).
export function et(ms) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return {date: `${p.year}-${p.month}-${p.day}`, year: Number(p.year), minutes: Number(p.hour) * 60 + Number(p.minute), weekday: p.weekday, clock: `${p.hour}:${p.minute}`,
    clockS: `${p.hour}:${p.minute}:${p.second}`};
}
const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = date => new Date(date + 'T12:00:00Z').getUTCDay(); // 0 Sunday .. 6 Saturday
export const inRange = date => { const y = Number(date.slice(0, 4)); return y >= FIRST && y <= LAST; };
export const isTradingDay = date => weekday(date) >= 1 && weekday(date) <= 5 && !HOLIDAYS[date];
function nextTradingDay(date) { let d = date; for (let i = 0; i < 10; i++) { d = addDays(d, 1); if (!inRange(d)) return null; if (isTradingDay(d)) return d; } return null; }
const closedWhy = date => HOLIDAYS[date] ? `${HOLIDAYS[date]} (NYSE holiday)` : weekday(date) === 0 ? 'Sunday' : weekday(date) === 6 ? 'Saturday' : 'no session';

// The exchange session at an instant:
//   regular    core session (9:30 a.m. to 4:00 p.m. ET, or 1:00 p.m. on an early-close day)
//   extended   early (4:00-9:30 a.m.) or late (4:00-8:00 p.m., or 1:00-5:00 p.m. on an early-close day) session
//   off-hours  no NYSE session, on a night that leads into a trading day (overnight venues may trade; hours unpublished)
//   closed     weekend, holiday, or the night after the last session before one
//   unknown    outside 2026-2028
export function session(ms) {
  const t = et(ms), base = {et: `${t.date} ${t.clock} ET (${t.weekday})`, source: SOURCE};
  if (!inRange(t.date)) return {...base, state: 'unknown', why: `${t.date} is outside the 2026-2028 calendar this check carries`};
  const early = EARLY_CLOSES.has(t.date), next = nextTradingDay(t.date);
  const nextOpen = next ? `${next} 09:30 ET` : null;
  if (isTradingDay(t.date)) {
    const close = early ? H(13) : H(16), late = early ? H(17) : H(20), halfDay = early ? ' (early close: 1:00 p.m. ET)' : '';
    if (t.minutes < H(4)) return {...base, state: 'off-hours', halfDay: early, why: 'before the early session (4:00 a.m. ET): no NYSE market is open', nextRegularOpen: `${t.date} 09:30 ET`};
    if (t.minutes < H(9, 30)) return {...base, state: 'extended', halfDay: early, why: 'early trading session (4:00-9:30 a.m. ET)' + halfDay, nextRegularOpen: `${t.date} 09:30 ET`};
    if (t.minutes < close) return {...base, state: 'regular', halfDay: early, why: 'core session' + halfDay, nextRegularOpen: null};
    if (t.minutes < late) return {...base, state: 'extended', halfDay: early, why: `late trading session (until ${early ? '5:00' : '8:00'} p.m. ET)` + halfDay, nextRegularOpen: nextOpen};
    if (next === addDays(t.date, 1)) return {...base, state: 'off-hours', halfDay: early, why: 'after the late session: no NYSE market is open until 4:00 a.m. ET', nextRegularOpen: nextOpen};
    const gap = addDays(t.date, 1);
    return {...base, state: 'closed', halfDay: early, why: `after ${early ? "today's early close" : "today's last session"}; next: ${closedWhy(gap)}`, nextRegularOpen: nextOpen};
  }
  if (t.minutes >= H(20) && next === addDays(t.date, 1))
    return {...base, state: 'off-hours', halfDay: false, why: `${closedWhy(t.date)}, evening before a trading day: no NYSE market is open until 4:00 a.m. ET`, nextRegularOpen: nextOpen};
  return {...base, state: 'closed', halfDay: false, why: closedWhy(t.date), nextRegularOpen: nextOpen};
}

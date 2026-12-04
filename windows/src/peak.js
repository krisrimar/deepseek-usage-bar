'use strict';

// DeepSeek bills peak rates only during two windows on genuine Chinese
// working days, and off-peak (exactly half price) at every other moment.
//
//   peak  <=>  Mon-Fri, Beijing  AND  UTC hour in [01:00,04:00) or [06:00,10:00)
//              AND  the Beijing date is not a public holiday
//
// The schedule is published in Beijing time (09:00-12:00 and 14:00-18:00),
// which is the same as the UTC windows above because Beijing is a whole number
// of hours from UTC. Anchoring the windows in UTC and the holiday lookup in
// Beijing keeps both unambiguous, and makes the local-time display follow DST
// automatically rather than drifting twice a year.
//
// Source: https://api-docs.deepseek.com/quick_start/pricing

const {
  BEIJING_OFFSET_MS,
  holidayName,
  isHoliday,
} = require('./holidays');
const {
  startOfZonedDay,
  addZonedDays,
  clockText,
} = require('./time');

// UTC hours at which peak begins and ends. Half-open: [1,4) and [6,10).
const peakWindowHours = [
  [1, 4],
  [6, 10],
];

// How far ahead nextTransition scans for a state change, in days.
//
// The longest off-peak run the shipped table produces is the Spring Festival
// block when it follows a weekend: Friday 2026-02-13 10:00 UTC to Tuesday
// 2026-02-24 01:00 UTC, ten days and fifteen hours. Twelve days clears that.
const transitionScanDays = 12;

const MINUTE_MS = 60_000;

// Beijing is UTC+8 year-round and the shipped table only covers years after
// China stopped observing DST (1991). Reading the weekday off a shifted instant
// is exact for this table and keeps the minute-by-minute scan off Intl.
function beijingWeekday(date) {
  return new Date(date.getTime() + BEIJING_OFFSET_MS).getUTCDay(); // 0 = Sunday
}

function isPeak(date) {
  const weekday = beijingWeekday(date);
  if (weekday === 0 || weekday === 6) return false; // Mon-Fri only
  const hour = date.getUTCHours();
  if (!peakWindowHours.some(([start, end]) => hour >= start && hour < end)) {
    return false;
  }
  return !isHoliday(date);
}

function state(date) {
  return isPeak(date) ? 'peak' : 'offPeak';
}

/**
 * Why `date` is off-peak, or null when it is peak.
 *
 * The three cases are exactly the three ways isPeak can fail, read in the
 * order it tests them: weekend, then holiday, then the hour. A make-up workday
 * (调休) is a weekend day made into a working day, and DeepSeek bills it
 * off-peak regardless, so the weekday settles it on its own.
 */
function offPeakReason(date) {
  if (isPeak(date)) return null;
  const weekday = beijingWeekday(date);
  if (weekday === 0 || weekday === 6) return { type: 'weekend' };
  const name = holidayName(date);
  if (name) return { type: 'holiday', name };
  return { type: 'outsidePeakHours' };
}

/**
 * The next moment the peak/off-peak state changes, or null.
 *
 * Scans minute by minute rather than deriving boundaries analytically: the
 * state depends on the hour windows, the weekday, and a holiday table that
 * each contribute edges, and a scan is far harder to get subtly wrong.
 */
function nextTransition(after) {
  const current = isPeak(after);
  // Midnight of the current minute, like Calendar.date(bySetting: .second, 0).
  const start = new Date(Math.floor(after.getTime() / MINUTE_MS) * MINUTE_MS);
  const limit = transitionScanDays * 24 * 60;
  for (let minute = 1; minute <= limit; minute += 1) {
    const candidate = new Date(start.getTime() + minute * MINUTE_MS);
    if (isPeak(candidate) !== current) return candidate;
  }
  return null;
}

/**
 * The peak windows that fall inside the local day containing `date`, clipped
 * to that day and rendered as instants in `zone`.
 *
 * "Day" means the viewer's own: the popover labels these windows "today"
 * beside a clock reading, so the answer must be about the day on the user's
 * calendar. Anchoring them to the UTC day would show Friday's windows during
 * Beijing's Saturday morning. DST shifts are handled by clipping rather than
 * by assuming a 24-hour day.
 */
function localPeakWindows(on, zone) {
  const dayStart = startOfZonedDay(on, zone);
  const dayEnd = addZonedDays(dayStart, 1, zone);

  // Windows last a few hours at most, so only the UTC days adjacent to this
  // local day can reach into it.
  const utcDayOf = (d) =>
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const firstUTC = new Date(utcDayOf(dayStart) - 86_400_000);
  const lastUTC = new Date(utcDayOf(dayEnd) + 86_400_000);

  const windows = [];
  for (
    let utcDay = firstUTC.getTime();
    utcDay <= lastUTC.getTime();
    utcDay += 86_400_000
  ) {
    for (const [startHour, endHour] of peakWindowHours) {
      const s = new Date(utcDay + startHour * 3_600_000);
      const e = new Date(utcDay + endHour * 3_600_000);
      // Weekends and holidays cancel the whole window; asking at its start
      // answers for every minute of it.
      if (!isPeak(s)) continue;
      const start = Math.max(s.getTime(), dayStart.getTime());
      const end = Math.min(e.getTime(), dayEnd.getTime());
      if (start < end) windows.push({ start: new Date(start), end: new Date(end) });
    }
  }
  return windows;
}

function hasPeak(on, zone) {
  return localPeakWindows(on, zone).length > 0;
}

/** e.g. "03:00-06:00, 08:00-12:00" in the given zone. */
function localPeakWindowsText(on, zone) {
  return localPeakWindows(on, zone)
    .map((w) => `${clockText(w.start, zone)}-${clockText(w.end, zone)}`)
    .join(', ');
}

module.exports = {
  peakWindowHours,
  transitionScanDays,
  isPeak,
  state,
  offPeakReason,
  nextTransition,
  localPeakWindows,
  hasPeak,
  localPeakWindowsText,
};

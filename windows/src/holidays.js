'use strict';

// Chinese public holidays, read from shared/holidays.json.
//
// DeepSeek bills peak rates only on genuine Chinese working days, so a holiday
// suppresses peak for its whole day. Weekends inside a holiday period are
// off-peak anyway, so what actually matters is the weekdays covered.
//
// The file holds two years — this one and the next. The table rolls rather
// than growing: add the new year's block when the State Council publishes
// (usually the preceding November) and drop the oldest. Two, not one, because
// the transition scan looks 12 days ahead, so the last days of December already
// need January's data. `isStale` exists to say when the table has run out.

const { loadSharedJSON } = require('./shared');
const { DAY_MS } = require('./time');

const data = loadSharedJSON('holidays.json');
const BEIJING = data.timezone || 'Asia/Shanghai';
// Beijing is UTC+8 year-round (China dropped DST in 1991) and this table only
// covers 2026+, so a fixed shift is exact and keeps lookups off Intl.
const BEIJING_OFFSET_MS = 8 * 3_600_000;

const holidayPeriods = data.periods.map((p) => ({
  name: p.name,
  start: p.start,
  end: p.end,
}));

const holidayRanges = holidayPeriods.map((p) => ({ start: p.start, end: p.end }));

function yearOf(day) {
  return Number(String(day).slice(0, 4));
}

/** The years a set of ranges claims to cover, read off the bounds themselves. */
function coveredYears(ranges = holidayRanges) {
  const years = new Set();
  for (const r of ranges) {
    const a = yearOf(r.start ?? r.lowerBound);
    const b = yearOf(r.end ?? r.upperBound);
    if (Number.isFinite(a)) years.add(a);
    if (Number.isFinite(b)) years.add(b);
  }
  return years;
}

const coveredYearSet = coveredYears();
const coveredThroughYear = coveredYearSet.size
  ? Math.max(...coveredYearSet)
  : null;

// Beijing day -> holiday name. Built once from the ISO date strings, which are
// already Beijing calendar dates; no timezone conversion belongs in here.
const holidayNamesByDay = new Map();
for (const period of holidayPeriods) {
  let t = Date.parse(`${period.start}T00:00:00Z`);
  const end = Date.parse(`${period.end}T00:00:00Z`);
  if (!Number.isFinite(t) || !Number.isFinite(end)) continue;
  while (t <= end) {
    holidayNamesByDay.set(new Date(t).toISOString().slice(0, 10), period.name);
    t += DAY_MS;
  }
}

/** Beijing calendar date of a moment, as "yyyy-MM-dd". */
function beijingDay(date) {
  return new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

/** The name of the holiday covering `date`, or null on a working day. */
function holidayName(date) {
  return holidayNamesByDay.get(beijingDay(date)) ?? null;
}

function isHoliday(date) {
  return holidayName(date) !== null;
}

/**
 * True when the table cannot vouch for `date`, or for `lookaheadDays` after it.
 *
 * A bare coverage test catches the tier being wrong; the horizon catches the
 * countdown being wrong, because the transition scan reads up to 12 days ahead.
 * A year-set test is also symmetric for free: a clock set backwards fails it
 * too. Beijing has no DST, so the horizon can be plain milliseconds.
 */
function isStale(date, lookaheadDays = 0, ranges = holidayRanges) {
  const years = coveredYears(ranges);
  const covered = (d) => years.has(yearOf(beijingDay(d)));
  const horizon = new Date(date.getTime() + lookaheadDays * DAY_MS);
  return !covered(date) || !covered(horizon);
}

module.exports = {
  BEIJING,
  BEIJING_OFFSET_MS,
  holidayPeriods,
  holidayRanges,
  coveredYears,
  coveredYearsSet: coveredYearSet,
  coveredThroughYear,
  beijingDay,
  holidayName,
  isHoliday,
  isStale,
};

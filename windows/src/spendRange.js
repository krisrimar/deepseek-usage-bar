'use strict';

// The windows the popover's spend chart can show.
//
// Every one of them ends at *tomorrow's* midnight rather than today's, so
// today is included and the last bar is the day you are in. The bounds are
// local midnights because that is what the bars mean; the dashboard then
// requires a whole number of days between them, which a window across a DST
// change does not have — client.serverWindow squares that when the request is
// made, so the local-day arithmetic here stays honest.

const {
  startOfZonedDay,
  addZonedDays,
  partsInZone,
  zonedTimeToUtc,
} = require('./time');

const SPEND_RANGES = [
  { id: 'sevenDays', label: '7 days', help: 'The last 7 days, including today.' },
  { id: 'thirtyDays', label: '30 days', help: 'The last 30 days, including today.' },
  { id: 'thisMonth', label: 'This month', help: 'From the 1st of this month up to and including today.' },
];

function isRange(id) {
  return SPEND_RANGES.some((r) => r.id === id);
}

/** The local days to ask DeepSeek for, as midnight-aligned instants. */
function window(rangeId, now, zone) {
  const today = startOfZonedDay(now, zone);
  const tomorrow = addZonedDays(today, 1, zone);

  switch (rangeId) {
    case 'thirtyDays':
      return { start: addZonedDays(today, -29, zone), end: tomorrow };
    case 'thisMonth': {
      // The calendar knows where this month began; February needs no table.
      const p = partsInZone(now, zone);
      return {
        start: zonedTimeToUtc({ year: p.year, month: p.month, day: 1 }, zone),
        end: tomorrow,
      };
    }
    case 'sevenDays':
    default:
      return { start: addZonedDays(today, -6, zone), end: tomorrow };
  }
}

/** Days in a local-day window, counted through the calendar (DST-safe). */
function dayCount(start, end, zone) {
  let count = 0;
  let day = start;
  while (day < end) {
    day = addZonedDays(day, 1, zone);
    count += 1;
    if (count > 400) break;
  }
  return count;
}

module.exports = { SPEND_RANGES, isRange, window, dayCount };

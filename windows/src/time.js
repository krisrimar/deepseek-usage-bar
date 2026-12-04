'use strict';

// Zone-aware calendar helpers.
//
// JavaScript's Date only knows the machine's local zone and UTC, but the
// billing rules are anchored in Beijing and the spend chart is anchored in the
// viewer's local day. Intl gives us the wall-clock parts in any IANA zone, and
// the helpers below turn those parts back into instants. Beijing has no
// daylight saving, but the viewer's zone might, so day arithmetic goes through
// the calendar rather than adding 86_400_000 ms.

const DAY_MS = 86_400_000;

const formatters = new Map();

function formatter(zone) {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** Wall-clock parts of an instant in `zone`. */
function partsInZone(date, zone) {
  const parts = formatter(zone).formatToParts(date);
  const out = {};
  for (const p of parts) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year,
    month: out.month,
    day: out.day,
    hour: out.hour,
    minute: out.minute,
    second: out.second,
  };
}

/** Milliseconds east of UTC that `zone` is at `date` (e.g. 7_200_000 for CEST). */
function getOffsetMs(date, zone) {
  const p = partsInZone(date, zone);
  const asUTCMs = Date.UTC(
    p.year, p.month - 1, p.day, p.hour, p.minute, p.second, date.getUTCMilliseconds(),
  );
  return asUTCMs - date.getTime();
}

/**
 * The instant at which the wall clock in `zone` reads the given local time.
 *
 * Two passes settle daylight-saving edges: the first offset is read at a UTC
 * guess, the second at the corrected instant. A local time that does not exist
 * (the spring-forward hour) lands on the nearest real instant, which is the
 * same behaviour as Calendar's `date(from:)`.
 */
function zonedTimeToUtc({ year, month, day, hour = 0, minute = 0, second = 0 }, zone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  let ts = guess - getOffsetMs(new Date(guess), zone);
  for (let i = 0; i < 2; i += 1) {
    const next = guess - getOffsetMs(new Date(ts), zone);
    if (next === ts) break;
    ts = next;
  }
  return new Date(ts);
}

/** Local midnight of the day containing `date`, in `zone`. */
function startOfZonedDay(date, zone) {
  const p = partsInZone(date, zone);
  return zonedTimeToUtc({ year: p.year, month: p.month, day: p.day }, zone);
}

/** `n` calendar days after a local midnight. DST-safe. */
function addZonedDays(dayStart, n, zone) {
  const p = partsInZone(dayStart, zone);
  const shifted = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
  return zonedTimeToUtc(
    {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
    },
    zone,
  );
}

/** "YYYY-MM-DD" for the day containing `date` in `zone`. */
function dayKey(date, zone) {
  const p = partsInZone(date, zone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** 0 = Sunday … 6 = Saturday, judged in `zone`. */
function weekdayInZone(date, zone) {
  const p = partsInZone(date, zone);
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}

/** "HH:mm" for an instant in `zone`. */
function clockText(date, zone) {
  const p = partsInZone(date, zone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

function systemZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

module.exports = {
  DAY_MS,
  partsInZone,
  getOffsetMs,
  zonedTimeToUtc,
  startOfZonedDay,
  addZonedDays,
  dayKey,
  weekdayInZone,
  clockText,
  systemZone,
};

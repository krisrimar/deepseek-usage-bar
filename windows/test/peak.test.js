'use strict';

// Boundary tests for the peak/off-peak engine and the cost maths.
//
// These are the pieces that must be exactly right: a wrong boundary silently
// misprices every request near it, and a wrong holiday date misprices whole
// days. Ported from the macOS test suite.

const test = require('node:test');
const assert = require('node:assert/strict');

const PeakSchedule = require('../src/peak');
const Holidays = require('../src/holidays');
const Pricing = require('../src/pricing');
const { zonedTimeToUtc } = require('../src/time');

/** Parse "yyyy-MM-dd HH:mm" as UTC. */
function utc(s) {
  const [datePart, timePart] = s.split(' ');
  const [y, m, d] = datePart.split('-').map(Number);
  const [h, mi] = timePart.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, h, mi));
}

test('window boundaries on Monday 2026-09-14 (UTC)', () => {
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 00:59')), false);
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 01:00')), true);
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 03:59')), true);
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 04:00')), false);
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 05:59')), false);
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 06:00')), true);
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 09:59')), true);
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 10:00')), false);
  assert.equal(PeakSchedule.isPeak(utc('2026-09-14 23:59')), false);
});

test('weekends are entirely off-peak', () => {
  assert.equal(PeakSchedule.isPeak(utc('2026-09-18 09:30')), true); // Friday
  assert.equal(PeakSchedule.isPeak(utc('2026-09-19 09:30')), false); // Saturday
  assert.equal(PeakSchedule.isPeak(utc('2026-09-20 02:00')), false); // Sunday
  assert.equal(PeakSchedule.isPeak(utc('2026-09-19 01:30')), false);
});

test('public holidays suppress peak on weekdays', () => {
  const cases = [
    '2026-01-01 02:00',
    '2026-02-16 02:00',
    '2026-02-23 02:00',
    '2026-04-06 02:00',
    '2026-05-01 02:00',
    '2026-06-19 02:00',
    '2026-09-25 02:00',
    '2026-10-01 02:00',
  ];
  for (const at of cases) {
    assert.equal(PeakSchedule.isPeak(utc(at)), false, at);
  }
});

test('the day after a holiday reverts to peak (unless a weekend)', () => {
  assert.equal(PeakSchedule.isPeak(utc('2026-01-04 02:00')), false); // Sunday
  assert.equal(PeakSchedule.isPeak(utc('2026-02-24 02:00')), true);
  assert.equal(PeakSchedule.isPeak(utc('2026-05-06 02:00')), true);
  assert.equal(PeakSchedule.isPeak(utc('2026-10-08 02:00')), true);
});

test('make-up workdays are weekends here, so off-peak either way', () => {
  for (const at of [
    '2026-02-14 02:00',
    '2026-02-28 02:00',
    '2026-05-09 02:00',
    '2026-09-20 02:00',
    '2026-10-10 02:00',
  ]) {
    assert.equal(PeakSchedule.isPeak(utc(at)), false, at);
  }
});

test('why a moment is off-peak', () => {
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-09-14 12:00')), {
    type: 'outsidePeakHours',
  });
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-09-14 00:59')), {
    type: 'outsidePeakHours',
  });
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-09-19 12:00')), {
    type: 'weekend',
  });
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-09-19 02:00')), {
    type: 'weekend',
  });
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-02-14 02:00')), {
    type: 'weekend',
  });
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-09-25 02:00')), {
    type: 'holiday',
    name: 'Mid-Autumn Festival',
  });
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-10-05 12:00')), {
    type: 'holiday',
    name: 'National Day',
  });
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-09-26 02:00')), {
    type: 'weekend',
  });
  assert.equal(PeakSchedule.offPeakReason(utc('2026-09-28 02:00')), null);
  // The weekday is Beijing's, like the holiday lookup beside it.
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-09-18 23:00')), {
    type: 'weekend',
  });
  assert.deepEqual(PeakSchedule.offPeakReason(utc('2026-09-13 23:00')), {
    type: 'outsidePeakHours',
  });
});

test('peak has no reason to give', () => {
  assert.equal(PeakSchedule.offPeakReason(utc('2026-09-14 02:00')), null);
});

test('whether a local day has any peak at all (UTC)', () => {
  const zone = 'UTC';
  assert.equal(PeakSchedule.hasPeak(utc('2026-09-14 12:00'), zone), true);
  assert.equal(PeakSchedule.hasPeak(utc('2026-09-19 12:00'), zone), false);
  assert.equal(PeakSchedule.hasPeak(utc('2026-09-20 12:00'), zone), false);
  assert.equal(PeakSchedule.hasPeak(utc('2026-09-25 12:00'), zone), false);
  assert.equal(PeakSchedule.hasPeak(utc('2026-10-05 12:00'), zone), false);
  assert.equal(PeakSchedule.hasPeak(utc('2026-10-08 12:00'), zone), true);
  assert.equal(PeakSchedule.hasPeak(utc('2026-09-24 23:00'), zone), true);
});

test('"today" is the viewer\'s local day (Beijing)', () => {
  const beijing = 'Asia/Shanghai';
  assert.equal(PeakSchedule.hasPeak(utc('2026-09-18 23:00'), beijing), false);
  assert.equal(PeakSchedule.hasPeak(utc('2026-09-13 23:00'), beijing), true);
  assert.equal(
    PeakSchedule.localPeakWindowsText(utc('2026-09-13 23:00'), beijing),
    '09:00-12:00, 14:00-18:00',
  );
});

test('peak always implies the local day has peak', () => {
  let probe = utc('2026-09-18 00:00');
  for (let i = 0; i < 14 * 24; i += 1) {
    if (PeakSchedule.isPeak(probe)) {
      assert.equal(PeakSchedule.hasPeak(probe, 'UTC'), true);
    }
    probe = new Date(probe.getTime() + 3_600_000);
  }
});

test("every holiday range's stated ends are holidays", () => {
  for (const period of Holidays.holidayPeriods) {
    for (const day of [period.start, period.end]) {
      const parsed = utc(`${day} 02:00`);
      assert.equal(Number.isNaN(parsed.getTime()), false, day);
      assert.equal(Holidays.isHoliday(parsed), true, day);
    }
  }
});

test("the holiday date is Beijing's, not the viewer's", () => {
  assert.equal(Holidays.isHoliday(utc('2026-09-24 18:00')), true);
  assert.equal(Holidays.isHoliday(utc('2026-09-27 18:00')), false);
});

test('holiday table coverage reads off the bounds', () => {
  const years = Holidays.coveredYears([
    { start: '2027-01-01', end: '2027-01-03' },
    { start: '2028-10-01', end: '2028-10-07' },
  ]);
  assert.deepEqual([...years].sort(), [2027, 2028]);

  const only2026 = [
    { start: '2026-01-01', end: '2026-01-03' },
    { start: '2026-10-01', end: '2026-10-07' },
  ];
  assert.equal(Holidays.isStale(utc('2026-12-28 02:00'), 0, only2026), false);
  assert.equal(Holidays.isStale(utc('2026-12-28 02:00'), 8, only2026), true);
  assert.equal(Holidays.isStale(utc('2027-01-04 02:00'), 0, only2026), true);
});

test('a stale table does not change the tier', () => {
  assert.equal(PeakSchedule.isPeak(utc('2035-06-04 02:00')), true);
});

test('local rendering follows DST (Europe/Vienna)', () => {
  const vienna = 'Europe/Vienna';
  assert.equal(
    PeakSchedule.localPeakWindowsText(utc('2026-09-14 12:00'), vienna),
    '03:00-06:00, 08:00-12:00',
  );
  assert.equal(
    PeakSchedule.localPeakWindowsText(utc('2026-01-19 12:00'), vienna),
    '02:00-05:00, 07:00-11:00',
  );
});

test('next transition', () => {
  const iso = (d) => d.toISOString();
  assert.equal(iso(PeakSchedule.nextTransition(utc('2026-09-14 01:30'))), iso(utc('2026-09-14 04:00')));
  assert.equal(iso(PeakSchedule.nextTransition(utc('2026-09-14 09:30'))), iso(utc('2026-09-14 10:00')));
  assert.equal(iso(PeakSchedule.nextTransition(utc('2026-09-14 10:00'))), iso(utc('2026-09-15 01:00')));
  assert.equal(iso(PeakSchedule.nextTransition(utc('2026-09-18 10:00'))), iso(utc('2026-09-21 01:00')));
  // Spring Festival follows a weekend: 10 days 15 hours of off-peak.
  assert.equal(iso(PeakSchedule.nextTransition(utc('2026-02-13 12:00'))), iso(utc('2026-02-24 01:00')));
});

test('pricing', () => {
  const flash = Pricing.ratesFor('deepseek-flash');
  const pro = Pricing.ratesFor('deepseek-v4-pro');
  const million = 1_000_000;

  assert.equal(
    Pricing.usd(Pricing.costNano(0, million, 0, flash, true)),
    '$0.30',
  );
  assert.equal(
    Pricing.usd(Pricing.costNano(0, million, 0, flash, false)),
    '$0.15',
  );
  assert.equal(
    Pricing.usd(Pricing.costNano(0, 0, million, pro, true)),
    '$3.96',
  );
  assert.equal(
    Pricing.ratesFor('deepseek-v4-flash').cacheMiss,
    flash.cacheMiss,
  );
  assert.equal(Pricing.ratesFor('gpt-4'), null);
});

test('timezone helper converts a Vienna wall clock', () => {
  const local = zonedTimeToUtc(
    { year: 2026, month: 9, day: 23, hour: 11, minute: 30 },
    'Europe/Vienna',
  );
  assert.equal(local.toISOString(), '2026-09-23T09:30:00.000Z');
});

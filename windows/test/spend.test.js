'use strict';

// The spend chart's two moving parts: which window each range asks for, and
// how a multi-day response folds onto one bar per day. Ported from the macOS
// SpendTests, with an explicit zone instead of the machine's calendar.

const test = require('node:test');
const assert = require('node:assert/strict');

const Client = require('../src/client');
const Pricing = require('../src/pricing');
const SpendRange = require('../src/spendRange');
const { zonedTimeToUtc, addZonedDays, partsInZone } = require('../src/time');

const MONDAY = 1789344000; // 2026-09-14 00:00 UTC, a Monday
const VIENNA = 'Europe/Vienna';
const UTC = 'UTC';

function at(zone, y, mo, d, h = 0, mi = 0) {
  return zonedTimeToUtc({ year: y, month: mo, day: d, hour: h, minute: mi }, zone);
}

function dayCount(start, end, zone) {
  let n = 0;
  let day = start;
  while (day < end) {
    day = addZonedDays(day, 1, zone);
    n += 1;
  }
  return n;
}

function date(seconds) {
  return new Date(seconds * 1000);
}

function amount(start, end, bucket, series) {
  return {
    start,
    end,
    bucket,
    series: series.map(([model, buckets]) => ({
      api_key: null,
      model,
      buckets: buckets.map(([time, req, hit, miss, out]) => ({
        time,
        usage: {
          REQUEST: req,
          PROMPT_CACHE_HIT_TOKEN: hit,
          PROMPT_CACHE_MISS_TOKEN: miss,
          RESPONSE_TOKEN: out,
        },
      })),
    })),
  };
}

function cost(start, end, bucket, series, currency = 'USD') {
  return {
    start,
    end,
    bucket,
    data: [
      {
        currency,
        series: series.map(([model, buckets]) => ({
          api_key: null,
          model,
          buckets: buckets.map(([time, value]) => ({ time, cost: value })),
        })),
      },
    ],
  };
}

function nano(dollars) {
  return Pricing.parseMoney(dollars);
}

test('range windows (Europe/Vienna, DST in play)', () => {
  const now = at(VIENNA, 2026, 9, 23, 11, 30);

  const seven = SpendRange.window('sevenDays', now, VIENNA);
  assert.equal(seven.start.getTime(), at(VIENNA, 2026, 9, 17).getTime());
  assert.equal(seven.end.getTime(), at(VIENNA, 2026, 9, 24).getTime());
  assert.equal(dayCount(seven.start, seven.end, VIENNA), 7);

  const thirty = SpendRange.window('thirtyDays', now, VIENNA);
  assert.equal(thirty.start.getTime(), at(VIENNA, 2026, 8, 25).getTime());
  assert.equal(dayCount(thirty.start, thirty.end, VIENNA), 30);

  const month = SpendRange.window('thisMonth', now, VIENNA);
  assert.equal(month.start.getTime(), at(VIENNA, 2026, 9, 1).getTime());
  assert.equal(month.end.getTime(), at(VIENNA, 2026, 9, 24).getTime());
  assert.equal(dayCount(month.start, month.end, VIENNA), 23);
});

test('range bounds are local midnights and month edges are right', () => {
  const now = at(VIENNA, 2026, 9, 23, 11, 30);
  for (const { id } of SpendRange.SPEND_RANGES) {
    const w = SpendRange.window(id, now, VIENNA);
    const start = partsInZone(w.start, VIENNA);
    const end = partsInZone(w.end, VIENNA);
    assert.equal(start.hour, 0, `${id} start`);
    assert.equal(start.minute, 0, `${id} start minute`);
    assert.equal(end.hour, 0, `${id} end`);
    assert.equal(end.minute, 0, `${id} end minute`);
  }

  const first = SpendRange.window('thisMonth', at(VIENNA, 2026, 9, 1, 9), VIENNA);
  assert.equal(dayCount(first.start, first.end, VIENNA), 1);

  const longMonth = SpendRange.window('thisMonth', at(VIENNA, 2026, 10, 31, 9), VIENNA);
  assert.equal(dayCount(longMonth.start, longMonth.end, VIENNA), 31);

  const dst = SpendRange.window('sevenDays', at(VIENNA, 2026, 10, 28, 9), VIENNA);
  assert.equal(dayCount(dst.start, dst.end, VIENNA), 7);
  assert.equal(dst.start.getTime(), at(VIENNA, 2026, 10, 22).getTime());
});

test('windows as the endpoint will accept them', () => {
  const span = (w) => w.end.getTime() - w.start.getTime();
  const hourAligned = (d) => d.getTime() % 3_600_000 === 0;
  const wholeDays = (w) => span(w) % 86_400_000 === 0;

  const plainDesired = {
    start: at(VIENNA, 2026, 9, 17),
    end: at(VIENNA, 2026, 9, 24),
  };
  const plain = Client.serverWindow(plainDesired.start, plainDesired.end);
  assert.equal(plain.start.getTime(), plainDesired.start.getTime());
  assert.equal(plain.end.getTime(), plainDesired.end.getTime());

  const dstEnd = at(VIENNA, 2026, 10, 29);
  const dst = Client.serverWindow(at(VIENNA, 2026, 10, 22), dstEnd);
  assert.equal(dst.end.getTime(), dstEnd.getTime());
  assert.equal(span(dst), 7 * 86_400_000);
  assert.equal(dst.start.getTime(), at(VIENNA, 2026, 10, 22, 1).getTime());
  assert.equal(hourAligned(dst.start) && hourAligned(dst.end), true);

  const longDay = Client.serverWindow(
    at(VIENNA, 2026, 10, 25),
    at(VIENNA, 2026, 10, 26),
  );
  assert.equal(span(longDay), 86_400_000);
  assert.equal(longDay.end.getTime(), at(VIENNA, 2026, 10, 26).getTime());

  const shortDay = Client.serverWindow(
    at(VIENNA, 2026, 3, 29),
    at(VIENNA, 2026, 3, 30),
  );
  assert.equal(span(shortDay), 86_400_000);

  for (const { id } of SpendRange.SPEND_RANGES) {
    const desired = SpendRange.window(id, at(VIENNA, 2026, 10, 28, 9), VIENNA);
    const sent = Client.serverWindow(desired.start, desired.end);
    assert.equal(hourAligned(sent.start) && hourAligned(sent.end), true, id);
    assert.equal(wholeDays(sent), true, id);
    const trim = sent.start.getTime() - desired.start.getTime();
    assert.ok(trim >= 0 && trim <= 3_600_000, id);
  }
});

test('folding a multi-day window onto one bar per day', () => {
  const end = MONDAY + 3 * 86_400;
  const a = amount(MONDAY, end, 86_400, [
    [
      'deepseek-flash',
      [
        [MONDAY, 10, 1_000_000, 0, 0],
        [MONDAY + 2 * 86_400, 5, 1_000_000, 0, 0],
      ],
    ],
  ]);
  const c = cost(MONDAY, end, 86_400, [
    ['deepseek-flash', [[MONDAY, '0.42']]],
  ]);
  const s = Client.spendSeries(a, c, date(MONDAY), date(end), UTC);

  assert.equal(s.days.length, 3);
  assert.equal(s.days[0].costNano, nano('0.42'));
  assert.equal(s.days[0].estimated, false);
  assert.equal(s.days[0].requests, 10);
  assert.equal(s.days[1].costNano, 0);
  assert.equal(s.days[1].requests, 0);
  assert.equal(s.days[1].day.getTime(), date(MONDAY + 86_400).getTime());
  // 1M cache-hit tokens at flash's off-peak $0.003/1M.
  assert.equal(s.days[2].costNano, nano('0.003'));
  assert.equal(s.days[2].estimated, true);

  const total = Client.spendSeriesTotal(s);
  assert.equal(total.nano, nano('0.423'));
  assert.equal(total.estimated, true);
  assert.equal(Client.spendSeriesAverage(s), nano('0.141'));
  assert.equal(
    Client.spendSeriesBusiest(s).day.getTime(),
    s.days[0].day.getTime(),
  );
});

test('several models on one day sum', () => {
  const end = MONDAY + 86_400;
  const a = amount(MONDAY, end, 86_400, [
    ['deepseek-flash', [[MONDAY, 3, 1_000_000, 0, 0]]],
    ['deepseek-v4-pro', [[MONDAY, 2, 0, 1_000_000, 0]]],
  ]);
  const c = cost(MONDAY, end, 86_400, [
    ['deepseek-flash', [[MONDAY, '1.50']]],
    ['deepseek-v4-pro', [[MONDAY, '2.50']]],
  ]);
  const s = Client.spendSeries(a, c, date(MONDAY), date(end), UTC);

  assert.equal(s.days.length, 1);
  assert.equal(s.days[0].costNano, nano('4.00'));
  assert.equal(s.days[0].requests, 5);
  assert.equal(s.days[0].tokens, 2_000_000);
  assert.equal(s.days[0].estimated, false);
});

test('a partly-reported day is estimated', () => {
  const end = MONDAY + 86_400;
  const a = amount(MONDAY, end, 86_400, [
    ['deepseek-flash', [[MONDAY, 1, 1_000_000, 0, 0]]],
    ['deepseek-v4-pro', [[MONDAY, 1, 1_000_000, 0, 0]]],
  ]);
  const c = cost(MONDAY, end, 86_400, [
    ['deepseek-flash', [[MONDAY, '1.00']]],
  ]);
  const s = Client.spendSeries(a, c, date(MONDAY), date(end), UTC);

  // $1.00 reported for flash, plus pro's 1M cache-hit at its $0.022 off-peak.
  assert.equal(s.days[0].costNano, nano('1.022'));
  assert.equal(s.days[0].estimated, true);
});

test('a priced-but-tokenless day is kept', () => {
  const end = MONDAY + 2 * 86_400;
  const a = amount(MONDAY, end, 86_400, [
    ['deepseek-flash', [[MONDAY, 1, 1_000_000, 0, 0]]],
  ]);
  const c = cost(MONDAY, end, 86_400, [
    [
      'deepseek-flash',
      [
        [MONDAY, '1.00'],
        [MONDAY + 86_400, '9.99'],
      ],
    ],
  ]);
  const s = Client.spendSeries(a, c, date(MONDAY), date(end), UTC);

  assert.equal(s.days[1].costNano, nano('9.99'));
  assert.equal(s.days[1].tokens, 0);
  assert.equal(Client.spendSeriesTotal(s).nano, nano('10.99'));
});

test('USD wins when several currencies are reported', () => {
  const end = MONDAY + 86_400;
  const a = amount(MONDAY, end, 86_400, [
    ['deepseek-flash', [[MONDAY, 1, 1_000_000, 0, 0]]],
  ]);
  const c = {
    start: MONDAY,
    end,
    bucket: 86_400,
    data: [
      { currency: 'CNY', series: [{ model: 'deepseek-flash', buckets: [{ time: MONDAY, cost: '77' }] }] },
      { currency: 'USD', series: [{ model: 'deepseek-flash', buckets: [{ time: MONDAY, cost: '1.25' }] }] },
    ],
  };
  const s = Client.spendSeries(a, c, date(MONDAY), date(end), UTC);
  assert.equal(s.days[0].costNano, nano('1.25'));
});

test('an hourly reply still folds onto the right days', () => {
  const end = MONDAY + 2 * 86_400;
  const a = amount(MONDAY, end, 3600, [
    [
      'deepseek-flash',
      [
        [MONDAY, 1, 0, 0, 0],
        [MONDAY + 3600, 1, 0, 0, 0],
        [MONDAY + 86_400 + 7200, 1, 0, 0, 0],
      ],
    ],
  ]);
  const s = Client.spendSeries(a, null, date(MONDAY), date(end), UTC);
  assert.equal(s.days.length, 2);
  assert.equal(s.days[0].requests, 2);
  assert.equal(s.days[1].requests, 1);
  assert.equal(s.bucketSeconds, 3600);
});

test("a day's reported cost is counted once, not per bucket", () => {
  const end = MONDAY + 86_400;
  const a = amount(MONDAY, end, 3600, [
    [
      'deepseek-flash',
      [
        [MONDAY, 1, 1_000_000, 0, 0],
        [MONDAY + 3600, 1, 1_000_000, 0, 0],
        [MONDAY + 2 * 3600, 1, 1_000_000, 0, 0],
      ],
    ],
  ]);
  const c = cost(MONDAY, end, 3600, [
    ['deepseek-flash', [[MONDAY, '1.00']]],
  ]);
  const s = Client.spendSeries(a, c, date(MONDAY), date(end), UTC);

  assert.equal(s.days[0].costNano, nano('1.00'));
  assert.equal(s.days[0].requests, 3);
  assert.equal(s.days[0].estimated, false);
});

test('a zero-token bucket is not an estimate', () => {
  const end = MONDAY + 2 * 86_400;
  const a = amount(MONDAY, end, 86_400, [
    [
      'deepseek-flash',
      [
        [MONDAY, 1, 1_000_000, 0, 0],
        [MONDAY + 86_400, 0, 0, 0, 0],
      ],
    ],
  ]);
  const c = cost(MONDAY, end, 86_400, [
    ['deepseek-flash', [[MONDAY, '1.00']]],
  ]);
  const s = Client.spendSeries(a, c, date(MONDAY), date(end), UTC);

  assert.equal(s.days[1].costNano, 0);
  assert.equal(s.days[1].estimated, false);
  assert.equal(Client.spendSeriesTotal(s).estimated, false);
  assert.equal(Client.spendSeriesTotal(s).nano, nano('1.00'));
});

test('an empty window is empty, not missing', () => {
  const end = MONDAY + 3 * 86_400;
  const s = Client.spendSeries(
    amount(MONDAY, end, 86_400, []),
    null,
    date(MONDAY),
    date(end),
    UTC,
  );
  assert.equal(s.days.length, 3);
  assert.equal(s.days.every((d) => d.costNano === 0 && d.requests === 0), true);
  assert.equal(Client.spendSeriesBusiest(s), null);
  assert.equal(Client.spendSeriesAverage(s), 0);
});

test('one model under several API keys adds up', () => {
  const end = MONDAY + 86_400;
  const a = {
    start: MONDAY,
    end,
    bucket: 3600,
    series: [
      {
        api_key: { tracking_id: 'key-a' },
        model: 'deepseek-flash',
        buckets: [{ time: MONDAY, usage: { REQUEST: 1, PROMPT_CACHE_HIT_TOKEN: 1000 } }],
      },
      {
        api_key: { tracking_id: 'key-b' },
        model: 'deepseek-flash',
        buckets: [{ time: MONDAY, usage: { REQUEST: 2, PROMPT_CACHE_MISS_TOKEN: 2000 } }],
      },
    ],
  };
  const c = {
    start: MONDAY,
    end,
    bucket: 86_400,
    data: [
      {
        currency: 'USD',
        series: [
          {
            api_key: { tracking_id: 'key-a' },
            model: 'deepseek-flash',
            buckets: [{ time: MONDAY, cost: '0.25' }],
          },
          {
            api_key: { tracking_id: 'key-b' },
            model: 'deepseek-flash',
            buckets: [{ time: MONDAY, cost: '0.75' }],
          },
        ],
      },
    ],
  };
  const w = Client.merge(a, c, date(MONDAY), date(end), UTC);
  assert.equal(w.models.length, 1);
  assert.equal(w.models[0].requests, 3);
  const total = Client.usageWindowCost(w);
  assert.equal(total.nano, nano('1.00'));
  assert.equal(total.estimated, false);
});

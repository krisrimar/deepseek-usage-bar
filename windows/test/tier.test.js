'use strict';

// Peak/off-peak attribution from hourly buckets and the per-model totals that
// depend on it. Ported from the macOS TierTests.

const test = require('node:test');
const assert = require('node:assert/strict');

const Client = require('../src/client');

// 2026-09-14 is a Monday; 1789344000 = 00:00 UTC that day.
const MONDAY = 1789344000;

function payload(bucket, buckets) {
  return {
    start: MONDAY,
    end: MONDAY + 86_400,
    bucket,
    series: buckets.map(([time, hit, miss, out]) => ({
      api_key: null,
      model: 'deepseek-flash',
      buckets: [
        {
          time,
          usage: {
            RESPONSE_TOKEN: out,
            REQUEST: 1,
            PROMPT_CACHE_HIT_TOKEN: hit,
            PROMPT_CACHE_MISS_TOKEN: miss,
          },
        },
      ],
    })),
  };
}

test('hourly buckets split by rate tier', () => {
  const peakStart = MONDAY + 2 * 3600; // inside [01:00, 04:00)
  const offPeakStart = MONDAY + 12 * 3600;
  const window = Client.merge(
    payload(3600, [
      [peakStart, 1_000, 10_000, 500],
      [offPeakStart, 2_000, 20_000, 900],
    ]),
    null,
    new Date(MONDAY * 1000),
    new Date((MONDAY + 86_400) * 1000),
    'UTC',
  );
  const usage = window.models[0];

  assert.equal(window.bucketSeconds, 3600);
  assert.equal(usage.tiered, true);
  assert.equal(usage.peakCacheMissTokens, 10_000);
  assert.equal(usage.offPeakCacheMissTokens, 20_000);
  assert.equal(usage.peakOutputTokens, 500);
  assert.equal(usage.offPeakOutputTokens, 900);
  assert.equal(
    Client.modelTotals(usage).totalTokens,
    1_000 + 10_000 + 500 + 2_000 + 20_000 + 900,
  );
});

test('boundary hours land on the right side', () => {
  const window = Client.merge(
    payload(3600, [
      [MONDAY, 111, 0, 0], // 00:00-01:00 off-peak
      [MONDAY + 3600, 222, 0, 0], // 01:00-02:00 peak
      [MONDAY + 4 * 3600, 333, 0, 0], // 04:00-05:00 off-peak
      [MONDAY + 6 * 3600, 444, 0, 0], // 06:00-07:00 peak
      [MONDAY + 10 * 3600, 555, 0, 0], // 10:00-11:00 off-peak
    ]),
    null,
    new Date(MONDAY * 1000),
    new Date((MONDAY + 86_400) * 1000),
    'UTC',
  );
  const usage = window.models[0];
  assert.equal(usage.offPeakCacheHitTokens, 111 + 333 + 555);
  assert.equal(usage.peakCacheHitTokens, 222 + 444);
});

test('identical traffic costs exactly double in a peak hour', () => {
  const window = Client.merge(
    payload(3600, [
      [MONDAY + 2 * 3600, 1_000, 10_000, 500],
      [MONDAY + 12 * 3600, 1_000, 10_000, 500],
    ]),
    null,
    new Date(MONDAY * 1000),
    new Date((MONDAY + 86_400) * 1000),
    'UTC',
  );
  const usage = window.models[0];
  const totals = Client.modelTotals(usage);
  assert.equal(totals.peakTokens, totals.offPeakTokens);
  assert.equal(
    Client.modelTierCost(usage, true),
    Client.modelTierCost(usage, false) * 2,
  );
});

test('weekend buckets are off-peak', () => {
  const saturday = MONDAY + 5 * 86_400;
  const window = Client.merge(
    payload(3600, [[saturday + 2 * 3600, 777, 0, 0]]),
    null,
    new Date(saturday * 1000),
    new Date((saturday + 86_400) * 1000),
    'UTC',
  );
  const usage = window.models[0];
  assert.equal(usage.offPeakCacheHitTokens, 777);
  assert.equal(usage.peakCacheHitTokens, 0);
});

test('buckets outside the requested local day are dropped', () => {
  const nextDay = MONDAY + 86_400;
  const window = Client.merge(
    payload(3600, [
      [MONDAY + 23 * 3600, 111, 0, 0], // today 23:00
      [nextDay, 222, 0, 0], // tomorrow 00:00
    ]),
    null,
    new Date(MONDAY * 1000),
    new Date(nextDay * 1000),
    'UTC',
  );
  assert.equal(window.models[0].offPeakCacheHitTokens, 111);
});

test('daily buckets are not claimed as tiered', () => {
  const window = Client.merge(
    payload(86_400, [[MONDAY, 1_000, 1_000, 1_000]]),
    null,
    new Date(MONDAY * 1000),
    new Date((MONDAY + 86_400) * 1000),
    'UTC',
  );
  const usage = window.models[0];
  assert.equal(window.bucketSeconds <= 3600, false);
  assert.equal(usage.tiered, false);
  assert.equal(Client.modelTierCost(usage, true), null);
  assert.equal(Client.modelTierCost(usage, false), null);
  assert.equal(Client.modelTotals(usage).totalTokens, 3_000);
});

test('reported costs from several API keys add up per model', () => {
  const amount = payload(3600, [[MONDAY + 2 * 3600, 1_000, 10_000, 500]]);
  const cost = {
    start: MONDAY,
    end: MONDAY + 86_400,
    bucket: 3600,
    data: [
      {
        currency: 'USD',
        series: [
          { api_key: null, model: 'deepseek-flash', buckets: [{ time: MONDAY, cost: '0.12' }] },
          { api_key: null, model: 'deepseek-flash', buckets: [{ time: MONDAY, cost: '0.30' }] },
        ],
      },
    ],
  };
  const window = Client.merge(
    amount,
    cost,
    new Date(MONDAY * 1000),
    new Date((MONDAY + 86_400) * 1000),
    'UTC',
  );
  assert.equal(window.models[0].costNano, 420_000_000); // $0.42
});

test('a window with no tokens but requests still appears', () => {
  const amount = payload(3600, [[MONDAY + 2 * 3600, 0, 0, 0]]);
  const window = Client.merge(amount, null, undefined, undefined, 'UTC');
  assert.equal(window.models.length, 1);
  assert.equal(window.models[0].requests, 1);
});

'use strict';

// Decoding the recorded wire shapes in shared/api-fixtures, so a change in
// DeepSeek's response format fails here rather than in the UI.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Client = require('../src/client');
const Pricing = require('../src/pricing');

function fixture(name) {
  return JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'api-fixtures', name), 'utf8'),
  );
}

const MONDAY = 1789344000;

test('the hourly amount fixture decodes and splits by tier', () => {
  const envelope = fixture('amount-hourly.json');
  assert.equal(envelope.code, 0);
  const amount = envelope.data.biz_data;
  const cost = fixture('cost-hourly.json').data.biz_data;

  const window = Client.merge(
    amount,
    cost,
    new Date(MONDAY * 1000),
    new Date((MONDAY + 86_400) * 1000),
    'UTC',
  );

  assert.equal(window.bucketSeconds, 3600);
  assert.equal(window.models.length, 1);
  const usage = window.models[0];
  assert.equal(usage.model, 'deepseek-flash');
  assert.equal(usage.tiered, true);
  assert.equal(usage.peakCacheHitTokens, 1_000);
  assert.equal(usage.peakCacheMissTokens, 10_000);
  assert.equal(usage.peakOutputTokens, 500);
  assert.equal(usage.offPeakCacheHitTokens, 2_000);
  assert.equal(usage.offPeakCacheMissTokens, 20_000);
  assert.equal(usage.offPeakOutputTokens, 900);
  assert.equal(usage.requests, 2);
  assert.equal(usage.costNano, Pricing.parseMoney('0.0021') + Pricing.parseMoney('0.0010'));

  const total = Client.usageWindowCost(window);
  assert.equal(total.nano, usage.costNano);
  assert.equal(total.estimated, false);
});

test('the balance fixture decodes, preferring USD', () => {
  const balance = Client.parseBalance(fixture('balance.json'));
  assert.equal(balance.totalNano, Pricing.parseMoney('12.34'));
  assert.equal(balance.grantedNano, Pricing.parseMoney('2.00'));
  assert.equal(balance.toppedUpNano, Pricing.parseMoney('10.34'));
  assert.equal(balance.currency, 'USD');
  assert.equal(balance.isAvailable, true);
});

test('a balance response with no balance_infos is malformed', () => {
  assert.throws(
    () => Client.parseBalance({ is_available: true }),
    /no balance_infos/,
  );
});

test('the dashboard envelope carries the outer code', () => {
  const error = Client.envelopeError(40003, 'Authorization Failed', null, null);
  assert.equal(error.isTokenRejection, true);
});

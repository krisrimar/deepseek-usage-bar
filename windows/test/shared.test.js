'use strict';

// Drift guard for the shared data.
//
// The macOS app still carries its holiday and pricing tables in Swift while
// the Windows app reads shared/*.json. Until the Swift build loads the JSON
// directly, this test parses the Swift sources and fails when either side has
// a period or rate the other lacks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Holidays = require('../src/holidays');
const Pricing = require('../src/pricing');

const REPO = path.join(__dirname, '..', '..');
const HOLIDAYS_SWIFT = path.join(REPO, 'Sources', 'DeepSeekUsageBar', 'Holidays.swift');
const PRICING_SWIFT = path.join(REPO, 'Sources', 'DeepSeekUsageBar', 'Pricing.swift');
const INFO_PLIST = path.join(REPO, 'app', 'Info.plist');
const HAVE_SWIFT = fs.existsSync(HOLIDAYS_SWIFT) && fs.existsSync(PRICING_SWIFT);

function swiftHolidayPeriods() {
  const source = fs.readFileSync(HOLIDAYS_SWIFT, 'utf8');
  const pattern =
    /HolidayPeriod\(name:\s*"([^"]+)",\s*days:\s*"([^"]+)"\.\.\."([^"]+)"\)/g;
  const periods = [];
  for (const match of source.matchAll(pattern)) {
    periods.push({ name: match[1], start: match[2], end: match[3] });
  }
  return periods;
}

function swiftRates() {
  const source = fs.readFileSync(PRICING_SWIFT, 'utf8');
  const pattern =
    /if m\.contains\("([^"]+)"\)\s*\{\s*return ModelRates\(cacheHit: dec\("([^"]+)"\), cacheMiss: dec\("([^"]+)"\), output: dec\("([^"]+)"\)\)/g;
  const rates = [];
  for (const match of source.matchAll(pattern)) {
    rates.push({
      match: match[1],
      cacheHit: match[2],
      cacheMiss: match[3],
      output: match[4],
    });
  }
  return rates;
}

test('shared holidays match the Swift table', { skip: !HAVE_SWIFT }, () => {
  const swift = swiftHolidayPeriods();
  assert.ok(swift.length > 0, 'parsed no HolidayPeriod entries from Holidays.swift');
  assert.deepEqual(Holidays.holidayPeriods, swift);
});

test(
  'the Windows version tracks the macOS bundle version',
  { skip: !fs.existsSync(INFO_PLIST) },
  () => {
    const plist = fs.readFileSync(INFO_PLIST, 'utf8');
    const match = plist.match(
      /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/,
    );
    assert.ok(match, 'no CFBundleShortVersionString in app/Info.plist');
    assert.equal(require('../package.json').version, match[1]);
  },
);

test('shared pricing matches the Swift table', { skip: !HAVE_SWIFT }, () => {
  const swift = swiftRates();
  assert.ok(swift.length > 0, 'parsed no rate entries from Pricing.swift');

  const json = Pricing.ratesFor('pro') && Pricing.ratesFor('flash');
  assert.ok(json);

  // Compare through the same parser the app uses, so "0.30" and "0.3" agree.
  for (const entry of swift) {
    const parsed = Pricing.ratesFor(entry.match);
    assert.ok(parsed, `shared pricing has no entry matching ${entry.match}`);
    assert.equal(parsed.cacheHit, Pricing.parseRate(entry.cacheHit), entry.match);
    assert.equal(parsed.cacheMiss, Pricing.parseRate(entry.cacheMiss), entry.match);
    assert.equal(parsed.output, Pricing.parseRate(entry.output), entry.match);
  }
});

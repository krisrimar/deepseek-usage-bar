'use strict';

// The tray dot is the always-visible tier signal. Orange must mean peak and
// green off-peak, matching the popover dot; getting this backwards makes the
// app state a lie at a glance.

const test = require('node:test');
const assert = require('node:assert/strict');

const { trayColor, TRAY_COLORS, dotPNG } = require('../src/icon');

test('orange is peak and green is off-peak', () => {
  assert.equal(trayColor('peak'), '#fa8c17');
  assert.equal(trayColor('offPeak'), '#22b86b');
  assert.notEqual(TRAY_COLORS.peak, TRAY_COLORS.offPeak);
});

test('an unknown state falls back to off-peak green', () => {
  assert.equal(trayColor('something-else'), '#22b86b');
  assert.equal(trayColor(undefined), '#22b86b');
});

test('the icon is a valid 32px PNG and the two tiers differ', () => {
  const peak = dotPNG(trayColor('peak'));
  const offPeak = dotPNG(trayColor('offPeak'));

  for (const png of [peak, offPeak]) {
    assert.deepEqual(
      [...png.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    );
    assert.equal(png.readUInt32BE(16), 32); // IHDR width
    assert.equal(png.readUInt32BE(20), 32); // IHDR height
  }
  assert.notDeepEqual(peak, offPeak);
});

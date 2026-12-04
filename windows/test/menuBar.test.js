'use strict';

// What the tray tooltip shows. Windows has no menu-bar text, so the tooltip
// carries the same composed string the macOS build puts beside its dot.

const test = require('node:test');
const assert = require('node:assert/strict');

const MenuBarItems = require('../src/menuBarItems');
const Format = require('../src/format');

const ALL = {
  balance: 'BAL',
  countdown: 'TIME',
  spentToday: 'SPEND',
};

test('composition follows declaration order, not selection order', () => {
  assert.equal(
    MenuBarItems.compose(['balance', 'countdown', 'spentToday'], ALL, 'TIME'),
    'BAL · TIME · SPEND',
  );
  assert.equal(
    MenuBarItems.compose(['spentToday', 'balance'], ALL, 'TIME'),
    'BAL · SPEND',
  );
  assert.equal(MenuBarItems.compose(['countdown'], ALL, 'TIME'), 'TIME');
});

test('an unavailable item is dropped, never dashed', () => {
  assert.equal(
    MenuBarItems.compose(
      ['balance', 'countdown', 'spentToday'],
      { balance: 'BAL', spentToday: 'SPEND' },
      'TIME',
    ),
    'BAL · SPEND',
  );
});

test('empty selection shows the dot alone', () => {
  assert.equal(MenuBarItems.compose([], ALL, 'TIME'), '');
});

test('a selection that produced nothing falls back to the countdown', () => {
  assert.equal(
    MenuBarItems.compose(['balance', 'spentToday'], {}, 'TIME'),
    'TIME',
  );
  assert.equal(MenuBarItems.compose(['balance'], {}, 'TIME'), 'TIME');
});

test('stored selection is read back safely', () => {
  assert.deepEqual(MenuBarItems.load(undefined), ['countdown']);
  assert.deepEqual(
    MenuBarItems.load(['balance', 'spentToday']),
    ['balance', 'spentToday'],
  );
  assert.deepEqual(MenuBarItems.load([]), []);
  // Values from a future version must not silently blank the tooltip.
  assert.deepEqual(MenuBarItems.load(['telemetry', 'uptime']), ['countdown']);
  // Writing is always in declaration order.
  assert.deepEqual(
    MenuBarItems.encode(['spentToday', 'balance', 'balance']),
    ['balance', 'spentToday'],
  );
});

test('countdown text', () => {
  const now = new Date(Date.UTC(2026, 8, 14, 1, 46));
  const next = new Date(now.getTime() + (2 * 60 + 14) * 60_000 + 30_000);
  assert.equal(Format.countdownText(next, now), '2h14m');
  assert.equal(
    Format.countdownText(new Date(now.getTime() + 14 * 60_000), now),
    '14m',
  );
  assert.equal(Format.countdownText(null, now), '--');
});

test('tooltip composes tier, values and fallback', () => {
  assert.equal(
    Format.trayTooltip({
      state: 'peak',
      selected: ['balance', 'countdown', 'spentToday'],
      balanceNano: 1_000_000_000,
      todayCost: { nano: 150_000_000, estimated: false },
      countdown: '2h14m',
    }),
    'DeepSeek — Peak · $1.00 · 2h14m · $0.15',
  );

  assert.equal(
    Format.trayTooltip({
      state: 'offPeak',
      selected: ['balance', 'countdown'],
      balanceNano: null,
      todayCost: null,
      countdown: '14m',
    }),
    'DeepSeek — Off-peak · 14m',
  );

  assert.equal(
    Format.trayTooltip({
      state: 'offPeak',
      selected: [],
      countdown: '14m',
    }),
    'DeepSeek — Off-peak',
  );

  assert.match(
    Format.trayTooltip({
      state: 'offPeak',
      selected: ['spentToday'],
      todayCost: { nano: 150_000_000, estimated: true },
      countdown: '14m',
    }),
    /≥ \$0\.15/,
  );
});

test('diagnostics report never includes the credential itself', () => {
  const token = 'abcdefghijklmnop';
  const report = Format.diagnosticReport({
    version: '0.1.0 (Windows)',
    now: new Date(Date.UTC(2026, 8, 14, 2)),
    state: 'peak',
    countdown: '2h14m',
    reason: null,
    peakTodayText: '09:00-12:00, 14:00-18:00',
    holidayStale: false,
    holidayThrough: '2026',
    balanceNano: 1_000_000_000,
    userToken: token,
    hasAPIKey: true,
    todayUsage: null,
    spendLabel: '7 days',
    spendSeries: null,
    spendTotal: null,
    errorText: null,
  });
  assert.match(report, /\.\.\.mnop \(16 chars\)/);
  assert.doesNotMatch(report, new RegExp(token));
  assert.match(report, /covered through 2026/);
  assert.match(report, /\$1\.00/);
});

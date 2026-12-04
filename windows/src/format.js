'use strict';

const Pricing = require('./pricing');
const menuBar = require('./menuBarItems');

/** Human countdown to the next state change, e.g. "2h14m". */
function countdownText(nextTransition, now = new Date()) {
  if (!nextTransition) return '--';
  const secs = Math.max(0, Math.floor((nextTransition.getTime() - now.getTime()) / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`;
}

function tierLabel(state) {
  return state === 'peak' ? 'Peak' : 'Off-peak';
}

/** The caption under the tier line: the *why*, not how long it lasts. */
function reasonExplanation(reason) {
  switch (reason?.type) {
    case 'weekend':
      return 'Half price — weekends are off-peak all day, make-up workdays included.';
    case 'holiday':
      return `Half price — ${reason.name}, a Chinese public holiday.`;
    case 'outsidePeakHours':
      return 'Half price — a working day, outside both peak windows.';
    default:
      return '';
  }
}

function reasonShort(reason) {
  switch (reason?.type) {
    case 'weekend':
      return 'the weekend';
    case 'holiday':
      return `${reason.name}, a public holiday`;
    case 'outsidePeakHours':
      return 'the hour, not the day';
    default:
      return '';
  }
}

/** "123", "1.2K", "3.4M" — for per-model token counts. */
function compactNumber(n) {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/**
 * The tray tooltip: tier plus whatever the user chose to show.
 *
 * Values mirror the macOS menu bar — balance, countdown, today's spend — and
 * the fallback is the countdown, because clock arithmetic cannot be missing.
 */
function trayTooltip({ state, selected, balanceNano, todayCost, countdown, now }) {
  const values = {};
  if (balanceNano != null) values.balance = Pricing.usd(balanceNano);
  if (countdown && countdown !== '--') values.countdown = countdown;
  if (todayCost) {
    values.spentToday = `${todayCost.estimated ? '≥ ' : ''}${Pricing.usd(todayCost.nano)}`;
  }
  const text = menuBar.compose(selected, values, countdown || '--');
  const tier = tierLabel(state);
  return text ? `DeepSeek — ${tier}${menuBar.SEPARATOR}${text}` : `DeepSeek — ${tier}`;
}

/**
 * Everything needed to diagnose a failure, in one paste-able block.
 *
 * Never includes the token itself — only its length and last four characters,
 * which is enough to tell two tokens apart and useless to anyone who
 * intercepts it.
 */
function diagnosticReport(ctx) {
  const {
    version,
    now,
    state,
    countdown,
    reason,
    peakTodayText,
    holidayStale,
    holidayThrough,
    balanceNano,
    userToken,
    hasAPIKey,
    todayUsage,
    spendLabel,
    spendSeries,
    errorText,
  } = ctx;

  const lines = ['DeepSeek Usage Bar — diagnostics (Windows)'];
  lines.push(`time:       ${now.toISOString()}`);
  lines.push(`version:    ${version}`);
  lines.push(`state:      ${tierLabel(state)}${countdown !== '--' ? ` (changes in ${countdown})` : ''}`);
  if (reason) lines.push(`reason:     because of ${reasonShort(reason)}`);
  lines.push(`peak today: ${peakTodayText}`);
  lines.push(
    holidayStale
      ? `holidays:   stale — ends ${holidayThrough}, later holidays read as peak`
      : `holidays:   covered through ${holidayThrough}`,
  );
  lines.push(`balance:    ${balanceNano != null ? Pricing.usd(balanceNano) : 'unavailable'}`);

  if (userToken) {
    lines.push(`token:      ...${userToken.slice(-4)} (${userToken.length} chars)`);
  } else {
    lines.push('token:      none stored');
  }
  lines.push(`api key:    ${hasAPIKey ? 'stored' : 'none stored'}`);

  if (todayUsage) {
    lines.push(`bucket:     ${todayUsage.bucketSeconds}s`);
    lines.push(`models:     ${todayUsage.models.map((m) => m.model).join(', ')}`);
  }
  if (spendSeries) {
    const total = ctx.spendTotal;
    const totalText = total ? `${total.estimated ? '≥ ' : ''}${Pricing.usd(total.nano)}` : 'unknown';
    lines.push(`spend:      ${spendLabel} — ${spendSeries.days.length} days, ${totalText}`);
  }
  if (errorText) lines.push(`error:      ${errorText}`);
  return lines.join('\n');
}

module.exports = {
  countdownText,
  tierLabel,
  reasonExplanation,
  reasonShort,
  compactNumber,
  trayTooltip,
  diagnosticReport,
};

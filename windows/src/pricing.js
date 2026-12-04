'use strict';

// DeepSeek's published rates, read from shared/pricing.json.
//
// Off-peak is exactly half of peak across every category, so it is derived
// rather than tabulated.
//
// Money is held as integer nanodollars (1e-9 USD) and token rates as
// nanodollars per token. A published rate is USD per 1M tokens, so
// R USD/1M tokens = 1000·R nanodollars per token: "0.30" becomes 300 and
// 1,000,000 tokens cost 300,000,000 nUSD = $0.30. Integer arithmetic keeps
// peak cost exactly twice off-peak and keeps cent totals from drifting the way
// binary floating point would.
//
// Source: https://api-docs.deepseek.com/quick_start/pricing

const { loadSharedJSON } = require('./shared');

const data = loadSharedJSON('pricing.json');
const NANO = 1_000_000_000;
// A published rate has at most 3 decimals; scaling by 10^3 turns
// "0.044" USD/1M into 44 nanodollars per token.
const RATE_SCALE = 3;

/**
 * Parse a decimal string to an integer scaled by 10^scale, rounding at the
 * scale. Used for rates (3 decimals of USD are enough) and money (9).
 */
function parseScaled(value, scale) {
  const s = String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!match) return 0;
  const sign = match[1] === '-' ? -1 : 1;
  const whole = Number(match[2]);
  const frac = match[3] || '';
  const kept = frac.slice(0, scale).padEnd(scale, '0');
  let scaled = whole * 10 ** scale + (kept ? Number(kept) : 0);
  if (frac.length > scale && Number(frac[scale]) >= 5) scaled += 1;
  return sign * scaled;
}

/** "0.30" USD per 1M tokens -> 300 nanodollars per token. */
function parseRate(rateText) {
  return parseScaled(rateText, RATE_SCALE);
}

/** "0.42" USD -> 420,000,000 nanodollars. */
function parseMoney(moneyText) {
  return parseScaled(moneyText, 9);
}

const rateTable = data.models.map((entry) => ({
  match: entry.match.toLowerCase(),
  cacheHit: parseRate(entry.cacheHit),
  cacheMiss: parseRate(entry.cacheMiss),
  output: parseRate(entry.output),
}));

/** Maps a reported model string onto its rates, or null if unknown. */
function ratesFor(model) {
  const m = String(model).toLowerCase();
  for (const entry of rateTable) {
    if (m.includes(entry.match)) return entry;
  }
  return null;
}

/**
 * Cost in nanodollars for a token split at the given rate tier.
 *
 * The rate table publishes "0.044" etc. as USD per 1M tokens, which is exactly
 * the nanodollars-per-token figure: no division is needed after multiplying.
 */
function costNano(cacheHitTokens, cacheMissTokens, outputTokens, rates, isPeak) {
  const total =
    cacheHitTokens * rates.cacheHit +
    cacheMissTokens * rates.cacheMiss +
    outputTokens * rates.output;
  return isPeak ? total : total / 2;
}

function usdValue(nano) {
  return nano / NANO;
}

/** "$0.30", "$1,234.56", or "$0.0021" for a real but sub-cent cost. */
function usd(nano) {
  const value = usdValue(nano);
  const digits = value > 0 && value < 0.01 ? 4 : 2;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: data.currency || 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }).format(value);
}

module.exports = {
  currency: data.currency || 'USD',
  offPeakMultiplier: data.offPeakMultiplier ?? 0.5,
  NANO,
  parseScaled,
  parseRate,
  parseMoney,
  ratesFor,
  costNano,
  usdValue,
  usd,
};

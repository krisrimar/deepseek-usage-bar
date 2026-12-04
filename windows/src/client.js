'use strict';

// Everything that talks to DeepSeek, in one place.
//
// Two credentials are in play and they are not interchangeable:
//
//   - `sk-...` API key   -> the official `api.deepseek.com/user/balance`
//   - platform userToken -> the private `platform.deepseek.com/api/v0/*`
//
// The private endpoints are undocumented and may change without notice, so
// they are confined to this file. The response shapes below are not guesses:
// they come from a real captured session and are recorded in
// shared/api-fixtures/.

const Pricing = require('./pricing');
const PeakSchedule = require('./peak');
const { startOfZonedDay, addZonedDays, getOffsetMs, systemZone } = require('./time');

const DASHBOARD = 'https://platform.deepseek.com';

// The dashboard rejects requests that do not look like its own frontend, so
// the browser-ish headers are load-bearing, not decoration.
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';

const TOKEN_REJECTION_CODES = new Set([40002, 40003]);

class DeepSeekError extends Error {
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'DeepSeekError';
    this.kind = kind;
    Object.assign(this, details);
  }

  /** True when the credential itself was refused, so it should not be retried. */
  get isTokenRejection() {
    return this.kind === 'tokenRejected' || this.kind === 'unauthorized';
  }
}

function apiError(code, message) {
  if (TOKEN_REJECTION_CODES.has(code)) {
    const detail = message ? ` DeepSeek said: ${message}` : '';
    return new DeepSeekError(
      'tokenRejected',
      `Platform token rejected (${code}) — it has expired or been replaced. ` +
        `Paste a fresh one from platform.deepseek.com.${detail}`,
      { code },
    );
  }
  return new DeepSeekError('api', `DeepSeek returned error ${code}: ${message}`, { code });
}

/**
 * The envelope's two code levels, turned into an error when either one refuses
 * the request. Null means the payload is usable.
 *
 * The outer `code` wins because it is the one that carries a credential
 * rejection — that arrives with `data: null`, so there is no inner code to
 * read at all.
 */
function envelopeError(code, msg, bizCode, bizMsg) {
  if (code !== 0) return apiError(code, msg ?? '');
  if (bizCode != null && bizCode !== 0) return apiError(bizCode, bizMsg ?? msg ?? '');
  return null;
}

/**
 * The dashboard's stored value is not always a bare token, and what people
 * paste is not always what the field wants: a `Bearer ` prefix, a JSON object
 * like `{"value":"eyJ..."}`, or a quoted JSON string literal. The wrappers
 * nest in practice, so run to a fixed point.
 */
function normalizeToken(raw) {
  let t = String(raw ?? '').trim();
  for (let i = 0; i < 4; i += 1) {
    const before = t;
    t = t.toLowerCase().startsWith('bearer ') ? t.slice(7).trim() : t;
    t = unwrapJSONValue(t);
    t = unquote(t);
    t = percentDecodeOnce(t);
    if (t === before) break;
  }
  return t.trim();
}

function unwrapJSONValue(s) {
  if (!s.startsWith('{')) return s;
  try {
    const obj = JSON.parse(s);
    if (!obj || typeof obj !== 'object') return s;
    for (const key of ['value', 'token', 'userToken', 'access_token', 'accessToken']) {
      if (typeof obj[key] === 'string' && obj[key] !== '') return obj[key];
    }
  } catch {
    /* not JSON after all */
  }
  return s;
}

function unquote(s) {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

// A JWT is base64url plus '=' padding, so it never legitimately contains '%'.
// DevTools' Network tab, however, renders the value percent-encoded, turning
// the trailing '=' into %3D — and a token pasted from there looks right while
// authenticating as nothing.
function percentDecodeOnce(s) {
  if (!s.includes('%')) return s;
  try {
    const decoded = decodeURIComponent(s);
    return decoded === s ? s : decoded;
  } catch {
    return s;
  }
}

async function checkResponse(response) {
  if (response.ok) return;
  if (response.status === 401 || response.status === 403) {
    throw new DeepSeekError(
      'unauthorized',
      'Token rejected (401/403). It has probably expired — paste a fresh one.',
    );
  }
  if (response.status === 429) {
    throw new DeepSeekError('rateLimited', 'Rate limited (429). Try again shortly.');
  }
  throw new DeepSeekError('http', `Unexpected response (HTTP ${response.status}).`, {
    status: response.status,
  });
}

function parseBalance(root) {
  const infos = root?.balance_infos;
  if (!Array.isArray(infos)) {
    throw new DeepSeekError('malformed', 'Could not parse the response: no balance_infos');
  }
  const info =
    infos.find((i) => String(i.currency || '').toUpperCase() === 'USD') ?? infos[0] ?? {};
  return {
    totalNano: Pricing.parseMoney(info.total_balance ?? 0),
    grantedNano: Pricing.parseMoney(info.granted_balance ?? 0),
    toppedUpNano: Pricing.parseMoney(info.topped_up_balance ?? 0),
    currency: info.currency || 'USD',
    isAvailable: root.is_available === true,
  };
}

async function fetchBalance(apiKey, options = {}) {
  if (!apiKey) throw new DeepSeekError('missingCredential', 'No API key set.');
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl('https://api.deepseek.com/user/balance', {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: timeoutSignal(),
  });
  await checkResponse(response);
  const root = await response.json();
  return parseBalance(root);
}

function timeoutSignal() {
  return typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(30_000)
    : undefined;
}

function dashboardURL(path, startSeconds, endSeconds, tzSeconds) {
  const url = new URL(path, DASHBOARD);
  url.searchParams.set('start', String(startSeconds));
  url.searchParams.set('end', String(endSeconds));
  url.searchParams.set('tz', String(tzSeconds));
  return url;
}

async function fetchJSON(path, userToken, startSeconds, endSeconds, tzSeconds, fetchImpl) {
  const response = await fetchImpl(dashboardURL(path, startSeconds, endSeconds, tzSeconds), {
    headers: {
      Authorization: `Bearer ${userToken}`,
      'x-client-platform': 'web',
      'x-client-version': '1.0.0',
      'x-client-bundle-id': 'com.deepseek.chat',
      'x-client-locale': 'en_US',
      'x-client-timezone-offset': String(tzSeconds),
      Accept: 'application/json',
      Origin: DASHBOARD,
      Referer: `${DASHBOARD}/usage`,
      'User-Agent': USER_AGENT,
    },
    signal: timeoutSignal(),
  });
  await checkResponse(response);

  let envelope;
  try {
    envelope = await response.json();
  } catch (error) {
    throw new DeepSeekError(
      'malformed',
      `Could not parse the response: envelope did not match: ${error.message}`,
    );
  }

  // Check both levels. A rejected token comes back as HTTP 200 with code != 0
  // and data: null, so the outer code carries the reason and its msg is the
  // only explanation DeepSeek gives.
  const error = envelopeError(
    envelope?.code,
    envelope?.msg,
    envelope?.data?.biz_code,
    envelope?.data?.biz_msg,
  );
  if (error) throw error;
  if (envelope?.data?.biz_data == null) {
    throw new DeepSeekError('malformed', 'Could not parse the response: code 0 but no biz_data');
  }
  return envelope.data.biz_data;
}

function newModelUsage(model) {
  return {
    model,
    requests: 0,
    peakCacheHitTokens: 0,
    peakCacheMissTokens: 0,
    peakOutputTokens: 0,
    offPeakCacheHitTokens: 0,
    offPeakCacheMissTokens: 0,
    offPeakOutputTokens: 0,
    tiered: false,
    costNano: null,
  };
}

function modelTotals(m) {
  const cacheHitTokens = m.peakCacheHitTokens + m.offPeakCacheHitTokens;
  const cacheMissTokens = m.peakCacheMissTokens + m.offPeakCacheMissTokens;
  const outputTokens = m.peakOutputTokens + m.offPeakOutputTokens;
  const peakTokens = m.peakCacheHitTokens + m.peakCacheMissTokens + m.peakOutputTokens;
  const offPeakTokens =
    m.offPeakCacheHitTokens + m.offPeakCacheMissTokens + m.offPeakOutputTokens;
  return {
    cacheHitTokens,
    cacheMissTokens,
    outputTokens,
    totalTokens: cacheHitTokens + cacheMissTokens + outputTokens,
    peakTokens,
    offPeakTokens,
  };
}

/**
 * Per-model cost for the peak or off-peak portion, or null when the source
 * buckets were daily and the split would be invented.
 */
function modelTierCost(m, isPeak) {
  const rates = Pricing.ratesFor(m.model);
  const totals = modelTotals(m);
  const tokens = isPeak ? totals.peakTokens : totals.offPeakTokens;
  if (!m.tiered || tokens === 0 || !rates) return null;
  return Pricing.costNano(
    isPeak ? m.peakCacheHitTokens : m.offPeakCacheHitTokens,
    isPeak ? m.peakCacheMissTokens : m.offPeakCacheMissTokens,
    isPeak ? m.peakOutputTokens : m.offPeakOutputTokens,
    rates,
    isPeak,
  );
}

/**
 * Total spend for a one-day usage window, preferring DeepSeek's own figure and
 * falling back to the rate table for any model it did not report. `estimated`
 * is true when any part came from that arithmetic, which prices everything at
 * off-peak and is therefore a lower bound.
 */
function usageWindowCost(window) {
  let nano = 0;
  let estimated = false;
  let counted = 0;
  for (const m of window.models) {
    if (m.costNano != null) {
      nano += m.costNano;
      counted += 1;
      continue;
    }
    const rates = Pricing.ratesFor(m.model);
    if (!rates) continue;
    const t = modelTotals(m);
    nano += Pricing.costNano(t.cacheHitTokens, t.cacheMissTokens, t.outputTokens, rates, false);
    estimated = true;
    counted += 1;
  }
  return counted === 0 ? null : { nano, estimated };
}

/**
 * Folds a one-day response into per-model totals.
 *
 * `start` and `end` are the requested window, not the one actually put on the
 * wire. The endpoint requires whole UTC hours and whole 86400-second days, so
 * in a zone with a non-hour offset — or across a DST change — the server window
 * can reach outside the local day that was asked for. Buckets outside that day
 * are dropped here, so tomorrow's first half hour cannot land in "Today".
 */
function merge(amount, cost, start, end, zone = systemZone()) {
  const tiered = amount.bucket <= 3600;
  const firstDay = start ? startOfZonedDay(start, zone).getTime() : null;
  const lastDay = end ? startOfZonedDay(end, zone).getTime() : null;
  const belongsToWindow = (timeSeconds) => {
    if (firstDay == null || lastDay == null) return true;
    const day = startOfZonedDay(new Date(timeSeconds * 1000), zone).getTime();
    return day >= firstDay && day < lastDay;
  };

  const byModel = new Map();
  for (const series of amount.series ?? []) {
    const entry = byModel.get(series.model) ?? newModelUsage(series.model);
    entry.tiered = tiered;
    for (const bucket of series.buckets ?? []) {
      if (!belongsToWindow(bucket.time)) continue;
      const usage = bucket.usage ?? {};
      const hit = usage.PROMPT_CACHE_HIT_TOKEN ?? 0;
      const miss = usage.PROMPT_CACHE_MISS_TOKEN ?? 0;
      const out = usage.RESPONSE_TOKEN ?? 0;
      entry.requests += usage.REQUEST ?? 0;

      if (tiered && PeakSchedule.isPeak(new Date(bucket.time * 1000))) {
        entry.peakCacheHitTokens += hit;
        entry.peakCacheMissTokens += miss;
        entry.peakOutputTokens += out;
      } else {
        entry.offPeakCacheHitTokens += hit;
        entry.offPeakCacheMissTokens += miss;
        entry.offPeakOutputTokens += out;
      }
    }
    byModel.set(series.model, entry);
  }

  // The cost endpoint returns one series per (API key, model), while byModel is
  // keyed by model alone. Several keys that ran the same model land on the same
  // entry, so their totals must be added rather than assigned.
  if (cost) {
    const blocks = cost.data ?? [];
    const block = blocks.find((b) => String(b.currency).toUpperCase() === 'USD') ?? blocks[0];
    for (const series of block?.series ?? []) {
      let total = 0;
      for (const bucket of series.buckets ?? []) {
        if (belongsToWindow(bucket.time)) total += Pricing.parseMoney(bucket.cost ?? 0);
      }
      const entry = byModel.get(series.model) ?? newModelUsage(series.model);
      entry.costNano = (entry.costNano ?? 0) + total;
      entry.tiered = tiered;
      byModel.set(series.model, entry);
    }
  }

  const models = [...byModel.values()]
    .filter((m) => modelTotals(m).totalTokens > 0 || m.requests > 0)
    .sort((a, b) => modelTotals(b).totalTokens - modelTotals(a).totalTokens);

  return {
    start: new Date(amount.start * 1000),
    end: new Date(amount.end * 1000),
    bucketSeconds: amount.bucket,
    models,
  };
}

/**
 * Folds a multi-day response into one entry per local day.
 *
 * Buckets are grouped by local day rather than by trusting the reply to be
 * daily, so a narrower bucket still lands on the right bar. Cost is taken per
 * model per day: DeepSeek's figure where it reported one, and the rate table
 * otherwise, which marks the day as estimated.
 */
function spendSeries(amount, cost, start, end, zone = systemZone()) {
  const reported = new Map(); // "dayStartMs|model" -> nanodollars
  if (cost) {
    const blocks = cost.data ?? [];
    const block = blocks.find((b) => String(b.currency).toUpperCase() === 'USD') ?? blocks[0];
    for (const series of block?.series ?? []) {
      for (const bucket of series.buckets ?? []) {
        const day = startOfZonedDay(new Date(bucket.time * 1000), zone).getTime();
        const key = `${day}|${series.model}`;
        reported.set(key, (reported.get(key) ?? 0) + Pricing.parseMoney(bucket.cost ?? 0));
      }
    }
  }

  const byDay = new Map(); // dayStartMs -> DailySpend
  const blank = (day) => ({
    day,
    costNano: 0,
    estimated: false,
    requests: 0,
    tokens: 0,
  });
  const entryFor = (day) => {
    const key = day.getTime();
    if (!byDay.has(key)) byDay.set(key, blank(day));
    return byDay.get(key);
  };

  for (const series of amount.series ?? []) {
    const rates = Pricing.ratesFor(series.model);
    for (const bucket of series.buckets ?? []) {
      const day = startOfZonedDay(new Date(bucket.time * 1000), zone);
      const entry = entryFor(day);
      const usage = bucket.usage ?? {};
      const hit = usage.PROMPT_CACHE_HIT_TOKEN ?? 0;
      const miss = usage.PROMPT_CACHE_MISS_TOKEN ?? 0;
      const out = usage.RESPONSE_TOKEN ?? 0;
      entry.requests += usage.REQUEST ?? 0;
      entry.tokens += hit + miss + out;

      // Tokens and requests are per bucket; DeepSeek's own cost is applied
      // below, once per model-day. Adding it here would repeat the day's
      // figure for every bucket the amount endpoint split that day into.
      if (!reported.has(`${day.getTime()}|${series.model}`) && rates) {
        const fallback = Pricing.costNano(hit, miss, out, rates, false);
        entry.costNano += fallback;
        // A bucket with no tokens prices to zero, and a zero that needed no
        // guesswork is not evidence that anything was estimated.
        if (fallback !== 0) entry.estimated = true;
      }
    }
  }

  // Apply each model-day's reported cost exactly once. The two endpoints are
  // separate calls and can disagree about which days they cover, so a day
  // DeepSeek priced but reported no tokens for still belongs on the chart.
  for (const [key, nano] of reported) {
    const dayMs = Number(key.split('|')[0]);
    const day = new Date(dayMs);
    const entry = byDay.get(dayMs) ?? blank(day);
    entry.costNano += nano;
    byDay.set(dayMs, entry);
  }

  const days = [];
  let day = startOfZonedDay(start, zone);
  while (day < end) {
    days.push(byDay.get(day.getTime()) ?? blank(day));
    day = addZonedDays(day, 1, zone);
  }

  return { start, end, bucketSeconds: amount.bucket, days };
}

function spendSeriesTotal(series) {
  let nano = 0;
  let estimated = false;
  for (const d of series.days) {
    nano += d.costNano;
    if (d.estimated) estimated = true;
  }
  return { nano, estimated };
}

function spendSeriesAverage(series) {
  return series.days.length === 0 ? 0 : spendSeriesTotal(series).nano / series.days.length;
}

function spendSeriesBusiest(series) {
  let busiest = null;
  for (const d of series.days) {
    if (d.costNano > 0 && (!busiest || d.costNano > busiest.costNano)) busiest = d;
  }
  return busiest;
}

/**
 * The bounds actually put on the wire, given the local days a caller wants.
 *
 * The endpoint accepts only a request whose bounds both sit on a whole hour
 * and whose span is a whole number of 86400-second days. Local midnights meet
 * that on an ordinary day, but a window that straddles a DST change does not.
 * The end is kept — today is always the last day drawn — and the start is
 * moved by as much as the span is off a whole day.
 */
function serverWindow(from, to) {
  const alignedEndMs = Math.round(to.getTime() / 3_600_000) * 3_600_000;
  const days = Math.max(1, Math.round((alignedEndMs - from.getTime()) / 86_400_000));
  return {
    start: new Date(alignedEndMs - days * 86_400_000),
    end: new Date(alignedEndMs),
  };
}

function tzSecondsAt(date, zone) {
  return getOffsetMs(date, zone) / 1000;
}

async function fetchUsage({ userToken, start, end, zone = systemZone(), fetchImpl = fetch }) {
  if (!userToken) throw new DeepSeekError('missingCredential', 'No platform token set.');
  const window = serverWindow(start, end);
  const tz = tzSecondsAt(window.start, zone);
  const s = Math.trunc(window.start.getTime() / 1000);
  const e = Math.trunc(window.end.getTime() / 1000);

  const [amount, cost] = await Promise.all([
    fetchJSON('/api/v0/usage/by_api_key/amount', userToken, s, e, tz, fetchImpl),
    // Cost is enrichment: a failure there should not lose the token counts.
    fetchJSON('/api/v0/usage/by_api_key/cost', userToken, s, e, tz, fetchImpl).catch(
      () => null,
    ),
  ]);
  return merge(amount, cost, start, end, zone);
}

async function fetchSpendSeries({
  userToken,
  start,
  end,
  zone = systemZone(),
  fetchImpl = fetch,
}) {
  if (!userToken) throw new DeepSeekError('missingCredential', 'No platform token set.');
  const window = serverWindow(start, end);
  const tz = tzSecondsAt(window.start, zone);
  const s = Math.trunc(window.start.getTime() / 1000);
  const e = Math.trunc(window.end.getTime() / 1000);

  const [amount, cost] = await Promise.all([
    fetchJSON('/api/v0/usage/by_api_key/amount', userToken, s, e, tz, fetchImpl),
    fetchJSON('/api/v0/usage/by_api_key/cost', userToken, s, e, tz, fetchImpl).catch(
      () => null,
    ),
  ]);
  return spendSeries(amount, cost, start, end, zone);
}

module.exports = {
  DeepSeekError,
  TOKEN_REJECTION_CODES,
  apiError,
  envelopeError,
  normalizeToken,
  parseBalance,
  fetchBalance,
  fetchUsage,
  fetchSpendSeries,
  merge,
  spendSeries,
  spendSeriesTotal,
  spendSeriesAverage,
  spendSeriesBusiest,
  usageWindowCost,
  modelTotals,
  modelTierCost,
  serverWindow,
  tzSecondsAt,
  dashboardURL,
  USER_AGENT,
  DASHBOARD,
};

'use strict';

// Electron main process: tray icon, popover, settings and the refresh clock.
//
// The macOS app is a menu-bar-only (LSUIElement) application. The Windows
// equivalent is a tray-only app: no taskbar button, a notification-area icon,
// and a frameless popover anchored to it.

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  desktopCapturer,
  ipcMain,
  nativeImage,
  nativeTheme,
  screen,
} = require('electron');

const Client = require('./src/client');
const Pricing = require('./src/pricing');
const PeakSchedule = require('./src/peak');
const Holidays = require('./src/holidays');
const SpendRange = require('./src/spendRange');
const MenuBarItems = require('./src/menuBarItems');
const Format = require('./src/format');
const { dotPNG, trayColor } = require('./src/icon');
const { Credentials } = require('./src/credentials');
const { Prefs } = require('./src/prefs');
const { systemZone, startOfZonedDay, addZonedDays, dayKey } = require('./src/time');

const SMOKE = process.argv.includes('--smoke-test');
const OPEN_SETTINGS = process.argv.includes('--open-settings');
const SMOKE_THEME = (process.argv.find((a) => a.startsWith('--smoke-theme=')) ?? '').split('=')[1];
const REFRESH_MS = 5 * 60_000;
const SPEND_FRESH_MS = 60_000;

app.setName('DeepSeek Usage Bar');
app.setAppUserModelId('com.krisrimar.deepseek-usage-bar');

if (SMOKE) {
  // Keep the smoke test away from real credentials and from the single-instance
  // lock held by a running copy.
  const profile = path.join(os.tmpdir(), 'deepseek-usage-bar-smoke-profile');
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let tray = null;
let popover = null;
let settingsWindow = null;
let blurHideTimer = null;

let creds = null;
let prefs = null;

const model = {
  balance: null,
  todayUsage: null,
  errorText: null,
  spendRange: 'sevenDays',
  spendSeries: null,
  spendError: null,
  spendFetchedAt: 0,
  menuBarItems: ['countdown'],
  isLoading: false,
  isLoadingSpend: false,
  // Bumped whenever the user changes a credential. A fetch that started
  // before the change must not write its result: it belongs to the old one.
  credentialGeneration: 0,
  // A refresh asked for while one was in flight runs when that one finishes.
  refreshQueued: false,
  nextTransition: null,
  nextTransitionScannedAt: 0,
  peakState: 'offPeak',
  offPeakReason: null,
  lastTooltip: '',
};

// #region State helpers

function zone() {
  return systemZone();
}

function preview(value) {
  return value.length > 4 ? `••••••••${value.slice(-4)}` : '';
}

function peakTodayText(now) {
  return PeakSchedule.hasPeak(now, zone())
    ? PeakSchedule.localPeakWindowsText(now, zone())
    : 'none';
}

function holidayThrough() {
  return Holidays.coveredThroughYear ?? 'an unknown year';
}

function todayWindow(now = new Date()) {
  const today = startOfZonedDay(now, zone());
  const tomorrow = addZonedDays(today, 1, zone());
  return { start: today, end: tomorrow };
}

/** Recompute the tier and the countdown; refresh the tray if the tier moved. */
function tick(now = new Date()) {
  model.peakState = PeakSchedule.state(now);
  model.offPeakReason = PeakSchedule.offPeakReason(now);

  // The schedule is fixed, so a cached transition stays right until it
  // arrives. A scan that found nothing is retried once a minute, not on every
  // tick: the minute-by-minute walk is thousands of holiday lookups.
  const hasLiveTransition =
    model.nextTransition && model.nextTransition.getTime() > now.getTime();
  const scannedRecently =
    model.nextTransition === null &&
    model.nextTransitionScannedAt &&
    now.getTime() - model.nextTransitionScannedAt < 60_000;
  if (!hasLiveTransition && !scannedRecently) {
    model.nextTransition = PeakSchedule.nextTransition(now);
    model.nextTransitionScannedAt = now.getTime();
  }

  if (tray) {
    tray.setImage(iconFor(model.peakState));
    model.lastTooltip = tooltipText(now);
    tray.setToolTip(model.lastTooltip);
  }

  if (popover && popover.isVisible()) broadcast(popover);
}

function iconFor(state) {
  return nativeImage.createFromBuffer(dotPNG(trayColor(state), 32));
}

function countdown(now = new Date()) {
  return Format.countdownText(model.nextTransition, now);
}

function tooltipText(now) {
  const cost = model.todayUsage ? Client.usageWindowCost(model.todayUsage) : null;
  return Format.trayTooltip({
    state: model.peakState,
    selected: model.menuBarItems,
    balanceNano: model.balance ? model.balance.totalNano : null,
    todayCost: cost,
    countdown: countdown(now),
    now,
  });
}

function serializeUsage(window) {
  if (!window) return null;
  const cost = Client.usageWindowCost(window);
  return {
    bucketSeconds: window.bucketSeconds,
    hourly: window.bucketSeconds <= 3600,
    models: window.models.map((m) => {
      const totals = Client.modelTotals(m);
      const peakNano = Client.modelTierCost(m, true);
      const offPeakNano = Client.modelTierCost(m, false);
      const rates = Pricing.ratesFor(m.model);
      const knownRates = rates !== null;
      const allTokensEstimate =
        m.costNano == null && rates
          ? Pricing.costNano(
              totals.cacheHitTokens,
              totals.cacheMissTokens,
              totals.outputTokens,
              rates,
              false,
            )
          : null;
      return {
        model: m.model,
        requests: m.requests,
        ...totals,
        tiered: m.tiered,
        hasRates: knownRates,
        reportedCostNano: m.costNano,
        reportedCostText: m.costNano != null ? Pricing.usd(m.costNano) : null,
        estimatedCostNano: allTokensEstimate,
        estimatedCostText:
          allTokensEstimate != null ? Pricing.usd(allTokensEstimate) : null,
        peakCostNano: peakNano,
        peakCostText: peakNano != null ? Pricing.usd(peakNano) : null,
        offPeakCostNano: offPeakNano,
        offPeakCostText: offPeakNano != null ? Pricing.usd(offPeakNano) : null,
        estimated: m.costNano == null && knownRates,
      };
    }),
    cost: cost
      ? { nano: cost.nano, estimated: cost.estimated, text: Pricing.usd(cost.nano) }
      : null,
  };
}

function serializeSpend() {
  const series = model.spendSeries;
  if (!series) return null;
  const total = Client.spendSeriesTotal(series);
  const average = Client.spendSeriesAverage(series);
  const busiest = Client.spendSeriesBusiest(series);
  const z = zone();
  const label = new Intl.DateTimeFormat('en-US', {
    timeZone: z,
    month: 'short',
    day: 'numeric',
  });
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: z,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  return {
    range: model.spendRange,
    bucketSeconds: series.bucketSeconds,
    days: series.days.map((d) => ({
      day: d.day.toISOString(),
      dayKey: dayKey(d.day, z),
      costNano: d.costNano,
      costText: Pricing.usd(d.costNano),
      estimated: d.estimated,
      requests: d.requests,
      tokens: d.tokens,
      axisLabel: label.format(d.day),
      fullLabel: weekday.format(d.day),
    })),
    total: { nano: total.nano, estimated: total.estimated, text: Pricing.usd(total.nano) },
    averageNano: average,
    averageText: Pricing.usd(average),
    busiest: busiest
      ? { day: busiest.day.toISOString(), costText: Pricing.usd(busiest.costNano) }
      : null,
    isEmpty: series.days.every((d) => d.costNano === 0 && d.requests === 0),
  };
}

function viewState() {
  const now = new Date();
  const z = zone();
  const reason = model.offPeakReason;
  const stale = Holidays.isStale(now, PeakSchedule.transitionScanDays);
  const todayCost = model.todayUsage ? Client.usageWindowCost(model.todayUsage) : null;

  return {
    now: now.toISOString(),
    timeZone: z,
    platform: 'Windows',
    version: app.getVersion(),
    peak: {
      state: model.peakState,
      label: Format.tierLabel(model.peakState),
      reason: reason ? reason.type : null,
      holidayName: reason && reason.type === 'holiday' ? reason.name : null,
      explanation: Format.reasonExplanation(reason),
      countdown: countdown(now),
      nextTransition: model.nextTransition ? model.nextTransition.toISOString() : null,
      hasPeakToday: PeakSchedule.hasPeak(now, z),
      peakTodayText: peakTodayText(now),
      holidayStale: stale,
      holidayThrough: String(holidayThrough()),
      holidayNote: `Holiday dates end with ${holidayThrough()} — a later holiday may show as peak.`,
    },
    balance: model.balance
      ? {
          totalNano: model.balance.totalNano,
          totalText: Pricing.usd(model.balance.totalNano),
          grantedText: Pricing.usd(model.balance.grantedNano),
          toppedUpText: Pricing.usd(model.balance.toppedUpNano),
          currency: model.balance.currency,
          isAvailable: model.balance.isAvailable,
        }
      : null,
    today: serializeUsage(model.todayUsage),
    todayCost: todayCost
      ? { nano: todayCost.nano, estimated: todayCost.estimated, text: Pricing.usd(todayCost.nano) }
      : null,
    spend: serializeSpend(),
    spendRange: model.spendRange,
    spendRanges: SpendRange.SPEND_RANGES,
    spendError: model.spendError,
    errorText: model.errorText,
    isLoading: model.isLoading,
    isLoadingSpend: model.isLoadingSpend,
    hasAPIKey: creds.hasAPIKey,
    hasUserToken: creds.hasUserToken,
    apiKeyPreview: preview(creds.get('apiKey')),
    tokenPreview: preview(creds.get('userToken')),
    encryptionAvailable: creds.encryptionAvailable,
    hasPlaintextAtRest: creds.hasPlaintextAtRest,
    menuBarItems: model.menuBarItems,
    menuBarChoices: MenuBarItems.ITEMS,
    tooltip: tooltipText(now),
  };
}

function broadcast(target) {
  const state = viewState();
  for (const win of target ? [target] : BrowserWindow.getAllWindows()) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('state', state);
    }
  }
}

// #endregion

// #region Refresh

async function refresh() {
  tick();
  if (model.isLoading) {
    // A save or a second caller arrived mid-fetch. Run again when this one
    // finishes rather than dropping the request.
    model.refreshQueued = true;
    return;
  }
  model.isLoading = true;
  broadcast();

  const generation = model.credentialGeneration;
  // Only a user-initiated credential change invalidates this run. A rejection
  // below clears the credential itself, and its message must still be shown.
  const stillCurrent = () => generation === model.credentialGeneration;

  const problems = [];
  const apiKey = creds.get('apiKey');
  const userToken = creds.get('userToken');

  try {
    if (apiKey) {
      try {
        const balance = await Client.fetchBalance(apiKey);
        if (!stillCurrent()) return;
        model.balance = balance;
      } catch (error) {
        if (!stillCurrent()) return;
        if (error instanceof Client.DeepSeekError && error.isTokenRejection) {
          creds.clear('apiKey');
          model.balance = null;
          problems.push(
            'Balance: API key rejected (401/403). It may have been rotated — paste a fresh one in Settings.',
          );
        } else {
          problems.push(`Balance: ${error.message}`);
        }
      }
    } else {
      model.balance = null;
      problems.push('No API key found — balance unavailable.');
    }

    if (userToken) {
      const { start, end } = todayWindow();
      try {
        const usage = await Client.fetchUsage({
          userToken,
          start,
          end,
          zone: zone(),
        });
        if (!stillCurrent()) return;
        model.todayUsage = usage;
      } catch (error) {
        if (!stillCurrent()) return;
        problems.push(`Usage: ${error.message}`);
        // Drop a refused token rather than re-sending it every five minutes. A
        // dead one cannot be revived, so re-pasting is the only recovery.
        if (error instanceof Client.DeepSeekError && error.isTokenRejection) {
          creds.clear('userToken');
          model.todayUsage = null;
          model.spendSeries = null;
          model.spendError = null;
        }
      }
    } else {
      model.todayUsage = null;
    }

    if (!stillCurrent()) return;
    model.errorText = problems.length ? problems.join('\n') : null;
  } finally {
    // Every path, including a stale early return or a throw, must release the
    // guard or the app stops refreshing until restart.
    model.isLoading = false;
    broadcast();
    if (model.refreshQueued) {
      model.refreshQueued = false;
      // Unwind first so a queued refresh cannot build a recursive stack.
      queueMicrotask(() => {
        refresh();
      });
    }
  }
}

async function refreshSpend({ force = false } = {}) {
  if (!force && model.spendFetchedAt && Date.now() - model.spendFetchedAt < SPEND_FRESH_MS) {
    return;
  }
  const token = creds.get('userToken');
  if (!token) {
    model.spendSeries = null;
    model.spendError = null;
    broadcast();
    return;
  }

  // The window is captured rather than read again on the way back: a reply is
  // only good for the range and the credential that asked for it.
  const requested = model.spendRange;
  const generation = model.credentialGeneration;
  const stillCurrent = () =>
    requested === model.spendRange &&
    generation === model.credentialGeneration &&
    creds.get('userToken') === token;
  const { start, end } = SpendRange.window(requested, new Date(), zone());

  model.isLoadingSpend = true;
  broadcast();
  try {
    const series = await Client.fetchSpendSeries({
      userToken: token,
      start,
      end,
      zone: zone(),
    });
    if (!stillCurrent()) return;
    model.spendSeries = series;
    model.spendFetchedAt = Date.now();
    model.spendError = null;
  } catch (error) {
    if (!stillCurrent()) return;
    // A retired token fails both requests; reporting it twice reads as two
    // separate problems, so the spend panel keeps its own message.
    if (error instanceof Client.DeepSeekError && error.isTokenRejection) {
      creds.clear('userToken');
      model.todayUsage = null;
      model.spendSeries = null;
    }
    model.spendError = error.message;
  } finally {
    model.isLoadingSpend = false;
    broadcast();
  }
}

// #endregion

// #region Credentials

function setAPIKey(raw) {
  const value = Client.normalizeToken(raw);
  const previous = creds.get('apiKey');
  if (!value) {
    creds.clear('apiKey');
    model.balance = null;
  } else {
    creds.set('apiKey', value);
    if (value !== previous) model.balance = null;
  }
  if (value !== previous) model.credentialGeneration += 1;
  broadcast();
}

function setUserToken(raw) {
  const value = Client.normalizeToken(raw);
  const previous = creds.get('userToken');
  if (!value) {
    creds.clear('userToken');
  } else {
    creds.set('userToken', value);
  }
  if (value !== previous) {
    // Everything fetched with the old credential belongs to it. Left in place,
    // a rejected token would freeze "Today by model" at the last reply forever.
    model.credentialGeneration += 1;
    model.todayUsage = null;
    model.spendSeries = null;
    model.spendError = null;
    model.spendFetchedAt = 0;
  }
  broadcast();
}

// #endregion

// #region Windows and tray

function makePopover() {
  popover = new BrowserWindow({
    width: 360,
    height: 640,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  popover.loadFile(path.join(__dirname, 'renderer', 'popover.html'));

  popover.on('blur', () => {
    if (SMOKE) return;
    cancelBlurHide();
    // Clicking the tray deactivates the popover before the tray's click event
    // arrives. Delay the hide so that click can cancel it and toggle the
    // popover closed; a click anywhere else still dismisses after the delay.
    // Settings getting focus is checked when the timer fires.
    blurHideTimer = setTimeout(() => {
      blurHideTimer = null;
      if (settingsWindow && settingsWindow.isFocused()) return;
      hidePopover();
    }, 200);
  });

  popover.on('closed', () => {
    cancelBlurHide();
    popover = null;
  });
}

function cancelBlurHide() {
  if (blurHideTimer) {
    clearTimeout(blurHideTimer);
    blurHideTimer = null;
  }
}

function showPopover() {
  cancelBlurHide();
  if (!popover) makePopover();
  positionPopover();
  popover.show();
  popover.focus();
  broadcast(popover);
  if (!SMOKE) {
    refresh();
    refreshSpend({ force: true });
  }
}

function hidePopover() {
  cancelBlurHide();
  if (popover && popover.isVisible()) popover.hide();
}

function togglePopover() {
  if (popover && popover.isVisible()) {
    hidePopover();
  } else {
    showPopover();
  }
}

function positionPopover() {
  if (!popover || !tray) return;
  const trayBounds = tray.getBounds();
  const winBounds = popover.getBounds();
  const display = screen.getDisplayMatching(trayBounds);
  const work = display.workArea;

  let x = Math.round(trayBounds.x + trayBounds.width / 2 - winBounds.width / 2);

  // Taskbar at the bottom: the tray sits below the work area, so open upward.
  const taskbarAtBottom = trayBounds.y >= work.y + work.height - 8;
  let y = taskbarAtBottom
    ? Math.round(trayBounds.y - winBounds.height - 6)
    : Math.round(trayBounds.y + trayBounds.height + 6);

  x = Math.max(work.x + 4, Math.min(x, work.x + work.width - winBounds.width - 4));
  y = Math.max(work.y + 4, Math.min(y, work.y + work.height - winBounds.height - 4));

  popover.setPosition(x, y, false);
}

function openSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 520,
    height: 680,
    show: false,
    title: 'DeepSeek Usage Bar Settings',
    autoHideMenuBar: true,
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  settingsWindow.once('ready-to-show', () => {
    settingsWindow.show();
    broadcast(settingsWindow);
  });
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function buildMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open', click: () => showPopover() },
    { label: 'Refresh Now', click: () => refresh() },
    { label: 'Settings…', click: () => openSettings() },
    { type: 'separator' },
    { label: 'Quit DeepSeek Usage Bar', click: () => app.quit() },
  ]);
}

function createTray() {
  tray = new Tray(iconFor(model.peakState));
  tray.setToolTip(tooltipText(new Date()));
  tray.on('click', () => {
    cancelBlurHide();
    togglePopover();
  });
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu()));
}

// #endregion

// #region IPC

function registerIPC() {
  ipcMain.handle('state:get', () => viewState());
  ipcMain.handle('refresh', async () => {
    await refresh();
    return viewState();
  });
  ipcMain.handle('spend:refresh', async (_event, { force } = {}) => {
    await refreshSpend({ force: Boolean(force) });
    return viewState();
  });
  ipcMain.handle('spend:set-range', async (_event, { range } = {}) => {
    if (SpendRange.isRange(range) && range !== model.spendRange) {
      model.spendRange = range;
      prefs.set('spendRange', range);
      model.spendSeries = null;
      model.spendFetchedAt = 0;
      model.spendError = null;
      refreshSpend({ force: true });
    }
    return viewState();
  });
  ipcMain.handle('prefs:set-items', (_event, { items } = {}) => {
    model.menuBarItems = MenuBarItems.load(MenuBarItems.encode(items ?? []));
    prefs.set('menuBarItems', model.menuBarItems);
    tick();
    broadcast();
    return viewState();
  });
  ipcMain.handle('credential:save', async (_event, { kind, value } = {}) => {
    if (kind === 'apiKey') setAPIKey(value ?? '');
    else if (kind === 'userToken') setUserToken(value ?? '');
    await refresh();
    return viewState();
  });
  ipcMain.handle('credential:clear', async (_event, { kind } = {}) => {
    if (kind === 'apiKey') setAPIKey('');
    else if (kind === 'userToken') setUserToken('');
    await refresh();
    return viewState();
  });
  ipcMain.handle('clipboard:read', () => clipboard.readText());
  ipcMain.handle('settings:open', () => {
    openSettings();
    return true;
  });
  ipcMain.handle('diagnostics:copy', () => {
    clipboard.writeText(buildDiagnostics());
    return true;
  });
  ipcMain.handle('app:quit', () => {
    app.quit();
  });
}

function buildDiagnostics() {
  const now = new Date();
  const z = zone();
  const total = model.spendSeries ? Client.spendSeriesTotal(model.spendSeries) : null;
  const range = SpendRange.SPEND_RANGES.find((r) => r.id === model.spendRange);
  return Format.diagnosticReport({
    version: `${app.getVersion()} (Windows)`,
    now,
    state: model.peakState,
    countdown: countdown(now),
    reason: model.offPeakReason,
    peakTodayText: peakTodayText(now),
    holidayStale: Holidays.isStale(now, PeakSchedule.transitionScanDays),
    holidayThrough: holidayThrough(),
    balanceNano: model.balance ? model.balance.totalNano : null,
    userToken: creds.get('userToken'),
    hasAPIKey: creds.hasAPIKey,
    todayUsage: model.todayUsage,
    spendLabel: range ? range.label : model.spendRange,
    spendSeries: model.spendSeries,
    spendTotal: total,
    errorText: model.errorText,
  });
}

// #endregion

// #region Smoke test

/**
 * Fills the model with harmless demo figures so `npm run smoke` exercises the
 * populated popover, chart and tray without a credential or a network call.
 * Only ever called with --smoke-test.
 */
function loadDemoState() {
  const now = new Date();
  const z = zone();
  const today = startOfZonedDay(now, z);

  const flash = {
    model: 'deepseek-flash',
    requests: 42,
    peakCacheHitTokens: 120_000,
    peakCacheMissTokens: 900_000,
    peakOutputTokens: 210_000,
    offPeakCacheHitTokens: 340_000,
    offPeakCacheMissTokens: 2_600_000,
    offPeakOutputTokens: 610_000,
    tiered: true,
    costNano: null,
  };
  const pro = {
    model: 'deepseek-v4-pro',
    requests: 7,
    peakCacheHitTokens: 20_000,
    peakCacheMissTokens: 180_000,
    peakOutputTokens: 60_000,
    offPeakCacheHitTokens: 40_000,
    offPeakCacheMissTokens: 420_000,
    offPeakOutputTokens: 95_000,
    tiered: true,
    costNano: 1_120_000_000,
  };

  model.todayUsage = {
    start: today,
    end: addZonedDays(today, 1, z),
    bucketSeconds: 3600,
    models: [flash, pro],
  };
  model.balance = {
    totalNano: 12_340_000_000,
    grantedNano: 2_000_000_000,
    toppedUpNano: 10_340_000_000,
    currency: 'USD',
    isAvailable: true,
  };
  model.menuBarItems = ['balance', 'countdown', 'spentToday'];

  const costs = [0.32, 0.18, 0.44, 0.09, 0.61, 0.27, 0.12];
  const days = costs.map((dollars, i) => ({
    day: addZonedDays(today, i - (costs.length - 1), z),
    costNano: Math.round(dollars * 1e9),
    estimated: i === 3,
    requests: 10 + i * 4,
    tokens: 1_000_000 + i * 250_000,
  }));
  model.spendSeries = {
    start: days[0].day,
    end: addZonedDays(today, 1, z),
    bucketSeconds: 86_400,
    days,
  };
  model.spendFetchedAt = Date.now();
  model.errorText = null;
  model.spendError = null;
}

async function runSmoke() {
  // A packaged app carries its sources in a read-only asar, so screenshots go
  // to the temp directory there.
  const dir = app.isPackaged
    ? path.join(app.getPath('temp'), 'deepseek-usage-bar-smoke')
    : path.join(__dirname, 'smoke');
  fs.mkdirSync(dir, { recursive: true });
  const suffix = SMOKE_THEME ? `-${SMOKE_THEME}` : '';
  loadDemoState();
  tick();
  showPopover();

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(1500);

  // capturePage can throw UnknownVizError while the GPU process is still
  // warming up, especially on a cold first run. Retry rather than failing the
  // smoke test over a transient paint error.
  const capture = async (win, file) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const image = await win.webContents.capturePage();
        fs.writeFileSync(file, image.toPNG());
        return;
      } catch (error) {
        if (attempt === 2) {
          console.warn(`screenshot skipped: ${error.message}`);
          return;
        }
        await wait(500);
      }
    }
  };

  await capture(popover, path.join(dir, `popover${suffix}.png`));

  // The whole screen, so the tray icon and the popover's anchoring can be
  // checked where they actually sit rather than from the page alone.
  // Screen capture can be unavailable in remote/headless sessions; the page
  // screenshots above are the primary evidence, so this is best-effort.
  try {
    const display = screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.size.width * display.scaleFactor),
        height: Math.round(display.size.height * display.scaleFactor),
      },
    });
    if (sources[0]) {
      fs.writeFileSync(path.join(dir, `desktop${suffix}.png`), sources[0].thumbnail.toPNG());
    }
  } catch (error) {
    console.warn(`desktop capture skipped: ${error.message}`);
  }

  openSettings();
  settingsWindow.show();
  settingsWindow.focus();
  await wait(700);
  await capture(settingsWindow, path.join(dir, `settings${suffix}.png`));

  const state = viewState();
  console.log(
    JSON.stringify(
      {
        ok: true,
        tray: Boolean(tray),
        windows: BrowserWindow.getAllWindows().length,
        tooltip: state.tooltip,
        peak: state.peak.label,
        countdown: state.peak.countdown,
        models: state.today ? state.today.models.length : 0,
        spendDays: state.spend ? state.spend.days.length : 0,
        theme: SMOKE_THEME || 'system',
        screenshots: dir,
      },
      null,
      2,
    ),
  );
  app.exit(0);
}

// #endregion

app.on('second-instance', () => showPopover());

app.whenReady().then(async () => {
  creds = new Credentials(app.getPath('userData'));
  prefs = new Prefs(app.getPath('userData'));
  model.spendRange = SpendRange.isRange(prefs.get('spendRange', 'sevenDays'))
    ? prefs.get('spendRange', 'sevenDays')
    : 'sevenDays';
  model.menuBarItems = MenuBarItems.load(
    prefs.get('menuBarItems', ['countdown']),
  );

  // Repair a token stored before normalisation existed, so an already saved
  // percent-encoded value starts working without a re-paste.
  const storedToken = creds.get('userToken');
  if (storedToken) {
    const repaired = Client.normalizeToken(storedToken);
    if (repaired !== storedToken) creds.set('userToken', repaired);
  }

  if (SMOKE_THEME === 'dark' || SMOKE_THEME === 'light') {
    nativeTheme.themeSource = SMOKE_THEME;
  }

  registerIPC();
  createTray();
  makePopover();

  tick();
  if (SMOKE) {
    try {
      await runSmoke();
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
    return;
  }

  await refresh();
  if (OPEN_SETTINGS) openSettings();
  setInterval(() => tick(), 1000);
  setInterval(() => {
    refresh();
    if (popover && popover.isVisible()) refreshSpend();
  }, REFRESH_MS);
});

app.on('window-all-closed', () => {
  // Tray app: closing the popover or Settings must not quit.
});

app.on('before-quit', () => {
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

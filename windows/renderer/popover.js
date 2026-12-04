'use strict';

// Popover renderer. No Node here: everything arrives through window.api and
// is written with textContent, never innerHTML, because model names come from
// DeepSeek's response.

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

let state = null;
let lastDataKey = null;
let lastChartKey = null;
let chartGeometry = null;
let rangeButtonsBuilt = false;

function text(node, value) {
  node.textContent = value ?? '';
}

function show(node, visible) {
  node.hidden = !visible;
}

function compactNumber(n) {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function updateHeader(s) {
  $('tier-dot').classList.toggle('peak', s.peak.state === 'peak');
  text($('tier-label'), s.peak.label);
  text($('countdown'), s.peak.countdown);
  $('countdown').title = s.peak.nextTransition
    ? `Next change at ${new Date(s.peak.nextTransition).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })}`
    : 'Time until the next change';

  const explanation = $('explanation');
  text(explanation, s.peak.explanation);
  show(explanation, Boolean(s.peak.explanation));

  const peakToday = $('peak-today');
  peakToday.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = 'Peak today:';
  peakToday.append(strong, document.createTextNode(` ${s.peak.peakTodayText}`));
}

function renderBalance(s) {
  const value = $('balance-value');
  const breakdown = $('balance-breakdown');
  const availability = $('balance-availability');

  if (s.balance) {
    text(value, s.balance.totalText);
    text(
      breakdown,
      `Granted ${s.balance.grantedText} · Topped up ${s.balance.toppedUpText}`,
    );
    text(availability, s.balance.isAvailable ? '' : 'unavailable');
  } else {
    text(value, '—');
    text(breakdown, s.hasAPIKey ? 'Could not read the balance.' : 'Add an API key in Settings.');
    text(availability, '');
  }
}

function renderToday(s) {
  const cost = $('today-cost');
  if (s.todayCost) {
    text(cost, `${s.todayCost.estimated ? '≥ ' : ''}${s.todayCost.text}`);
  } else {
    text(cost, '—');
  }

  text($('today-sub'), s.today ? `${s.today.bucketSeconds}s buckets` : '');

  const note = $('today-note');
  if (!s.today) {
    text(
      note,
      s.hasUserToken
        ? 'No usage reported yet.'
        : 'Add a platform token in Settings to see per-model usage.',
    );
  } else if (!s.today.hourly) {
    text(note, 'DeepSeek returned daily totals, so peak and off-peak cannot be split.');
  } else {
    text(note, 'Hourly buckets, split by peak and off-peak.');
  }

  const list = $('model-list');
  list.replaceChildren();
  show(list, Boolean(s.today && s.today.models.length));

  if (s.today) {
    for (const m of s.today.models) {
      const row = document.createElement('div');
      row.className = 'model-row';

      const name = document.createElement('span');
      name.className = 'model-name';
      name.textContent = m.model;
      name.title = m.model;

      const tokens = document.createElement('span');
      tokens.className = 'model-tokens';
      tokens.textContent = `${compactNumber(m.totalTokens)} tok`;

      const cost = document.createElement('span');
      cost.className = 'model-cost';
      if (m.reportedCostText) {
        cost.textContent = m.reportedCostText;
      } else if (m.estimatedCostText) {
        cost.textContent = `≥ ${m.estimatedCostText}`;
      } else {
        cost.textContent = '—';
      }
      cost.title = m.estimated
        ? 'No reported cost; estimated from the rate table at off-peak prices (a lower bound).'
        : 'Cost reported by DeepSeek.';

      row.append(name, tokens, cost);
      list.append(row);
    }
  }

  // Peak/off-peak totals, only when the buckets were hourly and the split is
  // therefore real. Two keys means a legend, so both are labelled.
  const legend = $('tier-legend');
  let peakNano = 0;
  let offPeakNano = 0;
  if (s.today) {
    for (const m of s.today.models) {
      if (!m.tiered) continue;
      peakNano += m.peakCostNano ?? 0;
      offPeakNano += m.offPeakCostNano ?? 0;
    }
  }
  const showLegend = peakNano + offPeakNano > 0;
  legend.replaceChildren();
  show(legend, showLegend);
  if (showLegend) {
    legend.append(
      legendKey('peak', 'Peak', moneyNano(peakNano)),
      legendKey('offpeak', 'Off-peak', moneyNano(offPeakNano)),
    );
  }
}

function moneyNano(nano) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: nano > 0 && nano < 10_000_000 ? 4 : 2,
  }).format(nano / 1_000_000_000);
}

function legendKey(kind, label, value) {
  const wrap = document.createElement('span');
  wrap.className = 'legend-key';
  const swatch = document.createElement('span');
  swatch.className = `swatch ${kind}`;
  const copy = document.createElement('span');
  copy.textContent = `${label} ${value}`;
  wrap.append(swatch, copy);
  return wrap;
}

function renderRangeButtons(s) {
  const container = $('range-switch');
  if (!rangeButtonsBuilt) {
    for (const range of s.spendRanges) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.range = range.id;
      button.textContent = range.label;
      button.title = range.help;
      button.addEventListener('click', async () => {
        if (state && state.spendRange === range.id) return;
        const next = await window.api.setSpendRange(range.id);
        if (next) render(next);
      });
      container.append(button);
    }
    rangeButtonsBuilt = true;
  }
  for (const button of container.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.range === s.spendRange));
  }
}

function renderSpend(s) {
  const total = $('spend-total');
  if (s.spend) {
    text(total, `${s.spend.total.estimated ? '≥ ' : ''}${s.spend.total.text}`);
  } else {
    text(total, '');
  }

  const average = $('spend-average');
  const busiest = $('spend-busiest');
  text(average, s.spend ? `Avg ${s.spend.averageText}/day` : '');
  if (s.spend && s.spend.busiest) {
    const day = s.spend.days.find((d) => d.day === s.spend.busiest.day);
    text(
      busiest,
      `Busiest ${s.spend.busiest.costText}${day ? ` · ${day.axisLabel}` : ''}`,
    );
  } else {
    text(busiest, '');
  }

  const error = $('spend-error');
  text(error, s.spendError ?? '');
  show(error, Boolean(s.spendError));

  const chartKey = s.spend
    ? JSON.stringify([
        s.spend.range,
        s.spend.total.text,
        s.spend.days.map((d) => [
          d.dayKey,
          d.costNano,
          d.estimated,
          d.requests,
          d.tokens,
        ]),
      ])
    : `none:${s.hasUserToken}:${s.spendError ?? ''}`;
  if (chartKey !== lastChartKey) {
    lastChartKey = chartKey;
    renderChart(s);
  }
}

function renderChart(s) {
  const svg = $('chart');
  const empty = $('chart-empty');
  const tooltip = $('chart-tooltip');
  const wrap = $('chart-wrap');
  const table = $('spend-table');

  tooltip.classList.remove('visible');
  tooltip.replaceChildren();
  svg.replaceChildren();
  table.replaceChildren();
  chartGeometry = null;

  if (!s.spend) {
    show(svg, false);
    show(empty, true);
    text(
      empty,
      s.hasUserToken
        ? s.spendError
          ? 'Spend unavailable.'
          : 'Loading spend…'
        : 'Add a platform token in Settings to see spend.',
    );
    text($('chart-desc'), '');
    return;
  }

  if (s.spend.days.length === 0) {
    show(svg, false);
    show(empty, true);
    text(empty, 'No days in this range.');
    text($('chart-desc'), '');
    return;
  }

  show(svg, true);
  show(empty, s.spend.isEmpty);
  text(empty, 'No spend in this range.');

  const width = Math.max(240, Math.round(wrap.clientWidth || 328));
  const height = 132;
  const padLeft = 34;
  const padRight = 2;
  const padTop = 20;
  const padBottom = 18;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));

  const days = s.spend.days;
  const dollars = days.map((d) => d.costNano / 1_000_000_000);
  const max = Math.max(...dollars, 0);
  const top = niceCeil(max || 1);
  const scale = (value) => (top > 0 ? (value / top) * plotH : 0);

  const grid = document.createElementNS(SVG_NS, 'g');
  grid.setAttribute('stroke', 'var(--grid)');
  grid.setAttribute('stroke-width', '1');
  for (const value of [0, top]) {
    const y = padTop + plotH - scale(value);
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', String(padLeft));
    line.setAttribute('x2', String(width - padRight));
    line.setAttribute('y1', String(y));
    line.setAttribute('y2', String(y));
    grid.append(line);
  }
  svg.append(grid);

  // Axis labels stay to the money tokens, not the series hue.
  svg.append(
    axisText(String(padLeft - 6), padTop + 4, topLabel(top), 'end'),
    axisText(String(padLeft - 6), padTop + plotH + 4, '$0', 'end'),
  );

  const slot = plotW / days.length;
  const barWidth = Math.max(2, Math.min(24, slot * 0.62 - 2));
  const bars = document.createElementNS(SVG_NS, 'g');
  const hits = document.createElementNS(SVG_NS, 'g');
  const busiestIndex = top > 0 ? dollars.indexOf(Math.max(...dollars)) : -1;

  days.forEach((day, index) => {
    const value = dollars[index];
    const h = scale(value);
    const x = padLeft + slot * index + (slot - barWidth) / 2;
    const y = padTop + plotH - h;

    if (h > 0.75) {
      const radius = Math.min(4, barWidth / 2, h);
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute(
        'd',
        `M ${x} ${y + h} L ${x} ${y + radius} Q ${x} ${y} ${x + radius} ${y} ` +
          `L ${x + barWidth - radius} ${y} Q ${x + barWidth} ${y} ${x + barWidth} ${y + radius} ` +
          `L ${x + barWidth} ${y + h} Z`,
      );
      path.setAttribute('class', 'bar');
      bars.append(path);
    } else if (value > 0) {
      // A real but sub-pixel day still gets a visible stub at the baseline.
      const stub = document.createElementNS(SVG_NS, 'rect');
      stub.setAttribute('x', String(x));
      stub.setAttribute('y', String(padTop + plotH - 2));
      stub.setAttribute('width', String(barWidth));
      stub.setAttribute('height', '2');
      stub.setAttribute('rx', '1');
      stub.setAttribute('class', 'bar');
      bars.append(stub);
    }

    if (index === busiestIndex && value > 0) {
      const labelX = Math.max(
        padLeft + 14,
        Math.min(width - padRight - 14, x + barWidth / 2),
      );
      const label = axisText(labelX, Math.max(11, y - 5), day.costText, 'middle');
      label.setAttribute('class', 'bar-label');
      bars.append(label);
    }

    const hit = document.createElementNS(SVG_NS, 'rect');
    hit.setAttribute('x', String(padLeft + slot * index));
    hit.setAttribute('y', String(padTop));
    hit.setAttribute('width', String(slot));
    hit.setAttribute('height', String(plotH));
    hit.setAttribute('fill', 'transparent');
    hit.setAttribute('tabindex', '0');
    hit.setAttribute('role', 'presentation');
    hit.addEventListener('pointerenter', () => {
      showTooltip(day, tooltip, width, padLeft + slot * index + slot / 2, y);
    });
    hit.addEventListener('focus', () => {
      showTooltip(day, tooltip, width, padLeft + slot * index + slot / 2, y);
    });
    hit.addEventListener('pointerleave', () => tooltip.classList.remove('visible'));
    hit.addEventListener('blur', () => tooltip.classList.remove('visible'));
    hits.append(hit);
  });

  svg.append(bars, hits);

  const labelIndices =
    days.length <= 8
      ? [0, days.length - 1]
      : [0, Math.floor((days.length - 1) / 2), days.length - 1];
  for (const index of labelIndices) {
    if (index < 0) continue;
    const day = days[index];
    const x = padLeft + slot * index + slot / 2;
    const anchor = index === 0 ? 'start' : index === days.length - 1 ? 'end' : 'middle';
    const anchorX =
      index === 0 ? padLeft : index === days.length - 1 ? width - padRight : x;
    svg.append(axisText(anchorX, height - 4, day.axisLabel, anchor));
  }

  text(
    $('chart-desc'),
    `Daily spend from ${days[0].fullLabel} to ${days[days.length - 1].fullLabel}. ` +
      `Total ${s.spend.total.text}${s.spend.total.estimated ? ' or more' : ''}.`,
  );

  buildTable(table, s.spend);

  chartGeometry = { width, height };
}

function showTooltip(day, tooltip, width, centerX, barTop) {
  tooltip.replaceChildren();
  const date = document.createElement('div');
  date.className = 'tip-date';
  date.textContent = day.fullLabel;
  const value = document.createElement('div');
  const requests = day.requests
    ? ` · ${day.requests} request${day.requests === 1 ? '' : 's'}`
    : '';
  value.textContent = `${day.estimated ? '≥ ' : ''}${day.costText}${requests}`;
  tooltip.append(date, value);

  tooltip.style.left = `${Math.max(62, Math.min(width - 62, centerX))}px`;
  tooltip.style.top = `${Math.max(26, barTop)}px`;
  tooltip.classList.add('visible');
}

function buildTable(table, spend) {
  const caption = document.createElement('caption');
  caption.textContent = `Daily spend, ${spend.range}`;
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const label of ['Date', 'Spend', 'Requests', 'Tokens']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headRow.append(th);
  }
  head.append(headRow);

  const body = document.createElement('tbody');
  for (const day of spend.days) {
    const row = document.createElement('tr');
    const cells = [
      day.fullLabel,
      `${day.estimated ? '≥ ' : ''}${day.costText}`,
      String(day.requests),
      String(day.tokens),
    ];
    for (const value of cells) {
      const td = document.createElement('td');
      td.textContent = value;
      row.append(td);
    }
    body.append(row);
  }
  table.append(caption, head, body);
}

function niceCeil(value) {
  if (!(value > 0)) return 0;
  const exponent = 10 ** Math.floor(Math.log10(value));
  const fraction = value / exponent;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * exponent;
}

function topLabel(value) {
  const digits = value > 0 && value < 0.1 ? 4 : value < 10 ? 2 : 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: Math.min(2, digits),
    maximumFractionDigits: digits,
  }).format(value);
}

function axisText(x, y, value, anchor) {
  const node = document.createElementNS(SVG_NS, 'text');
  node.setAttribute('x', x);
  node.setAttribute('y', y);
  node.setAttribute('text-anchor', anchor);
  node.setAttribute('class', 'axis-label');
  node.textContent = value;
  return node;
}

function render(s) {
  if (!s) return;
  state = s;
  updateHeader(s);
  renderRangeButtons(s);

  const key = JSON.stringify({
    balance: s.balance,
    today: s.today,
    todayCost: s.todayCost,
    spend: s.spend
      ? {
          range: s.spend.range,
          total: s.spend.total,
          averageText: s.spend.averageText,
          busiest: s.spend.busiest,
          days: s.spend.days.map((d) => [d.dayKey, d.costNano, d.estimated]),
        }
      : null,
    spendError: s.spendError,
    errorText: s.errorText,
    hasAPIKey: s.hasAPIKey,
    hasUserToken: s.hasUserToken,
    holidayStale: s.peak.holidayStale,
    spendRange: s.spendRange,
  });

  if (key !== lastDataKey) {
    lastDataKey = key;
    renderBalance(s);
    renderToday(s);
    renderSpend(s);

    const error = $('error-box');
    text(error, s.errorText ?? '');
    show(error, Boolean(s.errorText));

    const holiday = $('holiday-note');
    text(holiday, s.peak.holidayNote);
    show(holiday, s.peak.holidayStale);

    text($('version'), `v${s.version}`);
  } else {
    // The data did not move, but the countdown did; keep the chart's last
    // hover target and only refresh the clock.
    updateHeader(s);
  }
}

async function init() {
  $('settings-btn').addEventListener('click', () => window.api.openSettings());

  $('refresh-btn').addEventListener('click', async () => {
    const button = $('refresh-btn');
    button.disabled = true;
    text(button, 'Refreshing…');
    try {
      const next = await window.api.refresh();
      // Spend is a second request; the popover refreshing through the tray
      // also triggers it, but an explicit click should move both.
      const withSpend = await window.api.refreshSpend(true);
      render(withSpend ?? next);
    } finally {
      button.disabled = false;
      text(button, 'Refresh');
    }
  });

  $('diagnostics-btn').addEventListener('click', async () => {
    const button = $('diagnostics-btn');
    await window.api.copyDiagnostics();
    text(button, 'Copied');
    setTimeout(() => text(button, 'Copy diagnostics'), 1500);
  });

  window.api.onState(render);
  render(await window.api.getState());
}

window.addEventListener('resize', () => {
  if (state) {
    lastChartKey = null;
    renderSpend(state);
  }
});

init();

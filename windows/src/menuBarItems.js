'use strict';

// What the tray tooltip renders. Windows has no menu-bar text beside the
// icon, so the tooltip is the equivalent surface: hover shows the same
// composed string the macOS build puts in the menu bar.
//
// Declaration order is display order, so the joined string reads the same way
// in Settings and in the tooltip.

const ITEMS = [
  {
    id: 'balance',
    label: 'Balance',
    help: 'Total remaining balance — topped up plus granted.',
  },
  {
    id: 'countdown',
    label: 'Time left',
    help: 'Hours until the current peak or off-peak period ends.',
  },
  {
    id: 'spentToday',
    label: 'Spent today',
    help: "Today's spend across every model, as reported by DeepSeek.",
  },
];

const ORDER = ITEMS.map((i) => i.id);
const SEPARATOR = ' · ';

/**
 * Joins the selected items' rendered values, in declaration order.
 *
 * An item with no value is dropped rather than rendered as a dash: a missing
 * figure almost always means a missing credential. Selecting nothing is a
 * deliberate choice to show the dot alone, so it returns "". But a non-empty
 * selection that produced no values falls back to the countdown, the one value
 * that cannot be unavailable.
 */
function compose(selected, values, fallback) {
  const set = new Set(selected);
  const ordered = ORDER.filter((id) => set.has(id));
  if (ordered.length === 0) return '';
  const parts = ordered.map((id) => values[id]).filter((v) => v != null && v !== '');
  return parts.length === 0 ? fallback : parts.join(SEPARATOR);
}

/**
 * Stored selection -> declaration-ordered array.
 *
 * A non-empty stored set that parsed to nothing means the values came from a
 * newer version, so fall through to the default rather than silently blanking
 * the tooltip. An explicitly empty array stays empty.
 */
function load(stored) {
  if (!Array.isArray(stored)) return ['countdown'];
  const parsed = ORDER.filter((id) => stored.includes(id));
  if (parsed.length === 0 && stored.length > 0) return ['countdown'];
  return parsed;
}

/** Selection for writing to disk, always in declaration order. */
function encode(selected) {
  const set = new Set(selected);
  return ORDER.filter((id) => set.has(id));
}

module.exports = { ITEMS, ORDER, SEPARATOR, compose, load, encode };

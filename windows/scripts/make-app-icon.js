'use strict';

// Generates the application icon — a dark rounded square holding a
// green/orange dot (the app's own peak/off-peak language). Run by `npm run
// package` and `npm run dist`; the outputs are gitignored build artifacts.

const fs = require('node:fs');
const path = require('node:path');
const { encodePNG } = require('../src/icon');

const OUT_DIR = path.join(__dirname, '..', 'build');
const SIZES = [16, 32, 48, 64, 128, 256];

const BG = { r: 17, g: 20, b: 27 };
const BORDER = { r: 43, g: 50, b: 63 };
const GREEN = { r: 34, g: 184, b: 107 };
const ORANGE = { r: 250, g: 140, b: 23 };
const RIM = { r: 8, g: 10, b: 14 };

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function mix(a, b, t) {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

function appIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const half = size / 2;
  const radius = size * 0.22;
  const dotRadius = size * 0.3;
  const rimWidth = Math.max(1, size * 0.045);
  const borderWidth = Math.max(1, size * 0.022);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Signed distance to a rounded square; negative inside.
      const qx = Math.abs(px - half) - (half - radius);
      const qy = Math.abs(py - half) - (half - radius);
      const dist =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
        Math.min(Math.max(qx, qy), 0) -
        radius;
      const coverage = clamp(0.5 - dist, 0, 1);
      if (coverage <= 0) continue;

      let color = dist > -borderWidth ? BORDER : BG;

      const dotDistance = Math.hypot(px - half, py - half);
      const dotCoverage = clamp(dotRadius + 0.5 - dotDistance, 0, 1);
      if (dotCoverage > 0) {
        let dotColor;
        if (dotDistance > dotRadius - rimWidth) dotColor = RIM;
        else if (Math.abs(px - half) < size * 0.018) dotColor = RIM;
        else dotColor = px < half ? GREEN : ORANGE;
        color = mix(color, dotColor, dotCoverage);
      }

      const i = (y * size + x) * 4;
      rgba[i] = color.r;
      rgba[i + 1] = color.g;
      rgba[i + 2] = color.b;
      rgba[i + 3] = Math.round(255 * coverage);
    }
  }
  return encodePNG(size, size, rgba);
}

/** An ICO container holding PNG images at each size (Vista and later). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  const entries = Buffer.alloc(16 * images.length);
  let offset = 6 + 16 * images.length;
  images.forEach(({ size, png }, index) => {
    const at = index * 16;
    entries[at] = size >= 256 ? 0 : size;
    entries[at + 1] = size >= 256 ? 0 : size;
    entries[at + 2] = 0; // palette
    entries[at + 3] = 0; // reserved
    entries.writeUInt16LE(1, at + 4); // planes
    entries.writeUInt16LE(32, at + 6); // bits per pixel
    entries.writeUInt32LE(png.length, at + 8);
    entries.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });

  return Buffer.concat([header, entries, ...images.map((i) => i.png)]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const images = SIZES.map((size) => ({ size, png: appIcon(size) }));
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), images[images.length - 1].png);
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), ico(images));

console.log(
  `wrote build/icon.ico (${SIZES.join(', ')} px) and build/icon.png (256 px)`,
);

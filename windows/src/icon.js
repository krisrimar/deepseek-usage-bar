'use strict';

// Draws the tray dot as a PNG at runtime. Shipping three generated PNGs would
// mean binary files and a regeneration step; forty lines of PNG encoding keep
// the icon with the colours it represents.

const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// The dot's colour is the whole tier signal, so the mapping lives here with
// the icon and is pinned by a test. Orange means peak (the expensive rate),
// green means off-peak — the same way the popover's dot is styled.
const TRAY_COLORS = {
  peak: '#fa8c17',
  offPeak: '#22b86b',
};

function trayColor(state) {
  return TRAY_COLORS[state] ?? TRAY_COLORS.offPeak;
}

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * A filled circle with a darker rim, transparent outside. The rim keeps the
 * dot readable on both light and dark taskbars.
 */
function dotPNG(color, size = 32) {
  const rgba = Buffer.alloc(size * size * 4);
  const fill = hexToRgb(color);
  const rim = {
    r: Math.round(fill.r * 0.62),
    g: Math.round(fill.g * 0.62),
    b: Math.round(fill.b * 0.62),
  };
  const center = (size - 1) / 2;
  const radius = size * 0.42;
  const rimWidth = Math.max(1.2, size * 0.07);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dist = Math.hypot(x - center, y - center);
      const coverage = clamp(radius + 0.5 - dist, 0, 1);
      if (coverage <= 0) continue;
      const c = dist > radius - rimWidth ? rim : fill;
      const i = (y * size + x) * 4;
      rgba[i] = c.r;
      rgba[i + 1] = c.g;
      rgba[i + 2] = c.b;
      rgba[i + 3] = Math.round(255 * coverage);
    }
  }
  return encodePNG(size, size, rgba);
}

module.exports = { TRAY_COLORS, trayColor, dotPNG, encodePNG, crc32 };

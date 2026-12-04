'use strict';

// Writes a `<file>.sha256` beside each named artifact, in the same
// "hash  filename" format as `shasum -a 256` so the existing verification
// commands work unchanged. LF endings, so sha256sum on Linux accepts it.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: node scripts/checksums.js <file> [file…]');
  process.exit(2);
}

for (const file of files) {
  if (!fs.existsSync(file)) {
    console.error(`missing artifact: ${file}`);
    process.exit(1);
  }
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const line = `${hash}  ${path.basename(file)}\n`;
  fs.writeFileSync(`${file}.sha256`, line);
  console.log(`${path.basename(file)}  ${hash}`);
}

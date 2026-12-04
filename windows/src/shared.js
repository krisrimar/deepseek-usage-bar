'use strict';

// Finds shared/ both in the repo and in a packaged app.
//
// In development `__dirname` is windows/src, so the repo's shared/ is two
// levels up. electron-packager copies it to resources/shared via
// --extra-resource, which is where the second candidate points. A third
// candidate covers a manual copy beside the sources.

const fs = require('node:fs');
const path = require('node:path');

function sharedPath(name) {
  const candidates = [
    path.join(__dirname, '..', '..', 'shared', name),
    path.join(process.resourcesPath || '', 'shared', name),
    path.join(__dirname, '..', 'shared', name),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`shared/${name} not found (looked in ${candidates.join(', ')})`);
}

function loadSharedJSON(name) {
  return JSON.parse(fs.readFileSync(sharedPath(name), 'utf8'));
}

module.exports = { sharedPath, loadSharedJSON };

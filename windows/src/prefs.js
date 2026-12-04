'use strict';

// Small JSON preferences store beside the credentials. Menu-bar selection and
// spend range live here; neither is secret.

const fs = require('node:fs');
const path = require('node:path');

class Prefs {
  constructor(directory) {
    this.file = path.join(directory, 'prefs.json');
    this.data = {};
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {};
    } catch {
      this.data = {};
    }
  }

  get(key, fallback) {
    return this.data[key] ?? fallback;
  }

  set(key, value) {
    this.data[key] = value;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch (error) {
      console.warn(`could not save preferences: ${error.message}`);
    }
  }
}

module.exports = { Prefs };

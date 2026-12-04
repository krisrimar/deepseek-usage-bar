'use strict';

// Credential storage for the two DeepSeek values.
//
// macOS uses the Keychain; the Windows equivalent is DPAPI, which Electron
// exposes as safeStorage. Each value is encrypted with a key tied to the
// signed-in Windows user and written to credentials.json in the app's user
// data directory. Only this file's stored form is encrypted — the values are
// held in memory while the app runs.
//
// If DPAPI is somehow unavailable (a headless/service session), a value is
// stored in plain text under a `plain` key rather than refusing to save it.
// Settings says which protection each stored value actually has.
//
// `stored` keeps the raw on-disk entries. A session that cannot decrypt an
// entry (DPAPI unavailable, or corrupt data) leaves it there untouched; writing
// the other credential must not delete it.

const fs = require('node:fs');
const path = require('node:path');
const { safeStorage } = require('electron');

const KINDS = ['apiKey', 'userToken'];

class Credentials {
  constructor(directory, encryption = safeStorage) {
    this.file = path.join(directory, 'credentials.json');
    this.encryption = encryption;
    this.stored = {};
    this.values = { apiKey: '', userToken: '' };
    this.unreadable = new Set();
    this.read();
  }

  read() {
    let stored = {};
    try {
      stored = JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {};
    } catch {
      stored = {};
    }
    this.stored =
      stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};

    for (const kind of KINDS) {
      const value = this.decrypt(this.stored[kind]);
      if (value === null) {
        // Keep the raw entry; a later session with DPAPI available can use it.
        this.values[kind] = '';
        this.unreadable.add(kind);
      } else {
        this.values[kind] = value;
        this.unreadable.delete(kind);
      }
    }
  }

  /** Decrypted value, '' when absent, or null when the entry cannot be read. */
  decrypt(entry) {
    if (entry == null) return '';
    if (typeof entry !== 'object') return null;
    if (typeof entry.plain === 'string') return entry.plain;
    if (typeof entry.enc !== 'string') return null;
    try {
      if (!this.encryption.isEncryptionAvailable()) return null;
      return this.encryption.decryptString(Buffer.from(entry.enc, 'base64'));
    } catch {
      return null;
    }
  }

  encrypt(value) {
    if (this.encryption.isEncryptionAvailable()) {
      return { enc: this.encryption.encryptString(value).toString('base64') };
    }
    console.warn('safeStorage unavailable — credential stored unencrypted');
    return { plain: value };
  }

  /**
   * Persist one credential, preserving every other entry verbatim.
   *
   * Rebuilding the whole file from `values` would drop an entry this session
   * could not decrypt — exactly the case where DPAPI was unavailable — and
   * sign the user out of a credential that was never rejected.
   */
  write(kind) {
    if (!this.values[kind]) {
      delete this.stored[kind];
    } else {
      this.stored[kind] = this.encrypt(this.values[kind]);
      this.unreadable.delete(kind);
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.stored, null, 2), { mode: 0o600 });
    } catch (error) {
      // A locked or read-only file must not take the app down. The value stays
      // in memory for this session; the next save can try again.
      console.warn(`could not save credentials: ${error.message}`);
    }
  }

  get(kind) {
    return this.values[kind] ?? '';
  }

  set(kind, value) {
    this.values[kind] = value ?? '';
    this.write(kind);
  }

  clear(kind) {
    this.set(kind, '');
  }

  get hasAPIKey() {
    return this.get('apiKey').length > 0;
  }

  get hasUserToken() {
    return this.get('userToken').length > 0;
  }

  /** True when the session can encrypt new values with DPAPI. */
  get encryptionAvailable() {
    return this.encryption.isEncryptionAvailable();
  }

  /** True when any entry on disk is still stored as plain text. */
  get hasPlaintextAtRest() {
    return KINDS.some((kind) => {
      const entry = this.stored[kind];
      return entry && typeof entry === 'object' && typeof entry.plain === 'string';
    });
  }
}

module.exports = { Credentials };

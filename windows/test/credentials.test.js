'use strict';

// Credential-file behaviour that is easy to get subtly wrong: a session that
// cannot decrypt one entry must not delete it while saving the other, and a
// write failure must not take the app down.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Credentials } = require('../src/credentials');

function fakeEncryption(available) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer) => {
      const text = buffer.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('not ours');
      return text.slice(4);
    },
  };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepseek-usage-bar-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('saving one credential preserves the other when it cannot be decrypted', (t) => {
  const dir = tempDir(t);

  const first = new Credentials(dir, fakeEncryption(true));
  first.set('apiKey', 'sk-old');
  first.set('userToken', 'token-b');
  assert.equal(first.get('userToken'), 'token-b');

  // A session without DPAPI sees both decrypted values as empty. Saving the
  // API key must not drop the still-encrypted token from the file.
  const offline = new Credentials(dir, fakeEncryption(false));
  assert.equal(offline.get('apiKey'), '');
  assert.equal(offline.get('userToken'), '');
  offline.set('apiKey', 'sk-new');

  const back = new Credentials(dir, fakeEncryption(true));
  assert.equal(back.get('apiKey'), 'sk-new');
  assert.equal(back.get('userToken'), 'token-b');
});

test('plaintext-at-rest is reported until the value is re-saved encrypted', (t) => {
  const dir = tempDir(t);

  const offline = new Credentials(dir, fakeEncryption(false));
  offline.set('apiKey', 'sk-plain');
  assert.equal(offline.hasPlaintextAtRest, true);
  assert.equal(offline.encryptionAvailable, false);

  // A later normal session must not claim the file is encrypted.
  const online = new Credentials(dir, fakeEncryption(true));
  assert.equal(online.get('apiKey'), 'sk-plain');
  assert.equal(online.hasPlaintextAtRest, true);
  assert.equal(online.encryptionAvailable, true);

  // Re-saving the same value encrypts it, which is the recovery path Settings
  // tells the user about.
  online.set('apiKey', 'sk-plain');
  assert.equal(online.hasPlaintextAtRest, false);
  assert.equal(new Credentials(dir, fakeEncryption(true)).hasPlaintextAtRest, false);
});

test('a corrupt or foreign entry is left alone by a save', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'credentials.json');
  fs.writeFileSync(
    file,
    JSON.stringify({ userToken: { enc: Buffer.from('not-ours').toString('base64') } }),
  );

  const creds = new Credentials(dir, fakeEncryption(true));
  assert.equal(creds.get('userToken'), '');
  creds.set('apiKey', 'sk-a');

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.userToken, {
    enc: Buffer.from('not-ours').toString('base64'),
  });
  assert.ok(onDisk.apiKey);
});

test('a failed write is logged, not thrown', (t) => {
  const dir = tempDir(t);
  // Make the target path a directory so writeFileSync fails with EISDIR.
  fs.mkdirSync(path.join(dir, 'credentials.json'));

  const creds = new Credentials(dir, fakeEncryption(true));
  assert.doesNotThrow(() => creds.set('apiKey', 'sk-a'));
  // The value is still available for this session.
  assert.equal(creds.get('apiKey'), 'sk-a');
});

test('clearing removes only that entry', (t) => {
  const dir = tempDir(t);
  const creds = new Credentials(dir, fakeEncryption(true));
  creds.set('apiKey', 'sk-a');
  creds.set('userToken', 'token-b');
  creds.clear('apiKey');

  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'credentials.json'), 'utf8'));
  assert.equal(onDisk.apiKey, undefined);
  assert.ok(onDisk.userToken);
});

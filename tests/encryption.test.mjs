import assert from 'node:assert/strict';
import test from 'node:test';

import { createKeyFile, decrypt, encrypt, unlockKeyFile } from '../app/encryption.js';

const passphrase = 'invented passphrase for tests';
const keyFile = await createKeyFile(passphrase);
const dataKey = await unlockKeyFile(keyFile, passphrase);

test('Unicode and empty text come back', async () => {
  for (const text of ['été, 日記, 🙂\n\t', '']) {
    const bytes = await encrypt(dataKey, 'changes/a/00000001', { text });
    assert.deepEqual(await decrypt(dataKey, 'changes/a/00000001', bytes), { text });
  }
});

test('the data key cannot be extracted', () => {
  assert.equal(dataKey.extractable, false);
});

test('a wrong passphrase fails', async () => {
  await assert.rejects(unlockKeyFile(keyFile, 'another invented passphrase'), /passphrase is wrong/);
});

test('a short passphrase fails', async () => {
  await assert.rejects(createKeyFile('too short'), /at least 20/);
});

test('changed bytes and a swapped object name fail', async () => {
  const bytes = await encrypt(dataKey, 'changes/a/00000001', { text: 'invented' });
  await assert.rejects(decrypt(dataKey, 'changes/a/00000002', bytes));
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(decrypt(dataKey, 'changes/a/00000001', bytes));
});

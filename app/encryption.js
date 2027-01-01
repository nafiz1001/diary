const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const minimumPassphraseLength = 20;
const iterations = 600000;
const ivLength = 12;

/**
 * @typedef {object} PassphraseUnlockMethod
 * @property {'passphrase'} type
 * @property {'PBKDF2-SHA256'} derivation
 * @property {number} iterations
 * @property {string} salt base64
 * @property {string} iv base64
 * @property {string} wrappedDataKey base64
 */

/**
 * @typedef {object} KeyFile The content of key.json.
 * @property {1} version
 * @property {PassphraseUnlockMethod[]} unlockMethods
 */

/** @param {Uint8Array} bytes */
function toBase64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

/** @param {string} text */
function fromBase64(text) {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

/**
 * @param {string} passphrase
 * @param {Uint8Array<ArrayBuffer>} salt
 * @param {number} iterationCount
 */
async function deriveWrappingKey(passphrase, salt, iterationCount) {
  const material = await crypto.subtle.importKey(
    'raw', textEncoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iterationCount },
    material, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']);
}

/**
 * @param {KeyFile} keyFile
 * @param {string} passphrase
 * @returns {Promise<CryptoKey>} The non-extractable data key.
 */
export async function unlockKeyFile(keyFile, passphrase) {
  const method = keyFile.unlockMethods.find(({ type }) => type === 'passphrase');
  if (keyFile.version !== 1 || !method) throw new Error('The key file has an unknown format.');
  const wrappingKey = await deriveWrappingKey(passphrase, fromBase64(method.salt), method.iterations);
  try {
    return await crypto.subtle.unwrapKey(
      'raw', fromBase64(method.wrappedDataKey), wrappingKey,
      { name: 'AES-GCM', iv: fromBase64(method.iv) },
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  } catch {
    throw new Error('The passphrase is wrong.');
  }
}

/**
 * @param {string} passphrase
 * @returns {Promise<KeyFile>} A key file with a new random data key.
 */
export async function createKeyFile(passphrase) {
  if (passphrase.length < minimumPassphraseLength) {
    throw new Error(`The passphrase needs at least ${minimumPassphraseLength} characters.`);
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(ivLength));
  const wrappingKey = await deriveWrappingKey(passphrase, salt, iterations);
  const dataKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const wrapped = await crypto.subtle.wrapKey('raw', dataKey, wrappingKey, { name: 'AES-GCM', iv });
  return {
    version: 1,
    unlockMethods: [{
      type: 'passphrase',
      derivation: 'PBKDF2-SHA256',
      iterations,
      salt: toBase64(salt),
      iv: toBase64(iv),
      wrappedDataKey: toBase64(new Uint8Array(wrapped)),
    }],
  };
}

/**
 * @param {CryptoKey} dataKey
 * @param {string} objectName Authenticated, so the provider cannot swap objects.
 * @param {unknown} content A JSON value.
 * @returns {Promise<Uint8Array>} The IV, then the ciphertext.
 */
export async function encrypt(dataKey, objectName, content) {
  const iv = crypto.getRandomValues(new Uint8Array(ivLength));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: textEncoder.encode(objectName) },
    dataKey, textEncoder.encode(JSON.stringify(content))));
  const bytes = new Uint8Array(iv.length + ciphertext.length);
  bytes.set(iv);
  bytes.set(ciphertext, iv.length);
  return bytes;
}

/**
 * @param {CryptoKey} dataKey
 * @param {string} objectName
 * @param {Uint8Array} bytes
 * @returns {Promise<any>}
 */
export async function decrypt(dataKey, objectName, bytes) {
  const data = /** @type {Uint8Array<ArrayBuffer>} */ (bytes);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.subarray(0, ivLength), additionalData: textEncoder.encode(objectName) },
    dataKey, data.subarray(ivLength));
  return JSON.parse(textDecoder.decode(plaintext));
}

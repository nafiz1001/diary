/** @typedef {import('./types.js').Bucket} Bucket */

const textEncoder = new TextEncoder();

/** @param {string} text */
function encodeRfc3986(text) {
  return encodeURIComponent(text).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** @param {ArrayBuffer} buffer */
function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** @param {BufferSource} bytes */
function importHmacKey(bytes) {
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/**
 * @param {CryptoKey} key
 * @param {string} text
 */
function hmac(key, text) {
  return crypto.subtle.sign('HMAC', key, textEncoder.encode(text));
}

/**
 * The SigV4 chain starts from "AWS4" + secret, so that is the only form of the secret to keep.
 *
 * @param {string} secretKey
 * @returns {Promise<CryptoKey>} Non-extractable.
 */
export function importSigningKey(secretKey) {
  return importHmacKey(textEncoder.encode(`AWS4${secretKey}`));
}

/**
 * @param {object} request
 * @param {string} request.method
 * @param {string} request.url Without a query.
 * @param {Record<string, string>} [request.query]
 * @param {string} request.region
 * @param {string} request.keyId
 * @param {CryptoKey} request.signingKey
 * @param {Date} [request.date]
 * @param {number} [request.expiresSeconds]
 * @returns {Promise<string>} The URL with the signature in its query.
 */
export async function presignUrl({
  method, url, query = {}, region, keyId, signingKey, date = new Date(), expiresSeconds = 300,
}) {
  const { origin, host, pathname } = new URL(url);
  const timestamp = date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = timestamp.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const path = pathname.split('/').map((part) => encodeRfc3986(decodeURIComponent(part))).join('/');

  const canonicalQuery = Object.entries({
    ...query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${keyId}/${scope}`,
    'X-Amz-Date': timestamp,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host',
  })
    .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)])
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');

  const canonicalRequest = [
    method, path, canonicalQuery, `host:${host}`, '', 'host', 'UNSIGNED-PAYLOAD',
  ].join('\n');
  const requestHash = toHex(await crypto.subtle.digest('SHA-256', textEncoder.encode(canonicalRequest)));

  let key = signingKey;
  for (const part of [day, region, 's3', 'aws4_request']) {
    key = await importHmacKey(await hmac(key, part));
  }
  const signature = toHex(await hmac(key, ['AWS4-HMAC-SHA256', timestamp, scope, requestHash].join('\n')));

  return `${origin}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export class BucketError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   */
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {Element | Document} element
 * @param {string} name
 */
function childText(element, name) {
  return element.getElementsByTagName(name)[0]?.textContent ?? null;
}

/** @param {string} text */
function parseXml(text) {
  return new DOMParser().parseFromString(text, 'application/xml');
}

/**
 * @param {object} options
 * @param {string} options.endpoint
 * @param {string} options.region
 * @param {string} options.bucketName
 * @param {string} options.keyId
 * @param {CryptoKey} options.signingKey
 * @param {number} [options.timeoutMs]
 * @returns {Bucket}
 */
export function createBucket({ endpoint, region, bucketName, keyId, signingKey, timeoutMs = 30000 }) {
  const bucketUrl = `${endpoint}/${bucketName}`;

  /**
   * @param {string} method
   * @param {string | null} objectName
   * @param {{ query?: Record<string, string>, body?: Uint8Array }} [options]
   */
  async function send(method, objectName, { query, body } = {}) {
    const url = objectName === null
      ? bucketUrl
      : `${bucketUrl}/${objectName.split('/').map(encodeRfc3986).join('/')}`;
    const response = await fetch(
      await presignUrl({ method, url, query, region, keyId, signingKey }),
      {
        method,
        body: /** @type {BodyInit | undefined} */ (body),
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok) {
      const code = childText(parseXml(await response.text()), 'Code');
      throw new BucketError(`${method} failed: ${response.status} ${code ?? ''}`.trim(), response.status);
    }
    return response;
  }

  return {
    async list({ prefix = '', delimiter, startAfter } = {}) {
      /** @type {string[]} */
      const names = [];
      /** @type {string[]} */
      const prefixes = [];
      /** @type {string | null} */
      let continuationToken = null;
      do {
        /** @type {Record<string, string>} */
        const query = { 'list-type': '2', prefix };
        if (delimiter) query.delimiter = delimiter;
        if (startAfter) query['start-after'] = startAfter;
        if (continuationToken) query['continuation-token'] = continuationToken;
        const result = parseXml(await (await send('GET', null, { query })).text());
        for (const item of result.getElementsByTagName('Contents')) {
          names.push(childText(item, 'Key') ?? '');
        }
        for (const item of result.getElementsByTagName('CommonPrefixes')) {
          prefixes.push(childText(item, 'Prefix') ?? '');
        }
        continuationToken = childText(result, 'IsTruncated') === 'true'
          ? childText(result, 'NextContinuationToken')
          : null;
      } while (continuationToken);
      return { names, prefixes };
    },

    async get(objectName) {
      return new Uint8Array(await (await send('GET', objectName)).arrayBuffer());
    },

    async put(objectName, body) {
      await send('PUT', objectName, { body });
    },
  };
}

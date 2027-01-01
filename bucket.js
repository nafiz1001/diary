const textEncoder = new TextEncoder();

function encodeRfc3986(text) {
  return encodeURIComponent(text).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function importHmacKey(bytes) {
  return crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

function hmac(key, text) {
  return crypto.subtle.sign("HMAC", key, textEncoder.encode(text));
}

// The SigV4 chain starts from "AWS4" + secret, so that is the only form of the secret to keep.
export function importSigningKey(secretKey) {
  return importHmacKey(textEncoder.encode(`AWS4${secretKey}`));
}

export async function presignUrl({
  method, url, query = {}, region, keyId, signingKey, date = new Date(), expiresSeconds = 300,
}) {
  const { origin, host, pathname } = new URL(url);
  const timestamp = date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = timestamp.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const path = pathname.split("/").map((part) => encodeRfc3986(decodeURIComponent(part))).join("/");

  const canonicalQuery = Object.entries({
    ...query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${keyId}/${scope}`,
    "X-Amz-Date": timestamp,
    "X-Amz-Expires": String(expiresSeconds),
    "X-Amz-SignedHeaders": "host",
  })
    .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)])
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");

  const canonicalRequest = [
    method, path, canonicalQuery, `host:${host}`, "", "host", "UNSIGNED-PAYLOAD",
  ].join("\n");
  const requestHash = toHex(await crypto.subtle.digest("SHA-256", textEncoder.encode(canonicalRequest)));

  let key = signingKey;
  for (const part of [day, region, "s3", "aws4_request"]) {
    key = await importHmacKey(await hmac(key, part));
  }
  const signature = toHex(await hmac(key, ["AWS4-HMAC-SHA256", timestamp, scope, requestHash].join("\n")));

  return `${origin}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export class BucketError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function parseXml(text) {
  return new DOMParser().parseFromString(text, "application/xml");
}

export function childText(element, name) {
  return element.getElementsByTagName(name)[0]?.textContent ?? null;
}

export function createBucket({ endpoint, region, bucketName, keyId, signingKey, timeoutMs = 30000 }) {
  const bucketUrl = `${endpoint}/${bucketName}`;

  async function send(method, objectName, { query, body } = {}) {
    const url = objectName === null
      ? bucketUrl
      : `${bucketUrl}/${objectName.split("/").map(encodeRfc3986).join("/")}`;
    const response = await fetch(
      await presignUrl({ method, url, query, region, keyId, signingKey }),
      { method, body, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!response.ok) {
      const errorCode = childText(parseXml(await response.text()), "Code");
      throw new BucketError(`${method} failed: ${response.status} ${errorCode ?? ""}`.trim(), response.status);
    }
    return response;
  }

  return {
    async list({ prefix = "", delimiter, startAfter } = {}) {
      const names = [];
      const prefixes = [];
      let continuationToken = null;
      do {
        const query = { "list-type": "2", prefix };
        if (delimiter) query.delimiter = delimiter;
        if (startAfter) query["start-after"] = startAfter;
        if (continuationToken) query["continuation-token"] = continuationToken;
        const result = parseXml(await (await send("GET", null, { query })).text());
        for (const item of result.getElementsByTagName("Contents")) {
          names.push(childText(item, "Key"));
        }
        for (const item of result.getElementsByTagName("CommonPrefixes")) {
          prefixes.push(childText(item, "Prefix"));
        }
        continuationToken = childText(result, "IsTruncated") === "true"
          ? childText(result, "NextContinuationToken")
          : null;
      } while (continuationToken);
      return { names, prefixes };
    },

    async get(objectName) {
      return new Uint8Array(await (await send("GET", objectName)).arrayBuffer());
    },

    async put(objectName, body) {
      await send("PUT", objectName, { body });
    },
  };
}

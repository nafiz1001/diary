// Serves the app and a local stand-in for the bucket, on two origins so that CORS applies.
// Usage: node bucket_server.mjs <app port> <bucket port>
// POST /__control {"offline": bool, "version": string, "remove": object name} changes the behaviour.
// GET /__state returns the requests and the objects.

import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const [appPort, bucketPort] = process.argv.slice(2).map(Number);
const appOrigin = `http://localhost:${appPort}`;
const endpoint = `http://127.0.0.1:${bucketPort}`;
const appFolder = new URL('../app', import.meta.url).pathname;

export const testKey = { keyId: 'invented-key-id', secretKey: 'invented-secret-key' };

const objects = new Map();
let requests = [];
let offline = false;
let version = '1';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

// Records errors that a browser test cannot read from the console.
const recorder = `
window.problems = [];
addEventListener('securitypolicyviolation', (event) => problems.push('CSP ' + event.violatedDirective));
addEventListener('error', (event) => problems.push(String(event.message)));
addEventListener('unhandledrejection', (event) => problems.push(String(event.reason)));
`;

createServer(async (request, response) => {
  if (offline) return request.socket.destroy();
  let path = new URL(request.url, appOrigin).pathname;
  if (path === '/') path = '/index.html';
  if (path === '/__recorder.js') {
    return response.writeHead(200, { 'content-type': types['.js'] }).end(recorder);
  }
  try {
    let body = await readFile(join(appFolder, normalize(path)));
    if (['.html', '.js'].includes(extname(path))) {
      body = body.toString()
        .replaceAll('https://s3.ca-east-006.backblazeb2.com', endpoint)
        .replaceAll('__APP_VERSION__', version)
        .replace('<script type="module"', '<script src="__recorder.js"></script>\n  <script type="module"');
    }
    response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(appPort, '127.0.0.1');

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const hmac = (key, text) => createHmac('sha256', key).update(text).digest();

function signatureIsValid(request) {
  const [path, query = ''] = request.url.split('?');
  const parts = query.split('&').filter((part) => !part.startsWith('X-Amz-Signature='));
  const parameters = new URLSearchParams(query);
  const [keyId, day, region, service, suffix] = (parameters.get('X-Amz-Credential') ?? '').split('/');
  const timestamp = parameters.get('X-Amz-Date') ?? '';
  const canonical = [request.method, path, parts.join('&'), `host:${request.headers.host}`, '', 'host',
    'UNSIGNED-PAYLOAD'].join('\n');
  const scope = [day, region, service, suffix].join('/');
  const key = [day, region, service, suffix].reduce(hmac, `AWS4${testKey.secretKey}`);
  const signature = hmac(key, ['AWS4-HMAC-SHA256', timestamp, scope, sha256(canonical)].join('\n')).toString('hex');
  return keyId === testKey.keyId && signature === parameters.get('X-Amz-Signature');
}

createServer(async (request, response) => {
  const url = new URL(request.url, endpoint);
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);

  if (url.pathname === '/__control') {
    const change = JSON.parse(body.toString());
    offline = change.offline ?? offline;
    version = change.version ?? version;
    if (change.clearRequests) requests = [];
    if (change.remove) objects.delete(change.remove);
    return response.end();
  }
  if (url.pathname === '/__state') {
    return response.end(JSON.stringify({
      requests,
      objects: Object.fromEntries([...objects].map(([name, bytes]) => [name, bytes.toString('latin1')])),
    }));
  }
  if (offline) return request.socket.destroy();

  response.setHeader('access-control-allow-origin', appOrigin);
  if (request.method === 'OPTIONS') {
    return response.writeHead(200, { 'access-control-allow-methods': 'GET, PUT' }).end();
  }
  if (!signatureIsValid(request)) return response.writeHead(403).end('<Error><Code>SignatureDoesNotMatch</Code></Error>');

  const name = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
  requests.push(`${request.method} ${name}`);
  if (request.method === 'PUT') {
    objects.set(name, body);
    return response.end();
  }
  if (name) {
    if (!objects.has(name)) return response.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>');
    return response.end(objects.get(name));
  }

  const prefix = url.searchParams.get('prefix') ?? '';
  const delimiter = url.searchParams.get('delimiter');
  const after = url.searchParams.get('start-after') ?? '';
  const names = [...objects.keys()].filter((key) => key.startsWith(prefix) && key > after).sort();
  const xml = delimiter
    ? [...new Set(names.map((key) => key.slice(0, key.indexOf(delimiter, prefix.length) + 1)))]
      .map((key) => `<CommonPrefixes><Prefix>${key}</Prefix></CommonPrefixes>`)
    : names.map((key) => `<Contents><Key>${key}</Key></Contents>`);
  response.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${xml.join('')}</ListBucketResult>`);
}).listen(bucketPort, '127.0.0.1', () => console.log('ready'));

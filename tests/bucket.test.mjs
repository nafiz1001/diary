import assert from 'node:assert/strict';
import test from 'node:test';

import { importSigningKey, presignUrl } from '../app/bucket.js';

// "Authenticating Requests: Using Query Parameters" in the AWS S3 documentation.
test('the signature equals the published AWS example', async () => {
  const signingKey = await importSigningKey('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
  const url = await presignUrl({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    region: 'us-east-1',
    keyId: 'AKIAIOSFODNN7EXAMPLE',
    signingKey,
    date: new Date('2013-05-24T00:00:00Z'),
    expiresSeconds: 86400,
  });
  assert.equal(new URL(url).searchParams.get('X-Amz-Signature'),
    'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
  assert.equal(signingKey.extractable, false);
});

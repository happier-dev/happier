import { expect, it } from 'vitest';
import { signAwsRequest } from './awsSigV4.js';

// AWS's published Signature Version 4 test suite (aws4_testsuite, as shipped in botocore): its public example keys.
const published = { keys: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
  region: 'us-east-1', service: 'service', at: new Date('2015-08-30T12:36:00Z') };
const scope = 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request';

it.each([
  ['get-vanilla', { method: 'GET', url: 'https://example.amazonaws.com/' }, 'host;x-amz-date',
    '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31'],
  ['get-vanilla-query-order-key-case', { method: 'GET', url: 'https://example.amazonaws.com/?Param2=value2&Param1=value1' },
    'host;x-amz-date', 'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500'],
  ['post-vanilla', { method: 'POST', url: 'https://example.amazonaws.com/' }, 'host;x-amz-date',
    '5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b'],
  ['post-x-www-form-urlencoded', { method: 'POST', url: 'https://example.amazonaws.com/',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'Param1=value1' }, 'content-type;host;x-amz-date',
    'ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a'],
])('signs AWS\'s published %s request', (_name, request, signedHeaders, signature) => {
  const headers = signAwsRequest({ ...published, ...request });
  expect(headers['x-amz-date']).toBe('20150830T123600Z');
  expect(headers.authorization).toBe(`${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`);
  // A browser refuses a caller-set host; it is signed but never returned.
  expect(headers).not.toHaveProperty('host');
});

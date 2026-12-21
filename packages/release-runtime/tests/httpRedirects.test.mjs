import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { fetchWithCredentialRedirectRefusal, resolveCredentialRequestRedirect } from '../dist/httpRedirects.js';

test('redirects compare private header names case-insensitively and retain same-origin credentials', () => {
  const headers = { 'X-Private-Token': 'fixture-private', 'x-public': 'public' };
  const request = {
    status: 307,
    requestUrl: 'https://source.example.test/start',
    method: 'GET',
    headers,
    hasSecretBody: false,
    privateCredentialHeaderNames: new Set(['X-PRIVATE-TOKEN']),
  };
  const crossOrigin = resolveCredentialRequestRedirect({ ...request, location: 'https://other.example.test/next' });
  assert.deepEqual(crossOrigin?.headers, { 'x-public': 'public' });
  const sameOrigin = resolveCredentialRequestRedirect({ ...request, location: '/next' });
  assert.deepEqual(sameOrigin?.headers, headers);
});

test('an exact request refuses a redirect before issuing another request', async () => {
  const paths = [];
  const server = createServer((request, response) => {
    paths.push(request.url);
    if (request.url === '/start') return response.writeHead(307, { location: '/next' }).end();
    return response.end('ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/start`;
  try {
    await assert.rejects(fetchWithCredentialRedirectRefusal(endpoint, { redirect: 'error' }), {
      code: 'credential_request_redirect_refused', status: 307,
    });
    assert.deepEqual(paths, ['/start']);
    await assert.rejects(fetchWithCredentialRedirectRefusal(new Request(endpoint, { redirect: 'error' })), {
      code: 'credential_request_redirect_refused', status: 307,
    });
    assert.deepEqual(paths, ['/start', '/start']);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

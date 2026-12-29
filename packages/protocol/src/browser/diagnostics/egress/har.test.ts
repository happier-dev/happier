import { describe, expect, it } from 'vitest';

import { createMaskedBrowserHar } from './har.js';

describe('browser HAR egress', () => {
  it('masks credentials and their earlier echoes while preserving useful answer structure', () => {
    const header = 'bearer-fixture';
    const cookie = 'cookie-fixture';
    const api = 'api-fixture';
    const password = 'password-fixture';
    const token = 'token-fixture';
    const query = 'query+fixture';
    const plain = { mimeType: 'application/json' };
    const first = {
      url: 'https://service.test/earlier?filter=recent',
      method: 'GET', startedAtMs: 1, durationMs: 2, status: 200,
      responseBody: { ...plain, text: JSON.stringify({ catalog: ['item'], echoes: [header, cookie, api, password, token, query] }) },
    };
    const second = {
      url: 'https://service.test/submit?page=2&api_key=query%2Bfixture',
      method: 'POST', startedAtMs: 3, durationMs: 4, status: 200,
      requestHeaders: { Authorization: 'Bearer ' + header, 'X-Api-Key': api },
      responseHeaders: { 'Set-Cookie': 'session=' + cookie + '; HttpOnly', 'Content-Type': 'application/json', 'X-Echo': token },
      requestBody: { ...plain, text: JSON.stringify({ account: 'fixture', password }) },
      responseBody: { ...plain, text: JSON.stringify({ ok: true, nested: { access_token: token } }) },
    };
    const result = createMaskedBrowserHar([first, second]);
    const [earlier, submit] = result.log.entries;
    const serialized = JSON.stringify(result);
    for (const secret of [header, cookie, api, password, token, query, 'query%2Bfixture']) {
      expect(serialized.includes(secret)).toBe(false);
    }
    expect(result.log.version).toBe('1.2');
    expect(JSON.parse(earlier.response.content.text ?? '')).toEqual({ catalog: ['item'], echoes: Array(6).fill('REDACTED') });
    expect(submit.request.queryString).toEqual([{ name: 'page', value: '2' }, { name: 'api_key', value: 'REDACTED' }]);
    expect(JSON.parse(submit.request.postData?.text ?? '')).toEqual({ account: 'fixture', password: 'REDACTED' });
    expect(JSON.parse(submit.response.content.text ?? '')).toEqual({ ok: true, nested: { access_token: 'REDACTED' } });
    expect(submit.request.headers).toEqual([]);
    expect(submit.response.headers).toEqual([
      { name: 'Content-Type', value: 'application/json' }, { name: 'X-Echo', value: 'REDACTED' },
    ]);
  });

  it('reports an unavailable body and drops binary containing a known credential', () => {
    const secret = 'fixture-binary-credential';
    const result = createMaskedBrowserHar([{
      url: 'https://service.test/image', method: 'POST', startedAtMs: 1, durationMs: 2, status: 200,
      requestHeaders: { Cookie: 'sid=' + secret }, requestBody: 'unavailable',
      responseBody: { mimeType: 'image/png', text: btoa('\u0000' + secret + '\u0001'), encoding: 'base64' },
    }]);
    const [entry] = result.log.entries;
    expect(entry.response.content.text).toBeUndefined();
    expect(entry._omitted).toEqual({ requestBody: 'unavailable', responseBody: 'binary_contains_credential' });
  });

  it('masks an answer that echoes a password submitted as multipart form data', () => {
    const secret = 'fixture-multipart-password';
    const result = createMaskedBrowserHar([{
      url: 'https://service.test/submit', method: 'POST', startedAtMs: 1, durationMs: 2, status: 200,
      requestBody: {
        mimeType: 'multipart/form-data; boundary="fixture-form"',
        text: ['--fixture-form', 'Content-Disposition: form-data; name="password"', '', secret,
          '--fixture-form--', ''].join('\r\n'),
      },
      responseBody: { mimeType: 'application/json', text: JSON.stringify({ answer: 42, echo: secret }) },
    }]);
    const [entry] = result.log.entries;
    expect(JSON.stringify(result).includes(secret)).toBe(false);
    expect(JSON.parse(entry.response.content.text ?? '')).toEqual({ answer: 42, echo: 'REDACTED' });
    expect(entry._omitted).toEqual({ requestBody: 'unclassified_request_body' });
  });
});

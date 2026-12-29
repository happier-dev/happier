import { describe, expect, it } from 'vitest';

import { createMaskedBrowserHar } from './har.js';

describe('browser HAR egress', () => {
  const capture = {
    url: 'https://service.test/v1/items', method: 'GET', startedAtMs: 1, durationMs: 2, status: 200,
  } as const;
  const json = (value: unknown) => ({ mimeType: 'application/json', text: JSON.stringify(value) });

  it('keeps preferences, booleans and pagination useful alongside masked credentials', () => {
    const [entry] = createMaskedBrowserHar([{
      ...capture,
      url: 'https://service.test/v1/items?page=1&cursor=p2&pageToken=also-p2',
      requestHeaders: { Cookie: 'lang=en; consent=1; theme=dark' },
      responseBody: json({
        currency: 'en-GB', items: [{ id: 1, enabled: true }], theme: 'dark', language: 'en',
        has_token: true, session_token: null, empty: null,
        credential_token: { values: [false, '', 721, 'nested-fixture'] },
        next_page_token: 'p2', cursorToken: 'p2',
      }),
    }]).log.entries;

    expect(entry.request.url).toBe('https://service.test/v1/items?page=1&cursor=p2&pageToken=also-p2');
    expect(entry.request.headers).toEqual([]);
    expect(JSON.parse(entry.response.content.text ?? '')).toEqual({
      currency: 'en-GB', items: [{ id: 1, enabled: true }], theme: 'dark', language: 'en',
      has_token: true, session_token: null, empty: null,
      credential_token: { values: [false, '', 'REDACTED', 'REDACTED'] },
      next_page_token: 'p2', cursorToken: 'p2',
    });
  });

  it('masks short typed passwords and bounded echoes while preserving keys and URL names', () => {
    const [entry, equalHost] = createMaskedBrowserHar([{
      ...capture, url: 'https://en-service.test/en-GB/en', method: 'POST',
      requestBody: json({ password: 'en' }),
      responseBody: json({ en: 'en', language: 'enclosed', note: 'Password: en.' }),
    }, { ...capture, url: 'https://https/', requestHeaders: { 'X-Api-Key': 'https' } }]).log.entries;

    expect(entry.request.url).toBe('https://en-service.test/en-GB/REDACTED');
    expect(equalHost.request.url).toBe('https://redacted/');
    expect(JSON.parse(entry.response.content.text ?? '')).toEqual({
      en: 'REDACTED', language: 'enclosed', note: 'Password: REDACTED.',
    });
  });

  it.each([
    ['text/event-stream', 'data: {"access_token":"%s","has_token":true,"session_token":null,"refresh_token":"","label":"catalog"}\n\n'],
    ['application/x-ndjson', '{"access_token":"%s","label":"catalog"}\n{"ready":true}'],
    ['application/javascript', 'cb({"access_token":"%s","label":"catalog"});'],
    ['text/html', '<input value="%s" name="access_token"><p>catalog</p>'],
  ])('masks a credential in %s and its earlier echo', (mimeType, template) => {
    const secret = 'tok_live_abc';
    const [earlier, entry] = createMaskedBrowserHar([
      { ...capture, responseBody: json({ echo: secret, item: 'catalog' }) },
      { ...capture, responseBody: { mimeType, text: template.replace('%s', secret) } },
    ]).log.entries;

    expect(entry.response.content.text).toBe(template.replace('%s', 'REDACTED'));
    expect(JSON.parse(earlier.response.content.text ?? '')).toEqual({ echo: 'REDACTED', item: 'catalog' });
  });

  it('masks the decoded Basic password and preserves its username', () => {
    const [entry] = createMaskedBrowserHar([{
      ...capture, requestHeaders: { Authorization: 'Basic ' + btoa('user:x7') },
      responseBody: json({ user: 'user', echo: 'x7', word: 'x70' }),
    }]).log.entries;

    expect(entry.request.headers).toEqual([]);
    expect(JSON.parse(entry.response.content.text ?? '')).toEqual({ user: 'user', echo: 'REDACTED', word: 'x70' });
  });

  it('publishes the masked query marker only for credential values and classifies sign-in code with state', () => {
    const [signed, callback] = createMaskedBrowserHar([
      { ...capture, url: capture.url + '?X-Amz-Signature=amazon&sig=short&signature=signed&X-Goog-Signature=google&key=business&code=item&api_key=fixture' },
      {
        ...capture, url: capture.url + '?code=otp&state=state-fixture',
        responseHeaders: { Location: '/v1/items#otp' },
      },
    ]).log.entries;

    expect(signed.request.url).toBe(capture.url + '?X-Amz-Signature=REDACTED&sig=REDACTED&signature=REDACTED&X-Goog-Signature=REDACTED&key=business&code=item&api_key=REDACTED');
    expect(signed.request.queryString).toContainEqual({ name: 'api_key', value: 'REDACTED' });
    expect(callback.request.queryString).toContainEqual({ name: 'code', value: 'REDACTED' });
    expect(new URL(callback.response.redirectURL, capture.url).hash).toBe('#REDACTED');
  });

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

  it('masks recognizable Maps-style keys in URLs and earlier echoes while preserving ordinary key values', () => {
    const key = 'AIza' + 'x'.repeat(35);
    const [earlier, credential] = createMaskedBrowserHar([
      { ...capture, url: capture.url + '?key=name', responseBody: json({ echo: key, name: 'name' }) },
      { ...capture, url: capture.url + '?key=' + key + '&api_key=' },
    ]).log.entries;

    expect(earlier.request.url).toBe(capture.url + '?key=name');
    expect(JSON.parse(earlier.response.content.text ?? '')).toEqual({ echo: 'REDACTED', name: 'name' });
    expect(credential.request.url).toBe(capture.url + '?key=REDACTED&api_key=');
    expect(credential.request.queryString).toEqual([{ name: 'key', value: 'REDACTED' }, { name: 'api_key', value: '' }]);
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

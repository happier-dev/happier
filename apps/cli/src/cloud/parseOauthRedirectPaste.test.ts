import { describe, expect, it } from 'vitest';

import { parseOauthRedirectPaste } from './parseOauthRedirectPaste';

describe('parseOauthRedirectPaste', () => {
  it('preserves a pasted issuer for daemon admission', () => {
    expect(parseOauthRedirectPaste({ pasted: 'https://cloud.happier.dev/oauth/mcp/callback?code=code&state=attempt.random&iss=https%3A%2F%2Fissuer.example' }))
      .toEqual({ ok: true, code: 'code', state: 'attempt.random', iss: 'https://issuer.example' });
  });
  it('parses code + state from a pasted redirect url', () => {
    const parsed = parseOauthRedirectPaste({
      pasted: 'http://localhost:1455/auth/callback?code=abc123&state=state1',
    });
    expect(parsed).toEqual({ ok: true, code: 'abc123', state: 'state1' });
  });

  it('parses code + state from pasted text containing the redirect url', () => {
    const parsed = parseOauthRedirectPaste({
      pasted: 'Paste this URL: http://localhost:1455/auth/callback?code=abc123&state=state1',
    });
    expect(parsed).toEqual({ ok: true, code: 'abc123', state: 'state1' });
  });

  it.each(['?code=abc123&state=state1', 'code=abc123&state=state1'])('parses code + state from a pasted querystring: %s', (pasted) => {
    const parsed = parseOauthRedirectPaste({
      pasted,
    });
    expect(parsed).toEqual({ ok: true, code: 'abc123', state: 'state1' });
  });

  it.each(['', '?', 'http://localhost:1455/auth/callback?'])(
    'preserves a literal issuer URL in callback input prefixed with %j',
    (prefix) => {
      expect(parseOauthRedirectPaste({
        pasted: `${prefix}code=abc123&state=state1&iss=https://issuer.example`,
        redirectUri: 'http://localhost:1455/auth/callback',
      })).toEqual({ ok: true, code: 'abc123', state: 'state1', iss: 'https://issuer.example' });
    },
  );

  it('rejects a full callback URL on the issuer origin', () => {
    expect(parseOauthRedirectPaste({
      pasted: 'https://issuer.example/auth/callback?code=abc123&state=state1',
      redirectUri: 'http://localhost:1455/auth/callback',
    })).toEqual({ ok: false, error: 'invalid_url' });
  });

  it('parses code + state from a pasted redirect url hash fragment', () => {
    const parsed = parseOauthRedirectPaste({
      pasted: 'http://localhost:1455/auth/callback#code=abc123&state=state1',
    });
    expect(parsed).toEqual({ ok: true, code: 'abc123', state: 'state1' });
  });

  it('parses code + state from a pasted code#state string', () => {
    const parsed = parseOauthRedirectPaste({
      pasted: 'abc123#state1',
    });
    expect(parsed).toEqual({ ok: true, code: 'abc123', state: 'state1' });
  });

  it('rejects invalid urls', () => {
    const parsed = parseOauthRedirectPaste({ pasted: 'not-a-url' });
    expect(parsed.ok).toBe(false);
  });

  it('rejects when code is missing', () => {
    const parsed = parseOauthRedirectPaste({
      pasted: 'http://localhost:1455/auth/callback?state=state1',
    });
    expect(parsed).toEqual({ ok: false, error: 'missing_code' });
  });

  it('rejects when state is missing', () => {
    const parsed = parseOauthRedirectPaste({
      pasted: 'http://localhost:1455/auth/callback?code=abc123',
    });
    expect(parsed).toEqual({ ok: false, error: 'missing_state' });
  });
});

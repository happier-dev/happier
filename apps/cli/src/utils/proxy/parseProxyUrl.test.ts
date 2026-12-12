import { describe, it, expect } from 'vitest';

import { normalizeProxyUrl } from './parseProxyUrl';

describe('normalizeProxyUrl', () => {
  it('adds http:// scheme when missing', () => {
    expect(normalizeProxyUrl('proxy.local:3128')).toBe('http://proxy.local:3128');
  });

  it('defaults http proxy port to 80', () => {
    expect(normalizeProxyUrl('http://proxy.local')).toBe('http://proxy.local:80');
  });

  it('defaults https proxy port to 443', () => {
    expect(normalizeProxyUrl('https://proxy.local')).toBe('https://proxy.local:443');
  });

  it('keeps percent-encoded credentials encoded once', () => {
    expect(normalizeProxyUrl('http://alice:p%40ss@proxy.local:3128')).toBe('http://alice:p%40ss@proxy.local:3128');
    expect(normalizeProxyUrl('http://alice:p@ss@proxy.local:3128')).toBe('http://alice:p%40ss@proxy.local:3128');
    expect(normalizeProxyUrl('http://CORP%5Calice:pa%3Ass@proxy.local:3128')).toBe('http://CORP%5Calice:pa%3Ass@proxy.local:3128');
  });

  it('keeps the proxy password when the username is empty', () => {
    expect(normalizeProxyUrl('http://:p%40ss@proxy.local:3128')).toBe('http://:p%40ss@proxy.local:3128');
  });

  it('keeps a stray percent sign in credentials literal', () => {
    expect(normalizeProxyUrl('http://alice:p%ss@proxy.local:3128')).toBe('http://alice:p%25ss@proxy.local:3128');
  });

  it('keeps a stray percent sign literal next to an encoded character', () => {
    expect(normalizeProxyUrl('http://alice:p@ss%@proxy.local:3128')).toBe('http://alice:p%40ss%25@proxy.local:3128');
    expect(normalizeProxyUrl('http://al%ice:p%40ss@proxy.local:3128')).toBe('http://al%25ice:p%40ss@proxy.local:3128');
  });

  it('keeps an escape that is not UTF-8 as literal text the proxy agent can decode', () => {
    const normalized = normalizeProxyUrl('http://alice:p%FFss@proxy.local:3128');
    expect(normalized).toBe('http://alice:p%25FFss@proxy.local:3128');
    // https-proxy-agent decodes the credentials again before building Proxy-Authorization.
    expect(decodeURIComponent(new URL(normalized!).password)).toBe('p%FFss');
  });

  it('decodes valid escapes next to an escape that is not UTF-8', () => {
    const normalized = normalizeProxyUrl('http://alice:p@%FF%C3%A9@proxy.local:3128');
    expect(normalized).toBe('http://alice:p%40%25FF%C3%A9@proxy.local:3128');
    expect(decodeURIComponent(new URL(normalized!).password)).toBe('p@%FF\u00e9');
  });

  it('keeps an IPv6 proxy host bracketed once', () => {
    expect(normalizeProxyUrl('http://[::1]:3128')).toBe('http://[::1]:3128');
    expect(normalizeProxyUrl('[fd00::5]')).toBe('http://[fd00::5]:80');
  });

  it('returns null for empty/whitespace input', () => {
    expect(normalizeProxyUrl('')).toBe(null);
    expect(normalizeProxyUrl('   ')).toBe(null);
  });
});


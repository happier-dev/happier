import { describe, expect, it } from 'vitest';

import {
  classifyTailscaleServeRootSlot,
  extractTailscaleServeHttpsUrl,
  parseTailscaleServeHttpsBaseUrlForPort,
  tailscaleServeHttpsUrlForOwnedConfigFromStatus,
  tailscaleServeHttpsUrlForInternalServerUrlFromStatus,
  tailscaleServeStatusMatchesInternalServerUrl,
} from './serveStatus.js';

describe('classifyTailscaleServeRootSlot', () => {
  const upstream = 'http://127.0.0.1:3005';

  it('preserves an existing TCP forward on the requested HTTPS listener port', () => {
    // Tailscale Serve's documented TLS-terminated TCP status shape.
    expect(classifyTailscaleServeRootSlot([
      '|-- tcp://machine.tailnet.ts.net:8443 (TLS terminated)',
      '|-- tcp://100.64.0.5:8443',
      '|--> tcp://127.0.0.1:5432',
    ].join('\n'), upstream, { httpsPort: 8443 })).toEqual({
      kind: 'conflict', exposure: 'serve', httpsUrl: null,
    });
  });

  it('classifies only the requested listener while preserving the Home listener', () => {
    expect(classifyTailscaleServeRootSlot([
      'https://host.example.ts.net', '|-- / proxy http://127.0.0.1:3005',
      'https://host.example.ts.net:8443', '|-- / proxy http://127.0.0.1:35550',
    ].join('\n'), 'http://127.0.0.1:35550', { httpsPort: 8443 })).toEqual({
      kind: 'exact', httpsUrl: 'https://host.example.ts.net:8443',
    });
  });

  it('reports the root slot as free when only another path is configured', () => {
    expect(classifyTailscaleServeRootSlot([
      'https://machine.tailnet.ts.net',
      '|-- /other proxy http://127.0.0.1:9999',
    ].join('\n'), upstream)).toEqual({ kind: 'free' });
  });

  it('recognizes the desired root mapping across loopback spellings', () => {
    expect(classifyTailscaleServeRootSlot([
      'https://machine.tailnet.ts.net',
      '|-- / proxy http://localhost:3005',
    ].join('\n'), upstream)).toEqual({ kind: 'exact', httpsUrl: 'https://machine.tailnet.ts.net' });
  });

  it('preserves an unrelated Serve root mapping', () => {
    expect(classifyTailscaleServeRootSlot([
      'https://machine.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:9999',
    ].join('\n'), upstream)).toEqual({
      kind: 'conflict',
      exposure: 'serve',
      httpsUrl: 'https://machine.tailnet.ts.net',
    });
  });

  it('preserves an unrelated Funnel root mapping', () => {
    expect(classifyTailscaleServeRootSlot([
      '# Funnel on:',
      'https://machine.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:9999',
    ].join('\n'), upstream)).toEqual({
      kind: 'conflict',
      exposure: 'funnel',
      httpsUrl: 'https://machine.tailnet.ts.net',
    });
  });
});

describe('parseTailscaleServeHttpsBaseUrlForPort', () => {
  it('returns the https base URL for the matching proxied port when multiple sections exist', () => {
    const status = [
      'https://a.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:1234',
      '',
      'https://b.tailnet.ts.net/',
      '|-- / proxy http://localhost:3005',
      '',
    ].join('\n');

    expect(parseTailscaleServeHttpsBaseUrlForPort(status, 3005)).toBe('https://b.tailnet.ts.net');
  });

  it('returns null when the requested port is not proxied', () => {
    const status = [
      'https://a.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:1234',
      '',
    ].join('\n');

    expect(parseTailscaleServeHttpsBaseUrlForPort(status, 3005)).toBeNull();
  });
});

describe('tailscaleServeHttpsUrlForInternalServerUrlFromStatus', () => {
  it('preserves the matched mount and its HTTPS listener port', () => {
    const status = [
      'https://other.tailnet.ts.net',
      '|-- /home proxy http://localhost:3006',
      'https://home.tailnet.ts.net:8443',
      '|-- / proxy http://localhost:8080',
      '|-- /home/ proxy http://localhost:3005',
    ].join('\n');

    expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, 'http://127.0.0.1:3005'))
      .toBe('https://home.tailnet.ts.net:8443/home');
  });

  it('matches the comparable public URL for a loopback upstream by port', () => {
    const status = [
      'https://wrong.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:8080',
      '',
      'https://relay.tailnet.ts.net',
      '|-- / proxy http://0.0.0.0:3005',
      '',
    ].join('\n');

    expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, 'http://127.0.0.1:3005')).toBe(
      'https://relay.tailnet.ts.net',
    );
  });
});

describe('tailscaleServeHttpsUrlForOwnedConfigFromStatus', () => {
  it('does not adopt a foreign upstream or protocol merely because its port matches', () => {
    for (const upstream of ['http://foreign.example.test:35550', 'https://127.0.0.1:35550']) {
      expect(tailscaleServeHttpsUrlForOwnedConfigFromStatus({
        serveStatusText: ['https://host.example.ts.net:8443', `|-- / proxy ${upstream}`].join('\n'),
        internalServerUrl: 'http://127.0.0.1:35550', servePath: '/', httpsPort: 8443,
      })).toBeNull();
    }
  });
  it('requires the owned serve path when multiple mappings target the same transfer port', () => {
    const status = [
      'https://machine.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:46001',
      '|-- /__happier/transfer proxy http://127.0.0.1:46001',
      '',
    ].join('\n');

    expect(tailscaleServeHttpsUrlForOwnedConfigFromStatus({
      serveStatusText: status,
      internalServerUrl: 'http://127.0.0.1:46001',
      servePath: '/__happier/transfer',
      httpsPort: 443,
    })).toBe('https://machine.tailnet.ts.net');
  });

  it('returns null when only a different serve path targets the same transfer port', () => {
    const status = [
      'https://machine.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:46001',
      '',
    ].join('\n');

    expect(tailscaleServeHttpsUrlForOwnedConfigFromStatus({
      serveStatusText: status,
      internalServerUrl: 'http://127.0.0.1:46001',
      servePath: '/__happier/transfer',
      httpsPort: 443,
    })).toBeNull();
  });

  it('requires the owned https port when multiple serve listeners proxy the same transfer path', () => {
    const status = [
      'https://machine.tailnet.ts.net',
      '|-- /__happier/transfer proxy http://127.0.0.1:46001',
      '',
      'https://machine.tailnet.ts.net:8443',
      '|-- /__happier/transfer proxy http://127.0.0.1:46001',
      '',
    ].join('\n');

    expect(tailscaleServeHttpsUrlForOwnedConfigFromStatus({
      serveStatusText: status,
      internalServerUrl: 'http://127.0.0.1:46001',
      servePath: '/__happier/transfer',
      httpsPort: 8443,
    })).toBe('https://machine.tailnet.ts.net:8443');
  });
});

describe('extractTailscaleServeHttpsUrl', () => {
  it('returns the first normalized https URL from serve status', () => {
    const status = [
      'something',
      'https://my-machine.tailnet.ts.net/',
      '|-- / proxy http://127.0.0.1:53545',
      '',
    ].join('\n');

    expect(extractTailscaleServeHttpsUrl(status)).toBe('https://my-machine.tailnet.ts.net');
  });
});

describe('tailscaleServeStatusMatchesInternalServerUrl', () => {
  it('matches an exact internal URL', () => {
    const status = [
      'https://my-machine.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:53545',
      '',
    ].join('\n');

    expect(tailscaleServeStatusMatchesInternalServerUrl(status, 'http://127.0.0.1:53545')).toBe(true);
  });

  it('matches a loopback IPv6 internal URL for the same proxied port', () => {
    const status = [
      'https://my-machine.tailnet.ts.net',
      '|-- / proxy http://[::1]:53545',
      '',
    ].join('\n');

    expect(tailscaleServeStatusMatchesInternalServerUrl(status, 'http://[::1]:53545')).toBe(true);
  });

  it('matches when serve output and the internal URL spell the loopback host differently', () => {
    // The exact-substring fast path cannot answer this, so it exercises the
    // proxy-line pattern. Regression guard: that pattern was previously built
    // with doubled escapes and matched nothing.
    const status = [
      'https://my-machine.tailnet.ts.net',
      '|-- / proxy http://localhost:3005',
      '',
    ].join('\n');

    expect(tailscaleServeStatusMatchesInternalServerUrl(status, 'http://127.0.0.1:3005')).toBe(true);
  });

  it('does not match a port that merely shares a prefix', () => {
    const status = [
      'https://my-machine.tailnet.ts.net',
      '|-- / proxy http://localhost:30051',
      '',
    ].join('\n');

    expect(tailscaleServeStatusMatchesInternalServerUrl(status, 'http://127.0.0.1:3005')).toBe(false);
  });
});

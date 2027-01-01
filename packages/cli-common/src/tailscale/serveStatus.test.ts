import { describe, expect, it } from 'vitest';

import {
  classifyTailscaleServeRootSlot,
  extractTailscaleServeHttpsUrl,
  tailscaleServeHttpsUrlForOwnedConfigFromStatus,
  tailscaleServeHttpsUrlForInternalServerUrlFromStatus,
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
      kind: 'exact', exposure: 'serve', httpsUrl: 'https://host.example.ts.net:8443',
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
    ].join('\n'), upstream)).toEqual({ kind: 'exact', exposure: 'serve', httpsUrl: 'https://machine.tailnet.ts.net' });
  });

  it('reads who reaches an address from its own line, not from another one', () => {
    const status = (home: string, other: string) => [
      '# Funnel on:', '#     - https://machine.tailnet.ts.net', '',
      `https://machine.tailnet.ts.net (${home})`, '|-- / proxy http://127.0.0.1:3005', '',
      `https://machine.tailnet.ts.net:8443 (${other})`, '|-- / proxy http://127.0.0.1:9999',
    ].join('\n');
    expect(classifyTailscaleServeRootSlot(status('Funnel on', 'tailnet only'), upstream)).toMatchObject({ kind: 'exact', exposure: 'funnel' });
    expect(classifyTailscaleServeRootSlot(status('tailnet only', 'Funnel on'), upstream)).toMatchObject({ kind: 'exact', exposure: 'serve' });
    expect(classifyTailscaleServeRootSlot(status('Funnel on', 'tailnet only'), upstream, { httpsPort: 8443 })).toMatchObject({ kind: 'conflict', exposure: 'serve' });
  });

  it('recognizes an address whose machine name contains the word proxy', () => {
    const status = [
      'https://reverse-proxy.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://127.0.0.1:3005',
      '|-- /other proxy http://127.0.0.1:9999',
    ].join('\n');
    const httpsUrl = 'https://reverse-proxy.tailnet.ts.net';
    expect.soft(classifyTailscaleServeRootSlot(status, upstream)).toEqual({ kind: 'exact', exposure: 'serve', httpsUrl });
    expect.soft(tailscaleServeHttpsUrlForOwnedConfigFromStatus({ serveStatusText: status, internalServerUrl: upstream })).toBe(httpsUrl);
    expect.soft(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, upstream)).toBe(httpsUrl);
  });

  it('does not attach a plain HTTP root mapping to the preceding HTTPS address', () => {
    const status = [
      'https://machine.tailnet.ts.net (tailnet only)',
      '|-- /other proxy http://localhost:9000',
      '',
      'http://machine (tailnet only)',
      'http://machine.tailnet.ts.net (tailnet only)',
      `|-- / proxy ${upstream}`,
    ].join('\n');

    expect.soft(classifyTailscaleServeRootSlot(status, upstream)).toEqual({ kind: 'free' });
    expect.soft(tailscaleServeHttpsUrlForOwnedConfigFromStatus({ serveStatusText: status, internalServerUrl: upstream })).toBeNull();
    expect.soft(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, upstream)).toBeNull();
  });

  it('treats a static root containing the word proxy as occupied by another handler', () => {
    const upstream = 'http://a:8';
    const httpsUrl = 'https://machine.tailnet.ts.net';
    const status = [`${httpsUrl} (tailnet only)`, `|-- / text "proxy ${upstream} ?"`].join('\n');

    expect.soft(classifyTailscaleServeRootSlot(status, upstream)).toEqual({ kind: 'conflict', exposure: 'serve', httpsUrl });
    expect.soft(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, upstream)).toBeNull();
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
      '#     - https://machine.tailnet.ts.net',
      'https://machine.tailnet.ts.net (Funnel on)',
      '|-- / proxy http://127.0.0.1:9999',
    ].join('\n'), upstream)).toEqual({
      kind: 'conflict',
      exposure: 'funnel',
      httpsUrl: 'https://machine.tailnet.ts.net',
    });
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

  it('keeps the path when the upstream is mounted only there', () => {
    for (const root of [[], ['|-- /     proxy http://127.0.0.1:9999']]) {
      const status = [
        'https://machine.tailnet.ts.net (tailnet only)',
        ...root,
        '|-- /home proxy http://127.0.0.1:3005',
      ].join('\n');
      expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, 'http://127.0.0.1:3005'))
        .toBe('https://machine.tailnet.ts.net/home');
    }
  });

  it('prefers a root that serves the upstream over an earlier mount', () => {
    const status = [
      'https://machine.tailnet.ts.net (tailnet only)',
      '|-- /     proxy http://127.0.0.1:9999',
      '|-- /home proxy http://127.0.0.1:3005',
      '',
      'https://machine.tailnet.ts.net:8443 (tailnet only)',
      '|-- / proxy http://127.0.0.1:3005',
    ].join('\n');
    expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, 'http://127.0.0.1:3005'))
      .toBe('https://machine.tailnet.ts.net:8443');
  });

  it.each([
    ['http://[::1]:53545', 'http://[::1]:53545', true],
    ['http://localhost:3005', 'http://127.0.0.1:3005', true],
    ['http://localhost:30051', 'http://127.0.0.1:3005', false],
    ['http://192.0.2.7:3005', 'http://127.0.0.1:3005', false],
  ])('compares a root on %s with the upstream %s', (target, upstream, matches) => {
    const status = ['https://machine.tailnet.ts.net', `|-- / proxy ${target}`].join('\n');
    expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, upstream))
      .toBe(matches ? 'https://machine.tailnet.ts.net' : null);
  });

  it.each(['3005', 'localhost:3005'])('matches the Tailscale shorthand %s', (upstream) => {
    const httpsUrl = 'https://machine.tailnet.ts.net';
    const status = [httpsUrl, '|-- /home proxy http://127.0.0.1:3005'].join('\n');

    expect.soft(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, upstream)).toBe(`${httpsUrl}/home`);
    expect.soft(tailscaleServeHttpsUrlForOwnedConfigFromStatus({
      serveStatusText: status, internalServerUrl: upstream, servePath: '/home',
    })).toBe(httpsUrl);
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
      '# Funnel on:',
      '#     - https://funnel.tailnet.ts.net:8443',
      '',
      'https://my-machine.tailnet.ts.net/',
      '|-- / proxy http://127.0.0.1:53545',
      '',
      'https://funnel.tailnet.ts.net:8443 (Funnel on)',
      '|-- / proxy http://127.0.0.1:8080',
    ].join('\n');

    expect(extractTailscaleServeHttpsUrl(status)).toBe('https://my-machine.tailnet.ts.net');
  });
});

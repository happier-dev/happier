import { describe, expect, it } from 'vitest';

import {
  classifyTailscaleServeRootSlot,
  extractTailscaleServeHttpsUrl,
  parseTailscaleServeHttpsBaseUrlForPort,
  tailscaleServeHttpsUrlForInternalServerUrlFromStatus,
  tailscaleServeStatusMatchesInternalServerUrl,
} from './serveStatus.js';

describe('classifyTailscaleServeRootSlot', () => {
  it('distinguishes an exact relay mapping from a free root slot', () => {
    expect(classifyTailscaleServeRootSlot('', 'http://127.0.0.1:3005')).toEqual({ kind: 'free' });
    expect(classifyTailscaleServeRootSlot([
      'https://machine.tailnet.ts.net',
      '|-- / proxy http://localhost:3005',
    ].join('\n'), 'http://127.0.0.1:3005')).toMatchObject({ kind: 'exact' });
  });

  it('refuses to treat another Serve mapping as replaceable', () => {
    expect(classifyTailscaleServeRootSlot([
      'https://machine.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:8080',
    ].join('\n'), 'http://127.0.0.1:3005')).toMatchObject({ kind: 'conflict', exposure: 'serve' });
  });

  it('classifies a Funnel mapping as a conflict too', () => {
    expect(classifyTailscaleServeRootSlot([
      '# Funnel on:',
      '#     - https://machine.tailnet.ts.net',
      '',
      'https://machine.tailnet.ts.net (Funnel on)',
      '|-- / proxy http://127.0.0.1:8080',
    ].join('\n'), 'http://127.0.0.1:3005')).toMatchObject({ kind: 'conflict', exposure: 'funnel' });
  });

  it('only reads exposure from the address annotation, and protects non-proxy root mappings', () => {
    const httpsUrl = 'https://my-funnel.tailnet.ts.net';
    const status = [
      '# Funnel on:',
      '#     - https://another.tailnet.ts.net:8443',
      '',
      `${httpsUrl} (tailnet only)`,
      '|-- / text "hello"',
    ].join('\n');

    expect(classifyTailscaleServeRootSlot(status, 'http://127.0.0.1:3005')).toEqual({
      kind: 'conflict', exposure: 'serve', httpsUrl,
    });
  });

  it('ignores root proxy mappings on non-443 HTTPS ports', () => {
    const statusNon443 = [
      'https://machine.tailnet.ts.net:8443 (tailnet only)',
      '|-- / proxy http://127.0.0.1:8080',
    ].join('\n');
    expect(classifyTailscaleServeRootSlot(statusNon443, 'http://127.0.0.1:3005')).toEqual({ kind: 'free' });

    const statusBoth = [
      'https://machine.tailnet.ts.net:8443 (Funnel on)',
      '|-- / proxy http://127.0.0.1:8080',
      '',
      'https://machine.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://127.0.0.1:3005',
    ].join('\n');
    expect(classifyTailscaleServeRootSlot(statusBoth, 'http://127.0.0.1:3005')).toEqual({
      kind: 'exact',
      httpsUrl: 'https://machine.tailnet.ts.net',
    });

    const statusFunnelOnOtherPort = [
      'https://machine.tailnet.ts.net:8443 (Funnel on)',
      '|-- / proxy http://127.0.0.1:8080',
      '',
      'https://machine.tailnet.ts.net:443 (tailnet only)',
      '|-- / proxy http://127.0.0.1:9090',
    ].join('\n');
    expect(classifyTailscaleServeRootSlot(statusFunnelOnOtherPort, 'http://127.0.0.1:3005')).toEqual({
      kind: 'conflict',
      exposure: 'serve',
      httpsUrl: 'https://machine.tailnet.ts.net',
    });
  });

  it('does not classify a plain HTTP root mapping as the :443 slot', () => {
    expect(classifyTailscaleServeRootSlot([
      'http://machine.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://127.0.0.1:8080',
    ].join('\n'), 'http://127.0.0.1:3005')).toEqual({ kind: 'free' });

    expect(classifyTailscaleServeRootSlot([
      'https://machine.tailnet.ts.net (tailnet only)',
      '|-- /api proxy http://127.0.0.1:8080',
      '',
      'http://machine.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://127.0.0.1:9090',
    ].join('\n'), 'http://127.0.0.1:3005')).toEqual({ kind: 'free' });
  });

  it('recognizes section headers whose hostname contains proxy', () => {
    expect(classifyTailscaleServeRootSlot([
      'https://my-proxy.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://127.0.0.1:8080',
    ].join('\n'), 'http://127.0.0.1:3005')).toEqual({
      kind: 'conflict',
      exposure: 'serve',
      httpsUrl: 'https://my-proxy.tailnet.ts.net',
    });

    expect(classifyTailscaleServeRootSlot([
      'https://my-proxy.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://127.0.0.1:3005',
    ].join('\n'), 'http://127.0.0.1:3005')).toEqual({
      kind: 'exact',
      httpsUrl: 'https://my-proxy.tailnet.ts.net',
    });

    expect(classifyTailscaleServeRootSlot([
      'https://machine.tailnet.ts.net (tailnet only)',
      '|-- /api proxy http://127.0.0.1:8080',
      '',
      'http://my-proxy.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://127.0.0.1:9090',
    ].join('\n'), 'http://127.0.0.1:3005')).toEqual({ kind: 'free' });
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

  it('returns null when only a longer port with the same prefix is proxied', () => {
    const status = [
      'https://machine.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://127.0.0.1:30050',
    ].join('\n');

    expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, 'http://127.0.0.1:3005')).toBeNull();
  });

  it('looks up the matching HTTPS section without borrowing a URL from another service', () => {
    const upstream = 'http://127.0.0.1:3005';
    const unrelated = [
      'https://other.tailnet.ts.net (tailnet only)',
      '|-- / proxy http://other.internal:3005',
      '',
      'http://machine (tailnet only)',
      '|-- / proxy http://localhost:3005',
    ].join('\n');
    const matchedUrl = 'https://my-proxy.tailnet.ts.net:8443';
    const withMatch = [
      unrelated,
      `${matchedUrl} (tailnet only)`,
      '|-- / proxy http://localhost:3005',
    ].join('\n');

    expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(unrelated, upstream)).toBeNull();
    expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(withMatch, upstream)).toBe(matchedUrl);
  });

  it.each(['3005', 'localhost:3005', 'http://127.0.0.1:3005'])(
    'returns the matching mount for the Tailscale target %s',
    (target) => {
      const httpsUrl = 'https://machine.tailnet.ts.net';
      const status = [
        `${httpsUrl} (tailnet only)`,
        '|-- / proxy http://localhost:9000',
        '|-- /relay proxy http://127.0.0.1:3005',
      ].join('\n');

      expect.soft(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, target)).toBeNull();
      expect(tailscaleServeHttpsUrlForInternalServerUrlFromStatus(status, target, { servePath: '/relay' }))
        .toBe(`${httpsUrl}/relay`);
    },
  );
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

  it('matches when serve output and the internal URL spell the loopback host differently', () => {
    const status = [
      'https://my-machine.tailnet.ts.net',
      '|-- / proxy http://localhost:3005',
      '',
    ].join('\n');

    expect(tailscaleServeStatusMatchesInternalServerUrl(status, 'http://127.0.0.1:3005')).toBe(true);
  });

  it('only matches proxy targets, including targets in plain HTTP sections', () => {
    const status = [
      'http://machine (tailnet only)',
      '|-- / text "http://127.0.0.1:3005"',
      '|-- /app proxy http://localhost:3555',
    ].join('\n');

    expect(tailscaleServeStatusMatchesInternalServerUrl(status, 'http://127.0.0.1:3005')).toBe(false);
    expect(tailscaleServeStatusMatchesInternalServerUrl(status, 'http://127.0.0.1:3555')).toBe(true);
  });

  it('does not match a port that merely shares a prefix', () => {
    const status = [
      'https://my-machine.tailnet.ts.net',
      '|-- / proxy http://localhost:30051',
      '',
    ].join('\n');

    expect(tailscaleServeStatusMatchesInternalServerUrl(status, 'http://127.0.0.1:3005')).toBe(false);

    const sameHostStatus = [
      'https://my-machine.tailnet.ts.net',
      '|-- / proxy http://127.0.0.1:30050',
      '',
    ].join('\n');

    expect(tailscaleServeStatusMatchesInternalServerUrl(sameHostStatus, 'http://127.0.0.1:3005')).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { reviewNativeFirewallClosure } from './nativeFirewallTransition.js';

const listener = (port: number, more: Partial<Parameters<typeof reviewNativeFirewallClosure>[1][number]> = {}) =>
  ({ hostAddress: '0.0.0.0', port, family: 4 as const, ssh: false, ...more });
const review = (listeners: ReturnType<typeof listener>[], permits: Partial<Parameters<typeof reviewNativeFirewallClosure>[0]> = {}) =>
  reviewNativeFirewallClosure({ tcpPermits: [], udpPermits: [], ...permits }, listeners);

describe('what a firewall closes and leaves open', () => {
  it('leaves loopback out and names a port once for IPv4 and IPv6', () => {
    expect(review([listener(8080, { name: 'web' }), listener(8080, { hostAddress: '::', family: 6, name: 'web' }),
      listener(9000, { hostAddress: '127.0.0.1' }), listener(9001, { hostAddress: '::ffff:127.0.0.1', family: 6 })]))
      .toEqual({ staysOpen: [], closes: [{ protocol: 'tcp', port: 8080, name: 'web' }] });
  });
  it('keeps TCP and UDP apart', () => {
    expect(review([listener(53), listener(53, { protocol: 'udp' })], { udpPermits: [{ hostAddress: '0.0.0.0', port: 53 }] }))
      .toEqual({ staysOpen: [{ protocol: 'udp', port: 53 }], closes: [{ protocol: 'tcp', port: 53 }] });
  });
  it('counts a permit only for the address and interface it names', () => {
    const permits = { tcpPermits: [{ hostAddress: '100.96.0.4', port: 5432, interfaceName: 'tun42' }] };
    expect(review([listener(5432, { hostAddress: '100.96.0.4' })], permits)).toMatchObject({ staysOpen: [{ port: 5432 }], closes: [] });
    expect(review([listener(5432, { hostAddress: '10.10.0.4' })], permits)).toMatchObject({ staysOpen: [], closes: [{ port: 5432 }] });
    // It listens at every address, and only one of them stays reachable.
    expect(review([listener(5432)], permits)).toMatchObject({ staysOpen: [], closes: [{ port: 5432 }] });
    expect(review([listener(5432, { interfaceName: 'eth0' })], permits)).toMatchObject({ staysOpen: [], closes: [{ port: 5432 }] });
  });
});

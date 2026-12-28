import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveJoinScreenHomeDisplayName, resolveJoinScreenHomeHosting, resolveTeamJoinLinkTarget } from './joinScreenHome';

// The computer's own network is the operating system boundary.
vi.mock('node:os', async (original) => ({ ...await original<typeof import('node:os')>(), networkInterfaces: vi.fn() }));
function onNetworks(networks: Readonly<Record<string, string>>) {
  vi.mocked(networkInterfaces).mockReturnValue(Object.fromEntries(Object.entries(networks).map(([name, address]) => [
    name, [{ address, family: 'IPv4', internal: false } as NetworkInterfaceInfo],
  ])));
}
beforeEach(() => onNetworks({}));

describe('resolveJoinScreenHomeDisplayName', () => {
  it('names the Home by the name it published, and by its configured host only while it has none', () => {
    const canonical = { HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test' };
    expect(resolveJoinScreenHomeDisplayName({ ...canonical, HAPPIER_HOME_DISPLAY_NAME: ' Northwind Studio ' })).toBe('Northwind Studio');
    expect(resolveJoinScreenHomeDisplayName({ ...canonical, HAPPIER_HOME_DISPLAY_NAME: '  ' })).toBe('home.example.test');
    expect(resolveJoinScreenHomeDisplayName(canonical)).toBe('home.example.test');
    expect(resolveJoinScreenHomeDisplayName({})).toBeNull();
  });
});

describe('resolveJoinScreenHomeHosting', () => {
  it('discloses the runtime purpose a joiner has to know, and nothing it cannot substantiate', () => {
    // A Personal Home runs on somebody's own computer and can be offline: that
    // is the one hosting consequence the join screen states. Another published
    // purpose is shared hosting, and a runtime that publishes none says nothing
    // rather than inferring hosting from the URL or the storage mode.
    expect(resolveJoinScreenHomeHosting({ HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home' })).toBe('personal');
    expect(resolveJoinScreenHomeHosting({ HAPPIER_MANAGED_RELAY_PURPOSE: 'generic' })).toBe('shared');
    expect(resolveJoinScreenHomeHosting({})).toBeNull();
    expect(resolveJoinScreenHomeHosting({ HAPPIER_MANAGED_RELAY_PURPOSE: '  ' })).toBeNull();
  });
});

describe('resolveTeamJoinLinkTarget', () => {
  it('uses the complete published Home descriptor as the explicit carrier', async () => {
    const result = await resolveTeamJoinLinkTarget(
      {
        HAPPIER_WEBAPP_URL: 'https://app.example.test',
      },
      {
        read: async () => null,
        write: async () => ({ status: 'unchanged' as const, continuity: { revision: 1, contentKey: 'v1:n:' + 'a'.repeat(64) } }),
      },
      async () => ({
        v: 1,
        homeServerIdentityId: 'home-identity-1',
        canonicalServerUrl: 'https://home.example.test',
        revision: 1,
        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
      }),
    );
    expect(result.applicationOrigin).toBe('https://app.example.test');
    expect(result.serverId).toBe('home-identity-1');
    expect(JSON.parse(result.homeTarget!)).toEqual({
        kind: 'descriptor',
        authority: 'trusted_enrollment',
        descriptor: {
          v: 1,
          homeServerIdentityId: 'home-identity-1',
          canonicalServerUrl: 'https://home.example.test',
          revision: 1,
          endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
        },
    });
  });

  it('renders links at the web app the Home reports, its default included, when no address is set', async () => {
    // Reach names the default web app as where this Home's links open; mail must build its links there
    // too rather than calling the same Home linkless.
    const result = await resolveTeamJoinLinkTarget(
      {},
      {
        read: async () => null,
        write: async () => ({ status: 'unchanged' as const, continuity: { revision: 1, contentKey: 'v1:n:' + 'a'.repeat(64) } }),
      },
      async () => ({
        v: 1,
        homeServerIdentityId: 'home-identity-1',
        canonicalServerUrl: 'https://home.example.test',
        revision: 1,
        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
      }),
    );
    expect(result.applicationOrigin).toBe('https://cloud.happier.dev');
    expect(result.serverId).toBe('home-identity-1');
  });

  const https = { kind: 'https' as const, url: 'https://home.example.test' };
  const loopback = { kind: 'https' as const, url: 'http://127.0.0.1:3005' };
  const relayUrls = ['https://relay.example.test'];
  const iroh = { kind: 'iroh' as const, endpointId: 'a'.repeat(64), directAddresses: ['172.17.0.1:41000', '192.168.1.20:41000'] };
  it.each([
    { name: 'a public address', published: [https, iroh], linked: [https] },
    { name: 'a relay', published: [{ ...iroh, relayUrls }], linked: [{ kind: 'iroh', endpointId: iroh.endpointId, relayUrls }] },
    { name: 'only its own network', published: [loopback, iroh], linked: [loopback, iroh] },
  ])('leaves the Home\'s internal network addresses out of a link unless nothing else reaches it: $name', async ({ published, linked }) => {
    const result = await resolveTeamJoinLinkTarget({}, {
      read: async () => null,
      write: async () => ({ status: 'unchanged' as const, continuity: { revision: 1, contentKey: 'v1:n:' + 'a'.repeat(64) } }),
    }, async () => ({ v: 1, homeServerIdentityId: 'home-identity-1', canonicalServerUrl: 'https://home.example.test', revision: 1, endpoints: published }));
    expect(JSON.parse(result.homeTarget!).descriptor.endpoints).toEqual(linked);
  });

  it.each<{ name: string; networks: Record<string, string>; published?: string[]; linked: string[] }>([
    { name: 'a computer with containers', networks: { docker0: '172.17.0.1', 'br-29f082817686': '10.200.1.1', eth0: '192.168.1.20', br0: '192.168.7.1' },
      linked: ['192.168.1.20:41000', '192.168.7.1:41000'] },
    { name: 'container networks whose containers are stopped, which the system no longer lists', networks: { eth0: '192.168.1.20' },
      published: ['10.200.1.1:41000', '[fd00:29f0::1]:41000', '192.168.1.20:41000', '8.8.4.4:41000'],
      linked: ['192.168.1.20:41000', '8.8.4.4:41000'] },
    { name: 'a computer with nothing but container networks', networks: { docker0: '172.17.0.1', 'br-29f082817686': '10.200.1.1', br0: '10.0.0.1' },
      published: ['10.200.1.1:41000', '172.17.0.1:41000'], linked: ['10.200.1.1:41000', '172.17.0.1:41000'] },
  ])('names only addresses another device can reach when a link has no other way in: $name', async ({ networks, published, linked }) => {
    onNetworks(networks);
    const directAddresses = published ?? ['10.200.1.1:41000', '172.17.0.1:41000', '192.168.1.20:41000', '192.168.7.1:41000'];
    const result = await resolveTeamJoinLinkTarget({}, {
      read: async () => null,
      write: async () => ({ status: 'unchanged' as const, continuity: { revision: 1, contentKey: 'v1:n:' + 'a'.repeat(64) } }),
    }, async () => ({ v: 1, homeServerIdentityId: 'home-identity-1', canonicalServerUrl: loopback.url, revision: 1,
      endpoints: [loopback, { ...iroh, directAddresses }] }));
    expect(JSON.parse(result.homeTarget!).descriptor.endpoints).toEqual([loopback, { ...iroh, directAddresses: linked }]);
  });

  it('fails closed when descriptor publication is unavailable', async () => {
    const result = await resolveTeamJoinLinkTarget(
      { HAPPIER_WEBAPP_URL: 'https://app.example.test' },
      { read: async () => null, write: async () => { throw new Error('unavailable'); } },
      async () => { throw new Error('unavailable'); },
    );
    expect(result).toEqual({ applicationOrigin: null, homeTarget: null, serverId: null });
  });
});

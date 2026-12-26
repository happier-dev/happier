import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';

installTokenStorageWebPlatformMocks();
await initializeAuthRouteRuntimeForTests();

const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const profiles = await import('@/sync/domains/server/serverProfiles');
const { focusTerminalConnectHome } = await import('./focusTerminalConnectHome');

const identity = 'srv_two_links';
const link = (address: string) => ({
    v: 1 as const, homeServerIdentityId: identity, canonicalServerUrl: address, revision: 1,
    endpoints: [{ kind: 'https' as const, url: address }],
});
const open = (address: string) => focusTerminalConnectHome({
    descriptor: link(address), refreshAuth: async () => {}, onProfileReady: vi.fn(),
});

let restore: () => void;
beforeEach(() => {
    process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `two_links_${crypto.randomUUID()}`;
    restore = installLocalStorageMock().restore;
    const tab = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
        getItem: (key: string) => tab.get(key) ?? null,
        setItem: (key: string, value: string) => { tab.set(key, value); },
        removeItem: (key: string) => { tab.delete(key); },
    });
    // A browser tab: the link's Home becomes this tab's Home.
    vi.stubGlobal('window', { location: { href: 'https://app.example.test/', pathname: '/' }, sessionStorage: globalThis.sessionStorage });
    vi.stubGlobal('document', { getElementById: () => null });
    profiles.resetServerProfilesRuntimeForTests();
});
afterEach(() => { vi.unstubAllGlobals(); restore(); delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE; });

it('signs in where the newly opened link leads after an earlier bad link for the same Home', async () => {
    await open('https://bad.example.test');
    await open('https://genuine.example.test');
    expect(profiles.getActiveServerSnapshot().serverUrl).toBe('https://genuine.example.test');
    expect(profiles.resolveServerProfileForPortableIdentity(identity)).toMatchObject({
        kind: 'resolved', profile: { homeConnectionDescriptor: link('https://genuine.example.test') },
    });
});

it('leaves a Home the person is signed in to where it is, so a link cannot redirect that sign-in', async () => {
    await open('https://genuine.example.test');
    const credentials = { token: 'header.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' };
    await TokenStorage.setCredentialsForServerUrl('https://genuine.example.test', { serverId: identity }, credentials);
    await open('https://bad.example.test');
    expect(profiles.getActiveServerSnapshot().serverUrl).toBe('https://genuine.example.test');
    expect(await TokenStorage.getCredentialsForServerUrl('https://genuine.example.test', { serverId: identity })).toEqual(credentials);
});

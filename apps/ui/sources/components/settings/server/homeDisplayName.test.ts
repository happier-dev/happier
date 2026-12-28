import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook, standardCleanup } from '@/dev/testkit';

import type { ServerProfile } from '@/sync/domains/server/serverProfiles';

afterEach(standardCleanup);

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

function profile(overrides: Partial<ServerProfile>): ServerProfile {
    return {
        id: 'home-a',
        name: '127.0.0.1:53288',
        serverUrl: 'http://127.0.0.1:53288',
        createdAt: 0,
        updatedAt: 0,
        lastUsedAt: 0,
        ...overrides,
    };
}

describe('resolveHomeDisplayName', () => {
    it('names a Home by the name the Home itself publishes, the same on every device', async () => {
        const { primeServerFeaturesSnapshot, deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { resolveHomeDisplayName } = await import('./homeDisplayName');
        primeServerFeaturesSnapshot({
            serverId: 'home-a',
            snapshot: {
                status: 'ready',
                features: { ...createRootLayoutFeaturesResponse(), homePresentation: { v: 1, displayName: 'Leeroy’s Home' } },
            },
        });
        try {
            // The Home's published name wins over this device's own label for it.
            expect(resolveHomeDisplayName(profile({ name: 'Studio' }))).toBe('Leeroy’s Home');
        } finally {
            deleteServerFeaturesSnapshot({ serverId: 'home-a' });
        }
        // Until the Home publishes one, this device's label stands.
        expect(resolveHomeDisplayName(profile({ name: 'Studio' }))).toBe('Studio');
    });

    it('does not present the address a profile was named after as a Home name', async () => {
        const { resolveHomeDisplayName } = await import('./homeDisplayName');
        expect(resolveHomeDisplayName(profile({}))).toBeNull();
        expect(resolveHomeDisplayName(profile({ name: 'http://127.0.0.1:53288' }))).toBeNull();
        expect(resolveHomeDisplayName(profile({
            name: 'home.example.test',
            serverUrl: 'https://home.example.test/',
        }))).toBeNull();
    });

    it('treats a stored name that is only an address as no name, even after the Home moved', async () => {
        const { resolveHomeDisplayName, resolveHomeDisplayLabel } = await import('./homeDisplayName');
        const moved = { serverUrl: 'http://192.168.5.15:53288' };
        for (const name of [
            '127.0.0.1:53288',
            '127.0.0.1',
            '[::1]:8443',
            'fe80::1',
            'https://old.example.com/home',
            'devbox.internal',
            'leeroy-mbp.tailfce179.ts.net:8443',
            'localhost',
            'devbox:8443',
        ]) {
            expect(resolveHomeDisplayName(profile({ name, ...moved })), name).toBeNull();
            expect(resolveHomeDisplayLabel(profile({ name, ...moved }), 'home-a', 'home-a'), name)
                .toBe('settingsAccount.thisHomeTitle');
        }
        // Words stay names, including single words and names with version dots.
        for (const name of ['Studio', 'devbox', 'Lab v2.1', 'Work Home']) {
            expect(resolveHomeDisplayName(profile({ name, ...moved })), name).toBe(name);
        }
    });

    it('calls an unnamed Personal Home by its product name', async () => {
        const { resolveHomeDisplayName } = await import('./homeDisplayName');
        expect(resolveHomeDisplayName(profile({ personalHomeBootstrapCompleted: true })))
            .toBe('personalHome.settings.defaultHomeLabel');
        expect(resolveHomeDisplayName(profile({ name: 'Laptop', personalHomeBootstrapCompleted: true })))
            .toBe('Laptop');
    });

    it('has no name for a missing profile', async () => {
        const { resolveHomeDisplayName } = await import('./homeDisplayName');
        expect(resolveHomeDisplayName(null)).toBeNull();
    });
});

describe('resolveHomeDisplayLabel', () => {
    it('updates mounted unnamed labels when the current Home switches', async () => {
        const { upsertServerProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const { useHomeDisplayLabel } = await import('./homeDisplayName');
        const current = await upsertServerProfile({ serverUrl: 'https://current.example.test' });
        const peer = await upsertServerProfile({ serverUrl: 'https://peer.example.test' });
        await setActiveServerId(current.id, { scope: 'device' });
        const hook = await renderHook(() => [useHomeDisplayLabel(current), useHomeDisplayLabel(peer)]);
        expect(hook.getCurrent()).toEqual(['settingsAccount.thisHomeTitle', 'https://peer.example.test']);
        await act(async () => { await setActiveServerId(peer.id, { scope: 'device' }); });
        expect(hook.getCurrent()).toEqual(['https://current.example.test', 'settingsAccount.thisHomeTitle']);
    });

    it('updates subscribed labels only when this Home name changes', async () => {
        const { primeServerFeaturesSnapshot, deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { useHomeDisplayLabel } = await import('./homeDisplayName');
        const saved = profile({ name: 'Studio' });
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useHomeDisplayLabel(saved); });
        const initialRenders = renders;
        try {
            await act(async () => primeServerFeaturesSnapshot({ serverId: 'another-home', snapshot: {
                status: 'ready', features: createRootLayoutFeaturesResponse(),
            } }));
            expect(renders).toBe(initialRenders);
            await act(async () => primeServerFeaturesSnapshot({ serverId: saved.id, snapshot: {
                status: 'ready', features: { ...createRootLayoutFeaturesResponse(), homePresentation: { v: 1, displayName: 'Northwind' } },
            } }));
            expect(hook.getCurrent()).toBe('Northwind');
        } finally {
            await act(async () => {
                deleteServerFeaturesSnapshot({ serverId: saved.id });
                deleteServerFeaturesSnapshot({ serverId: 'another-home' });
            });
        }
    });

    it('shows a named Home by its name', async () => {
        const { resolveHomeDisplayLabel } = await import('./homeDisplayName');
        expect(resolveHomeDisplayLabel(profile({ name: 'Studio' }), 'home-a')).toBe('Studio');
        expect(resolveHomeDisplayLabel(profile({ personalHomeBootstrapCompleted: true }), 'home-a'))
            .toBe('personalHome.settings.defaultHomeLabel');
    });

    it('labels only the current unnamed Home This Home and visibly identifies its unnamed peer', async () => {
        const { resolveHomeDisplayLabel } = await import('./homeDisplayName');
        const current = profile({});
        const peer = profile({
            id: 'home-b',
            name: 'devbox.internal',
            serverUrl: 'https://devbox.internal/happier',
        });
        expect([current, peer].map((home) => resolveHomeDisplayLabel(home, home.id, current.id)))
            .toEqual(['settingsAccount.thisHomeTitle', 'https://devbox.internal/happier']);
        expect([current, peer].map((home) => resolveHomeDisplayLabel(home, home.id, peer.id)))
            .toEqual(['http://127.0.0.1:53288', 'settingsAccount.thisHomeTitle']);
    });

    it('tells unnamed Homes from the sign-in service apart by their address when they are only reached directly', async () => {
        const { resolveHomeDisplayLabel } = await import('./homeDisplayName');
        const found = (id: string, serverUrl: string) => profile({
            id, name: '', serverUrl, canonicalServerUrl: serverUrl, serverIdentityId: `srv_${id}`,
            source: 'account-directory', descriptorProvenance: 'advisory-only',
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: `srv_${id}`, canonicalServerUrl: serverUrl, revision: 1, endpoints: [] },
        });
        expect([found('home-b', 'https://bay.example.test'), found('home-c', 'https://harbour.example.test')]
            .map((home) => resolveHomeDisplayLabel(home, home.id, 'home-a')))
            .toEqual(['https://bay.example.test', 'https://harbour.example.test']);
    });

    it('keeps a missing Home profile human rather than exposing its internal id', async () => {
        const { resolveHomeDisplayLabel } = await import('./homeDisplayName');
        expect(resolveHomeDisplayLabel(null, 'home-a', 'home-a')).toBe('settingsAccount.thisHomeTitle');
        expect(resolveHomeDisplayLabel(null, 'home-b', 'home-a')).toBe('common.homeProductName');
    });

    it('names the current unnamed Home in the sentence form inside a sentence ("Sign out of this Home")', async () => {
        const { resolveHomeSentenceLabel } = await import('./homeDisplayName');
        const current = profile({});
        const peer = profile({ id: 'home-b', name: 'devbox.internal', serverUrl: 'https://devbox.internal/happier' });
        expect([current, peer].map((home) => resolveHomeSentenceLabel(home, home.id, current.id)))
            .toEqual(['settingsAccount.thisHome', 'https://devbox.internal/happier']);
        expect(resolveHomeSentenceLabel(profile({ name: 'Studio' }), 'home-a', 'home-a')).toBe('Studio');
    });
});

describe('resolveHomeDisplayAddress', () => {
    const advertised = 'https://home.tailnet.example.ts.net:53443';
    const entered = 'http://127.0.0.1:53288';
    const advertisedHome = (useCanonical: boolean) => profile({
        id: 'srv_kept', serverUrl: advertised, canonicalServerUrl: advertised, serverIdentityId: 'srv_kept',
        addressSelection: { serverIdentityId: 'srv_kept', enteredUrl: entered, canonicalServerUrl: advertised, useCanonical },
    });

    it('shows the address the person kept, and the advertised one only when they chose it', async () => {
        const { resolveHomeDisplayAddress } = await import('./homeDisplayName');
        expect(resolveHomeDisplayAddress(advertisedHome(false))).toBe(entered);
        expect(resolveHomeDisplayAddress(advertisedHome(true))).toBe(advertised);
    });

    it('labels an unnamed peer by the address this device connects at', async () => {
        const { resolveHomeDisplayLabel } = await import('./homeDisplayName');
        expect(resolveHomeDisplayLabel(advertisedHome(false), 'srv_kept', 'home-a')).toBe(entered);
    });
});

describe('resolveDirectoryHomeDisplayAddress', () => {
    const advertised = 'https://home.tailnet.example.ts.net:53443';
    const kept = 'http://127.0.0.1:53288';
    const identity = 'srv_directory_kept';

    afterEach(async () => {
        const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
        resetServerProfilesRuntimeForTests();
    });

    it('reads a saved Home at the kept address and an unsaved one at its advertised address', async () => {
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        const { resolveDirectoryHomeDisplayAddress } = await import('./homeDisplayName');
        expect(resolveDirectoryHomeDisplayAddress(identity, advertised)).toBe(advertised);
        await adoptHomeProfile({
            descriptor: { serverUrl: advertised, canonicalServerUrl: advertised, homeServerIdentityId: identity },
            source: 'url',
            addressSelection: { serverIdentityId: identity, enteredUrl: kept, canonicalServerUrl: advertised, useCanonical: false },
        });
        expect(resolveDirectoryHomeDisplayAddress(identity, advertised)).toBe(kept);
    });

    it('names a Home known by its canonical URL, and reports the device-only address, by the kept address', async () => {
        const { adoptHomeProfile, getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const { resolveHomeDisplayAddressForUrl, resolveHomeDeviceOnlyAddress } = await import('./homeDisplayName');
        expect(resolveHomeDisplayAddressForUrl(advertised)).toBe(advertised);
        const saved = await adoptHomeProfile({
            descriptor: { serverUrl: advertised, canonicalServerUrl: advertised, homeServerIdentityId: identity },
            source: 'url',
            addressSelection: { serverIdentityId: identity, enteredUrl: kept, canonicalServerUrl: advertised, useCanonical: false },
        });
        expect(resolveHomeDisplayAddressForUrl(advertised)).toBe(kept);
        expect(resolveHomeDeviceOnlyAddress(getServerProfileById(saved.id)!)).toBe(kept);
        const plain = await adoptHomeProfile({ descriptor: { serverUrl: 'https://plain.example.test', homeServerIdentityId: 'srv_plain_device' }, source: 'url' });
        expect(resolveHomeDeviceOnlyAddress(getServerProfileById(plain.id)!)).toBeNull();
    });
});

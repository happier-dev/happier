import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse, createSignInServiceFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';

const boundary = vi.hoisted(() => ({
    fetch: vi.fn(),
}));

installTokenStorageWebPlatformMocks();
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
// Collection pays source compilation; per-case deadlines measure the real connection behavior.
const { useServerAutoAddFromRoute } = await import('./useServerAutoAddFromRoute');
const profiles = await import('@/sync/domains/server/serverProfiles');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');

describe('route-supplied Home connection', () => {
    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    let storage: ReturnType<typeof installLocalStorageMock>;
    let locks: ReturnType<typeof installWebLockManagerMock>;

    beforeEach(() => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `auto_add_home_${Date.now()}_${Math.random()}`;
        storage = installLocalStorageMock();
        locks = installWebLockManagerMock();
        vi.stubGlobal('window', { location: { origin: 'https://client.example.test' } });
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: 'https://canonical.example.test' },
            serverIdentity: { serverIdentityId: 'srv_route_home_identity' },
        } });
        boundary.fetch.mockReset().mockImplementation(async (url: string) => new Response(
            JSON.stringify(url.endsWith('/health') ? { status: 'ok' } : features),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));
        setRuntimeFetch((input) => boundary.fetch(String(input)));
        profiles.resetServerProfilesRuntimeForTests();
    });

    afterEach(async () => {
        await standardCleanup();
        locks.restore();
        storage.restore();
        vi.unstubAllGlobals();
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
    });

    async function connectFromRoute(props: Parameters<typeof useServerAutoAddFromRoute>[0]) {
        const hook = await renderHook(() => useServerAutoAddFromRoute(props));
        return await vi.waitFor(() => {
            const state = hook.getCurrent();
            expect(state.result).not.toBeNull();
            return state;
        });
    }

    function snapshot(profiles: readonly ServerProfile[]) {
        return profiles.map(({ id, serverUrl, name, source }) => ({ id, serverUrl, name, source }));
    }

    function input(url: string) {
        return {
            enabled: true, address: url, url, source: 'url' as const,
            confirmInsecureHttp: vi.fn(async () => true),
            confirmCanonicalUrl: vi.fn(async () => true),
            // Existing callers used a second readiness decision. This sentinel must become unused.
            validateServerReachable: vi.fn(async () => true),
            onSwitchServerById: vi.fn(async () => {}),
        };
    }

    it('does not persist or finish an insecure route address when confirmation is declined', async () => {
        const before = snapshot(profiles.listServerProfiles());
        const beforeActiveId = profiles.getActiveServerId();
        const props = input('http://home.example.test');
        props.confirmInsecureHttp.mockResolvedValue(false);
        const state = await connectFromRoute(props);
        expect(snapshot(profiles.listServerProfiles())).toEqual(before);
        expect(profiles.getActiveServerId()).toBe(beforeActiveId);
        expect(state).toEqual({ isConnecting: false, result: { kind: 'declined' }, error: null });
    });

    it('asks before using a different canonical address and preserves the entered address when kept', async () => {
        const before = snapshot(profiles.listServerProfiles());
        const beforeActiveId = profiles.getActiveServerId();
        const props = input('https://entered.example.test');
        props.confirmCanonicalUrl.mockResolvedValue(false);
        const state = await connectFromRoute(props);
        expect(props.confirmCanonicalUrl).toHaveBeenCalled();
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        const added = profiles.listServerProfiles().filter((profile) => !before.some((saved) => saved.id === profile.id));
        expect(added.map(resolveHomeConnectionAddress)).toEqual(['https://entered.example.test']);
        expect(state.result).toMatchObject({ kind: 'connected', profile: { id: added[0]?.id } });
        expect(profiles.getActiveServerId()).toBe(beforeActiveId);
        expect(props.validateServerReachable).not.toHaveBeenCalled();
        expect(props.onSwitchServerById).not.toHaveBeenCalled();
    });

    it('keeps an unreachable address out of the saved Homes and reports the failure', async () => {
        const before = snapshot(profiles.listServerProfiles());
        boundary.fetch.mockRejectedValue(new TypeError('offline'));
        const props = input('https://offline.example.test');
        const state = await connectFromRoute(props);
        expect(snapshot(profiles.listServerProfiles())).toEqual(before);
        expect(state).toEqual({
            isConnecting: false,
            result: { kind: 'unreachable', remediation: null, cause: { status: 'server_unreachable', errorMessage: 'offline' } },
            error: 'homesJourneys.homeUnreachable',
        });
    });

    it('returns the typed outcome when mounted with only the draft route inputs', async () => {
        const before = snapshot(profiles.listServerProfiles());
        boundary.fetch.mockRejectedValue(new TypeError('offline'));
        const state = await connectFromRoute({
            enabled: true,
            address: 'https://offline.example.test',
            source: 'url',
        });
        expect(state).toEqual({
            isConnecting: false,
            result: { kind: 'unreachable', remediation: null, cause: { status: 'server_unreachable', errorMessage: 'offline' } },
            error: 'homesJourneys.homeUnreachable',
        });
        expect(snapshot(profiles.listServerProfiles())).toEqual(before);
    });

    it('adopts a Directory-capable Home with disabled sign-in delegation without switching focus', async () => {
        const address = 'https://accounts.example.test';
        boundary.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
            url.endsWith('/health') ? { status: 'ok' } : createSignInServiceFeaturesResponse(address),
        ), { status: url.endsWith('/health') || url.endsWith('/v1/features') ? 200 : 404, headers: { 'content-type': 'application/json' } }));
        const before = snapshot(profiles.listServerProfiles());
        const beforeActiveId = profiles.getActiveServerId();
        const state = await connectFromRoute(input(address));
        expect(state).toMatchObject({ isConnecting: false, result: { kind: 'connected', profile: { serverUrl: address } }, error: null });
        expect(profiles.listServerProfiles()).toHaveLength(before.length + 1);
        expect(profiles.getActiveServerId()).toBe(beforeActiveId);
    });
});

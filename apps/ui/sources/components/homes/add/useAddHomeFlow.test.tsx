import { afterEach, describe, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createServerAccountConnectionProbeHttpResponse, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { AddHomeAvailabilityInput } from './addHomeFlowModel';

installTokenStorageWebPlatformMocks();
installDisconnectedServerSocketBoundary();

// Load the real owner graph during collection, before the behavior deadline starts.
await import('./useAddHomeFlow');

describe('Add a Home focus at entry', () => {
    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;

    afterEach(() => {
        vi.unstubAllGlobals();
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
        vi.resetModules();
    });

    it('keeps the empty picker through discovery and only preselects a service already known to be ready', async () => {
        const [{ renderHook }, renderer, { useAddHomeFlow }] = await Promise.all([
            import('@/dev/testkit'), import('react-test-renderer'), import('./useAddHomeFlow'),
        ]);
        const hook = await renderHook(({ serviceStatus }) => useAddHomeFlow({
            serviceStatus, serviceHostsHome: false, canSetUpServerHome: false,
        }), { initialProps: { serviceStatus: 'loading' as AddHomeAvailabilityInput['serviceStatus'] } });
        try {
            expect(hook.getCurrent().pane.pane).toBe('other_service');
            await hook.rerender({ serviceStatus: 'ready' });
            expect(hook.getCurrent().pane.pane).toBe('other_service');
            await renderer.act(async () => { hook.getCurrent().choosePath('service'); });
            await hook.rerender({ serviceStatus: 'unsupported' });
            expect(hook.getCurrent().pane.pane).toBe('service');
        } finally {
            await hook.unmount();
        }
        const ready = await renderHook(() => useAddHomeFlow({
            serviceStatus: 'ready', serviceHostsHome: false, canSetUpServerHome: false,
        }));
        try {
            expect(ready.getCurrent().pane.pane).toBe('service');
        } finally {
            await ready.unmount();
        }
    });

    it('focuses the first usable Home, but leaves an existing usable Home focused', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `add_home_focus_${Date.now()}_${Math.random()}`;
        const browser = await installBrowserRuntimeForTests({ url: 'https://client.example.test' });
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        const tabValues = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => tabValues.get(key) ?? null,
            setItem: (key: string, value: string) => { tabValues.set(key, value); },
            removeItem: (key: string) => { tabValues.delete(key); },
        });
        try {
            const [{ renderHook }, renderer, profiles, projection, { TokenStorage }, { useAddHomeFlow }] = await Promise.all([
                import('@/dev/testkit'),
                import('react-test-renderer'),
                import('@/sync/domains/server/serverProfiles'),
                import('@/sync/domains/scope/usableHomeServerIds'),
                import('@/auth/storage/tokenStorage'),
                import('./useAddHomeFlow'),
            ]);
            const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
            setRuntimeFetch(async (input) => {
                const url = new URL(String(input));
                if (url.pathname === '/v1/features') {
                    return Response.json(createRootLayoutFeaturesResponse({
                        capabilities: { server: { canonicalServerUrl: url.origin } },
                    }));
                }
                if (url.pathname === '/v1/account/encryption/currentness') {
                    return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                }
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                return createServerAccountConnectionProbeHttpResponse(url.pathname) ?? new Response(null, { status: 404 });
            });
            await loadSyncSingletonForTests();
            profiles.resetServerProfilesRuntimeForTests();
            const existing = await profiles.upsertServerProfile({ serverUrl: 'https://existing-home.example.test', name: 'Existing' });
            await profiles.setActiveServerId(existing.id, { scope: 'device' });
            await profiles.setActiveServerId(existing.id, { scope: 'tab' });
            expect(profiles.getTabActiveServerId()).toBe(existing.id);
            await vi.waitFor(() => expect(projection.readUsableHomeServerIds()).toEqual([]));

            const input = {
                initialPath: 'direct' as const,
                serviceStatus: 'ready' as const,
                serviceHostsHome: false,
                canSetUpServerHome: false,
            };
            const first = await renderHook(() => useAddHomeFlow(input));
            let firstResult: unknown;
            await renderer.act(async () => { firstResult = await first.getCurrent().onConnected(existing); });
            expect(firstResult).toMatchObject({ kind: 'focused', profile: existing });
            expect(first.getCurrent().completion).toMatchObject({ kind: 'focused', profile: existing });
            expect(profiles.getTabActiveServerId()).toBe(existing.id);
            await first.unmount();

            const accountToken = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig';
            await TokenStorage.setCredentialsForServerUrl(existing.serverUrl, { serverId: existing.id }, { token: accountToken });
            await vi.waitFor(() => expect(projection.readUsableHomeServerIds()).toEqual([existing.id]));
            const reconnect = await renderHook(() => useAddHomeFlow(input));
            let reconnectResult: unknown;
            await renderer.act(async () => { reconnectResult = await reconnect.getCurrent().homeConnected(existing, existing.serverUrl); });
            expect(reconnectResult).toMatchObject({ kind: 'focused', profile: existing });
            await reconnect.unmount();

            const added = await profiles.upsertServerProfile({ serverUrl: 'https://added-home.example.test', name: 'Added' });
            const next = await renderHook(() => useAddHomeFlow(input));
            let nextResult: unknown;
            await renderer.act(async () => { nextResult = await next.getCurrent().onConnected(added); });
            expect(nextResult).toMatchObject({ kind: 'connected', profile: added });
            expect(next.getCurrent().completion).toMatchObject({ kind: 'connected', profile: added });
            expect(profiles.getActiveServerId()).toBe(existing.id);
            await TokenStorage.setCredentialsForServerUrl(added.serverUrl, { serverId: added.id }, { token: accountToken });
            await vi.waitFor(() => expect(projection.readUsableHomeServerIds()).toEqual(expect.arrayContaining([existing.id, added.id])));
            await renderer.act(async () => { await next.getCurrent().homeConnected(added, added.serverUrl); });
            expect(next.getCurrent().pane.pane).not.toBe('home_sign_in');
            expect(next.getCurrent().completion).toMatchObject({ kind: 'connected', profile: added });
            const selection = await import('@/sync/domains/server/selection/homeViewSelectionState');
            await selection.updateEffectiveHomeViewState((current) => ({
                ...current, activeTargetKind: 'server', activeTargetId: existing.id,
            }), { scope: 'tab' });
            await renderer.act(async () => { await next.getCurrent().showAllHomes(); });
            expect(selection.loadEffectiveHomeViewState()).toMatchObject({ activeTargetKind: 'group', activeTargetId: '@all-homes' });
            const { getEffectiveServerSelectionFromRawSettings } = await import('@/sync/domains/server/selection/serverSelectionResolution');
            expect(getEffectiveServerSelectionFromRawSettings({
                activeServerId: existing.id,
                availableServerIds: [existing.id, added.id],
                settings: {
                    serverSelectionGroups: [],
                    serverSelectionActiveTargetKind: selection.loadEffectiveHomeViewState()?.activeTargetKind,
                    serverSelectionActiveTargetId: selection.loadEffectiveHomeViewState()?.activeTargetId,
                },
                usableServerIds: projection.readUsableHomeServerIds(),
            }).serverIds).toEqual([existing.id, added.id]);
            await renderer.act(async () => { await next.getCurrent().openConnectedHome(added); });
            expect(profiles.getActiveServerId()).toBe(added.id);
            expect(selection.loadEffectiveHomeViewState()).toMatchObject({
                activeTargetKind: 'server', activeTargetId: added.id,
            });
            await next.unmount();
        } finally {
            const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
            const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
            const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
            await disconnectActiveServerConnection();
            await stopAllEndpointSupervisorsForTests();
            resetRuntimeFetch();
            locks.restore();
            storage.restore();
            browser.restore();
        }
    });
});

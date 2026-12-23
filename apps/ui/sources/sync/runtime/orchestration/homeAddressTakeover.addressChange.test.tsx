import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { getStorage } = await import('@/sync/domains/state/storage');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { captureAccountSettingsRequest } = await import('@/sync/api/account/accountSettingsRequest');
const { useWorkspaceState } = await import('@/components/appShell/workspace/useWorkspaceState');
const { useWorkspaceTabSync } = await import('@/components/appShell/workspace/useWorkspaceTabSync');
const { useScmReviewedMarks } = await import('@/components/sessions/files/comparison/useScmReviewedMarks');

// Alice keeps reaching her Home at one LAN address; the address it advertises changes to one this device never checked.
const KEPT = 'http://192.0.2.10:3005';
const ADVERTISED = 'http://192.0.2.20:3005';
const HOME = 'srv_address_change_home';
const accountId = 'address-change-account';
const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };

const initialTab = { id: 'placeholder', target: { kind: 'newTab', params: {} }, pinned: false, preview: true };
const noDestinations: readonly CompactAppDestination[] = [];
const source = { repositoryRootPath: '/repo', source: { kind: 'workingTree' as const }, changeKeys: ['change-a'] };

function Tabs() {
    const local = useWorkspaceState({ initialTab, windowId: 'address-change-window' });
    useWorkspaceTabSync({ local, enabled: true, catalog: noDestinations });
    return null;
}

function Marks({ serverId }: Readonly<{ serverId: string }>) {
    useScmReviewedMarks({ comparison: null, source, serverId, host: null });
    return null;
}

describe('the saved address of the focused Home changes while its Account is open', () => {
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    let signed: Array<{ origin: string; path: string }>;

    beforeEach(async () => {
        signed = [];
        connection = await restoreServerAccountForTest({
            serverUrl: KEPT, serverIdentityId: HOME, accountId, credentials, additionalRequestOrigins: [ADVERTISED],
            request: async (input, init) => {
                const url = new URL(String(input));
                if (new Headers(init?.headers).has('Authorization')) signed.push({ origin: url.origin, path: url.pathname });
                switch (url.pathname) {
                    case '/v1/account/encryption/currentness': return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                    case '/v1/account/encryption': return Response.json({ mode: 'plain', updatedAt: 1 });
                    case '/v1/account/profile': return Response.json({ ...profileDefaults, id: accountId });
                    case '/v2/account/settings': return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                    case '/v1/features':
                    case '/v1/features/authenticated': return Response.json(createRootLayoutFeaturesResponse());
                    case '/v2/sessions':
                    case '/v2/sessions/active':
                    case '/v2/sessions/query': return Response.json({ sessions: [], nextCursor: null, hasNext: false,
                        attentionNextCursor: null, attentionHasNext: false });
                    case '/v1/machines':
                    case '/v1/artifacts': return Response.json([]);
                    case '/v1/kv/bulk': return Response.json({ values: [] });
                    case '/v1/kv': return Response.json({ items: [] });
                    case '/v2/cursor': return Response.json({ cursor: 0, changesFloor: 0 });
                    case '/v2/changes': return Response.json({ changes: [], nextCursor: 0 });
                    default: return null;
                }
            },
        });
        await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true), { timeout: 10_000 });
        expect(getActiveServerSnapshot().runtimeOrigin).toBe(KEPT);
    });

    afterEach(async () => { await standardCleanup(); await connection.dispose(); });

    const changeAdvertisedAddress = () => adoptHomeProfile({ source: 'url',
        descriptor: { serverUrl: ADVERTISED, canonicalServerUrl: ADVERTISED, homeServerIdentityId: HOME },
        addressSelection: { serverIdentityId: HOME, enteredUrl: KEPT, canonicalServerUrl: ADVERTISED, useCanonical: false } });
    const signedAtUncheckedAddress = () => signed.filter((request) => request.origin === ADVERTISED);

    it('sends no Account Settings request to the new address before the Home is checked again', async () => {
        const settingsScope = { serverId: connection.serverId, accountId };
        const before = await captureAccountSettingsRequest({ credentials, settingsScope });
        expect((await before!.request('/v2/account/settings', { method: 'GET' })).status).toBe(200);
        before!.dispose();
        await changeAdvertisedAddress();
        const captured = await captureAccountSettingsRequest({ credentials, settingsScope });
        await captured?.request('/v2/account/settings', { method: 'GET' }).catch(() => undefined);
        captured?.dispose();
        expect(signedAtUncheckedAddress()).toEqual([]);

        // The next check admits the address this device keeps, and the reader works again.
        await switchConnectionToActiveServer();
        await vi.waitFor(async () => {
            const again = await captureAccountSettingsRequest({ credentials, settingsScope });
            expect(again).not.toBeNull();
            expect((await again!.request('/v2/account/settings', { method: 'GET' })).status).toBe(200);
            again!.dispose();
        }, { timeout: 10_000 });
        expect(signedAtUncheckedAddress()).toEqual([]);
    });

    it.each(['workspace tabs', 'reviewed marks'] as const)('sends no %s request to the new address before the Home is checked again', async (reader) => {
        await renderScreen(<InjectedAuthProvider credentials={credentials}>
            {reader === 'workspace tabs' ? <Tabs /> : <Marks serverId={connection.serverId} />}
        </InjectedAuthProvider>);
        await vi.waitFor(() => expect(signed).toContainEqual({ origin: KEPT, path: '/v1/kv/bulk' }));
        await act(async () => { await changeAdvertisedAddress(); });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
        expect(signedAtUncheckedAddress()).toEqual([]);
    });
});

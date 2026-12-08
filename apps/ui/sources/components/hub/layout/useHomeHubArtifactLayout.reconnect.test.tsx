import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { useHomeHubArtifactLayout } = await import('./useHomeHubArtifactLayout');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => {
    standardCleanup();
    vi.restoreAllMocks();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

it('re-reads the Home layout Artifact on a socket reconnect only while its last read did not succeed', async () => {
    const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://home-layout-reconnect.test', accountId: 'account-a' });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://home-layout-reconnect.test', accountId: 'account-a', request: homes.request });
    installHomeGovernanceBoundaries(homes);
    const scope = { serverId, accountId: 'account-a' };
    storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
    // The socket transport is the boundary: capture the reconnect signal it delivers to subscribers.
    const reconnected: (() => unknown)[] = [];
    const onReconnected = apiSocket.onReconnected.bind(apiSocket);
    vi.spyOn(apiSocket, 'onReconnected').mockImplementation(listener => { reconnected.push(listener); return onReconnected(listener); });
    const hook = await renderHook(useHomeHubArtifactLayout, { wrapper: ({ children }: React.PropsWithChildren) =>
        <InjectedAuthProvider credentials={connection!.credentials}>{children}</InjectedAuthProvider> });
    await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
    expect(reconnected.length).toBeGreaterThan(0);
    const layoutReads = () => homes.requests.filter(request => request.serverId === serverId && request.path.startsWith('/v1/artifacts')).length;
    const before = layoutReads();
    for (const listener of reconnected) await listener();
    await new Promise(resolve => setTimeout(resolve, 50));
    // A ready layout receives its Artifact's changes through the changes catch-up after a reconnect.
    expect(layoutReads()).toBe(before);
});

it('does not re-read the Home layout Artifact when initial header-only storage.artifacts hydration arrives with the held revision (W8-FIN-04 W8B)', async () => {
    const { buildHomeHubArtifactIdV1, HOME_HUB_ARTIFACT_KIND_V1, getHomeHubDefaultLayoutV1 } = await import('@happier-dev/protocol/home');
    const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { act } = await import('react');
    const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://home-layout-hydrate.test', accountId: 'account-a' });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://home-layout-hydrate.test', accountId: 'account-a', request: homes.request });
    installHomeGovernanceBoundaries(homes);
    const scope = { serverId, accountId: 'account-a' };
    const artifactId = buildHomeHubArtifactIdV1('account-a');
    const answerVersion = (version: number) => {
        const artifact = {
            id: artifactId,
            ownerAccountId: 'account-a',
            access: 'owner',
            encryptionMode: 'plain',
            publicAudience: 'none',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: HOME_HUB_ARTIFACT_KIND_V1, v: 1, title: 'Personal layout' }),
            headerVersion: version,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(getHomeHubDefaultLayoutV1()) }),
            bodyVersion: version,
            seq: version,
            createdAt: 1,
            updatedAt: version,
        };
        homes.answer(serverId, `GET /v1/artifacts/${artifactId}`, { body: artifact });
        homes.answer(serverId, 'POST /v1/artifacts/read', {
            body: { items: [{ artifactId, ok: true, artifact, recipientCensus: null }] },
        });
    };
    answerVersion(1);
    storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope, artifacts: {} });
    const hook = await renderHook((enabled: boolean) => useHomeHubArtifactLayout(enabled), {
        initialProps: true,
        wrapper: ({ children }: React.PropsWithChildren) =>
            <InjectedAuthProvider credentials={connection!.credentials}>{children}</InjectedAuthProvider>,
    });
    await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
    const layoutReads = () => homes.requests.filter(request => request.serverId === serverId
        && (request.path === '/v1/artifacts/read' || request.path === `/v1/artifacts/${artifactId}`)).length;
    const before = layoutReads();
    expect(before).toBe(1);

    // Initial header-only hydration from syncArtifacts (`old === undefined -> next`, `bodyVersion: undefined`) with same headerVersion.
    await act(async () => {
        storage.getState().applyArtifacts([{
            id: artifactId,
            header: { kind: HOME_HUB_ARTIFACT_KIND_V1 },
            headerVersion: 1,
            bodyVersion: undefined,
            body: undefined,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            isDecrypted: true,
        } as never]);
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(layoutReads()).toBe(before);

    await hook.rerender(false);
    await hook.rerender(true);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect.soft(layoutReads()).toBe(before);

    // A genuinely newer headerVersion still invalidates and re-reads on reopening.
    await hook.rerender(false);
    answerVersion(2);
    await act(async () => {
        storage.getState().applyArtifacts([{
            id: artifactId,
            header: { kind: HOME_HUB_ARTIFACT_KIND_V1 },
            headerVersion: 2,
            bodyVersion: undefined,
            body: undefined,
            seq: 2,
            createdAt: 1,
            updatedAt: 2,
            isDecrypted: true,
        } as never]);
    });
    await hook.rerender(true);
    await vi.waitFor(() => expect(layoutReads()).toBe(before + 1));
});

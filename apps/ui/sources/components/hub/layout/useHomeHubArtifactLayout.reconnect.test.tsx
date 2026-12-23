import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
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

it.each(['revision', 'absence'] as const)('reuses the held Home layout %s when its card is presented again', async (initial) => {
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
    if (initial === 'revision') answerVersion(1);
    else {
        // The Artifact batch endpoint returns a typed missing row for a Home with no saved layout.
        homes.answer(serverId, 'POST /v1/artifacts/read', {
            body: { items: [{ artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false }] },
        });
        homes.answer(serverId, `GET /v1/artifacts/${artifactId}`, { status: 404, body: { error: 'not_found' } });
    }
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

    if (initial === 'revision') {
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
    }

    await hook.rerender(false);
    await hook.rerender(true);
    await new Promise(resolve => setTimeout(resolve, 100));
    const readsOnReturn = layoutReads();
    expect.soft(readsOnReturn).toBe(before);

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
    await vi.waitFor(() => expect(layoutReads()).toBe(readsOnReturn + 1));
});

it('keeps one cold layout read when the Home socket reconnects during the missing Artifact response', async () => {
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const { encodeBase64 } = await import('@/encryption/base64');
    const accountId = 'account-home';
    const serverUrl = 'https://home-layout-cold-absence.test';
    const artifact = createHomeHubArtifactHttpBoundary(accountId);
    const secret = new Uint8Array(32).fill(7);
    const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret) };
    const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
    const reconnected: (() => unknown)[] = [];
    let reconnectDelivered = false;
    let layoutReads = 0;
    connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
        const isBatch = path === '/v1/artifacts/read' && init?.method === 'POST'
            && JSON.parse(String(init.body)).artifactIds?.includes(artifact.artifactId);
        if (isBatch && ++layoutReads === 1) {
            for (const listener of reconnected) {
                reconnectDelivered = true;
                void listener();
            }
        }
        return artifact.request(url, init);
    } });
    const scope = { serverId: connection.home.id, accountId };
    storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope, artifacts: {} });
    const subscribe = apiSocket.onReconnected.bind(apiSocket);
    vi.spyOn(apiSocket, 'onReconnected').mockImplementation(listener => { reconnected.push(listener); return subscribe(listener); });
    const hook = await renderHook(useHomeHubArtifactLayout, { wrapper: ({ children }: React.PropsWithChildren) =>
        <InjectedAuthProvider credentials={connection!.credentials}>{children}</InjectedAuthProvider> });
    await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
    await flushHookEffects({ cycles: 4 });
    expect(reconnectDelivered).toBe(true);
    expect(layoutReads).toBe(1);
});

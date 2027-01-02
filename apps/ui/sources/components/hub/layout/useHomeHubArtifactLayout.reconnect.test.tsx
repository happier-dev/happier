import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { Socket } from 'socket.io-client';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const { publishHomeAccountChange, subscribeHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { retryActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { useHomeHubArtifactLayout } = await import('./useHomeHubArtifactLayout');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => {
    standardCleanup();
    vi.restoreAllMocks();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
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

it.each(['saved sign-in', 'ordinary reconnect', 'Retry', 'successful cold read', 'failed cold read', 'failed read at reconnect', 'layout already ready'] as const)(
    'reads the layout once per needed attempt after %s',
    async scenario => {
        const accountId = 'layout-account';
        const serverUrl = 'https://home-layout-cold.test';
        const artifact = createHomeHubArtifactHttpBoundary(accountId);
        const firstRead = createDeferred<void>();
        const baseline = scenario === 'saved sign-in' || scenario.endsWith('cold read');
        const pending = scenario.endsWith('cold read') || scenario === 'failed read at reconnect';
        let allowConnect = !baseline;
        const expectedFailure = scenario !== 'successful cold read' && scenario !== 'layout already ready';
        let unavailable = expectedFailure;
        let layoutReads = 0;
        const sockets = new Map<Socket, () => Socket>();
        connection = await restoreServerAccountForTest({
            serverUrl, accountId,
            configureSocket(socket) {
                configureConnectedServerSocketBoundary(socket);
                if (typeof socket.auth !== 'object' || socket.auth.clientType !== 'user-scoped'
                    || socket.auth.clientPurpose !== 'sync') return;
                const connect = socket.connect.bind(socket);
                sockets.set(socket, connect);
                socket.connect = () => allowConnect ? connect() : socket;
            },
            async request(url, init) {
                const path = new URL(String(url)).pathname;
                const batch = path === '/v1/artifacts/read' && init?.method === 'POST' ? JSON.parse(String(init.body)) : null;
                if ((batch && (!pending || batch.projection !== 'headers') && batch.artifactIds?.includes(artifact.artifactId))
                    || (path === `/v1/artifacts/${artifact.artifactId}` && (!init?.method || init.method === 'GET'))) {
                    layoutReads++;
                    const fails = unavailable;
                    if (pending && layoutReads === 1) await firstRead.promise;
                    if (fails) return Response.json({ error: 'artifact_content_unavailable' }, { status: pending ? 409 : 503 });
                }
                return artifact.request(url, init);
            },
        });
        const scope = { serverId: connection.home.id, accountId };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope, artifacts: {} });
        const connects: boolean[] = [];
        const detach = subscribeHomeAccountChange(event => {
            if (event.source === 'connected') connects.push(event.firstConnect === true);
        }, { serverIds: [scope.serverId], reconnect: { readNotCurrent: () => true } });
        try {
            const hook = await renderHook(useHomeHubArtifactLayout, { wrapper: ({ children }: React.PropsWithChildren) =>
                <InjectedAuthProvider credentials={connection!.credentials}>{children}</InjectedAuthProvider> });
            await vi.waitFor(() => expect(layoutReads).toBeGreaterThan(0));
            if (!baseline) await vi.waitFor(() => expect([...sockets.keys()].some(socket => socket.connected)).toBe(true));
            if (!pending) {
                await vi.waitFor(() => expect(hook.getCurrent().status).toBe(expectedFailure ? 'error' : 'ready'));
            }
            const before = layoutReads;
            unavailable = false;
            connects.length = 0;
            if (scenario === 'Retry') {
                const beforeRetry = [...sockets.keys()];
                await retryActiveServerConnection();
                await vi.waitFor(() => expect([...sockets.keys()].some(socket => !beforeRetry.includes(socket) && socket.connected)).toBe(true));
            } else if (scenario === 'failed read at reconnect') {
                // Isolate this wake from the socket's separate Artifact catch-up.
                publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true });
            } else {
                await vi.waitFor(() => expect(sockets.size).toBeGreaterThan(0));
                if (!baseline) {
                    const socket = [...sockets.keys()].find(candidate => candidate.connected)!;
                    socket.connected = false;
                    for (const listener of socket.listeners('disconnect')) listener('transport close');
                }
                allowConnect = true;
                for (const [socket, connect] of sockets) {
                    if (socket.listeners('connect').length > 0) connect();
                }
            }
            await vi.waitFor(() => expect(connects).toContain(baseline || scenario === 'Retry'));
            if (pending) {
                expect(layoutReads).toBe(1);
                expect(hook.getCurrent().status).toBe('loading');
            }
            firstRead.resolve();
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            await flushHookEffects({ cycles: 4 });
            expect(layoutReads).toBe(before + (expectedFailure ? 1 : 0));
        } finally {
            firstRead.resolve();
            detach();
        }
    },
);

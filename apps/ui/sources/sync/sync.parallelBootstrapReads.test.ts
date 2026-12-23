import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SESSION_ORGANIZATION_SNAPSHOT_VERSION } from '@happier-dev/protocol/sessions/organization/constants';

import { createDeferred } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const initialNetwork = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
await initialNetwork.dispose();

function createOrganizationSnapshot(
    pins: Array<{ sessionId: string; sortKey: string; pinnedAt: number; listPinned: boolean; railPinned: boolean }> = [],
    version = pins.length > 0 ? 1 : 0,
) {
    return SessionOrganizationSnapshotResponseSchema.parse({
        snapshot: {
            schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION,
            version,
            pins,
            folders: [],
            folderAssignments: [],
            tags: [],
            tagAssignments: [],
            orderEntries: [],
            labels: [],
        },
    });
}

describe('FO-2c: parallel initial session-organization, Sessions, and Machines bootstrap reads', () => {
    beforeEach(() => vi.resetModules());

    it('Case 1: fires GET /v2/sessions and /v2/sessions/active in parallel while GET /v2/session-organization is pending on cold start', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://fo2c-case1-org-parallel.example.test', 'fo2c-case1-account');
        const orgStarted = createDeferred<void>();
        const orgGate = createDeferred<void>();
        const { profileDefaults } = await import('./domains/profiles/profile');

        let orgSettled = false;
        let sessionsRequestedWhileOrgPending = false;
        let activeSessionsRequestedWhileOrgPending = false;

        network.setHttpResponder(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: home.accountId });
            if (path === '/v2/session-organization') {
                orgStarted.resolve();
                await orgGate.promise;
                orgSettled = true;
                return Response.json(createOrganizationSnapshot());
            }
            if (path === '/v2/sessions') {
                if (!orgSettled) sessionsRequestedWhileOrgPending = true;
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v2/sessions/active') {
                if (!orgSettled) activeSessionsRequestedWhileOrgPending = true;
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        try {
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            const serverId = getActiveServerSnapshot().serverId;
            await restoreConnectionToActiveServer({ token: home.token });

            await orgStarted.promise;
            // Cold start must NOT block /v2/sessions behind /v2/session-organization.
            await vi.waitFor(() => expect(sessionsRequestedWhileOrgPending).toBe(true), { timeout: 3_000 });
            await vi.waitFor(() => expect(activeSessionsRequestedWhileOrgPending).toBe(true), { timeout: 3_000 });
            expect(storage.getState().sessionOrganizationSnapshotVersionByServerId[serverId]).toBeUndefined();

            orgGate.resolve();
            await vi.waitFor(
                () => expect(storage.getState().sessionOrganizationSnapshotVersionByServerId[serverId]).toBe(0),
                { timeout: 10_000 },
            );
            await vi.waitFor(
                () => expect(storage.getState().concurrentSessionListCacheByServerId[serverId]?.listObservation?.phase).toBe('ready'),
                { timeout: 10_000 },
            );
        } finally {
            orgGate.resolve();
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it('Case 2: hydrates pinned sessions discovered after GET /v2/sessions settles before publishing list ready', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://fo2c-case2-pin-hydration.example.test', 'fo2c-case2-account');
        const orgStarted = createDeferred<void>();
        const orgGate = createDeferred<void>();
        const sessionsResponded = createDeferred<void>();
        const { profileDefaults } = await import('./domains/profiles/profile');

        const ordinaryRecord = createPlainSessionCurrentProjectionRecordFixture({ id: 'ordinary-page1-session' });
        const pinnedRecord = createPlainSessionCurrentProjectionRecordFixture({ id: 'pinned-offpage-session' });
        const exactReadIds: string[] = [];

        const sessionBoundary = createSessionReadBatchHttpBoundary((request) => {
            if (request.method !== 'GET') return undefined;
            if (request.path === `/v2/sessions/${pinnedRecord.id}`) {
                exactReadIds.push(pinnedRecord.id);
                return Response.json({ session: pinnedRecord });
            }
            if (request.path === `/v2/sessions/${ordinaryRecord.id}`) {
                exactReadIds.push(ordinaryRecord.id);
                return Response.json({ session: ordinaryRecord });
            }
            return undefined;
        });

        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: home.accountId });
            if (path === '/v2/session-organization') {
                orgStarted.resolve();
                await orgGate.promise;
                return Response.json(createOrganizationSnapshot([
                    { sessionId: pinnedRecord.id, sortKey: 'a', pinnedAt: 1, listPinned: true, railPinned: true },
                ]));
            }
            if (path === '/v2/sessions') {
                sessionsResponded.resolve();
                return Response.json({ sessions: [ordinaryRecord], nextCursor: null, hasNext: false });
            }
            if (path === '/v2/sessions/active') {
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v2/sessions/read-batch') {
                return (await sessionBoundary.handle({
                    home: 'fo2c-case2',
                    accountId: home.accountId,
                    url,
                    path,
                    method: init?.method ?? 'GET',
                    headers: new Headers(init?.headers),
                    signal: init?.signal,
                    body: init?.body ? JSON.parse(String(init.body)) : undefined,
                })) ?? null;
            }
            if (path === `/v2/sessions/${pinnedRecord.id}`) {
                exactReadIds.push(pinnedRecord.id);
                return Response.json({ session: pinnedRecord });
            }
            if (path === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        let pinnedHydratedAtReadyTransition: boolean | null = null;
        let unsubscribe: (() => void) | undefined;

        try {
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            const serverId = getActiveServerSnapshot().serverId;
            unsubscribe = storage.subscribe((state) => {
                if (
                    pinnedHydratedAtReadyTransition === null
                    && state.concurrentSessionListCacheByServerId[serverId]?.listObservation?.phase === 'ready'
                ) {
                    pinnedHydratedAtReadyTransition = Boolean(state.sessions[pinnedRecord.id]);
                }
            });

            await restoreConnectionToActiveServer({ token: home.token });

            await orgStarted.promise;
            await sessionsResponded.promise;

            // Ready publication must NOT fire before organizationSnapshotOutcome settles and pins hydrate.
            expect(storage.getState().concurrentSessionListCacheByServerId[serverId]?.listObservation?.phase).not.toBe('ready');

            // Resolve session-organization AFTER GET /v2/sessions has already returned page 1 without the pin.
            orgGate.resolve();

            await vi.waitFor(
                () => expect(storage.getState().concurrentSessionListCacheByServerId[serverId]?.listObservation?.phase).toBe('ready'),
                { timeout: 10_000 },
            );

            expect(exactReadIds).toContain(pinnedRecord.id);
            expect(storage.getState().sessions[pinnedRecord.id]).toMatchObject({ id: pinnedRecord.id });
            expect(pinnedHydratedAtReadyTransition).toBe(true);
        } finally {
            unsubscribe?.();
            orgGate.resolve();
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it('Case 3: fires GET /v1/machines in parallel alongside GET /v2/sessions while GET /v1/account/profile is pending', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://fo2c-case3-profile-machines.example.test', 'fo2c-case3-account');
        const profileStarted = createDeferred<void>();
        const profileGate = createDeferred<void>();
        const machinesCompleted = createDeferred<void>();
        const sessionsCompleted = createDeferred<void>();
        const { profileDefaults } = await import('./domains/profiles/profile');

        const machineRow = createPlainMachineRowFixture({ id: 'fo2c-parallel-machine', accountId: home.accountId });

        let profileSettled = false;
        let machinesRequestedWhileProfilePending = false;
        let sessionsRequestedWhileProfilePending = false;

        network.setHttpResponder(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v2/session-organization') return Response.json(createOrganizationSnapshot());
            if (path === '/v1/account/profile') {
                profileStarted.resolve();
                await profileGate.promise;
                profileSettled = true;
                return Response.json({ ...profileDefaults, id: home.accountId });
            }
            if (path === '/v2/sessions' || path === '/v2/sessions/active') {
                if (!profileSettled) sessionsRequestedWhileProfilePending = true;
                if (path === '/v2/sessions') sessionsCompleted.resolve();
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v1/machines') {
                if (!profileSettled) machinesRequestedWhileProfilePending = true;
                machinesCompleted.resolve();
                return Response.json([machineRow]);
            }
            if (path === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        try {
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            await restoreConnectionToActiveServer({ token: home.token });

            await profileStarted.promise;
            // Both /v2/sessions AND /v1/machines must start in parallel while /v1/account/profile is still pending.
            await vi.waitFor(() => expect(sessionsRequestedWhileProfilePending).toBe(true), { timeout: 3_000 });
            await vi.waitFor(() => expect(machinesRequestedWhileProfilePending).toBe(true), { timeout: 3_000 });
            await Promise.all([sessionsCompleted.promise, machinesCompleted.promise]);

            // Machine row applies while profile is still held; core readiness still waits for profile.
            await vi.waitFor(() => expect(storage.getState().machines[machineRow.id]).toBeTruthy(), { timeout: 5_000 });
            expect(storage.getState().isDataReady).toBe(false);

            profileGate.resolve();
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 10_000 });
            expect(storage.getState().profile.id).toBe(home.accountId);
        } finally {
            profileGate.resolve();
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it.each([
        { timing: 'initial', late: false },
        { timing: 'during pending Settings', late: true },
    ])('Case 4: gives a Session opened $timing priority over Sessions and Machines', async ({ late }) => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://fo2c-case4-route-priority.example.test', 'fo2c-case4-account');
        const routedSessionId = 'fo2c-routed-session';
        const routedRecord = createPlainSessionCurrentProjectionRecordFixture({ id: routedSessionId });
        const settingsStarted = createDeferred<void>();
        const settingsGate = createDeferred<void>();
        let releaseMachines: (() => void) | undefined;
        const routeReadStarted = createDeferred<void>();
        const routeReadGate = createDeferred<void>();
        const observedPaths: string[] = [];
        const { profileDefaults } = await import('./domains/profiles/profile');

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { setRouteAnchorSessionId, clearRouteAnchorSessionId } = await import('./domains/session/sessionSurfaceVisibility');
        const { storage } = await import('./domains/state/storage');
        const { sync, syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            observedPaths.push(path);
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') {
                // Anchor the deep-linked /session/[id] route before routeReady runs.
                if (!late) setRouteAnchorSessionId(routedSessionId, getActiveServerSnapshot().serverId);
                return Response.json({ cursor: 0, changesFloor: 0 });
            }
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/account/settings') {
                settingsStarted.resolve();
                if (late) await settingsGate.promise;
                return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            }
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: home.accountId });
            if (path === '/v2/sessions/read-batch') {
                const body = init?.body ? JSON.parse(String(init.body)) as { sessionIds?: string[]; includeTurns?: boolean } : {};
                if (body.sessionIds?.includes(routedSessionId)) {
                    routeReadStarted.resolve();
                    await routeReadGate.promise;
                    const includeTranscript = url.searchParams.get('initialTranscript') === 'main';
                    return Response.json({
                        results: [{
                            sessionId: routedSessionId,
                            detail: { status: 200, body: { session: routedRecord } },
                            ...(body.includeTurns ? { turns: { status: 200, body: { v: 1, sessionId: routedSessionId, updatedAt: 1, turns: [] } } } : {}),
                            ...(includeTranscript ? { messages: { status: 200, body: { messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } } } : {}),
                        }],
                    });
                }
            }
            if (path === `/v2/sessions/${routedSessionId}`) {
                routeReadStarted.resolve();
                await routeReadGate.promise;
                return Response.json({ session: routedRecord });
            }
            if (path === `/v1/sessions/${routedSessionId}/turns`) {
                return Response.json({ v: 1, sessionId: routedSessionId, updatedAt: 1, turns: [] });
            }
            if (path === `/v1/sessions/${routedSessionId}/messages`) {
                return Response.json({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
            }
            if (path === '/v2/session-organization') return Response.json(createOrganizationSnapshot());
            if (path === '/v2/sessions' || path === '/v2/sessions/active') {
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        try {
            if (late) stubBrowserEventWindowForTests('http://workspace.test/artifacts');
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            await restoreConnectionToActiveServer({ token: home.token });

            if (late) {
                await settingsStarted.promise;
                expect(observedPaths).not.toContain('/v1/machines');
                window.location.pathname = `/session/${routedSessionId}`;
                setRouteAnchorSessionId(routedSessionId, getActiveServerSnapshot().serverId);
                releaseMachines = sync.acquireAccountInventories(['machines']);
                settingsGate.resolve();
            }

            await routeReadStarted.promise;
            // Core readiness settles while the routed session read is held, yet background inventories MUST yield to routeReady.
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 5_000 });
            await new Promise((resolve) => setTimeout(resolve, 50));

            expect(observedPaths).not.toContain('/v1/machines');
            expect(observedPaths).not.toContain('/v2/sessions');
            expect(observedPaths).not.toContain('/v2/sessions/active');
            expect(observedPaths).not.toContain('/v2/session-organization');

            // Once routeReady settles, Sessions, session-organization, and Machines all proceed.
            routeReadGate.resolve();
            await vi.waitFor(() => {
                expect(observedPaths).toContain('/v2/sessions');
                expect(observedPaths).toContain('/v2/session-organization');
                expect(observedPaths).toContain('/v1/machines');
            }, { timeout: 10_000 });
        } finally {
            settingsGate.resolve();
            routeReadGate.resolve();
            releaseMachines?.();
            clearRouteAnchorSessionId(routedSessionId);
            await disconnectActiveServerConnection();
            await network.dispose();
            if (late) vi.unstubAllGlobals();
            vi.restoreAllMocks();
        }
    }, 60_000);
});

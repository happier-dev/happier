// Load the Account fixture before modules that depend on its platform boundaries.
import { account, accountChangeWake, changesResponse, domainHttp, jsonResponse, prepareAccountChangeWakeSchedulingHarness, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it } from 'vitest';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

describe('sync AccountChange catch-up projection · visible Sessions', () => {
    it('gathers one Home page of missing documents without opening the other 124 Sessions', async () => {
        const { createCompactSessionListFetchBoundary, createCompactSessionListRowFixture } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        const { retainVisibleSessionListSurfaces } = await import('./domains/session/sessionSurfaceVisibility');
        const rows = Array.from({ length: 174 }, (_, index) => createPlainSessionCurrentProjectionRecordFixture({ id: `home-page-${index}` }));
        const page = rows.slice(0, 50).map(row => ({ ...createCompactSessionListRowFixture(row), displayProjectionV1: undefined }));
        const batches: string[][] = [];
        const boundary = createCompactSessionListFetchBoundary(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v2/sessions/active') return jsonResponse({ sessions: [], hasNext: false, nextCursor: null });
            if (path === '/v2/sessions') return jsonResponse({ sessions: page, hasNext: true, nextCursor: 'next-home-page' });
            const row = rows.find(row => path === `/v2/sessions/${row.id}`);
            return row ? jsonResponse({ session: row }) : undefined;
        });
        await restoreTestAccount({ physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v2/sessions/read-batch') batches.push([...SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body))).sessionIds]);
            return path === '/v2/sessions' || path.startsWith('/v2/sessions/') && path !== '/v2/sessions/metadata-upgrades'
                ? boundary(url, init) : undefined;
        } });
        // Rows from before Sessions carried their display are read once per page, so the list knows which of them the
        // person may see (7a8debc8b7a). The other 124 Sessions stay unread.
        expect(batches).toEqual([page.map(row => row.id)]);
        batches.length = 0;
        if (!account || !syncRuntime) throw new Error('Expected restored Sync');
        const visible = page.map(({ id }) => ({ serverId: account!.serverId, sessionId: id }));
        const release = retainVisibleSessionListSurfaces(visible);
        try {
            await syncRuntime.hydrateSessionListRows(visible, { contentDemand: 'list-display' });
            expect(batches).toEqual([page.map(row => row.id)]);
        } finally {
            release();
        }
    });

    it('applies pushed metadata to an open viewer through the exact-Home reader', async () => {
        const requests: string[] = [];
        const sessionId = 'pushed-owner-tuple';
        let row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId });
        domainHttp.mockImplementation(async ({ url }) => new URL(url).pathname === `/v2/sessions/${sessionId}`
            ? jsonResponse({ session: row }) : Response.json({}, { status: 404 }));
        await restoreTestAccount({ physicalRequest: url => { requests.push(new URL(url).pathname); return undefined; } });
        const runtime = syncRuntime;
        if (!runtime || !account) throw new Error('Expected restored Account');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected exact Home scope');
        const { storage } = await import('./domains/state/storage');
        const { registerSessionRealtimeTranscriptConsumer } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
        const release = registerSessionRealtimeTranscriptConsumer(sessionId, scope.serverId);
        try {
            await runtime.ensureSessionVisibleForMessageRoute(sessionId, { serverId: scope.serverId,
                hydrateMessages: false, includeTurnsProjection: false });
            requests.length = 0;
            row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, metadataVersion: 2,
                metadata: { path: '/pushed-owner', host: 'home' } });
            await runtime.consumeSessionRealtimeUpdateForHome({ serverId: scope.serverId,
                credentials: account.credentials, encryption: null, isCurrent: () => true,
                update: { id: 'owner-metadata-push', seq: 9, createdAt: 9, body: {
                    t: 'update-session', id: sessionId, metadataLayoutVersion: 1,
                    metadata: { version: row.metadataVersion, value: row.metadata! }, ownerMetadata: row.ownerMetadata!,
                } } });
            await waitForHomeGovernance(() => expect(storage.getState().sessions[sessionId]?.ownerMetadataView?.path).toBe('/pushed-owner'));
            // Full owner documents pass through the canonical owner reader;
            // they do not trigger an Account inventory or changes-feed refresh.
            expect(requests).toContain('/v2/sessions/read-batch');
            expect(requests).not.toContain('/v2/sessions');
            expect(requests).not.toContain('/v2/changes');
            requests.length = 0;
            row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, metadataVersion: 3,
                metadata: { path: '/pushed-owner', host: 'home', summary: { text: 'pushed summary', updatedAt: 10 } } });
            await runtime.consumeSessionRealtimeUpdateForHome({ serverId: scope.serverId,
                credentials: account.credentials, encryption: null, isCurrent: () => true,
                update: { id: 'shared-metadata-push', seq: 10, createdAt: 10, body: {
                    t: 'update-session', id: sessionId, metadataLayoutVersion: 1,
                    metadata: { version: row.metadataVersion, value: row.metadata! },
                } } });
            await waitForHomeGovernance(() => expect(storage.getState().sessions[sessionId]?.metadata?.summary?.text).toBe('pushed summary'));
            expect(storage.getState().sessions[sessionId]?.ownerMetadataView?.path).toBe('/pushed-owner');
            expect(requests).toContain('/v2/sessions/read-batch');
            expect(requests).not.toContain('/v2/sessions');
            expect(requests).not.toContain('/v2/changes');
        } finally { release(); }
    });

    it('keeps a covered Session wake quiet without advancing the durable feed and repairs the next uncovered cursor', async () => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness();
        const { storage } = await import('./domains/state/storage');
        const { loadChangesCursor } = await import('./domains/state/persistence');
        const sessionId = 'covered-session-write';
        const scope = runtime.getChangesCursorScope();
        if (!scope || typeof scope === 'string' || !scope.serverScope) throw new Error('Expected the Account Home scope');
        const persistedCursorBefore = loadChangesCursor(scope);
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: scope.serverScope,
            encryptionMode: 'plain', metadataVersion: 1, agentStateVersion: 1 })]);
        const { registerSessionRealtimeTranscriptConsumer } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
        const releaseViewer = registerSessionRealtimeTranscriptConsumer(sessionId, scope.serverScope);
        try {
            await runtime.handleUpdate({ id: 'covered-current-view', seq: 9, createdAt: 9, body: {
                t: 'update-session', id: sessionId, agentState: { version: 2, value: JSON.stringify({ controlledByUser: true }) },
                metadata: { version: 2, value: JSON.stringify({ path: '/rename', host: 'home',
                    summary: { text: 'Covered rename', updatedAt: 2 } }) },
            } });
            const wake = { ...accountChangeWake('covered-wake'), body: { t: 'account-change',
                changeKinds: ['session'], entityIds: [sessionId], sessionSystemRecords: [] } };
            const { getSessionName } = await import('@/utils/sessions/sessionUtils');
            // Socket receipt queues the update. Only the applied frame covers this wake.
            await waitForHomeGovernance(() => expect(getSessionName(storage.getState().sessionListRowsByServerId[scope.serverScope]![sessionId]!)).toBe('Covered rename'));
            await runtime.handleUpdate(wake);
            expect(changesResponse).not.toHaveBeenCalled();
            expect(runtime.changesCursor).toBe('0');
            expect(loadChangesCursor(runtime.getChangesCursorScope())).toBe(persistedCursorBefore);
            await runtime.handleUpdate({ ...wake, id: 'next-uncovered-wake', seq: 10 });
            await waitForHomeGovernance(() => expect(changesResponse).toHaveBeenCalledOnce());
            await waitForHomeGovernance(() => expect(runtime.resumeInFlight).toBeNull());
            expect(new URL(changesResponse.mock.calls[0]![0].url).searchParams.get('after')).toBe('0');
        } finally { releaseViewer(); }
    });

    it('publishes no content-free Home change for a focused-Home wake and asks for the exact page instead', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const changesStarted = createDeferred<void>();
        const releaseChanges = createDeferred<void>();
        changesResponse.mockImplementationOnce(async () => {
            changesStarted.resolve();
            await releaseChanges.promise;
            return { changes: [{ cursor: 1, kind: 'account', entityId: 'self', changedAt: 1, hint: null }], nextCursor: '1' };
        });
        const observed: Array<Readonly<{ serverId: string; entityIds?: readonly string[] }>> = [];
        const dispose = subscribeHomeAccountChange((event) => observed.push(event));

        try {
            await harness.handleUpdate(accountChangeWake('account-change-focused'));
            await changesStarted.promise;
            expect(observed).toEqual([]);
            releaseChanges.resolve();
            await waitForHomeGovernance(() => expect(harness.resumeInFlight).toBeNull());
            expect(changesResponse).toHaveBeenCalledOnce();
            expect(observed).toEqual([expect.objectContaining({ entityIds: ['self'] })]);
        } finally {
            releaseChanges.resolve();
            dispose();
        }
    });

    it('reuses current off-page pinned Session admission across identical inventory refreshes and repairs a pushed revision', async () => {
        let pinned = createPlainSessionCurrentProjectionRecordFixture({ id: 'off-page-admitted-pin' });
        const batches: string[][] = [];
        await restoreTestAccount({
            physicalRequest: (url, init) => {
                if (new URL(url).pathname === '/v2/sessions/read-batch') {
                    batches.push([...SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body))).sessionIds]);
                }
                return undefined;
            },
            runtimeRequest: path => {
                if (path === '/v2/session-organization') return jsonResponse({ snapshot: {
                    schemaVersion: 1, version: 1,
                    pins: [{ sessionId: pinned.id, sortKey: null, pinnedAt: 1, listPinned: true, railPinned: false }],
                    folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
                } });
                return path === `/v2/sessions/${pinned.id}` ? jsonResponse({ session: pinned }) : undefined;
            },
        });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const sync = syncRuntime;
        const serverId = account.serverId;
        const { storage } = await import('./domains/state/storage');
        await sync.refreshSessions({ awaitSessionListHydration: true });
        expect(batches).toEqual([[pinned.id]]);
        expect(storage.getState().sessions[pinned.id]?.metadataVersion).toBe(1);
        const retainedRow = storage.getState().sessionListRowsByServerId[serverId]?.[pinned.id];
        expect(retainedRow).toBeDefined();
        batches.length = 0;
        for (let refreshIndex = 0; refreshIndex < 3; refreshIndex++) {
            await sync.refreshSessions({ awaitSessionListHydration: true });
            expect(storage.getState().sessionListRowsByServerId[serverId]?.[pinned.id]).toBe(retainedRow);
        }
        expect(batches).toEqual([]);
        pinned = createPlainSessionCurrentProjectionRecordFixture({ id: pinned.id, seq: 2, updatedAt: 2,
            metadataVersion: 2, metadata: { path: '/pin-updated', host: 'home' } });
        const { retainVisibleSessionListSurfaces } = await import('./domains/session/sessionSurfaceVisibility');
        const release = retainVisibleSessionListSurfaces([{ serverId, sessionId: pinned.id }]);
        try {
            await sync.consumeSessionRealtimeUpdateForHome({ serverId, credentials: account.credentials,
                encryption: null, isCurrent: () => true,
                update: { id: 'off-page-pin-revision', seq: 2, createdAt: 2, body: { t: 'update-session', id: pinned.id,
                    metadataLayoutVersion: 1, metadataDocument: 'omitted', metadataVersion: 2 } },
            });
            await waitForHomeGovernance(() => {
                expect(storage.getState().sessionListRowsByServerId[serverId]?.[pinned.id]?.metadata?.path).toBe('/pin-updated');
            });
            expect(batches).toEqual([[pinned.id]]);
        } finally {
            release();
        }
    });
});

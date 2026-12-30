// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, type SyncAccountChangeWakeSchedulingHarness, accountChangeWake, changesResponse, configureNextTestSocket, jsonResponse, restoreTestAccount, sockets, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, buildProjectAccountRowPhysicalKeyV1, ProjectAccountRowChangeHintV1Schema, ProjectAccountRowReadRequestV1Schema, type ProjectAccountRowListResponseV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { configureConnectedServerSocketBoundaryWithoutInitialCurrentness } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import type { Socket } from 'socket.io-client';

describe('sync AccountChange catch-up projection · Project rows', () => {
    it('hydrates Projects over HTTP when a connected Home does not publish an initial Account snapshot', async () => {
        let socket: Socket | undefined;
        let connectedCurrentnessReads = 0;
        let listReads = 0;
        configureNextTestSocket(current => {
            socket = current;
            configureConnectedServerSocketBoundaryWithoutInitialCurrentness(current);
        });
        await restoreTestAccount({ connectedSocket: true,
            credentials: { token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true }) },
            physicalRequest: url => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption/currentness') {
                    if (socket?.connected) connectedCurrentnessReads++;
                    return Promise.resolve(jsonResponse(createPlainAccountEncryptionCurrentnessFixture()));
                }
                if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
                    listReads++;
                    return Promise.resolve(jsonResponse(createPlainProjectAccountRowListFixture()));
                }
                return undefined;
            },
        });
        const { storage } = await import('./domains/state/storage');
        await waitForHomeGovernance(() => expect(storage.getState().projectAccountRows?.status).toBe('ready'));
        expect(socket?.connected).toBe(true);
        expect(connectedCurrentnessReads).toBeGreaterThan(0);
        expect(listReads).toBe(1);
        expect(storage.getState().projectAccountRows?.workspaceRefs).toEqual([]);
    });

    it.each([503, 500])('keeps the cursor below failed exact Project reads and recovers the page (%s)', async status => {
        let failExactReads = false;
        let listReads = 0;
        let exactReads = 0;
        let census = createPlainProjectAccountRowListFixture();
        const heldRead = createDeferred<Response>();
        await restoreTestAccount({ physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
                listReads++;
                return Promise.resolve(jsonResponse(census));
            }
            if (path !== `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) return undefined;
            exactReads++;
            if (failExactReads) return heldRead.promise.then(response => response.clone());
            const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const row = census.rows.find(row => buildProjectAccountRowPhysicalKeyV1(row.key) === buildProjectAccountRowPhysicalKeyV1(key));
            return Promise.resolve(jsonResponse(row ? { status: 'present', row } : { status: 'absent' }));
        } });
        await syncRuntime!.refreshProjectAccountRows();
        const runtime = syncRuntime! as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Project Account scope');
        const changes: ApiChangeEntry[] = Array.from({ length: 8 }, (_, index) => {
            const key = { kind: 'workspace-ref' as const, serverId: scope.serverId, id: `failed-project-${index}` };
            return { cursor: index + 2, changedAt: 1, kind: 'account', entityId: buildProjectAccountRowPhysicalKeyV1(key),
                hint: ProjectAccountRowChangeHintV1Schema.parse({ projectAccountRow: true, key, revision: 1 }) };
        });
        changesResponse.mockResolvedValue({ changes: [], nextCursor: 9 }).mockResolvedValueOnce({
            changes: [{ cursor: 1, changedAt: 1, kind: 'account', entityId: 'self', hint: { profileVersion: 1 } }, ...changes], nextCursor: 9,
        });
        listReads = 0;
        failExactReads = true;
        await runtime.handleUpdate(accountChangeWake('project-failed-page'));
        await waitForHomeGovernance(() => expect(exactReads).toBe(8));
        expect(Number(runtime.changesCursor)).toBeLessThan(2);
        heldRead.resolve(Response.json({ error: 'unavailable' }, { status }));
        await runtime.resumeInFlight;
        expect(runtime.changesCursor).toBe('1');
        const { storage } = await import('./domains/state/storage');
        expect(storage.getState().projectAccountRows?.workspaceRefs ?? []).toHaveLength(0);
        expect(listReads).toBe(0);

        census = createPlainProjectAccountRowListFixture({ workspaceRefs: changes.map((_, index) => ({
            id: `failed-project-${index}`, serverId: scope.serverId, machineId: 'machine',
            rootPath: `/recovered-${index}`, createdAtMs: 1, label: 'Recovered',
        })) });
        changesResponse.mockResolvedValueOnce({ changes, nextCursor: 9 });
        failExactReads = false;
        listReads = 0;
        await runtime.handleUpdate(accountChangeWake('project-recovered-page'));
        await runtime.resumeInFlight;
        expect(storage.getState().projectAccountRows?.workspaceRefs).toHaveLength(8);
        expect(storage.getState().projectAccountRows?.workspaceRefs.every(ref => ref.label === 'Recovered')).toBe(true);
        expect(runtime.changesCursor).toBe('9');
        expect(listReads).toBe(status === 500 ? 1 : 0);
        expect(exactReads).toBe(16);
    });

    it('reads one complete Project census on initial load and catches up only the changed Project row on reconnect', async () => {
        let listReads = 0;
        let exactReads = 0;
        let census = createPlainProjectAccountRowListFixture();
        await restoreTestAccount({ physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
                listReads++;
                return Promise.resolve(jsonResponse(census));
            }
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
                exactReads++;
                const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (census.status !== 'listed') throw new Error('Expected listed Project fixture');
                const row = census.rows.find(row => buildProjectAccountRowPhysicalKeyV1(row.key) === buildProjectAccountRowPhysicalKeyV1(key));
                return Promise.resolve(jsonResponse(row ? { status: 'present', row } : { status: 'absent' }));
            }
            return undefined;
        } });
        const runtime = syncRuntime! as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Project Account scope');
        await waitForHomeGovernance(() => expect(storage.getState().projectAccountRows?.status).toBe('ready'));
        expect(listReads).toBe(1);
        const socket = sockets.at(-1);
        if (!socket) throw new Error('Expected focused Account transport');
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        census = createPlainProjectAccountRowListFixture({ workspaceRefs: [{ id: 'reconnected-project',
            serverId: scope.serverId, machineId: 'machine', rootPath: '/reconnected', createdAtMs: 1, label: 'Recovered' }] });
        if (census.status !== 'listed') throw new Error('Expected listed Project fixture');
        const row = census.rows.find(row => row.key.kind === 'workspace-ref');
        if (!row) throw new Error('Expected changed Workspace Ref');
        changesResponse.mockResolvedValue({ changes: [], nextCursor: 1 }).mockResolvedValueOnce({
            changes: [{ cursor: 1, changedAt: 1, kind: 'account', entityId: buildProjectAccountRowPhysicalKeyV1(row.key),
                hint: ProjectAccountRowChangeHintV1Schema.parse({ projectAccountRow: true, key: row.key, revision: row.revision }) }],
            nextCursor: 1,
        });
        listReads = 0;
        socket.connected = false;
        for (const listener of socket.listeners('disconnect')) listener('transport close');
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        await runtime.resumeInFlight;
        expect(listReads).toBe(0);
        expect(storage.getState().projectAccountRows?.workspaceRefs).toMatchObject([{ id: 'reconnected-project', label: 'Recovered' }]);
        await runtime.resumeSync('changes-catch-up');
        await runtime.resumeSync('changes-catch-up');
        expect(listReads).toBe(0);
        expect(exactReads).toBe(1);
        await runtime.resumeSync('manual');
        expect(listReads).toBe(1);
    });

    it('materializes a post-base Project census before checkpointing cursor-gap repair', async () => {
        const oldReadStarted = createDeferred<void>();
        const releaseOldRead = createDeferred<void>();
        const releaseRepairRead = createDeferred<void>();
        let holdNextCensus = false;
        let gap = false;
        let baseCursor = 0;
        let capturedBase = 0;
        let oldSignal: AbortSignal | null | undefined;
        let repairLists = 0;
        let census = createPlainProjectAccountRowListFixture();
        const replayCursors: string[] = [];
        await restoreTestAccount({
            runtimeRequest(path, init) {
                return createEmptyAccountBootstrapHttpResponse(path, init) ?? undefined;
            },
            physicalRequest: (url, init) => {
                const request = new URL(url);
                if (request.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
                    const snapshot = census;
                    if (holdNextCensus) {
                        holdNextCensus = false;
                        oldSignal = init?.signal;
                        oldReadStarted.resolve();
                        return releaseOldRead.promise.then(() => jsonResponse(snapshot));
                    }
                    if (baseCursor > 0) {
                        repairLists++;
                        return releaseRepairRead.promise.then(() => jsonResponse(snapshot));
                    }
                    return Promise.resolve(jsonResponse(snapshot));
                }
                if (request.pathname === '/v2/cursor') {
                    capturedBase = baseCursor;
                    return Promise.resolve(jsonResponse({ cursor: baseCursor, changesFloor: baseCursor }));
                }
                if (request.pathname === '/v2/changes' && baseCursor > 0) {
                    if (gap) {
                        gap = false;
                        return Promise.resolve(Response.json({ error: 'cursor-gone', currentCursor: baseCursor }, { status: 410 }));
                    }
                    replayCursors.push(request.searchParams.get('after') ?? '');
                    return Promise.resolve(jsonResponse({ changes: [], nextCursor: baseCursor }));
                }
                return undefined;
            },
        });
        const sync = syncRuntime!;
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { storage } = await import('./domains/state/storage');
        const { loadChangesCursor } = await import('./domains/state/persistence');
        await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        expect(runtime.changesCursor).toBe('0');
        const cursorScope = runtime.getChangesCursorScope();
        if (!cursorScope) throw new Error('Expected the Account checkpoint scope');
        const persistedBeforeRepair = loadChangesCursor(cursorScope);
        const scope = storage.getState().projectAccountRows?.scope;
        if (!scope) throw new Error('Expected the applied Project Account scope');

        holdNextCensus = true;
        const older = sync.refreshProjectAccountRows().catch(() => undefined);
        await oldReadStarted.promise;
        // A second client writes after the ordinary list took its snapshot and
        // before reconnect asks the server for the new base cursor.
        census = createPlainProjectAccountRowListFixture({ workspaceRefs: [{ id: 'gap-project',
            serverId: scope.serverId, machineId: 'machine', rootPath: '/during-gap', createdAtMs: 1, label: 'During gap' }] });
        baseCursor = 8;
        gap = true;
        const repair = runtime.resumeSync('socket-reconnect');
        void repair.catch(() => undefined);
        try {
            await vi.waitFor(() => expect(repairLists).toBe(1));
            expect(capturedBase).toBe(8);
            expect(oldSignal?.aborted).toBe(true);
            expect(runtime.changesCursor).toBe('0');
            expect(loadChangesCursor(cursorScope)).toBe(persistedBeforeRepair);
            expect(replayCursors).toEqual([]);
            releaseRepairRead.resolve();
            await repair;
            expect(runtime.changesCursor).toBe('8');
            expect(loadChangesCursor(cursorScope)).toBe('8');
            expect(replayCursors).toEqual(['8']);
            expect(storage.getState().projectAccountRows?.workspaceRefs).toMatchObject([{ id: 'gap-project' }]);
        } finally {
            releaseOldRead.resolve();
            releaseRepairRead.resolve();
            await Promise.allSettled([older, repair]);
        }
        expect(storage.getState().projectAccountRows?.status).toBe('ready');
        expect(storage.getState().projectAccountRows?.workspaceRefs).toMatchObject([{ id: 'gap-project' }]);
    });

    it.each(['default', 1, 8] as const)('reads only hinted Project rows through Sync (concurrency: %s)', async concurrency => {
        if (concurrency !== 'default') {
            vi.stubEnv('EXPO_PUBLIC_HAPPIER_SYNC_TUNING_JSON', JSON.stringify({ resumeConcurrencyLimit: concurrency }));
        }
        let listReads = 0;
        const exactReads: string[] = [];
        let census: ProjectAccountRowListResponseV1 = createPlainProjectAccountRowListFixture();
        // Only HTTP is replaced: socket admission, Sync, planner/applier, row
        // opening and the consumer's actual store remain real.
        await restoreTestAccount({ physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
                listReads++;
                return Promise.resolve(jsonResponse(census));
            }
            if (path !== `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) return undefined;
            const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
            exactReads.push(buildProjectAccountRowPhysicalKeyV1(key));
            if (census.status !== 'listed') throw new Error('Expected listed Project fixture');
            const row = census.rows.find(row => buildProjectAccountRowPhysicalKeyV1(row.key) === buildProjectAccountRowPhysicalKeyV1(key));
            return Promise.resolve(jsonResponse(!row ? { status: 'absent' } : row.content === null
                ? { status: 'deleted', revision: row.revision } : { status: 'present', row }));
        } });
        const sync = syncRuntime!;
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Project Account scope');
        const refs = Array.from({ length: 8 }, (_, index) => ({ id: `project-page-${index}`,
            serverId: scope.serverId, machineId: 'machine', rootPath: `/repo-${index}`,
            projectKey: `project-${index}`, createdAtMs: 1, label: 'Before' }));
        census = createPlainProjectAccountRowListFixture({ workspaceRefs: refs.slice(0, 2) });
        await sync.refreshProjectAccountRows();
        expect(storage.getState().projectAccountRows?.workspaceRefs).toHaveLength(2);
        expect(listReads).toBeGreaterThan(0);

        const listed = createPlainProjectAccountRowListFixture({ workspaceRefs: refs
            .filter((_, index) => index !== 1)
            .map(ref => ({ ...ref, label: ref.id === refs[0]!.id ? 'After' : 'Added' })) });
        if (listed.status !== 'listed') throw new Error('Expected listed Project fixture');
        const deletedKey = { kind: 'workspace-ref' as const, serverId: scope.serverId, id: refs[1]!.id };
        census = { ...listed, rows: [...listed.rows.map(row => row.key.kind === 'workspace-ref' && row.key.id === refs[0]!.id
            ? { ...row, revision: 1 } : row), { key: deletedKey, revision: 1, content: null }] };
        const changes: ApiChangeEntry[] = census.rows.filter(row => row.key.kind === 'workspace-ref').map((row, index) => ({
            cursor: index + 1, changedAt: 1, kind: 'account', entityId: buildProjectAccountRowPhysicalKeyV1(row.key),
            hint: ProjectAccountRowChangeHintV1Schema.parse({ projectAccountRow: true, key: row.key, revision: row.revision }),
        }));
        expect(changes).toHaveLength(8);
        changesResponse.mockResolvedValue({ changes: [], nextCursor: 8 })
            .mockResolvedValueOnce({ changes, nextCursor: 8 });
        listReads = 0;
        await runtime.handleUpdate(accountChangeWake('project-first-page'));
        await runtime.resumeInFlight;
        const firstPageListReads = listReads;
        const materialized = storage.getState().projectAccountRows;
        expect(materialized?.workspaceRefs).toHaveLength(7);
        expect(materialized?.workspaceRefs.find(ref => ref.id === refs[0]!.id)?.label).toBe('After');
        expect(materialized?.workspaceRefs.some(ref => ref.id === refs[1]!.id)).toBe(false);
        expect(materialized?.workspaceRefs.find(ref => ref.id === refs[7]!.id)?.label).toBe('Added');
        expect(materialized?.revisionsByPhysicalKey[buildProjectAccountRowPhysicalKeyV1(deletedKey)]).toBe(1);
        expect(runtime.changesCursor).toBe('8');

        const laterKey = { kind: 'workspace-ref' as const, serverId: scope.serverId, id: refs[0]!.id };
        census = { ...census, rows: census.rows.map(row => buildProjectAccountRowPhysicalKeyV1(row.key) === buildProjectAccountRowPhysicalKeyV1(laterKey)
            ? { key: laterKey, revision: 2, content: { t: 'plain', v: { key: laterKey, value: { ...refs[0]!, label: 'Later' } } } }
            : row) };
        changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 9, changedAt: 2, kind: 'account',
            entityId: buildProjectAccountRowPhysicalKeyV1(laterKey), hint: ProjectAccountRowChangeHintV1Schema.parse({
                projectAccountRow: true, key: laterKey, revision: 2 }) }], nextCursor: 9 });
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const unrelatedWakes: unknown[] = [];
        const stop = subscribeHomeAccountChange(event => unrelatedWakes.push(event),
            { serverIds: [scope.serverId], includeCatchUpPending: true });
        const projectLabels: Array<string | undefined> = [];
        const stopProject = subscribeHomeAccountChange(() => {
            projectLabels.push(storage.getState().projectAccountRows?.workspaceRefs.find(ref => ref.id === refs[0]!.id)?.label);
        }, { serverIds: [scope.serverId], projectAccountRows: true });
        listReads = 0;
        changesResponse.mockClear();
        try {
            await runtime.handleUpdate({ ...accountChangeWake('project-later-page'), body: {
                t: 'account-change', changeKinds: ['account'], entityIds: [buildProjectAccountRowPhysicalKeyV1(laterKey)],
            } });
            await runtime.resumeInFlight;
            expect(changesResponse).toHaveBeenCalledTimes(1);
            expect(unrelatedWakes).toEqual([]);
            expect(projectLabels).toEqual(['Later']);
        } finally { stopProject(); stop(); }
        expect(storage.getState().projectAccountRows?.workspaceRefs.find(ref => ref.id === refs[0]!.id)?.label).toBe('Later');
        expect(runtime.changesCursor).toBe('9');
        expect(listReads).toBe(0);
        expect(firstPageListReads).toBe(0);
        expect(exactReads).toHaveLength(9);
        expect(new Set(exactReads.slice(0, 8))).toEqual(new Set(changes.map(change => change.entityId)));
        expect(exactReads[8]).toBe(buildProjectAccountRowPhysicalKeyV1(laterKey));
    });
});

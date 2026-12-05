// Load the Account fixture before modules that depend on its platform boundaries.
import { type SyncAccountChangeWakeSchedulingHarness, account, changesResponse, domainHttp, jsonResponse, prepareAccountChangeWakeSchedulingHarness, restoreTestAccount, sockets, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import type { InvalidateSync } from '@/utils/sessions/sync';

describe('sync AccountChange catch-up projection · Session list hydration', () => {
    it.each(['completed', 'pending-http'] as const)('retains a server-newer offscreen exact projection across an older omitted snapshot (%s)', async phase => {
        const id = `offscreen-newer-${phase}`;
        const snapshotRequested = createDeferred<void>();
        const snapshotResponse = createDeferred<Response>();
        const detailRequested = createDeferred<void>();
        const detailResponse = createDeferred<Response>();
        let holdSnapshot = false;
        let holdDetail = false;
        let detailCursor = 10;
        let detailReads = 0;
        const rowAt = (cursor: number) => createPlainSessionByIdResponseFixture(createSessionFixture({
            id, seq: cursor, updatedAt: cursor,
            access: { ...createSessionAccessFixture('view'), sources: [{ kind: 'direct', shareId: `share-${id}` }] },
        })).session;
        await restoreTestAccount({ connectedSocket: true, physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (holdSnapshot && path === '/v2/sessions') {
                snapshotRequested.resolve();
                return snapshotResponse.promise;
            }
            if (holdDetail && path === '/v2/sessions/read-batch') {
                const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (input.sessionIds.includes(id)) {
                    detailReads += 1;
                    detailRequested.resolve();
                    return detailResponse.promise;
                }
            }
            return undefined;
        }, runtimeRequest: path => {
            const row = rowAt(detailCursor);
            if (path === `/v2/sessions/${id}`) {
                detailReads += 1;
                return jsonResponse({ session: row, observationCursor: detailCursor });
            }
            if (path === '/v2/sessions') return jsonResponse({ sessions: [row], nextCursor: null, hasNext: false, observationCursor: 10 });
            return undefined;
        } });
        const { sync } = await import('./sync');
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope()!;
        await expect(sync.ensureSessionVisibleForMessageRoute(id, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
        await sync.refreshSessions({ awaitSessionListHydration: true });
        expect(storage.getState().ordinarySessionListMembershipByServerId[scope.serverId]).toContain(id);
        holdSnapshot = true;
        const snapshot = sync.refreshSessions({ awaitSessionListHydration: true });
        await snapshotRequested.promise;
        detailCursor = 21;
        holdDetail = phase === 'pending-http';
        changesResponse.mockResolvedValueOnce({ changes: [{ kind: 'session', entityId: id, cursor: 21, changedAt: 21,
            hint: { pendingExecutionRunIds: [] } }], nextCursor: 21 });
        const socket = sockets.findLast(candidate => candidate.listenersAny().length > 0)!;
        for (const listener of socket.listenersAny()) listener('update', { id: `offscreen-wake-${phase}`, seq: 21, createdAt: 21,
            body: { t: 'account-change', changeKinds: ['session'], entityIds: [id] } });
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness;
        try {
            if (phase === 'pending-http') await detailRequested.promise;
            else await waitForHomeGovernance(() => expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.[id]?.seq).toBe(21));
            snapshotResponse.resolve(jsonResponse({ sessions: [], nextCursor: null, hasNext: false, observationCursor: 20 }));
            await snapshot;
            detailResponse.resolve(jsonResponse({ results: [{ sessionId: id, detail: { status: 200, body: {
                session: rowAt(21), observationCursor: 21,
            } } }] }));
            await runtime.resumeInFlight;
            expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.[id]?.seq).toBe(21);
            if (phase === 'completed') expect(storage.getState().sessions[id]).toBeDefined();
            expect(detailReads).toBe(2);
        } finally {
            snapshotResponse.resolve(jsonResponse({ sessions: [], nextCursor: null, hasNext: false, observationCursor: 20 }));
            detailResponse.resolve(jsonResponse({ results: [{ sessionId: id, detail: { status: 200, body: {
                session: rowAt(21), observationCursor: 21,
            } } }] }));
            await Promise.allSettled([snapshot, runtime.resumeInFlight]);
        }
    });

    it('yields a superseded ordinary Session snapshot failure without replacing the next ready observation or shown content', async () => {
        const started = createDeferred<void>();
        const release = createDeferred<void>();
        let listReads = 0;
        const row = createPlainSessionCurrentProjectionRecordFixture({ id: 'snapshot-supersession' });
        await restoreTestAccount({ runtimeRequest: path => {
            if (path === '/v2/sessions') {
                listReads++;
                if (listReads === 2) {
                    started.resolve();
                    return release.promise.then(() => Response.json({}, { status: 400 }));
                }
                return jsonResponse({ sessions: [createCompactSessionListRowFixture(row)], nextCursor: null, hasNext: false });
            }
            return path === `/v2/sessions/${row.id}` ? jsonResponse({ session: row }) : undefined;
        } });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const sync = syncRuntime;
        const serverId = account.serverId;
        const { storage } = await import('./domains/state/storage');
        await sync.refreshSessions({ awaitSessionListHydration: true });
        await sync.ensureSessionVisibleForMessageRoute(row.id, { serverId, hydrateMessages: false });
        const shown = storage.getState().sessions[row.id];
        expect(shown).toBeDefined();
        const first = sync.refreshSessions({ awaitSessionListHydration: true }).then(() => 'yielded', () => 'failed');
        try {
            await started.promise;
            sync.invalidateSessionListSnapshot(serverId);
            await (sync as unknown as { sessionsSync: Pick<InvalidateSync, 'awaitQueue'> }).sessionsSync.awaitQueue();
            expect(storage.getState().concurrentSessionListCacheByServerId[serverId]?.listObservation?.phase).toBe('ready');
            expect(storage.getState().sessions[row.id]).toBe(shown);
            release.resolve();
            await expect(first).resolves.toBe('yielded');
            expect(storage.getState().concurrentSessionListCacheByServerId[serverId]?.listObservation?.phase).toBe('ready');
            expect(storage.getState().sessions[row.id]).toBe(shown);
        } finally { release.resolve(); await first; }
    });

    it.each(['superseded', 'current-failure'] as const)(
        'settles required hydration across a Session access change (%s)', async outcome => {
        const id = 'access-change-hydration';
        const release = createDeferred<void>();
        let hold = false;
        let held = false;
        let hydrationHasStarted = () => false;
        const rowAt = (version: number) => createPlainSessionCurrentProjectionRecordFixture({
            id, seq: version, metadataVersion: version, updatedAt: version,
        });
        await restoreTestAccount({ physicalRequest: (url) => {
            if (!hold || new URL(url).pathname !== '/v1/account/encryption/currentness') return undefined;
            if (!hydrationHasStarted()) return undefined;
            held = true;
            return release.promise.then(() => outcome === 'current-failure' ? Response.json({ error: 'unavailable' }, { status: 503 })
                : jsonResponse({ mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } }));
        }, runtimeRequest: path => {
            if (path === '/v2/sessions') return jsonResponse({ sessions: [createCompactSessionListRowFixture(rowAt(2))],
                nextCursor: null, hasNext: false, observationCursor: 2 });
            return path === `/v2/sessions/${id}` ? jsonResponse({ session: rowAt(hold ? 1 : 2), observationCursor: hold ? 1 : 2 }) : undefined;
        } });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const sync = syncRuntime;
        const serverId = account.serverId;
        const { storage } = await import('./domains/state/storage');
        await (sync as unknown as { refreshSessionListRowProjection(serverId: string, sessionId: string): Promise<void> })
            .refreshSessionListRowProjection(serverId, id);
        expect(storage.getState().sessions[id]).toBeUndefined();
        expect(storage.getState().sessionListRowsByServerId[serverId]?.[id]?.metadataVersion).toBe(2);
        const { syncPerformanceTelemetry: telemetry } = await import('./runtime/syncPerformanceTelemetry');
        telemetry.configure({ enabled: true });
        telemetry.reset();
        hydrationHasStarted = () => telemetry.snapshot().events.some(event => event.name === 'sync.sessions.snapshot.hydrationPriority');
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        hold = true;
        const first = (sync as unknown as {
            fetchSessions(options: { awaitSessionListHydration: true; requiredHydrationSessionIds: string[] }): Promise<unknown>;
        }).fetchSessions({ awaitSessionListHydration: true, requiredHydrationSessionIds: [id] });
        const firstOutcome = first.then(() => 'settled', error => error);
        try {
            await expect.poll(() => held).toBe(true);
            if (outcome === 'superseded') {
                await (sync as unknown as SyncAccountChangeWakeSchedulingHarness).handleUpdate({
                    id: 'access-change-revoke', seq: 3, createdAt: 3,
                    body: { t: 'session-share-revoked', sessionId: 'another-shared-session' },
                });
            }
            hold = false;
            release.resolve();
            const result = await firstOutcome;
            await (sync as unknown as { sessionsSync: Pick<InvalidateSync, 'awaitQueue'> }).sessionsSync.awaitQueue();
            await expect.poll(() => telemetry.snapshot().events.some(event => event.name === 'sync.sessions.snapshot.backgroundHydration')).toBe(true);
            if (outcome !== 'superseded') {
                await expect.poll(() => errors.mock.calls.filter(call => call[0] === '[sessionsSnapshot] Background hydration failed').length).toBe(1);
            }
            const backgroundErrors = errors.mock.calls.filter(call => call[0] === '[sessionsSnapshot] Background hydration failed');
            if (outcome === 'superseded') {
                expect(result).toBe('settled');
                expect(backgroundErrors).toEqual([]);
                expect(storage.getState().sessionListRowsByServerId[serverId]?.[id]?.metadataVersion).toBe(2);
                expect(storage.getState().concurrentSessionListCacheByServerId[serverId]?.listObservation?.phase).toBe('ready');
            } else {
                expect(backgroundErrors[0]?.[1]).toMatchObject({ code: 'account-encryption-currentness-unavailable', status: 503 });
                expect(result).toBe(backgroundErrors[0]?.[1]);
                expect(storage.getState().concurrentSessionListCacheByServerId[serverId]?.listObservation?.phase).toBe('error');
            }
        } finally {
            hold = false;
            release.resolve();
            await firstOutcome;
            telemetry.configure({ enabled: false });
        }
    });

    it('publishes concurrent exact Session list projections as one store update without a publication timer', async () => {
        const ids = Array.from({ length: 6 }, (_, index) => `publication-projection-${index}`);
        const responses = createDeferred<void>();
        const requested = createDeferred<void>();
        const physical: Array<{ path: string; ids: readonly string[] }> = [];
        let directGets = 0;
        await restoreTestAccount({ physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (ids.some(id => path === `/v2/sessions/${id}`)) directGets++;
            if (path !== '/v2/sessions/read-batch') return undefined;
            const input = JSON.parse(String(init?.body));
            if (!input.sessionIds.some((id: string) => ids.includes(id))) return undefined;
            physical.push({ path, ids: input.sessionIds });
            requested.resolve();
            return responses.promise.then(() => jsonResponse({ results: input.sessionIds.map((id: string) => ({
                sessionId: id, detail: { status: 200, body: { session: createPlainSessionCurrentProjectionRecordFixture({ id }) } },
            })) }));
        } });
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness & {
            refreshSessionListRowProjection(serverId: string, sessionId: string): Promise<void>;
        };
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Account scope');
        let publications = 0;
        const unsubscribe = storage.subscribe((next, previous) => {
            if (next.sessionListRowsByServerId[scope.serverId] !== previous.sessionListRowsByServerId[scope.serverId]) publications++;
        });
        const reads = ids.map(async id => {
            await runtime.refreshSessionListRowProjection(scope.serverId, id);
            expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.[id]).toBeDefined();
        });
        let publicationTimersFrozen = false;
        try {
            await requested.promise;
            expect(physical).toEqual([{ path: '/v2/sessions/read-batch', ids }]);
            expect(directGets).toBe(0);
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            publicationTimersFrozen = true;
            responses.resolve();
            // Settle real HTTP/currentness admission with publication timers
            // frozen. A timer-owned publication could not complete these reads.
            await Promise.all(reads);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(publications).toBe(1);
            await vi.runAllTimersAsync();
            await Promise.all(reads);
            expect(publications).toBe(1);
            for (const id of ids) expect(storage.getState().sessions[id]).toBeUndefined();
        } finally {
            responses.resolve();
            if (publicationTimersFrozen) await vi.runAllTimersAsync();
            await Promise.allSettled(reads);
            vi.useRealTimers();
            unsubscribe();
        }
    });

    it.each(['scope', 'account', 'same-home-retirement', 'other-home-retirement'] as const)(
        'rechecks exact Session list projection publication after %s', async change => {
        const started = createDeferred<void>();
        const response = createDeferred<Response>();
        let holdCurrentness = false;
        await restoreTestAccount({ physicalRequest: (url) => {
            if (!holdCurrentness || new URL(url).pathname !== '/v1/account/encryption/currentness') return undefined;
            started.resolve();
            return response.promise;
        } });
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness & {
            refreshSessionListRowProjection(serverId: string, sessionId: string): Promise<void>;
        };
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Account scope');
        const id = `projection-publication-${change}`;
        domainHttp.mockImplementation(async ({ url }) => new URL(url).pathname === `/v2/sessions/${id}`
            ? jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id }) })
            : Response.json({}, { status: 404 }));
        const { invalidateAccountEncryptionModeCache } = await import('./api/account/apiAccountEncryptionMode');
        invalidateAccountEncryptionModeCache({ serverId: scope.serverId, reason: 'scope-reset' });
        holdCurrentness = true;
        const read = runtime.refreshSessionListRowProjection(scope.serverId, id).then(() => 'completed', () => 'refused');
        try {
            // Hold the real fresh-witness HTTP boundary. Scope/access retirement
            // must still fence the materialized row when that admission resumes.
            await started.promise;
            if (change === 'scope') runtime.disconnectServer();
            else if (change === 'account') {
                invalidateAccountEncryptionModeCache({ serverId: scope.serverId, reason: 'scope-reset' });
            }
            else storage.getState().deleteSession(id, change === 'same-home-retirement' ? scope.serverId : 'another-home');
            response.resolve(jsonResponse({ mode: 'plain', version: 1, updatedAt: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
            }));
            // A retired caller yields to its replacement without applying a row.
            // Account identity and same-Home access retirement still reject.
            expect(await read).toBe(change === 'other-home-retirement' || change === 'scope' ? 'completed' : 'refused');
            expect(Boolean(storage.getState().sessionListRowsByServerId[scope.serverId]?.[id]))
                .toBe(change === 'other-home-retirement');
        } finally {
            response.resolve(jsonResponse({ mode: 'plain', version: 1, updatedAt: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null,
            }));
            await read;
        }
    });

    it('publishes a ready exact Session list projection while another read remains pending', async () => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness() as SyncAccountChangeWakeSchedulingHarness & {
            refreshSessionListRowProjection(serverId: string, sessionId: string): Promise<void>;
        };
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Account scope');
        const releaseSlow = createDeferred<void>();
        let slowStarted = false;
        domainHttp.mockImplementation(async ({ url }) => {
            const id = new URL(url).pathname.split('/').at(-1)!;
            if (id === 'projection-slow') { slowStarted = true; await releaseSlow.promise; }
            if (id === 'projection-slow' || id === 'projection-ready') return jsonResponse({
                session: createPlainSessionCurrentProjectionRecordFixture({ id }),
            });
            return Response.json({}, { status: 404 });
        });
        let slowSettled = false;
        const slow = runtime.refreshSessionListRowProjection(scope.serverId, 'projection-slow').then(() => { slowSettled = true; });
        try {
            await waitForHomeGovernance(() => expect(slowStarted).toBe(true));
            await runtime.refreshSessionListRowProjection(scope.serverId, 'projection-ready');
            expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.['projection-ready']).toBeDefined();
            expect(slowSettled).toBe(false);
            expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.['projection-slow']).toBeUndefined();
        } finally { releaseSlow.resolve(); await slow; }
    });
});

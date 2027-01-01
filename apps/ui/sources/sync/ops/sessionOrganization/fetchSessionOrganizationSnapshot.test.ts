import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

const mocks = vi.hoisted(() => ({
    serverFetch: vi.fn(),
}));

vi.mock('@/sync/http/client', () => ({
    serverFetch: mocks.serverFetch,
}));

const secret = new Uint8Array(32).fill(9);
const accountCredentials = { token: 'token-a', secret: encodeBase64(secret, 'base64url') };

function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('fetchAndApplySessionOrganizationSnapshot', () => {
    beforeEach(async () => {
        mocks.serverFetch.mockReset();
        mocks.serverFetch.mockImplementation(async (path: string) => {
            expect(path).toBe('/v1/account/encryption/currentness');
            return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
        });
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        getStorage().getState().clearSessionOrganizationForServer('server-a');
    });

    it.each(['parent', null] as const)('reconciles an assignment after a remote folder deletion into %s', async destination => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { planSyncActionsFromChanges } = await import('@/sync/runtime/orchestration/changesPlanner');
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
        const state = getStorage().getState();
        state.applySessionFolderAssignments('server-a', [{ sessionId: 'refiled', folderId: 'deleted' }]);
        // The three account changes emitted by markSessionOrganizationFolderDeleteChanged.
        const { sessionOrganization: planned } = planSyncActionsFromChanges([
            { kind: 'account', cursor: 1, changedAt: 1, entityId: 'session-organization-folders',
                hint: { sessionOrganization: true, scope: 'folders', folderIds: ['deleted'] } },
            { kind: 'account', cursor: 2, changedAt: 1, entityId: 'session-folder-assignments',
                hint: { sessionFolderAssignments: true, sessionOrganization: true, scope: 'folderAssignments',
                    folderIds: ['deleted'], toFolderId: destination } },
            { kind: 'account', cursor: 3, changedAt: 1, entityId: 'session-organization',
                hint: { sessionOrganization: true, scope: 'folderAssignments', folderIds: ['deleted'],
                    scopeKeys: [destination ?? 'root'] } },
        ]);
        if (planned?.mode !== 'snapshot') throw new Error('Deletion did not plan an organization snapshot');
        mocks.serverFetch.mockImplementation(async (path: string) => {
            const folderIds = new URL(path, 'https://home.test').searchParams.get('folderIds')?.split(',') ?? [];
            return jsonResponse({ snapshot: {
                schemaVersion: 1, version: 1, pins: [], folders: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
                folderAssignments: destination && folderIds.includes(destination)
                    ? [{ sessionId: 'refiled', folderId: destination }] : [],
            } });
        });
        await fetchAndApplySessionOrganizationSnapshot({ credentials: accountCredentials, serverId: 'server-a',
            request: { includeFolders: planned.includeFolders, includeTags: planned.includeTags, includeLabels: planned.includeLabels,
                assignmentSessionIds: planned.assignmentSessionIds, folderIds: planned.folderIds, tagIds: planned.tagIds,
                orderScopes: planned.orderScopes },
        });
        const assignment = getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey[
            buildSessionOrganizationSessionKey('server-a', 'refiled')];
        expect(assignment).toEqual({ sessionId: 'refiled', folderId: destination });
    });

    it('does not treat a missing-route compatibility snapshot as complete assignment evidence', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
        getStorage().getState().applySessionFolderAssignments('server-a', [{ sessionId: 'retained', folderId: 'prior' }]);
        mocks.serverFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Not found' }), {
            status: 404, headers: { 'Content-Type': 'application/json' },
        }));
        await fetchAndApplySessionOrganizationSnapshot({ credentials: accountCredentials,
            serverId: 'server-a', request: { includeAllFolderAssignments: true, assignmentSessionIds: ['retained', 'unknown'] } });
        expect(getStorage().getState().sessionOrganizationFolderAssignmentsCompleteByServerId['server-a']).not.toBe(true);
        expect(getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey[
            buildSessionOrganizationSessionKey('server-a', 'retained')]).toEqual({ sessionId: 'retained', folderId: 'prior' });
        expect(getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey[
            buildSessionOrganizationSessionKey('server-a', 'unknown')]).toBeUndefined();
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({ snapshot: {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [],
            tagAssignments: [], orderEntries: [], labels: [],
        } }));
        await fetchAndApplySessionOrganizationSnapshot({ credentials: accountCredentials,
            serverId: 'server-a', request: { includeAllFolderAssignments: true } });
        expect(getStorage().getState().sessionOrganizationFolderAssignmentsCompleteByServerId['server-a']).toBe(true);
    });

    it('splits a scoped read naming more Sessions than one snapshot admits into chunks and applies each', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
        const { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } = await import('@happier-dev/protocol/sessions/organization/constants');
        const sessionIds = Array.from({ length: SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS + 2 }, (_, index) => `s${index}`);
        const queries: URLSearchParams[] = [];
        mocks.serverFetch.mockImplementation(async (path: string) => {
            const query = new URL(path, 'https://home.test').searchParams;
            queries.push(query);
            const named = query.get('assignmentSessionIds')?.split(',') ?? [];
            return jsonResponse({ snapshot: {
                schemaVersion: 1, version: 1, pins: [], folders: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
                folderAssignments: named.map(sessionId => ({ sessionId, folderId: 'section' })),
            } });
        });

        await fetchAndApplySessionOrganizationSnapshot({ credentials: accountCredentials,
            serverId: 'server-a', request: { includeFolders: true, includeTags: false, includeLabels: false, assignmentSessionIds: sessionIds } });

        expect(queries.map(query => query.get('assignmentSessionIds')?.split(',').length))
            .toEqual([SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS, 2]);
        // Definitions are read once; later chunks carry only their Sessions.
        expect(queries.map(query => query.get('includeFolders'))).toEqual(['true', 'false']);
        for (const sessionId of [sessionIds[0]!, sessionIds.at(-1)!]) {
            expect(getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey[
                buildSessionOrganizationSessionKey('server-a', sessionId)]).toEqual({ sessionId, folderId: 'section' });
        }
    });

    it('reads one snapshot for concurrent boot callers of the same Account request, and again after a Home wake', async () => {
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        const { invalidateHomeAccountReadJoins } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        const serverId = (await upsertAndActivateServer({ serverUrl: 'https://organization-home.test', name: 'Home' })).id;
        const snapshot = { schemaVersion: 1, version: 3, pins: [], folders: [], folderAssignments: [], tags: [],
            tagAssignments: [], orderEntries: [], labels: [] };
        mocks.serverFetch.mockImplementation(async () => jsonResponse({ snapshot }));
        const credentials = accountCredentials;
        const request = { includeAllFolderAssignments: true };
        const received: string[] = [];
        const [sync, reminders] = await Promise.all(['sync', 'reminders'].map(caller => fetchAndApplySessionOrganizationSnapshot({
            credentials, serverId, request, onSnapshotReceived: () => received.push(caller) })));
        expect({ reads: mocks.serverFetch.mock.calls.length, sync: sync?.version, reminders: reminders?.version, received })
            .toEqual({ reads: 1, sync: 3, reminders: 3, received: ['sync', 'reminders'] });
        // A Home wake separates later demand from the incumbent read.
        let answer!: () => void;
        mocks.serverFetch.mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => { answer = resolve; });
            return jsonResponse({ snapshot });
        });
        const first = fetchAndApplySessionOrganizationSnapshot({ credentials, serverId, request });
        await vi.waitFor(() => expect(mocks.serverFetch).toHaveBeenCalledTimes(2));
        invalidateHomeAccountReadJoins(serverId);
        const later = fetchAndApplySessionOrganizationSnapshot({ credentials, serverId, request });
        await vi.waitFor(() => expect(mocks.serverFetch).toHaveBeenCalledTimes(3));
        answer();
        await Promise.all([first, later]);
        expect(mocks.serverFetch).toHaveBeenCalledTimes(3);
    });

    it('publishes the store only for snapshot content, not around each fetch', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { countStoreNotifications } = await import('@/dev/testkit/performance/counts');
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        const snapshot = { schemaVersion: 1, version: 7, pins: [], folders: [], folderAssignments: [], tags: [],
            tagAssignments: [], orderEntries: [], labels: [] };
        const credentials = accountCredentials;
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({ snapshot }));
        await fetchAndApplySessionOrganizationSnapshot({ credentials, serverId: 'server-a' });
        const notifications = countStoreNotifications(getStorage());
        try {
            mocks.serverFetch.mockResolvedValueOnce(jsonResponse({ snapshot }));
            await fetchAndApplySessionOrganizationSnapshot({ credentials, serverId: 'server-a' });
            mocks.serverFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'boom' }), {
                status: 500, headers: { 'Content-Type': 'application/json' },
            }));
            await expect(fetchAndApplySessionOrganizationSnapshot({ credentials, serverId: 'server-a' })).rejects.toThrow();
            expect(notifications.read()).toEqual([]);
        } finally {
            notifications.stop();
        }
    });

    it('opens encrypted display envelopes before applying snapshots', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { prepareSessionOrganizationDisplayEnvelope } = await import('./sessionOrganizationDisplayEnvelope');
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        const display = await prepareSessionOrganizationDisplayEnvelope({
            credentials: accountCredentials,
            value: { name: 'Encrypted folder' },
        });
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({
            snapshot: {
                schemaVersion: 1,
                version: 43,
                pins: [],
                folders: [{
                    folderId: 'folder-a',
                    folderKey: 'folder-a',
                    parentFolderId: null,
                    parentFolderKey: null,
                    sortKey: null,
                    display,
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 1,
                }],
                folderAssignments: [],
                tags: [],
                tagAssignments: [],
                orderEntries: [],
                labels: [],
            },
        }));

        await fetchAndApplySessionOrganizationSnapshot({
            credentials: accountCredentials,
            serverId: 'server-a',
            request: { includeFolders: true },
        });

        const { buildSessionOrganizationServerKey } = await import('@/sync/domains/session/organization');
        const folderKey = buildSessionOrganizationServerKey('server-a', 'folder-a');
        const folder = getStorage().getState().sessionOrganizationFoldersByFolderKey[folderKey];
        expect(folder?.display).toEqual(display);
        expect(folder?.displayState).toEqual({
            status: 'available',
            value: { name: 'Encrypted folder' },
        });
    });

    it('does not apply a snapshot if the scope is cancelled after display envelopes are opened', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { prepareSessionOrganizationDisplayEnvelope } = await import('./sessionOrganizationDisplayEnvelope');
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        const display = await prepareSessionOrganizationDisplayEnvelope({
            credentials: accountCredentials,
            value: { name: 'Stale folder' },
        });
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({
            snapshot: {
                schemaVersion: 1,
                version: 44,
                pins: [],
                folders: [{
                    folderId: 'folder-stale',
                    folderKey: 'folder-stale',
                    parentFolderId: null,
                    parentFolderKey: null,
                    sortKey: null,
                    display,
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 1,
                }],
                folderAssignments: [],
                tags: [],
                tagAssignments: [],
                orderEntries: [],
                labels: [],
            },
        }));
        let checks = 0;

        await fetchAndApplySessionOrganizationSnapshot({
            credentials: accountCredentials,
            serverId: 'server-a',
            request: { includeFolders: true },
            shouldContinue: () => {
                checks += 1;
                return checks === 1;
            },
        });

        expect(checks).toBeGreaterThanOrEqual(2);
        const { buildSessionOrganizationServerKey } = await import('@/sync/domains/session/organization');
        const folderKey = buildSessionOrganizationServerKey('server-a', 'folder-stale');
        expect(getStorage().getState().sessionOrganizationFoldersByFolderKey[folderKey]).toBeUndefined();
    });

    it.each([
        { blockedKind: 'session', tail: 'short' },
        { blockedKind: 'future-kind', tail: 'short' },
        { blockedKind: 'future-kind', tail: 'cursor-gone' },
    ] as const)(
        'refreshes later pins after a $blockedKind change with a $tail tail and checkpoints only handled changes',
        async ({ blockedKind, tail }) => {
            const { SessionOrganizationSnapshotResponseSchema } = await import('@happier-dev/protocol/sessions/organization/snapshot');
            const { createEmbedEncryption } = await import('@/embed/encryption/createEmbedEncryption');
            const { fetchChanges, fetchCurrentChangesCursor } = await import('@/sync/api/session/apiChanges');
            const { fetchAndApplySessionById } = await import('@/sync/engine/sessions/sessionById');
            const { applyPlannedChangeActions } = await import('@/sync/runtime/orchestration/changesApplier');
            const { runSocketReconnectCatchUpViaChanges } = await import('@/sync/runtime/orchestration/socketReconnectViaChanges');
            const { getStorage } = await import('@/sync/domains/state/storageStore');
            const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization');
            const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
            const credentials = accountCredentials;
            const frame = await createEmbedEncryption();
            const baseline = SessionOrganizationSnapshotResponseSchema.parse({ snapshot: {
                schemaVersion: 1, version: 1,
                pins: [
                    { sessionId: 'garden', sortKey: 'a', pinnedAt: 1, listPinned: false, railPinned: true },
                    { sessionId: 'reading', sortKey: 'b', pinnedAt: 2, listPinned: true, railPinned: true },
                ],
                folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
            } });
            getStorage().getState().applySessionOrganizationSnapshot('server-a', baseline.snapshot);
            const pageCursors: string[] = [];
            const checkpoints: string[] = [];
            const request = async (path: string): Promise<Response> => {
                const url = new URL(path, 'http://server-a.test');
                if (url.pathname === '/v2/changes') {
                    const after = url.searchParams.get('after') ?? '';
                    pageCursors.push(after);
                    if (after === '0') return jsonResponse({ nextCursor: 2, changes: [
                        { cursor: 1, kind: 'account', entityId: 'self', changedAt: 1, hint: { settingsVersion: 1 } },
                        { cursor: 2, kind: blockedKind, entityId: 'unavailable-session', changedAt: 2 },
                    ] });
                    if (after === '2' && tail === 'cursor-gone') return new Response(JSON.stringify({
                        error: 'cursor-gone', currentCursor: 4,
                    }), { status: 410 });
                    if (after === '2') return jsonResponse({ nextCursor: 3, changes: [{
                        cursor: 3, kind: 'account', entityId: 'session-organization', changedAt: 3,
                        hint: { sessionOrganization: true, scope: 'pins', sessionIds: ['garden', 'reading'] },
                    }] });
                    if (after === '4') return jsonResponse({ nextCursor: 4, changes: [] });
                }
                if (url.pathname === '/v2/cursor') return jsonResponse({ cursor: 4, changesFloor: 0 });
                if (url.pathname === '/v2/sessions/unavailable-session') {
                    // The real by-ID reader and change applier interpret this retryable HTTP failure.
                    return new Response('Unavailable', { status: 503 });
                }
                if (url.pathname === '/v2/session-organization') return jsonResponse({ snapshot: {
                    ...baseline.snapshot, version: 2,
                    pins: baseline.snapshot.pins.map(pin => ({ ...pin, sortKey: pin.sessionId === 'reading' ? 'a' : 'b' })),
                } });
                throw new Error(`Unexpected HTTP request: ${path}`);
            };
            try {
                const result = await runSocketReconnectCatchUpViaChanges({
                    credentials, accountId: 'account-a', afterCursor: '0', changesPageLimit: 2,
                    planContext: { isSessionListMember: () => true },
                    fetchChanges: params => fetchChanges({ ...params, request }),
                    fetchCurrentCursor: params => fetchCurrentChangesCursor({ ...params, request }),
                    checkpointCursor: cursor => { checkpoints.push(cursor); return true; },
                    applyPlanned: planned => applyPlannedChangeActions({
                        planned, credentials, isSessionMessagesLoaded: () => false,
                        invalidate: { sessionRows: async sessionIds => {
                            for (const sessionId of sessionIds) {
                                const refreshed = await fetchAndApplySessionById({
                                    sessionId, credentials, request, encryption: frame.encryption,
                                    sessionDataKeys: new Map(), applySessions: () => {}, log: { log: () => {} },
                                });
                                if (!refreshed.ok) throw new Error(refreshed.errorCode);
                            }
                        } },
                        refreshSessionOrganization: async plan => {
                            await fetchAndApplySessionOrganizationSnapshot({
                                credentials, serverId: 'server-a', requestAtEndpoint: request,
                                request: {
                                    includeFolders: plan.includeFolders, includeTags: plan.includeTags,
                                    includeLabels: plan.includeLabels, assignmentSessionIds: plan.assignmentSessionIds,
                                    folderIds: plan.folderIds, tagIds: plan.tagIds, orderScopes: plan.orderScopes,
                                },
                            });
                        },
                        invalidateMessagesForSession: async () => {}, invalidateScmStatusForSession: () => {},
                    }),
                    snapshotRefresh: async () => {
                        if (tail === 'short') throw new Error('A short tail needs no snapshot repair');
                        // An expired cursor is repaired from a fresh snapshot of the pins.
                        await fetchAndApplySessionOrganizationSnapshot({
                            credentials, serverId: 'server-a', requestAtEndpoint: request,
                        });
                        return { status: 'complete' };
                    },
                });

                const pins = getStorage().getState().sessionOrganizationPinsBySessionKey;
                expect(pins[buildSessionOrganizationSessionKey('server-a', 'reading')]).toMatchObject({
                    sortKey: 'a', listPinned: true, railPinned: true,
                });
                expect(pins[buildSessionOrganizationSessionKey('server-a', 'garden')]).toMatchObject({
                    sortKey: 'b', listPinned: false, railPinned: true,
                });
                const expected = blockedKind === 'session'
                    ? { pages: ['0', '2'], checkpoints: ['1'], cursor: '1' }
                    : tail === 'short'
                        ? { pages: ['0', '2'], checkpoints: ['2', '3'], cursor: '3' }
                        : { pages: ['0', '2', '4'], checkpoints: ['2', '4'], cursor: '4' };
                expect(pageCursors).toEqual(expected.pages);
                expect(checkpoints).toEqual(expected.checkpoints);
                expect(result).toEqual({ status: 'ok', nextCursor: expected.cursor, shouldPersistCursor: false });
            } finally {
                frame.dispose();
            }
        },
    );
});

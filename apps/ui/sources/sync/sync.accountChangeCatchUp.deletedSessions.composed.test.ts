import { ACCOUNT_ID, ACCOUNT_TOKEN, account, restoreTestAccount, syncRuntime, type SyncAccountChangeWakeSchedulingHarness } from './accountChangeCatchUpTestFixture';
import { describe, expect, it } from 'vitest';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionDataKeyFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

describe('Session deletion during Account catch-up', () => {
    it.each(['plain', 'e2ee'] as const)('retires open and list-only Sessions after reconnect for a %s Account', async (accountMode) => {
        const open = 'deleted-open';
        const listed = 'deleted-listed';
        const otherHomeCarrier = 'deleted-on-this-home';
        const retained = 'retained-session';
        const otherHome = 'other-home';
        let disconnected = false;
        const transcriptReadsAfterDelete: string[] = [];
        const changes = [open, listed, otherHomeCarrier].map((entityId, index) => ({
            cursor: index + 1, changedAt: index + 1, entityId, kind: 'session' as const,
            hint: { v: 1, lifecycle: 'deleted' },
        }));
        const { encodeBase64 } = await import('@/encryption/base64');
        const credentials = accountMode === 'e2ee' ? {
            token: ACCOUNT_TOKEN, secret: encodeBase64(new Uint8Array(32).fill(61)),
        } : { token: ACCOUNT_TOKEN };
        await restoreTestAccount({ connectedSocket: true, accountMode, credentials, physicalRequest: raw => {
            const url = new URL(raw);
            if (url.pathname === '/v2/changes' && disconnected) {
                const after = Number(url.searchParams.get('after'));
                return Promise.resolve(Response.json({
                    changes: changes.filter(change => change.cursor > after),
                    nextCursor: changes.length,
                    sessionAccessWitness: { v: 1, throughCursor: changes.length, entries: changes.filter(change => change.cursor > after)
                        .map(({ entityId, cursor }) => ({ sessionId: entityId, cursor, status: 'unavailable' })) },
                }));
            }
            if (url.pathname === `/v1/sessions/${open}/messages`) {
                if (disconnected) {
                    transcriptReadsAfterDelete.push(url.pathname);
                    // An empty success here would hide a retry that continues after deletion.
                    return Promise.resolve(Response.json({ error: 'Session not found' }, { status: 404 }));
                }
                return Promise.resolve(Response.json({ messages: [], hasMore: false, nextAfterSeq: null }));
            }
            return undefined;
        } });
        const sync = syncRuntime!;
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness & { encryption: import('./encryption/encryption').Encryption };
        const { serverId } = account!;
        await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        expect(runtime.changesCursor).toBe('0');
        const { storage } = await import('./domains/state/storage');
        const { markSessionSurfaceHidden, markSessionSurfaceVisible } = await import('./domains/session/sessionSurfaceVisibility');
        const { getSessionDraftSnapshot, writeExistingSessionDraft } = await import('./ops/sessionDrafts/sessionDraftRepository');
        const scope = { serverId, accountId: ACCOUNT_ID };
        const anotherAccount = { serverId, accountId: 'other-account' };
        const anotherHome = { serverId: otherHome, accountId: ACCOUNT_ID };
        const { readPersistedSessionViewport, upsertPersistedSessionViewport } = await import('./domains/state/sessionViewportPersistence');
        const viewport = { isPinned: false, anchor: null, offsetY: 72, lastUpdatedAt: 4 };
        const state = storage.getState();
        state.applySessions([
            createSessionFixture({ id: open, serverId, encryptionMode: accountMode }),
            createSessionFixture({ id: retained, serverId, encryptionMode: accountMode }),
            createSessionFixture({ id: otherHomeCarrier, serverId: otherHome, encryptionMode: accountMode }),
        ]);
        state.applyServerScopedSessionListRows(serverId, [listed, otherHomeCarrier].map(id =>
            createSessionListRenderableSessionFixture({ id, serverId })), { source: 'rowOnly', mode: 'append' });
        state.applyServerScopedSessionListRows(otherHome, [open, otherHomeCarrier].map(id =>
            createSessionListRenderableSessionFixture({ id, serverId: otherHome })), { source: 'rowOnly', mode: 'append' });
        if (accountMode === 'e2ee') {
            await runtime.encryption.initializeSessions(new Map([open, retained].map(id => [id, createSessionDataKeyFixture()])));
            expect(runtime.encryption.getSessionEncryption(open)).toBeTruthy();
        }
        const readDraft = (owner: typeof scope, sessionId: string) =>
            getSessionDraftSnapshot(owner, { kind: 'session', sessionId })?.document;
        const retainedAddresses = [[scope, retained], [anotherAccount, open], [anotherHome, open]] as const;
        for (const [owner, sessionId] of [[scope, open], ...retainedAddresses] as const) {
            writeExistingSessionDraft({ scope: owner, sessionId, patch: { text: 'unsent text' } });
            expect(readDraft(owner, sessionId)).toBeDefined();
            upsertPersistedSessionViewport(sessionId, viewport, owner);
            expect(readPersistedSessionViewport(sessionId, owner)).toEqual(viewport);
        }
        state.applyMessages(open, [{ id: 'existing-message', seq: 1, createdAt: 1, kind: 'user-text',
            text: 'loaded transcript', localId: null }]);
        state.applyMessagesLoaded(open);
        markSessionSurfaceVisible(open, serverId);
        try {
            expect(storage.getState().sessionMessages[open]?.isLoaded).toBe(true);
            disconnected = true;
            await runtime.resumeSync('socket-reconnect');
            const after = storage.getState();
            expect(after.deletedSessionIds[open]).toBe(serverId);
            expect(after.sessionMessages[open]).toBeUndefined();
            expect(after.sessions[open]).toBeUndefined();
            expect(after.sessionListRowsByServerId[serverId]?.[listed]).toBeUndefined();
            expect(after.sessionListRowsByServerId[serverId]?.[otherHomeCarrier]).toBeUndefined();
            expect(after.sessionListRowsByServerId[otherHome]?.[open]).toBeDefined();
            expect(after.sessions[otherHomeCarrier]?.serverId).toBe(otherHome);
            expect(after.sessions[retained]).toBeDefined();
            expect(readDraft(scope, open)).toBeUndefined();
            expect(readPersistedSessionViewport(open, scope)).toBeNull();
            for (const [owner, sessionId] of retainedAddresses) {
                expect(readDraft(owner, sessionId)).toBeDefined();
                expect(readPersistedSessionViewport(sessionId, owner)).toEqual(viewport);
            }
            if (accountMode === 'e2ee') {
                expect(runtime.encryption.getSessionEncryption(open)).toBeFalsy();
                expect(runtime.encryption.getSessionEncryption(retained)).toBeTruthy();
            }
            expect(transcriptReadsAfterDelete).toEqual([]);
            expect(runtime.changesCursor).toBe(String(changes.length));
        } finally {
            markSessionSurfaceHidden(open, serverId);
        }
    });

    it('settles an unavailable open Session after a pruned cursor and keeps its unsent draft', async () => {
        const id = 'unavailable-after-pruning';
        const row = createPlainSessionCurrentProjectionRecordFixture({ id });
        let pruned = false;
        const transcriptReads: string[] = [];
        await restoreTestAccount({ connectedSocket: true, physicalRequest: raw => {
            const url = new URL(raw);
            if (pruned && url.pathname === '/v2/cursor') {
                return Promise.resolve(Response.json({ cursor: 8, changesFloor: 8 }));
            }
            if (pruned && url.pathname === '/v2/changes') {
                return Promise.resolve(Number(url.searchParams.get('after')) < 8
                    ? Response.json({ error: 'cursor-gone', currentCursor: 8 }, { status: 410 })
                    : Response.json({ changes: [], nextCursor: 8 }));
            }
            if (url.pathname === `/v1/sessions/${id}/messages`) {
                if (pruned) {
                    transcriptReads.push(url.pathname);
                    // Let the old retry loop finish so RED reports the stale route.
                    if (transcriptReads.length === 1) return Promise.resolve(new Response(null, { status: 404 }));
                }
                return Promise.resolve(Response.json({ messages: [], hasMore: false, nextAfterSeq: null }));
            }
            return undefined;
        }, runtimeRequest: path => {
            if (path === '/v2/sessions') return Response.json({
                sessions: pruned ? [] : [createCompactSessionListRowFixture(row)], nextCursor: null, hasNext: false,
            });
            if (path === `/v2/sessions/${id}`) return pruned
                ? Response.json({ error: 'Session not found' }, { status: 404 }) : Response.json({ session: row });
            return undefined;
        } });
        const sync = syncRuntime!;
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { serverId } = account!;
        const { storage } = await import('./domains/state/storage');
        const { markSessionSurfaceHidden, markSessionSurfaceVisible } = await import('./domains/session/sessionSurfaceVisibility');
        const { getSessionDraftSnapshot, writeExistingSessionDraft } = await import('./ops/sessionDrafts/sessionDraftRepository');
        const scope = { serverId, accountId: ACCOUNT_ID };
        const target = { kind: 'session' as const, sessionId: id };
        await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        await sync.refreshSessions({ awaitSessionListHydration: true });
        await expect(sync.ensureSessionVisibleForMessageRoute(id, { serverId, hydrateMessages: false }))
            .resolves.toMatchObject({ kind: 'available' });
        storage.getState().applyMessagesLoaded(id);
        markSessionSurfaceVisible(id, serverId);
        try {
            writeExistingSessionDraft({ scope, sessionId: id, patch: { text: 'keep this text' } });
            pruned = true;
            await runtime.resumeSync('socket-reconnect');
            expect(storage.getState().sessions[id]).toBeUndefined();
            expect(transcriptReads).toEqual([]);
            expect(runtime.changesCursor).toBe('8');
            expect(getSessionDraftSnapshot(scope, target)?.document).toBeDefined();
        } finally {
            markSessionSurfaceHidden(id, serverId);
        }
    });
});

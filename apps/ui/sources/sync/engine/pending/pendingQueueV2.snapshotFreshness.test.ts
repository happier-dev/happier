import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

beforeAll(loadSyncSingletonForTests);

import { createPendingQueueEncryption, getSessionEncryptionOrThrow } from './pendingQueueV2.testHelpers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { listWaitingSessionAnswerIds } from './readWaitingSessionAnswer';
import { Encryption } from '@/sync/encryption/encryption';
import { storage } from '@/sync/domains/state/storage';
import { filterCommittedTranscriptMessageIdsForPendingState } from '@/sync/domains/pending/pendingTranscriptProjection';

import { fetchAndApplyPendingMessagesV2, type PendingSnapshotReadBinding } from './pendingQueueV2';
import { buildSession, resetPendingQueueState } from './pendingQueueV2.testHelpers';
import { getPendingMessageVisualState } from '@/components/sessions/pending/pendingMessageVisualState';

const sessionId = 'snapshot-freshness-session';
const localId = 'first-message';
const scope = { serverId: 'server-a', accountId: 'account-a' } as const;

function deliveringResponse() {
    return Response.json({ pending: [{
        localId,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' }, meta: {} } },
        requestedAction: { v: 1, kind: 'enqueue' },
        status: 'queued', deliveryState: 'delivering', position: 0,
        createdAt: 1_000, updatedAt: 1_100, discardedAt: null, discardedReason: null,
    }] });
}

describe('pending snapshot freshness on a newly opened session', () => {
    beforeEach(async () => { await resetPendingQueueState(scope); });

    it.each([false, true])('does not restore delivering after settlement (successor refresh: %s)', async (successor) => {
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain', pendingVersion: 1 } })]);
        storage.getState().upsertPendingMessage(sessionId, {
            id: localId, localId, createdAt: 1_000, updatedAt: 1_100,
            source: 'server_pending', text: 'hello', pendingDeliveryStatus: 'server_delivering',
            rawRecord: { role: 'user', content: { type: 'text', text: 'hello' } },
        });
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const request = vi.fn(async () => { await gate; return deliveringResponse(); });
        const params = { sessionId, encryption, outboxScope: scope, isOutboxScopeCurrent: () => true, request };
        const oldRefresh = fetchAndApplyPendingMessagesV2(params);
        // The transaction commits the first message and removes its pending row. This client had
        // no transcript sequence at capture, so the existing sequence fence cannot protect it.
        storage.getState().applyMessages(sessionId, [{
            id: 'committed-first', seq: 2, localId, createdAt: 2_000, isSidechain: false,
            role: 'user', content: { type: 'text', text: 'hello' },
        }]);
        storage.getState().applyMessagesLoaded(sessionId);
        storage.getState().applySessions([{ ...storage.getState().sessions[sessionId], pendingVersion: 2, pendingCount: 0 }]);
        storage.getState().pruneServerPendingMessages(sessionId);
        const freshRefresh = successor
            ? fetchAndApplyPendingMessagesV2({ ...params, request: async () => Response.json({ pending: [] }) })
            : Promise.resolve();
        release();
        await Promise.all([oldRefresh, freshRefresh]);
        const state = storage.getState();
        expect(state.sessionPending[sessionId].messages).toEqual([]);
        const transcript = state.sessionMessages[sessionId];
        const visibleIds = filterCommittedTranscriptMessageIdsForPendingState({
            messageIdsOldestFirst: transcript.messageIdsOldestFirst,
            messagesById: transcript.messagesById,
            pendingMessages: state.sessionPending[sessionId].messages,
        });
        expect(visibleIds.some((id) => transcript.messagesById[id]?.localId === localId)).toBe(true);
    });

    it('rejects an older snapshot after a receipt updates a cache-only session', async () => {
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain', pendingVersion: 1 } })]);
        storage.getState().applyServerScopedSessionListRows(scope.serverId, [buildSession({ sessionId, overrides: { encryptionMode: 'plain', pendingVersion: 1 } })], { source: 'ordinary', mode: 'replace' });
        storage.setState({ sessions: {} });
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const oldRefresh = fetchAndApplyPendingMessagesV2({
            sessionId, encryption, outboxScope: scope,
            isOutboxScopeCurrent: () => true,
            request: async () => { await gate; return deliveringResponse(); },
        });
        storage.getState().applyServerScopedSessionListRowPatches(scope.serverId, [{ sessionId, patch: { pendingVersion: 2, pendingCount: 0 } }]);
        release();
        await oldRefresh;
        expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual([]);
    });

    it.each([2, 3])('honors the received Session revision when the list projection advances to %s during a delivering read', async pendingVersion => {
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain', pendingVersion: 2 } })]);
        storage.getState().applyServerScopedSessionListRows(scope.serverId, [buildSession({ sessionId,
            overrides: { encryptionMode: 'plain', pendingVersion: 1 } })], { source: 'ordinary', mode: 'replace' });
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let started!: () => void;
        const requestStarted = new Promise<void>(resolve => { started = resolve; });
        const refresh = fetchAndApplyPendingMessagesV2({ sessionId, encryption, outboxScope: scope,
            isOutboxScopeCurrent: () => true,
            request: async () => { started(); await gate; return deliveringResponse(); } });
        await requestStarted;
        storage.getState().applyServerScopedSessionListRowPatches(scope.serverId, [{ sessionId,
            patch: { pendingVersion, pendingCount: 1 } }]);
        release();
        await refresh;
        if (pendingVersion > 2) {
            expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual([]);
            return;
        }
        const message = storage.getState().sessionPending[sessionId]?.messages[0];
        expect(message).toMatchObject({ localId, pendingDeliveryStatus: 'server_delivering' });
        if (!message) throw new Error('Expected the current provider-delivery projection');
        expect(getPendingMessageVisualState(message)).toMatchObject({ kind: 'delivering', deliveryMutationPolicy: 'effect_possible' });
    });

    it('settles a Run message though the Session revision moves for another queue during the read', async () => {
        const recipient = { kind: 'execution_run' as const, runId: 'run-a' };
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain', pendingVersion: 26 } })]);
        storage.getState().upsertPendingMessage(sessionId, {
            id: localId, localId, recipient, createdAt: 1_000, updatedAt: 1_100,
            source: 'server_pending', pendingOutboxScope: scope, text: 'hello', pendingDeliveryStatus: 'server_queued',
            rawRecord: { role: 'user', content: { type: 'text', text: 'hello' } },
        });
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        let started!: () => void;
        const requestStarted = new Promise<void>((resolve) => { started = resolve; });
        const refresh = fetchAndApplyPendingMessagesV2({
            sessionId, recipient, encryption, outboxScope: scope, isOutboxScopeCurrent: () => true,
            request: async () => { started(); await gate; return Response.json({ pending: [], recipient, pendingCount: 0, pendingVersion: 26 }); },
        });
        await requestStarted;
        // No later notice names this Run, so nothing else will read its queue again.
        storage.getState().applySessions([{ ...storage.getState().sessions[sessionId], pendingVersion: 27, pendingCount: 0 }]);
        release();
        await refresh;
        expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual([]);
    });

    it('starts a readable refresh when session encryption becomes available during an older read', async () => {
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        const readyEncryption = await createPendingQueueEncryption({ sessionId });
        const ciphertext = await getSessionEncryptionOrThrow({ encryption: readyEncryption, sessionId }).encryptRawRecord({
            role: 'user', content: { type: 'text', text: 'readable after key initialization' },
        });
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const request = async () => {
            await gate;
            return Response.json({ pending: [{
                localId, content: { t: 'encrypted', c: ciphertext }, requestedAction: { v: 1, kind: 'enqueue' },
                status: 'queued', position: 0, createdAt: 1, updatedAt: 1,
            }] });
        };
        const params = { sessionId, encryption, request, outboxScope: scope, isOutboxScopeCurrent: () => true };
        const first = fetchAndApplyPendingMessagesV2(params);
        const second = fetchAndApplyPendingMessagesV2({ ...params, encryption: readyEncryption });
        release();
        await Promise.all([first, second]);
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({ localId, text: 'readable after key initialization' }),
        ]);
    });

    it.each([
        { status: 'queued', matchesRow: true },
        { status: 'discarded', matchesRow: true },
        { status: 'queued', matchesRow: false },
    ] as const)('settles a $status retained answer (valid binding: $matchesRow) after the Session key arrives', async ({ status, matchesRow }) => {
        const pendingVersion = 7;
        storage.getState().applyServerScopedSessionListRows(scope.serverId, [buildSession({ sessionId, overrides: {
            serverId: scope.serverId, encryptionMode: 'e2ee', pendingVersion,
        } })], { source: 'ordinary', mode: 'replace' });
        const encryption = await Encryption.create(new Uint8Array(32).fill(3));
        const writer = await createPendingQueueEncryption({ sessionId });
        const callId = 'c'.repeat(32);
        const question = { id: 'question', turnId: 'turn-1' };
        const otherQuestion = { id: 'other', turnId: 'turn-1' };
        const answer = { ...question, approved: true, answers: { 'Which option?': ['First'] } };
        const ciphertext = await socketRpcCodec.encodeParams(
            { mode: 'e2ee', cipher: getSessionEncryptionOrThrow({ encryption: writer, sessionId }) },
            answer, { method: `${sessionId}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`, callId: matchesRow ? callId : 'd'.repeat(32) },
        );
        const request = async () => Response.json({ pendingVersion, pending: [{
            localId: callId, requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION,
            content: { t: 'encrypted', c: ciphertext }, status, position: 0, createdAt: 2, updatedAt: 3,
            ...(status === 'discarded' ? { discardedAt: 3, discardedReason: 'question_answer_mismatch' } : {}),
        }] });
        const refreshOnOpen = () => fetchAndApplyPendingMessagesV2({
            sessionId, reason: 'session_open', outboxScope: scope, isOutboxScopeCurrent: () => true, encryption, request,
        });
        const readPending = () => storage.getState().sessionPending[sessionId];
        const readRow = () => (status === 'queued' ? readPending()?.messages : readPending()?.discarded)?.[0];

        await refreshOnOpen();
        expect.soft(readRow()).toMatchObject({ localId: callId, pendingDecryption: { kind: 'loading' } });
        expect.soft(readPending()?.mainSnapshot).toBeUndefined();
        expect.soft(listWaitingSessionAnswerIds(readPending()?.messages, [question], scope))
            .toEqual(status === 'queued' ? [question.id] : []);
        expect.soft(listWaitingSessionAnswerIds(readPending()?.messages, [question], { ...scope, accountId: 'account-b' }))
            .toEqual([]);

        await encryption.initializeSessions(new Map([[sessionId, null]]));
        await refreshOnOpen();
        if (!matchesRow) {
            expect(readRow()).toMatchObject({ localId: callId, pendingDecryptFailure: { kind: 'decrypt_failed' } });
            expect(readRow()).not.toHaveProperty('pendingNativeAnswer');
            expect(listWaitingSessionAnswerIds(readPending()?.messages, [question], scope)).toEqual([]);
            return;
        }
        expect.soft(readRow()).toMatchObject({ localId: callId, pendingNativeAnswer: answer });
        expect.soft(readRow()).not.toHaveProperty('pendingDecryption');
        expect.soft(readPending()?.mainSnapshot).toEqual({ scope, version: pendingVersion });
        expect(listWaitingSessionAnswerIds(readPending()?.messages, [question, otherQuestion], scope)).toEqual(
            status === 'queued' ? [question.id] : [],
        );
    });

    it('refreshes with the current transport after an older caller retires', async () => {
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        let current = true;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const first = fetchAndApplyPendingMessagesV2({
            sessionId, encryption, outboxScope: scope, isOutboxScopeCurrent: () => current,
            request: async () => { await gate; return deliveringResponse(); },
        });
        current = false;
        const second = fetchAndApplyPendingMessagesV2({
            sessionId, encryption, outboxScope: scope, isOutboxScopeCurrent: () => true,
            request: async () => deliveringResponse(),
        });
        release();
        await Promise.all([first, second]);
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({ localId, text: 'hello' }),
        ]);
    });

    it('shares equivalent scoped readers and separates their transport and currentness lifetimes', async () => {
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        await encryption.initializeSessions(new Map([[sessionId, null]]));
        const { createScopedSessionEncryptionSource } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey');
        const { createCapturedServerReadTransport } = await import('@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport');
        const credentials = { token: 'scoped-reader-token', secret: Buffer.from(new Uint8Array(32).fill(6)).toString('base64url') };
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        // The network is held; all reader/transport captures below use their real owners.
        const network = vi.fn(async (_path: string, _init?: RequestInit) => { await gate; return Response.json({ pending: [] }); });
        const refresh = (currentness: PendingSnapshotReadBinding['currentness'], token = credentials.token, transportScope?: object) => {
            const transport = createCapturedServerReadTransport({ serverId: scope.serverId,
                credentials: { ...credentials, token }, profile: { serverUrl: 'https://scoped-reader.example.test' } });
            const context = { scope: 'scoped' as const, timeoutMs: 30_000, targetServerId: scope.serverId,
                targetServerUrl: 'https://scoped-reader.example.test', targetAccountId: scope.accountId,
                token, credentials: { ...credentials, token }, encryption };
            const params = { sessionId, outboxScope: scope,
                encryption: createScopedSessionEncryptionSource(context),
                request: (path: string, init?: RequestInit) => network(path, init),
                isOutboxScopeCurrent: () => true,
                readBinding: { key: transport.key, scope: transportScope, currentness } };
            return fetchAndApplyPendingMessagesV2(params);
        };
        let settled = 0;
        const refreshes = Array.from({ length: 10 }, () => refresh('session-route').finally(() => { settled += 1; }));
        try {
            await vi.waitFor(() => expect(network).toHaveBeenCalled());
            for (let index = 0; index < 50; index += 1) await Promise.resolve();
            expect(settled).toBe(0);
            expect(network).toHaveBeenCalledTimes(1);
            refreshes.push(refresh('active-account'));
            await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(2));
            refreshes.push(refresh('session-route', 'replacement-token'));
            await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(3));
            refreshes.push(refresh('session-route', 'replacement-token', {}));
            await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(4));
        } finally {
            release();
            await Promise.all(refreshes);
        }
        await refresh('session-route');
        expect(network).toHaveBeenCalledTimes(5);
    });

    it('shares one complete refresh while its session freshness is unchanged', async () => {
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const request = vi.fn(async () => { await gate; return deliveringResponse(); });
        const params = {
            sessionId, encryption, request, outboxScope: scope,
            isOutboxScopeCurrent: () => true,
        };
        const first = fetchAndApplyPendingMessagesV2(params);
        const second = fetchAndApplyPendingMessagesV2(params);
        release();
        await Promise.all([first, second]);
        expect(storage.getState().sessionPending[sessionId].messages.map((message) => message.localId)).toEqual([localId]);
        // Both callers settle through the same reconciliation, rather than decrypting and
        // publishing the same response independently.
        expect(request).toHaveBeenCalledTimes(1);
    });
});

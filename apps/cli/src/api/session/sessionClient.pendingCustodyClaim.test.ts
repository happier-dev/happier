import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { afterEach, describe, expect, it, vi } from 'vitest';


import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1,
    SESSION_PENDING_NATIVE_ANSWER_SETTLE_EVENT_V1,
    type PendingNativeAnswerOutcomeV1,
    type PendingNativeAnswerV1,
} from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import type { AgentState } from '@/api/types';
import { createMockSession, createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import {
    type ApiSessionSocketStub,
    createApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;
let reconnectSessionTransport: (() => Promise<void>) | undefined;


vi.mock('./sockets', () => ({
    createUserScopedSocket: () => {
        if (!userSocketStub) throw new Error('Missing user socket stub');
        return userSocketStub as any;
    },
}));

vi.mock('./connection/createSessionSocketTransport', () => ({
    createSessionSocketTransport: () => {
        if (!sessionSocketStub) throw new Error('Missing session socket stub');
        return {
            socket: sessionSocketStub as any,
            transport: {
                connect: async () => {},
                disconnect: async () => {},
                destroy: async () => {},
                isConnected: () => sessionSocketStub?.connected === true,
                onConnected: () => () => {},
                onDisconnected: () => () => {},
                onError: () => () => {},
            },
        };
    },
}));

vi.mock('@happier-dev/connection-supervisor', () => ({
    DEFAULT_MANAGED_CONNECTION_POLICY: {},
    createManagedConnectionSupervisor: (params: { createTransport: () => unknown; onConnected?: () => Promise<void> | void }) => ({
        start: async () => {
            params.createTransport();
            reconnectSessionTransport = async () => { await params.onConnected?.(); };
            await reconnectSessionTransport();
        },
        stop: async () => {},
    }),
}));


afterEach(() => {
    vi.restoreAllMocks();
    sessionSocketStub = null;
    userSocketStub = null;
    reconnectSessionTransport = undefined;
});

describe('ApiSessionClient Pending custody before a claim', () => {
    it.each([
        { name: 'new Send with runner 60 seconds ahead', offset: 60_000, duringReport: false, resend: false },
        { name: 'old message with runner 60 seconds behind', offset: -60_000, duringReport: false, resend: false },
        { name: 'new Send during the refusal report', offset: 0, duringReport: true, resend: false },
        { name: 'Send again on a waiting row', offset: 0, duringReport: false, resend: true },
        { name: 'an unread steer returning to Pending', offset: 0, duringReport: false, resend: false, returningSteer: true },
    ])('holds old input and lifts for $name', async ({ offset, duringReport, resend, returningSteer }) => {
        vi.resetModules();
        const socket = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        sessionSocketStub = socket;
        userSocketStub = createApiSessionSocketStub();
        const axios = (await import('axios')).default;
        const queued = { localId: 'already-waiting', personMessageAt: 115_000, deliveryStatus: { status: 'queued' } };
        let pending: Array<{ localId: string; personMessageAt?: number; deliveryStatus: { status: string } }> = [
            returningSteer ? { ...queued, deliveryStatus: { status: 'delivering' } } : queued,
        ];
        let pendingVersion = 1;
        const read = vi.fn();
        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (new URL(url).pathname !== '/v2/sessions/session-1/pending') return { status: 404, data: {} };
            read(pendingVersion);
            return { status: 200, data: { pending, pendingVersion } };
        });
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'token', createPlainSessionFixture({ id: 'session-1' }));
        const cancel = new AbortController();
        const released = vi.fn();
        const runnerClock = vi.spyOn(Date, 'now').mockReturnValue(120_000 + offset);
        const waitForNewPersonMessage = client.observeNewPendingPersonMessage(cancel.signal);
        runnerClock.mockRestore();
        const publish = () => socket.trigger('update', {
            id: 'pending-' + pendingVersion, seq: pendingVersion, createdAt: pendingVersion,
            body: { t: 'pending-changed', sid: 'session-1', pendingCount: pending.length, pendingBlockedCount: 0, pendingVersion },
        });
        const acceptPersonMessage = () => {
            pendingVersion = 3;
            const fresh = { ...queued, localId: resend ? queued.localId : 'new-person-message', personMessageAt: 125_000 };
            pending = resend ? [fresh, ...pending.slice(1)] : [...pending, fresh];
            publish();
        };
        let wait: Promise<void> | undefined;
        try {
            await vi.waitFor(() => expect(read).toHaveBeenCalledWith(1));
            if (duringReport) acceptPersonMessage();
            wait = waitForNewPersonMessage(() => true).then(released);
            if (!duringReport) {
                pendingVersion = 2;
                pending = [queued, { localId: 'recovery-input', deliveryStatus: { status: 'queued' } }];
                publish();
                await vi.waitFor(() => expect(read).toHaveBeenCalledWith(2));
                expect(released).not.toHaveBeenCalled();
                acceptPersonMessage();
            }
            await vi.waitFor(() => expect(released).toHaveBeenCalledTimes(1));
        } finally {
            cancel.abort();
            await client.close();
            await wait;
        }
    });

    it.each([
        { name: 'was already blocked', statuses: ['blocked', 'queued'] },
        { name: 'is blocked after delivery', statuses: ['delivering', 'blocked', 'queued'] },
    ])('lifts for Send again on a refused message that $name', async ({ statuses }) => {
        vi.resetModules();
        const socket = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        sessionSocketStub = socket;
        userSocketStub = createApiSessionSocketStub();
        const axios = (await import('axios')).default;
        let pendingVersion = 1;
        const read = vi.fn();
        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (new URL(url).pathname !== '/v2/sessions/session-1/pending') return { status: 404, data: {} };
            read(pendingVersion);
            // Home keeps the row and its original time when the person presses Send again.
            const row = { localId: 'refused', personMessageAt: 115_000, deliveryStatus: { status: statuses[pendingVersion - 1] } };
            return { status: 200, data: { pending: [row], pendingVersion } };
        });
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'token', createPlainSessionFixture({ id: 'session-1' }));
        const cancel = new AbortController();
        const released = vi.fn();
        const wait = client.observeNewPendingPersonMessage(cancel.signal)(() => true).then(released);
        try {
            for (let version = 1; version <= statuses.length; version += 1) {
                if (version > 1) {
                    expect(released).not.toHaveBeenCalled();
                    pendingVersion = version;
                    socket.trigger('update', {
                        id: 'pending-' + version, seq: version, createdAt: version,
                        body: { t: 'pending-changed', sid: 'session-1', pendingCount: 1, pendingBlockedCount: 0, pendingVersion },
                    });
                }
                await vi.waitFor(() => expect(read).toHaveBeenCalledWith(version));
            }
            await vi.waitFor(() => expect(released).toHaveBeenCalledTimes(1));
        } finally {
            cancel.abort();
            await client.close();
            await wait;
        }
    });

    it.each(['baseline', 'update'])(
        'keeps observing after a failed Pending %s read',
        async failedRead => {
            vi.resetModules();
            const socket = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
            sessionSocketStub = socket;
            userSocketStub = createApiSessionSocketStub();
            const axios = (await import('axios')).default;
            const old = { localId: 'already-waiting', personMessageAt: 1, deliveryStatus: { status: 'queued' } };
            const fresh = { ...old, localId: 'new-person-message', personMessageAt: 3 };
            let pending = [old];
            let pendingVersion = 7;
            let offline = failedRead === 'baseline';
            const read = vi.fn();
            vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
                if (new URL(url).pathname !== '/v2/sessions/session-1/pending') return { status: 404, data: {} };
                read(offline);
                if (offline) throw new Error('Pending temporarily unreachable');
                return { status: 200, data: { pending, pendingVersion } };
            });
            const { ApiSessionClient } = await import('./sessionClient');
            const client = createTestApiSessionClient(ApiSessionClient, 'token', createPlainSessionFixture({ id: 'session-1' }));
            const publish = () => socket.trigger('update', {
                id: 'pending-' + pendingVersion, seq: pendingVersion, createdAt: pendingVersion,
                body: { t: 'pending-changed', sid: 'session-1', pendingCount: pending.length, pendingBlockedCount: 0, pendingVersion },
            });
            publish();
            const cancel = new AbortController();
            const released = vi.fn();
            const failed = vi.fn();
            const wait = client.observeNewPendingPersonMessage(cancel.signal)(() => true).then(released, failed);
            try {
                await vi.waitFor(() => expect(read).toHaveBeenCalledWith(failedRead === 'baseline'));
                pending = [old, fresh];
                if (failedRead === 'update') {
                    offline = true;
                    pendingVersion += 1;
                    publish();
                    await vi.waitFor(() => expect(read).toHaveBeenCalledWith(true));
                }
                expect(released).not.toHaveBeenCalled();
                offline = false;
                // Recovery can reconnect at the same Pending version without replaying the push.
                expect(reconnectSessionTransport).toBeDefined();
                await reconnectSessionTransport?.();
                if (failedRead === 'baseline') {
                    await vi.waitFor(() => expect(read).toHaveBeenCalledWith(false));
                    expect(released).not.toHaveBeenCalled();
                    pendingVersion += 1;
                    pending = [old, fresh, { ...fresh, localId: 'later-person-message' }];
                    publish();
                }
                await vi.waitFor(() => {
                    expect(failed).not.toHaveBeenCalled();
                    expect(released).toHaveBeenCalledTimes(1);
                });
            } finally {
                cancel.abort();
                await client.close();
                await wait;
            }
        },
    );

    it('reopens the pending Run under its owning Session when another hosted Session delivers the Home update', async () => {
        vi.resetModules();
        const socket = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        sessionSocketStub = socket;
        userSocketStub = createApiSessionSocketStub();
        const { runAddedHostedSession, sessionProcessEnvironment } = await import('@/agent/runtime/lifecycle/hostedSessionScope');
        const { ApiSessionClient } = await import('./sessionClient');
        const notices: { runId: string; authority: string | undefined }[] = [];
        const client = runAddedHostedSession({
            environment: { HAPPIER_TEST_RUN_AUTHORITY: 'run-owner' }, workingDirectory: '/run-owner', end() {},
        }, () => {
            const ownClient = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'session-1' }));
            ownClient.subscribeExecutionRunPendingTarget(runId => {
                notices.push({ runId, authority: sessionProcessEnvironment().HAPPIER_TEST_RUN_AUTHORITY });
            });
            return ownClient;
        });
        try {
            await runAddedHostedSession({
                environment: { HAPPIER_TEST_RUN_AUTHORITY: 'second-session' }, workingDirectory: '/second-session', end() {},
            }, async () => {
                socket.trigger('update', {
                    id: 'pending-run-wake', seq: 1, createdAt: 1,
                    body: { t: 'pending-changed', sid: 'session-1', pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1,
                        recipient: { kind: 'execution_run', runId: 'run-1' }, pendingExecutionRunIds: ['run-1'] },
                });
                await Promise.resolve();
            });
            expect(notices).toEqual([{ runId: 'run-1', authority: 'run-owner' }]);
        } finally {
            await client.close();
        }
    });

    it('reads no delivery-status list before 3 claims while its held custody is settled, and keeps the archived outcome', async () => {
        vi.resetModules();
        sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const axios = (await import('axios')).default as any;
        const pendingPath = '/v2/sessions/session-1/pending';
        // Home HTTP boundary: the Pending list reports this input discarded with an uncertain archive reason.
        const getSpy = vi.spyOn(axios, 'get').mockImplementation((async (url: string) => new URL(url).pathname === pendingPath
            ? { data: { pending: [{ localId: 'archived-local', status: 'discarded', deliveryStatus: { status: 'discarded', reason: 'dismissed_uncertain' } }] } }
            : { status: 404, data: {} }) as never);
        const pendingListReads = () => getSpy.mock.calls.filter(([url]) => new URL(String(url)).pathname === pendingPath).length;
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'session-1' }));
        (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('archived-local');
        // An ordinary reconcile (e.g. a pending-changed push) reads the list and classifies the archived input.
        await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(true);
        expect(pendingListReads()).toBe(1);

        for (let turn = 0; turn < 3; turn += 1) {
            await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization({ beforeClaim: true })).resolves.toBe(true);
        }

        expect(pendingListReads()).toBe(1);
        expect(client.hasPendingProviderInput('archived-local')).toBe(true);
        await client.close();
    });

    it('skips the delivery-status list for a push at the version its held statuses are current at, and reads on a version gap', async () => {
        vi.resetModules();
        sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const axios = (await import('axios')).default as any;
        const pendingPath = '/v2/sessions/session-1/pending';
        // Home HTTP boundary: the held input is still queued (custody unsettled) at Pending version 7.
        const getSpy = vi.spyOn(axios, 'get').mockImplementation((async (url: string) => new URL(url).pathname === pendingPath
            ? { data: { pending: [{ localId: 'held-local', status: 'queued', deliveryStatus: { status: 'queued' } }], pendingVersion: 7 } }
            : { status: 404, data: {} }) as never);
        const pendingListReads = () => getSpy.mock.calls.filter(([url]) => new URL(String(url)).pathname === pendingPath).length;
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'session-1' }));
        (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('held-local');

        await client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 7 });
        expect(pendingListReads()).toBe(1);
        await client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 7 });
        await client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 6 });
        expect(pendingListReads()).toBe(1);
        await client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 8 });
        expect(pendingListReads()).toBe(2);
        await client.close();
    });
    it('shares an in-flight custody read with a pre-claim observation at the same live Pending version', async () => {
        vi.resetModules();
        sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const axios = (await import('axios')).default;
        let reads = 0;
        let signalStarted!: () => void;
        let release!: () => void;
        const started = new Promise<void>(resolve => { signalStarted = resolve; });
        const gate = new Promise<void>(resolve => { release = resolve; });
        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (!url.endsWith('/v2/sessions/session-1/pending?includeDiscarded=true')) return { status: 404, data: {} };
            reads += 1;
            signalStarted();
            await gate;
            return { status: 200, data: { pending: [{ localId: 'held-local', status: 'queued' }], pendingVersion: 7 } };
        });
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'session-1' }));
        const fixture = client as unknown as {
            materializationRuntime: {
                applyPendingQueueState(state: { known: true; pendingCount: number; pendingBlockedCount: number; pendingVersion: number }): void;
                markPendingQueueMaterializedLocalId(localId: string): void;
            };
            snapshotReadConnectionEpoch: number | null;
            sessionConnectionEpoch: number;
        };
        try {
            fixture.snapshotReadConnectionEpoch = fixture.sessionConnectionEpoch;
            fixture.materializationRuntime.applyPendingQueueState({ known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 7 });
            fixture.materializationRuntime.markPendingQueueMaterializedLocalId('held-local');
            const pushed = client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 7 });
            await started;
            const claim = client.reconcilePendingProviderInputCustodyBeforeMaterialization({ beforeClaim: true });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(reads).toBe(1);

            const newer = client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 8 });
            await new Promise<void>(resolve => setImmediate(resolve));
            release();
            await expect(Promise.all([pushed, claim, newer])).resolves.toEqual([false, false, false]);
            expect(reads).toBe(2);
        } finally {
            release();
            await client.close();
        }
    });

    it.each([true, false])('waits for the exact accepted settlement before reading a pushed Pending version (commit=%s)', async (committed) => {
        vi.resetModules();
        const started = Promise.withResolvers<void>();
        const ack = Promise.withResolvers<unknown>();
        sessionSocketStub = createApiSessionSocketStub({
            connected: true,
            emitWithAck: (event) => {
                if (event !== 'pending-delivery-accepted-v1') return { ok: true };
                started.resolve();
                return ack.promise;
            },
        });
        userSocketStub = createApiSessionSocketStub({ connected: true });
        const axios = (await import('axios')).default;
        const localId = 'accepted-local';
        let pendingVersion = 7;
        let pendingListReads = 0;
        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (!url.endsWith('/v2/sessions/session-1/pending?includeDiscarded=true')) return { status: 404, data: {} };
            pendingListReads += 1;
            return { status: 200, data: {
                pending: [{ localId, status: 'queued', deliveryStatus: { status: 'queued' } }],
                pendingVersion,
            } };
        });
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'session-1' }));
        const fixture = client as unknown as {
            materializationRuntime: { markPendingQueueMaterializedLocalId(localId: string): void };
        };
        try {
            fixture.materializationRuntime.markPendingQueueMaterializedLocalId(localId);
            await client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 7 });
            expect(pendingListReads).toBe(1);

            const settlement = client.observeProviderInputSettlement({ kind: 'accepted', localId, userMessageSeq: null });
            await started.promise;
            pendingVersion = 8;
            if (committed) {
                // A fresh claim can ask Home to select the next input. The first
                // input's exact acknowledgement is still owned by its settlement.
                await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization({ beforeClaim: true }))
                    .resolves.toBe(true);
                expect(pendingListReads).toBe(1);
                expect(client.hasPendingProviderInput(localId)).toBe(true);
            }
            // A Home version can arrive while the exact ACK is outstanding, including the terminal push.
            const observed = client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 8 });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(pendingListReads).toBe(1);
            expect(client.hasPendingProviderInput(localId)).toBe(true);

            ack.resolve(committed ? {
                ok: true, didResolve: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 8,
                message: {
                    id: 'committed', seq: 43, localId, messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'first prompt' } } },
                    createdAt: 1000, updatedAt: 1000,
                },
            } : { ok: false, error: 'transcript-conflict' });
            await settlement;
            await expect(observed).resolves.toBe(committed);
            expect(pendingListReads).toBe(committed ? 1 : 2);
            expect(client.hasPendingProviderInput(localId)).toBe(!committed);
            expect(client.getCommittedUserMessageSeq(localId)).toBe(committed ? 43 : null);

            if (committed) {
                fixture.materializationRuntime.markPendingQueueMaterializedLocalId('another-local');
                await client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 8 });
                expect(pendingListReads).toBe(2);
            }
        } finally {
            ack.resolve({ ok: true, didResolve: false });
            await client.close();
        }
    });

    it('does not re-read still-unsettled custody already observed at the live Pending version', async () => {
        vi.resetModules();
        sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const axios = (await import('axios')).default;
        const pendingPath = '/v2/sessions/session-1/pending';
        let homeVersion = 7;
        const getSpy = vi.spyOn(axios, 'get').mockImplementation((async (url: string) => new URL(url).pathname === pendingPath
            ? { data: { pending: [{ localId: 'held-local', status: 'queued', deliveryStatus: { status: 'queued' } }], pendingVersion: homeVersion } }
            : { status: 404, data: {} }) as never);
        const pendingListReads = () => getSpy.mock.calls.filter(([url]) => new URL(String(url)).pathname === pendingPath).length;
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'session-1' }));
        const fixture = client as unknown as {
            materializationRuntime: {
                applyPendingQueueState(state: { known: true; pendingCount: number; pendingBlockedCount: number; pendingVersion: number }): void;
                markPendingQueueMaterializedLocalId(localId: string): void;
            };
            snapshotReadConnectionEpoch: number | null;
            snapshotSyncInFlight: Promise<boolean> | null;
            sessionConnectionEpoch: number;
        };
        const applyLivePendingVersion = (pendingVersion: number) => fixture.materializationRuntime.applyPendingQueueState({
            known: true, pendingCount: 2, pendingBlockedCount: 0, pendingVersion,
        });
        try {
            fixture.snapshotReadConnectionEpoch = fixture.sessionConnectionEpoch;
            applyLivePendingVersion(7);
            fixture.materializationRuntime.markPendingQueueMaterializedLocalId('held-local');
            await client.reconcilePendingProviderInputCustodyBeforeMaterialization({ pushedPendingVersion: 7 });
            expect(pendingListReads()).toBe(1);

            await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization({ beforeClaim: true })).resolves.toBe(false);
            expect(pendingListReads()).toBe(1);

            // An unrelated tuple refresh cannot stale the distinct live Pending witness.
            fixture.snapshotSyncInFlight = Promise.resolve(false);
            await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization({ beforeClaim: true })).resolves.toBe(false);
            expect(pendingListReads()).toBe(1);
            fixture.snapshotSyncInFlight = null;

            homeVersion = 8;
            applyLivePendingVersion(8);
            await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization({ beforeClaim: true })).resolves.toBe(false);
            expect(pendingListReads()).toBe(2);

            fixture.sessionConnectionEpoch += 1;
            await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization({ beforeClaim: true })).resolves.toBe(false);
            expect(pendingListReads()).toBe(3);
        } finally {
            await client.close();
        }
    });
});

describe('ApiSessionClient kept answers to an Agent request', () => {
    async function drain(change: (rows: PendingNativeAnswerV1[]) => void, contentReady = true, failFirst = false,
        refused?: Readonly<{ outcome: PendingNativeAnswerOutcomeV1; homeKnowsIt: boolean }>,
        waiting?: Readonly<{ ids: readonly string[]; homeSkips: boolean; loseFirstSettlement?: true }>) {
        vi.resetModules();
        const session = createMockSession({ id: 'session-1' });
        const content: SocketRpcContent = { mode: 'e2ee', cipher: {
            encryptRaw: async value => encodeBase64(encrypt(session.encryptionKey, session.encryptionVariant, value)),
            decryptRaw: async value => decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(value)),
        } };
        const rows = await Promise.all((waiting?.ids ?? ['aa', 'bb']).map(async (id, index): Promise<PendingNativeAnswerV1> => {
            const localId = ['aa', 'bb', 'cc'][index]!.repeat(16);
            return { localId, method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
                content: { t: 'encrypted', c: String(await socketRpcCodec.encodeParams(content, { id, approved: true },
                    { method: `session-1:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`, callId: localId })) },
                authorization: { kind: 'session.permission.respond', sessionId: 'session-1',
                    actor: { kind: 'accountUser', accountId: 'person', relationship: 'owner' } } };
        }));
        const [unopenable, good] = rows.map(row => row.localId);
        change(rows);
        const settled: unknown[] = [];
        // The Home hands out its oldest row that isn't named as waiting, until that row is settled.
        const emitWithAck = async (event: string, payload: any) => {
            if (event === SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1) {
                const skipped: string[] = payload.waitingLocalIds ?? [];
                if (skipped.length > 0 && !waiting?.homeSkips) return { ok: false, error: 'invalid_request' };
                return { ok: true, answer: rows.find(row => !skipped.includes(row.localId)) ?? null };
            }
            if (event !== SESSION_PENDING_NATIVE_ANSWER_SETTLE_EVENT_V1) return { ok: true };
            settled.push([payload.localId, payload.outcome]);
            if (waiting?.loseFirstSettlement && settled.length === 1) return { ok: false, error: 'unavailable' };
            if (refused?.homeKnowsIt === false && payload.outcome === refused.outcome) return { ok: false, error: 'invalid_request' };
            rows.splice(rows.findIndex(row => row.localId === payload.localId), 1);
            return { ok: true };
        };
        sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck });
        userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', session);
        (client as any).sessionSyncPendingInputServerContractResult = { pendingInputProtocolVersion: 6 };
        if (!contentReady) client.rpcHandlerManager.retireEncryptionContext();
        const applied: unknown[] = [];
        const applyAnswer = async (_answer: PendingNativeAnswerV1, params: unknown): Promise<PendingNativeAnswerOutcomeV1> => {
            applied.push(params);
            if (failFirst && applied.length === 1) throw new Error('failed after the effect');
            if (refused && applied.length === 1) return refused.outcome;
            return 'applied';
        };
        // The first request has no waiting Agent until it is asked again.
        let rejoined = !waiting;
        client.bindPendingNativeAnswerHandler(async (answer: PendingNativeAnswerV1, params: unknown) => {
            if (!rejoined && (params as { id: string }).id === 'aa') return 'waiting';
            return await applyAnswer(answer, params);
        });
        await (client as any).wakePendingNativeAnswerDrain();
        const beforeRejoin = { applied: [...applied], settled: [...settled] };
        if (waiting) {
            rejoined = true;
            await (client as any).wakePendingNativeAnswerDrain();
        }
        await client.close();
        return { applied, settled, unopenable, good, left: rows.length, beforeRejoin };
    }

    it('gives a later kept answer to its request while an older one still waits, and then the older one', async () => {
        const result = await drain(() => {}, true, false, undefined, { ids: ['aa', 'bb'], homeSkips: true });
        expect(result.beforeRejoin).toEqual({ applied: [{ id: 'bb', approved: true }], settled: [[result.good, 'applied']] });
        expect(result.applied).toEqual([{ id: 'bb', approved: true }, { id: 'aa', approved: true }]);
        expect(result.left).toBe(0);
    });

    it('keeps the order of the answers to one request while the first waits', async () => {
        const result = await drain(() => {}, true, false, undefined, { ids: ['aa', 'aa', 'bb'], homeSkips: true });
        expect(result.beforeRejoin.applied).toEqual([{ id: 'bb', approved: true }]);
        expect(result.settled.map(row => (row as string[])[0]!.slice(0, 2))).toEqual(['cc', 'aa', 'bb']);
    });

    it('gives an answer only once when its settlement was lost and an older one is applied first', async () => {
        const result = await drain(() => {}, true, false, undefined, { ids: ['aa', 'bb'], homeSkips: true, loseFirstSettlement: true });
        expect(result.applied).toEqual([{ id: 'bb', approved: true }, { id: 'aa', approved: true }]);
        expect(result.settled).toEqual([[result.good, 'applied'], [result.unopenable, 'applied'], [result.good, 'applied']]);
        expect(result.left).toBe(0);
    });

    it('keeps an answer while the turns cannot be read, gives the one behind it, and gives it once when its Agent asks again', async () => {
        vi.resetModules();
        const pending = (createdAt: number) => ({ tool: 'Bash', kind: 'permission', arguments: { command: 'echo harmless' }, createdAt, turnId: 'asked' });
        const session = createPlainSessionFixture({ id: 'session-1', agentState: { requests: { aa: pending(1) } } });
        const rows = ['aa', 'bb'].map((id): PendingNativeAnswerV1 => ({ localId: id.repeat(16), method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
            content: { t: 'plain', v: { id, turnId: 'asked', approved: true, decision: 'approved' } },
            authorization: { kind: 'session.permission.respond', sessionId: 'session-1',
                actor: { kind: 'accountUser', accountId: 'person', relationship: 'owner' } } }));
        const settled: unknown[] = [];
        const emitWithAck = async (event: string, payload: any) => {
            if (event === SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1) {
                return { ok: true, answer: rows.find(row => !(payload.waitingLocalIds ?? []).includes(row.localId)) ?? null };
            }
            if (event === SESSION_PENDING_NATIVE_ANSWER_SETTLE_EVENT_V1) {
                settled.push([payload.localId.slice(0, 2), payload.outcome]);
                rows.splice(rows.findIndex(row => row.localId === payload.localId), 1);
            }
            return { ok: true };
        };
        sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck });
        userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const { default: axios } = await import('axios');
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 503, data: {} });
        const { ApiSessionClient } = await import('./sessionClient');
        const { ProviderEnforcedPermissionHandler } = await import('@/agent/permissions/providerEnforced/handler');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', session);
        const fixture = client as unknown as {
            agentState: AgentState;
            sessionSyncPendingInputServerContractResult: { pendingInputProtocolVersion: number };
            pendingNativeAnswerDrain: Promise<void> | null;
        };
        // The Home saves the Session's state here; only its answer about the turns fails.
        vi.spyOn(client, 'updateAgentState').mockImplementation(async update => { fixture.agentState = update(fixture.agentState); });
        const handler = new ProviderEnforcedPermissionHandler(client, { logPrefix: '[Kept answers]' });
        const ask = (id: string) => handler.handleToolCall(id, 'Bash', { command: 'echo harmless' }, { turnId: 'asked' });
        try {
            const bb = ask('bb');
            await vi.waitFor(() => expect(client.getAgentStateSnapshot()?.requests?.bb).toBeDefined());
            fixture.sessionSyncPendingInputServerContractResult = { pendingInputProtocolVersion: 6 };
            client.notifyPendingNativeAnswerRequestReady();
            await expect(bb).resolves.toMatchObject({ decision: 'approved' });
            await vi.waitFor(() => expect(fixture.pendingNativeAnswerDrain).toBeNull());
            expect(get.mock.calls.some(([url]) => url.endsWith('/v1/sessions/session-1/turns'))).toBe(true);
            expect(settled).toEqual([['bb', 'applied']]);

            // The Agent asks again: nothing else wakes the answer. (The stubbed connection has no Home contract of its own.)
            fixture.sessionSyncPendingInputServerContractResult = { pendingInputProtocolVersion: 6 };
            await expect(ask('aa')).resolves.toMatchObject({ decision: 'approved' });
            await vi.waitFor(() => expect(fixture.pendingNativeAnswerDrain).toBeNull());
            expect(settled).toEqual([['bb', 'applied'], ['aa', 'applied']]);
            expect(rows).toEqual([]);
        } finally {
            await handler.reset();
            await client.close();
        }
    });

    it('waits at the oldest answer on a Home that cannot skip it, and still applies both', async () => {
        const result = await drain(() => {}, true, false, undefined, { ids: ['aa', 'bb'], homeSkips: false });
        expect(result.beforeRejoin).toEqual({ applied: [], settled: [] });
        expect(result.applied).toEqual([{ id: 'aa', approved: true }, { id: 'bb', approved: true }]);
        expect(result.left).toBe(0);
    });

    it('looks again when the Home reports that a turn ended elsewhere', async () => {
        vi.resetModules();
        let reads = 0;
        const emitWithAck = async (event: string) => {
            if (event === SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1) reads += 1;
            return { ok: true, answer: null };
        };
        sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck });
        userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'session-1' }));
        const fixture = client as unknown as {
            sessionSyncPendingInputServerContractResult: { pendingInputProtocolVersion: number };
            updateRuntime: { handleUpdate(update: unknown, options: { source: 'session-scoped' }): void };
            pendingNativeAnswerDrain: Promise<void> | null;
        };
        const report = async (seq: number, latestTurnStatus: 'in_progress' | 'failed') => {
            fixture.sessionSyncPendingInputServerContractResult = { pendingInputProtocolVersion: 6 };
            fixture.updateRuntime.handleUpdate({ id: `turn-${seq}`, seq, createdAt: 1, body: { t: 'update-session', id: 'session-1',
                latestTurnId: 'turn-of-the-ended-process', latestTurnStatus, latestTurnStatusObservedAt: seq } }, { source: 'session-scoped' });
            await vi.waitFor(() => expect(fixture.pendingNativeAnswerDrain).toBeNull());
        };
        try {
            fixture.sessionSyncPendingInputServerContractResult = { pendingInputProtocolVersion: 6 };
            client.bindPendingNativeAnswerHandler(async () => 'applied');
            await vi.waitFor(() => expect(fixture.pendingNativeAnswerDrain).toBeNull());
            reads = 0;
            await report(1, 'in_progress');
            expect(reads).toBe(0);
            await report(2, 'failed');
            expect(reads).toBe(1);
        } finally {
            await client.close();
        }
    });

    it.each([
        ['its content is damaged', (rows: PendingNativeAnswerV1[]) => { rows[0] = { ...rows[0]!, content: { t: 'encrypted', c: 'AAAA' } }; }],
        ['the encryption of the Session changed', (rows: PendingNativeAnswerV1[]) => { rows[0] = { ...rows[0]!, content: { t: 'plain', v: { id: 'aa', approved: true } } }; }],
        ['it belongs to another row', (rows: PendingNativeAnswerV1[]) => { rows[0] = { ...rows[0]!, content: rows[1]!.content }; }],
    ])('ends an answer that cannot be opened because %s, and applies the next one', async (_what, change) => {
        const result = await drain(change);
        expect(result.settled).toEqual([[result.unopenable, 'permission_request_not_found'], [result.good, 'applied']]);
        expect(result.applied).toEqual([{ id: 'bb', approved: true }]);
    });

    it('gives an answer to the Agent only once when that fails, and applies the next one', async () => {
        const result = await drain(() => {}, true, true);
        expect(result.applied).toEqual([{ id: 'aa', approved: true }, { id: 'bb', approved: true }]);
        expect(result.settled).toEqual([[result.unopenable, 'permission_request_not_found'], [result.good, 'applied']]);
    });

    it.each([true, false])('says why an answer was refused, and an older Home still ends it (known there: %s)', async homeKnowsIt => {
        const outcome = 'permission_exceeds_ceiling';
        const result = await drain(() => {}, true, false, { outcome, homeKnowsIt });
        expect(result.applied).toEqual([{ id: 'aa', approved: true }, { id: 'bb', approved: true }]);
        expect(result.settled).toEqual([[result.unopenable, outcome],
            ...(homeKnowsIt ? [] : [[result.unopenable, 'permission_request_not_found']]), [result.good, 'applied']]);
        expect(result.left).toBe(0);
    });

    it('keeps the answers while the content of the Session is not ready', async () => {
        expect(await drain(() => {}, false)).toMatchObject({ applied: [], settled: [], left: 2 });
    });

    it('fetches a kept answer once per pushed version, whichever feed is first', async () => {
        vi.resetModules();
        let reads = 0;
        let hold: Promise<void> | null = null;
        const emitWithAck = async (event: string) => {
            if (event !== SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1) return { ok: true };
            reads += 1;
            await hold;
            return { ok: true, answer: null };
        };
        const sessionSocket = sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck });
        const userSocket = userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const { ApiSessionClient } = await import('./sessionClient');
        const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'session-1' }));
        const fixture = client as unknown as {
            sessionSyncPendingInputServerContractResult: { pendingInputProtocolVersion: number };
            materializationRuntime: { applyPendingQueueState(state: object): void };
            updateRuntime: { handleUpdate(update: unknown, options: { source: 'session-scoped' | 'user-scoped' }): void };
            pendingNativeAnswerDrain: Promise<void> | null;
        };
        const push = (pendingVersion: number, source: 'session-scoped' | 'user-scoped') => {
            // The stubbed connection finishes its own start in between and offers no contract.
            fixture.sessionSyncPendingInputServerContractResult = { pendingInputProtocolVersion: 6 };
            fixture.updateRuntime.handleUpdate({
                id: `${source}-${pendingVersion}`, seq: pendingVersion, createdAt: 1,
                body: { t: 'pending-changed', sid: 'session-1', pendingCount: 0, pendingBlockedCount: 0, pendingVersion },
            }, { source });
        };
        const idle = () => vi.waitFor(() => expect(fixture.pendingNativeAnswerDrain).toBeNull());
        try {
            expect([sessionSocket.connected, userSocket.connected]).toEqual([true, true]);
            fixture.sessionSyncPendingInputServerContractResult = { pendingInputProtocolVersion: 6 };
            client.bindPendingNativeAnswerHandler(async () => 'applied');
            await idle();
            reads = 0;

            push(7, 'session-scoped');
            await idle();
            push(7, 'user-scoped');
            await idle();
            expect(reads).toBe(1);

            push(8, 'user-scoped');
            await idle();
            push(8, 'session-scoped');
            await idle();
            expect(reads).toBe(2);

            // A claim answer carried version 9 first: its push still fetches the kept answer.
            fixture.materializationRuntime.applyPendingQueueState({ known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 9 });
            push(9, 'session-scoped');
            await idle();
            push(9, 'user-scoped');
            await idle();
            expect(reads).toBe(3);

            // Version 11 arrives while the read for version 10 still runs.
            let release!: () => void;
            hold = new Promise<void>(resolve => { release = resolve; });
            push(10, 'session-scoped');
            await vi.waitFor(() => expect(reads).toBe(4));
            push(10, 'user-scoped');
            push(11, 'session-scoped');
            push(11, 'user-scoped');
            hold = null;
            release();
            await idle();
            expect(reads).toBe(5);

        } finally {
            await client.close();
        }
    });
});

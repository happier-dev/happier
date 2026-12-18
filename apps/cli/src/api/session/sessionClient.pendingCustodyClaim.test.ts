import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { afterEach, describe, expect, it, vi } from 'vitest';


import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import {
    type ApiSessionSocketStub,
    createApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;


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
            await params.onConnected?.();
        },
        stop: async () => {},
    }),
}));


afterEach(() => {
    vi.restoreAllMocks();
    sessionSocketStub = null;
    userSocketStub = null;
});

describe('ApiSessionClient Pending custody before a claim', () => {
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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import * as z from 'zod/mini';

const mockDb = vi.hoisted(() => ({
    $transaction: vi.fn(),
}));

vi.mock('@/storage/db', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/db')>();
    return {
        ...actual,
        db: mockDb,
    };
});

import {
    clearRuntimeHomeBaseEnv,
    freezeRuntimeHomeBaseEnv,
} from '@/app/home/settings/startupHomeEnv';
import {
    enforceLoginEligibility,
    invalidateLoginEligibilityPositiveCache,
} from '@/app/auth/enforceLoginEligibility';
import { normalizePostgresSessionMessageRawRow } from '@/app/api/routes/session/sessionMessagePageProjection';
import { decodeStoredSessionMessage } from '@/storage/sessionMessageContent';
import {
    admitImmutableResponse,
    admitResponse,
    enableSchemaValidation,
    recordAssembledResponse,
} from '@/app/api/utils/enableSchemaValidation';
import { enableMonitoring } from '@/app/api/utils/enableMonitoring';
import { httpRequestsCounter } from '@/app/monitoring/metrics/index';
import { withStatementTiming } from '@/storage/prismaDriverAdapters';
import { AsyncLock, LockAdmissionDeadlineExceededError } from '@/utils/runtime/lock';
import { LRUTtlMap } from '@/utils/collections/lru';
import { parseStoredSessionLatestTurnStatus } from '@/app/session/listing/rows';
import { PrimaryTurnStatusV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import {
    acquireSessionAccountCursorLocksWithMutationContextInTx,
    hasHeldSessionFollowSourceDestinationsInTx,
} from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { inTx } from '@/storage/inTx';
import { inTxPostgresControlStatementMock } from '@/app/api/testkit/dbMocks';
import type { SqlDriverAdapterFactory, Transaction } from '@prisma/driver-adapter-utils';
import type { VerifiedAuthToken } from '@/app/auth/auth';

function createVerifiedToken(userId: string): VerifiedAuthToken {
    return {
        userId,
        legacy: false,
        authTokenKind: 'account',
        authority: 'present_user',
    };
}

describe('W26-D Live V8 CPU & Write-TX Cost Contracts', () => {
    beforeEach(() => {
        clearRuntimeHomeBaseEnv();
        invalidateLoginEligibilityPositiveCache();
    });

    afterEach(() => {
        clearRuntimeHomeBaseEnv();
        invalidateLoginEligibilityPositiveCache();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('B1: enforceLoginEligibility reads frozen runtime base env with 0 process.env lookups on warm positive hits while staying live when unfrozen', async () => {
        vi.stubEnv('AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS', '15000');
        vi.stubEnv('AUTH_LOGIN_ELIGIBILITY_CACHE_MAX_ENTRIES', '1000');
        freezeRuntimeHomeBaseEnv(process.env);

        const readEnv = vi.fn(async () => ({ ...process.env }));
        const verifiedCredential = createVerifiedToken('acc-w26d-1');

        // First call populates positive cache.
        const first = await enforceLoginEligibility({
            accountId: 'acc-w26d-1',
            readEnv,
            verifiedCredential,
        });
        expect(first).toEqual({ ok: true });
        expect(readEnv).toHaveBeenCalledTimes(1);

        // Steady-state warm hits under frozen base env must NOT touch mutable process.env!
        const envSpy = vi.spyOn(process, 'env', 'get');
        for (let i = 0; i < 20; i += 1) {
            const hit = await enforceLoginEligibility({
                accountId: 'acc-w26d-1',
                readEnv,
                verifiedCredential,
            });
            expect(hit).toEqual({ ok: true });
        }
        expect(readEnv).toHaveBeenCalledTimes(1);
        expect(envSpy).toHaveBeenCalledTimes(0);
        envSpy.mockRestore();

        // When unfrozen (tests), live process.env mutations disable cache immediately.
        clearRuntimeHomeBaseEnv();
        vi.stubEnv('AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS', '0');
        const uncached = await enforceLoginEligibility({
            accountId: 'acc-w26d-1',
            readEnv,
            verifiedCredential,
        });
        expect(uncached).toEqual({ ok: true });
        expect(readEnv).toHaveBeenCalledTimes(2);
    });

    it('B2: normalizePostgresSessionMessageRawRow keeps contentBytes zero-copy and decodes identically', () => {
        const rawBytes = Buffer.from('w26d-ciphertext-bytes', 'utf8');
        const now = new Date('2026-12-07T12:00:00.000Z');
        const normalized = normalizePostgresSessionMessageRawRow({
            id: 'msg-1',
            sessionId: 'sess-1',
            seq: 42,
            localId: 'loc-1',
            sidechainId: null,
            messageRole: 'user',
            contentBytes: rawBytes,
            content: null,
            toolOutputExpiredAfterDays: null,
            deliveryResolution: null,
            acceptedTurnKind: null,
            acceptedTurnId: null,
            turnStartWitnessId: null,
            createdAt: now,
            updatedAt: now,
            sourceCreatedAt: null,
            sourceUpdatedAt: null,
            transcriptObservationProvenance: null,
            surfaceItemReference: null,
            inputAdmissionReceipt: null,
            authorAccountId: 'acc-1',
            hasToolOutput: false,
        });

        // Zero-copy: must share the exact underlying ArrayBuffer instead of allocating & copying bytes!
        expect(normalized.contentBytes).not.toBeNull();
        expect(normalized.contentBytes!.buffer).toBe(rawBytes.buffer);
        expect(normalized.contentBytes!.byteOffset).toBe(rawBytes.byteOffset);
        expect(normalized.contentBytes!.byteLength).toBe(rawBytes.byteLength);
        expect(normalized.createdAt).toBe(now);
        expect(normalized.updatedAt).toBe(now);

        const decoded = decodeStoredSessionMessage(normalized);
        expect(decoded.content).toEqual({
            t: 'encrypted',
            c: rawBytes.toString('base64'),
        });
    });

    it('B3: enableSchemaValidation preserves schema enforcement, admitResponse, admitImmutableResponse, and recordAssembledResponse', async () => {
        const app = Fastify();
        enableSchemaValidation(app);
        const ResponseSchema = z.strictObject({
            ok: z.boolean(),
            value: z.number(),
        });
        const ImmutableSchema = z.strictObject({
            version: z.number(),
        });
        const frozenPayload = admitImmutableResponse(ImmutableSchema, { version: 7 });

        app.get('/admitted', { schema: { response: { 200: ResponseSchema } } }, async () =>
            admitResponse(ResponseSchema, { ok: true, value: 1 }),
        );
        app.get('/assembled', { schema: { response: { 200: ResponseSchema } } }, async () =>
            recordAssembledResponse(ResponseSchema, { ok: true, value: 2 }),
        );
        app.get('/immutable', { schema: { response: { 200: ImmutableSchema } } }, async () => frozenPayload);
        app.get('/invalid', { schema: { response: { 200: ResponseSchema } } }, async () => ({ ok: 'nope', value: 3 } as never));

        try {
            const r1 = await app.inject({ method: 'GET', url: '/admitted' });
            expect(r1.statusCode).toBe(200);
            expect(r1.json()).toEqual({ ok: true, value: 1 });

            const r2 = await app.inject({ method: 'GET', url: '/assembled' });
            expect(r2.statusCode).toBe(200);
            expect(r2.json()).toEqual({ ok: true, value: 2 });

            const r3 = await app.inject({ method: 'GET', url: '/immutable' });
            expect(r3.statusCode).toBe(200);
            expect(r3.json()).toEqual({ version: 7 });

            const r4 = await app.inject({ method: 'GET', url: '/invalid' });
            expect(r4.statusCode).toBe(500);
        } finally {
            await app.close();
        }
    });

    it('B4: enableMonitoring reuses cached Prometheus label objects across repeated requests to the same route/status', async () => {
        const app = Fastify();
        enableMonitoring(app as never);
        app.get('/v2/test-monitor-route', async () => ({ ok: true }));

        const incSpy = vi.spyOn(httpRequestsCounter, 'inc');
        try {
            const first = await app.inject({ method: 'GET', url: '/v2/test-monitor-route' });
            const second = await app.inject({ method: 'GET', url: '/v2/test-monitor-route' });
            expect(first.statusCode).toBe(200);
            expect(second.statusCode).toBe(200);

            const routeCalls = incSpy.mock.calls.filter(
                (call) => (call[0] as { route?: string } | undefined)?.route === '/v2/test-monitor-route',
            );
            expect(routeCalls).toHaveLength(2);
            // Exact same cached label object identity — 0 per-request label object allocations!
            expect(routeCalls[0]![0]).toBe(routeCalls[1]![0]);
        } finally {
            await app.close();
        }
    });

    it('B5: withStatementTiming uses a monomorphic Transaction class and accurately observes success and error timings', async () => {
        const observed: number[] = [];
        const createInnerTx = (): Transaction => ({
            provider: 'postgres',
            adapterName: '@prisma/adapter-pg',
            options: { usePhantomQuery: false },
            queryRaw: vi.fn(async () => ({ columnNames: [], columnTypes: [], rows: [] })),
            executeRaw: vi.fn(async () => 1),
            commit: vi.fn(async () => {}),
            rollback: vi.fn(async () => {}),
            createSavepoint: vi.fn(async () => {}),
            rollbackToSavepoint: vi.fn(async () => {}),
            releaseSavepoint: vi.fn(async () => {}),
        });
        const baseFactory: SqlDriverAdapterFactory = {
            provider: 'postgres',
            adapterName: '@prisma/adapter-pg',
            connect: async () => ({
                provider: 'postgres',
                adapterName: '@prisma/adapter-pg',
                queryRaw: vi.fn(async () => ({ columnNames: [], columnTypes: [], rows: [] })),
                executeRaw: vi.fn(async () => {
                    throw new Error('boom');
                }),
                executeScript: vi.fn(async () => {}),
                startTransaction: vi.fn(async () => createInnerTx()),
                dispose: vi.fn(async () => {}),
            }),
        };

        const timed = withStatementTiming(baseFactory, (ms) => observed.push(ms));
        const adapter = await timed.connect();
        await adapter.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
        await expect(adapter.executeRaw({ sql: 'UPDATE x', args: [], argTypes: [] })).rejects.toThrow('boom');

        const tx1 = await adapter.startTransaction();
        const tx2 = await adapter.startTransaction();
        // Monomorphic TimedTransaction class prototype (not per-tx plain object literal with closures!)
        expect(Object.getPrototypeOf(tx1)).toBe(Object.getPrototypeOf(tx2));
        expect(Object.getPrototypeOf(tx1)).not.toBe(Object.prototype);

        await tx1.queryRaw({ sql: 'SELECT 2', args: [], argTypes: [] });
        expect(await tx1.executeRaw({ sql: 'UPDATE y', args: [], argTypes: [] })).toBe(1);
        await tx1.commit();
        expect(observed).toHaveLength(4);
    });

    it('B6a: AsyncLock.inLock enters uncontended critical sections synchronously without an extra microtask suspension', async () => {
        const lock = new AsyncLock(1);
        let enteredSynchronously = false;
        const p = lock.inLock(() => {
            enteredSynchronously = true;
            return 'done';
        });
        // Uncontended acquisition must invoke func() synchronously before returning the Promise!
        expect(enteredSynchronously).toBe(true);
        await expect(p).resolves.toBe('done');

        // Contended ordering and deadline expiration remain exact.
        const order: number[] = [];
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        const first = lock.inLock(async () => {
            order.push(1);
            await firstGate;
        });
        const second = lock.inLock(() => {
            order.push(2);
        });
        const expired = lock.inLock(() => {
            order.push(3);
        }, { deadlineAtMs: Date.now() - 1 });
        await expect(expired).rejects.toBeInstanceOf(LockAdmissionDeadlineExceededError);
        releaseFirst();
        await Promise.all([first, second]);
        expect(order).toEqual([1, 2]);
    });

    it('B6b: LRUTtlMap.get avoids Map.prototype.values() iterator allocations on steady-state non-expired hits', () => {
        let nowMs = 1_000;
        const cache = new LRUTtlMap<string, number>({
            maxSize: 10,
            ttlMs: 15_000,
            now: () => nowMs,
        });
        cache.set('a', 1);
        cache.set('b', 2);
        cache.set('c', 3);

        // Warm once so oldestAccessedAt is known.
        expect(cache.get('b')).toBe(2);

        const valuesSpy = vi.spyOn(Map.prototype, 'values');
        for (let i = 0; i < 50; i += 1) {
            nowMs += 10;
            expect(cache.get('b')).toBe(2);
            expect(cache.get('c')).toBe(3);
        }
        expect(valuesSpy).toHaveBeenCalledTimes(0);
        valuesSpy.mockRestore();

        // Advancing past TTL still expires stale entries accurately!
        nowMs += 16_000;
        expect(cache.get('a')).toBeUndefined();
        expect(cache.get('b')).toBeUndefined();
        expect(cache.size).toBe(0);
    });

    it('B6c: parseStoredSessionLatestTurnStatus validates all PrimaryTurnStatusV1 literals without calling Zod safeParse', () => {
        // Warm once.
        expect(parseStoredSessionLatestTurnStatus('completed')).toBe('completed');
        const safeParseSpy = vi.spyOn(PrimaryTurnStatusV1Schema, 'safeParse');

        for (const valid of ['in_progress', 'waiting', 'completed', 'cancelled', 'failed'] as const) {
            expect(parseStoredSessionLatestTurnStatus(valid)).toBe(valid);
        }
        expect(parseStoredSessionLatestTurnStatus('unknown')).toBeNull();
        expect(parseStoredSessionLatestTurnStatus('')).toBeNull();
        expect(parseStoredSessionLatestTurnStatus(null)).toBeNull();
        expect(parseStoredSessionLatestTurnStatus(undefined)).toBeNull();
        expect(safeParseSpy).toHaveBeenCalledTimes(0);
    });

    it('Part A: acquireSessionAccountCursorLocksWithMutationContextInTx folds entry fence + mutation context into 1 SQL round-trip and tracks outgoing follow destinations', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        const queryRawUnsafe = vi.fn(async () => [{
            hasCollective: false,
            hasOutgoingSourceFollowEdges: false,
            outgoingSourceFollowSessionIds: [],
            projectionSessionIds: ['sess-1'],
            accountIds: ['owner-1'],
            presentAccountIds: ['owner-1'],
            lockedSessionCount: 1,
            directGrantCount: 0,
            targetSessionExists: true,
            foldedMutationContext: {
                id: 'sess-1',
                primaryTeamId: null,
                metadataLayoutVersion: 1,
                accountId: 'owner-1',
                seq: 3,
                currentStorageState: 'hosted',
                acceptedThroughServerSeq: null,
                materializationPublicationId: null,
                materializedThroughSourceAt: null,
                publishedThroughServerSeq: null,
                tag: 'tag-1',
                encryptionMode: 'plain',
                agentStateVersion: 0,
                latestTurnStatusObservedAt: null,
                projectKey: null,
                runtimeMachineTarget: null,
                launchProfileDigest: null,
                runtimeActivityScheduledWake: null,
                latestReadyEventSeq: null,
                latestTurnId: null,
                pendingCount: 0,
                pendingBlockedCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                latestTurnStatus: null,
                lastRuntimeIssue: null,
                active: true,
                archivedAt: null,
                accountStatus: 'active',
                ownerAccountId: 'owner-1',
                ownerAccountName: 'Owner',
                ownerAccountFirstName: null,
                ownerAccountLastName: null,
                ownerAccountUsername: null,
                ownerAccountAvatar: null,
                followCandidates: [],
            },
        }]);
        const fakeRawTx = {
            ...inTxPostgresControlStatementMock,
            $queryRawUnsafe: queryRawUnsafe,
        };
        mockDb.$transaction.mockImplementationOnce((async (fn: (tx: unknown) => Promise<unknown>) =>
            await fn(fakeRawTx)) as never);
        await inTx(async (tx) => {
            expect(hasHeldSessionFollowSourceDestinationsInTx(tx, 'sess-1')).toBeUndefined();
            const folded = await acquireSessionAccountCursorLocksWithMutationContextInTx(tx, {
                sessionId: 'sess-1',
                actorUserId: 'owner-1',
                includeFollowCandidates: true,
            });
            expect(queryRawUnsafe).toHaveBeenCalledTimes(1);
            expect(folded?.foldedRow?.id).toBe('sess-1');
            expect(folded?.foldedRow?.accountStatus).toBe('active');
            expect(hasHeldSessionFollowSourceDestinationsInTx(tx, 'sess-1')).toBe(false);
        }, { isolationLevel: 'ReadCommitted' });
    });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { eventRouter } from '@/app/events/eventRouter';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import {
    isDiscussionReplyDestinationCurrentInTx,
    prepareDiscussionReplyDestinationsInTx,
    projectSessionInputRepliesFromTurnInTx,
    readSessionMessageRepliesInTx,
    withdrawDiscussionInputRepliesInTx,
} from '@/app/session/messages/sessionMessageReply';
import { readPendingActivationControllerAccountIdsInTx } from './pendingActivationAuthorization';
import { materializeNextPendingMessage } from './materializeNextPendingMessage';
import {
    blockPendingDelivery,
    enqueuePendingMessage,
    enqueuePendingMessageByAuthenticatedMachine,
    listPendingMessages,
    resolveAcceptedPendingDelivery,
    updatePendingRequestedAction,
} from './pendingMessageService';

type TxAndSqlMeasurement<T> = Readonly<{
    result: T;
    totalOps: number;
    totalTxOps: number;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
    countForModel: (model: string) => number;
    countFor: (model: string, action: string) => number;
    countsSnapshot: Readonly<Record<string, number>>;
}>;

/**
 * Observes real Prisma SQLite requests across every interactive transaction
 * (`inTx` / `inReadSnapshot`) and records peak per-tx concurrency
 * (`maxConcurrentTxOps`) plus exact per-model / per-action SQL counts.
 */
async function measureTxAndSql<T>(label: string, fn: () => Promise<T>): Promise<TxAndSqlMeasurement<T>> {
    const inFlightByTx = new Map<string, string[]>();
    const countsByModel = new Map<string, number>();
    const countsByModelAction = new Map<string, number>();
    let totalOps = 0;
    let totalTxOps = 0;
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            totalOps += 1;
            const model = req.model ?? 'raw';
            const opName = `${model}.${req.action}`;
            countsByModel.set(model, (countsByModel.get(model) ?? 0) + 1);
            countsByModelAction.set(opName, (countsByModelAction.get(opName) ?? 0) + 1);
            if (!req.transactionId) return;
            totalTxOps += 1;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(', ')}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const result = await fn();
        const countsSnapshot: Record<string, number> = {};
        for (const [k, v] of [...countsByModelAction.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            countsSnapshot[k] = v;
        }
        return {
            result,
            totalOps,
            totalTxOps,
            maxConcurrentTxOps,
            overlaps,
            countForModel: (model: string) => countsByModel.get(model) ?? 0,
            countFor: (model: string, action: string) => countsByModelAction.get(`${model}.${action}`) ?? 0,
            countsSnapshot,
        };
    } finally {
        stop();
    }
}

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });

describe('W95A-6 Pending Queue Counts & Tx Serialization Contract (SQLite)', () => {
    let harness: LightSqliteHarness;
    let previousStoragePolicy: string | undefined;

    beforeAll(async () => {
        previousStoragePolicy = process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-w95a6-pending-', initAuth: true });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
        if (previousStoragePolicy === undefined) delete process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        else process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = previousStoragePolicy;
    });

    async function createBoundSessionFixture() {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });
        const homeId = await getOrCreateServerIdentityId();
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                installationId: randomUUID(),
                active: true,
                metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        const committedFence = new Date(Date.now());
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `s-${randomUUID()}`,
                metadata: '{}',
                encryptionMode: 'plain',
                active: true,
                lastActiveAt: committedFence,
                publisherGeneration: 1n,
                pendingVersion: 7,
            },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'opaque' },
        });
        await db.session.update({
            where: { id: session.id },
            data: {
                runtimeMachineTarget: {
                    homeId,
                    accountId: owner.id,
                    sessionId: session.id,
                    machineId: machine.id,
                    installationId: machine.installationId!,
                },
            },
        });
        const publisherAuthority = {
            accountId: owner.id,
            sessionId: session.id,
            machineId: machine.id,
            committedFence,
        };
        return { owner, outsider, homeId, machine, session, publisherAuthority };
    }

    it('reads only a FIFO head and its body as the ordinary Pending backlog grows', async () => {
        async function claimFromQueue(count: number) {
            const { owner, session, publisherAuthority } = await createBoundSessionFixture();
            const head = await enqueuePendingMessage({ actorUserId: owner.id, sessionId: session.id,
                localId: 'fifo-head', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'head' } } },
                requestedAction: { v: 1, kind: 'enqueue' },
                authentication });
            expect(head).toMatchObject({ ok: true });
            if (count > 1) {
                await db.sessionPendingMessage.createMany({ data: Array.from({ length: count - 1 }, (_, index) => ({
                    sessionId: session.id, localId: `queued-${index}`, position: index + 10,
                    status: 'queued' as const, messageRole: 'user', authorAccountId: owner.id,
                    content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'queued' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                })) });
                await db.session.update({ where: { id: session.id }, data: { pendingCount: count } });
            }
            const reads: { rows: number; bodies: number }[] = [];
            const stop = observeSqliteRequests({ after(request, result) {
                if (request.model !== 'SessionPendingMessage' || !request.action.startsWith('find')) return;
                const rows = Array.isArray(result) ? result : result ? [result] : [];
                reads.push({ rows: rows.length, bodies: rows.filter(row => row && 'content' in row).length });
            } });
            try {
                await expect(materializeNextPendingMessage({ actorUserId: owner.id, sessionId: session.id, publisherAuthority,
                    deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).resolves
                    .toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'fifo-head', providerAction: 'send' } });
                return reads;
            } finally { stop(); }
        }

        const small = await claimFromQueue(1);
        const large = await claimFromQueue(1_001);
        expect(large).toEqual(small);
        expect(large.reduce((total, read) => total + read.bodies, 0)).toBe(1);
        expect(large.every(read => read.rows <= 1)).toBe(true);
    });

    it('looks at an empty Pending queue once and still claims past a stale zero counter', async () => {
        const { owner, session, publisherAuthority } = await createBoundSessionFixture();
        const claim = () => materializeNextPendingMessage({ actorUserId: owner.id, sessionId: session.id, publisherAuthority,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });

        const empty = await measureTxAndSql('claim(empty)', claim);
        expect(empty.result).toMatchObject({ ok: true, didMaterialize: false, pendingCount: 0 });
        expect(empty.countForModel('SessionPendingMessage'), JSON.stringify(empty.countsSnapshot)).toBe(1);

        expect(await enqueuePendingMessage({ actorUserId: owner.id, sessionId: session.id, localId: 'behind-stale-zero',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'waiting' } } },
            requestedAction: { v: 1, kind: 'enqueue' }, authentication })).toMatchObject({ ok: true });
        await db.session.update({ where: { id: session.id }, data: { pendingCount: 0 } });
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'behind-stale-zero' } });
    });

    it('drops both redundant COUNT(*) queries in execution-run listPendingMessages, serializes tx ops, and enforces cross-account refusal', async () => {
        const { owner, outsider, session } = await createBoundSessionFixture();
        const runId = `run-list-${randomUUID()}`;
        const otherRunId = `run-other-${randomUUID()}`;

        // Seed 3 queued rows for runId (2 unblocked, 1 blocked), 1 visible discarded, 1 hidden discarded,
        // plus primary-session rows and another run's rows to prove exact target scoping.
        await db.sessionPendingMessage.createMany({
            data: [
                {
                    sessionId: session.id,
                    targetExecutionRunId: runId,
                    localId: 'run-q-1',
                    position: 1,
                    status: 'queued',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'q1' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
                {
                    sessionId: session.id,
                    targetExecutionRunId: runId,
                    localId: 'run-q-2',
                    position: 2,
                    status: 'queued',
                    deliveryState: 'blocked',
                    deliveryBlockedReason: 'delivery_outcome_uncertain',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'q2-blocked' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
                {
                    sessionId: session.id,
                    targetExecutionRunId: runId,
                    localId: 'run-q-3',
                    position: 3,
                    status: 'queued',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'q3' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
                {
                    sessionId: session.id,
                    targetExecutionRunId: runId,
                    localId: 'run-d-visible',
                    position: 4,
                    status: 'discarded',
                    discardedAt: new Date(),
                    discardedReason: 'failed',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'd-vis' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
                {
                    sessionId: session.id,
                    targetExecutionRunId: runId,
                    localId: 'run-d-hidden',
                    position: 5,
                    status: 'discarded',
                    discardedAt: new Date(),
                    discardedReason: 'resent_as_new',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'd-hid' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
                {
                    sessionId: session.id,
                    targetExecutionRunId: otherRunId,
                    localId: 'other-run-q-1',
                    position: 6,
                    status: 'queued',
                    deliveryState: 'blocked',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'other' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
            ],
        });
        // Enqueue a genuine server-admitted primary pending row so projectPendingMessageRows
        // resolves its authenticatedAccount actor concurrently with activation hold reads on HEAD.
        expect(await enqueuePendingMessage({
            actorUserId: owner.id,
            sessionId: session.id,
            localId: 'primary-q-1',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'primary' } } },
            requestedAction: { v: 1, kind: 'enqueue' },
            authentication,
        })).toMatchObject({ ok: true, didWrite: true });
        const expectedPendingVersion = (await db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { pendingVersion: true },
        })).pendingVersion;

        // 1A. Execution-run listPendingMessages with includeDiscarded=true (pendingMessageService.ts:598-625)
        const runListWithDiscarded = await measureTxAndSql('listPendingMessages(run,includeDiscarded=true)', () =>
            listPendingMessages({
                actorUserId: owner.id,
                sessionId: session.id,
                targetExecutionRunId: runId,
                includeDiscarded: true,
                authentication,
            }),
        );
        console.info('[W95A6-METRIC] listPendingMessages(run,includeDiscarded=true)', JSON.stringify({
            maxConcurrentTxOps: runListWithDiscarded.maxConcurrentTxOps,
            totalTxOps: runListWithDiscarded.totalTxOps,
            pendingCountQueries: runListWithDiscarded.countFor('SessionPendingMessage', 'aggregate'),
            pendingGroupByQueries: runListWithDiscarded.countFor('SessionPendingMessage', 'groupBy'),
            pendingFindManyQueries: runListWithDiscarded.countFor('SessionPendingMessage', 'findMany'),
            counts: runListWithDiscarded.countsSnapshot,
        }));

        // 1B. Execution-run listPendingMessages with includeDiscarded=false
        const runListQueuedOnly = await measureTxAndSql('listPendingMessages(run,includeDiscarded=false)', () =>
            listPendingMessages({
                actorUserId: owner.id,
                sessionId: session.id,
                targetExecutionRunId: runId,
                includeDiscarded: false,
                authentication,
            }),
        );
        console.info('[W95A6-METRIC] listPendingMessages(run,includeDiscarded=false)', JSON.stringify({
            maxConcurrentTxOps: runListQueuedOnly.maxConcurrentTxOps,
            totalTxOps: runListQueuedOnly.totalTxOps,
            pendingCountQueries: runListQueuedOnly.countFor('SessionPendingMessage', 'aggregate'),
            pendingGroupByQueries: runListQueuedOnly.countFor('SessionPendingMessage', 'groupBy'),
            pendingFindManyQueries: runListQueuedOnly.countFor('SessionPendingMessage', 'findMany'),
        }));

        // 1C. Primary-session listPendingMessages (exercises projectPendingSessionMessageRows at pendingMessageService.ts:435)
        const primaryList = await measureTxAndSql('listPendingMessages(primary)', () =>
            listPendingMessages({
                actorUserId: owner.id,
                sessionId: session.id,
                includeDiscarded: false,
                authentication,
            }),
        );
        console.info('[W95A6-METRIC] listPendingMessages(primary)', JSON.stringify({
            maxConcurrentTxOps: primaryList.maxConcurrentTxOps,
            totalTxOps: primaryList.totalTxOps,
        }));

        // Parity assertions
        expect(runListWithDiscarded.result.ok).toBe(true);
        if (!runListWithDiscarded.result.ok) throw new Error(runListWithDiscarded.result.error);
        expect(runListWithDiscarded.result.targetPendingState).toEqual({
            pendingCount: 3,
            pendingBlockedCount: 1,
            pendingVersion: expectedPendingVersion,
        });
        expect(runListWithDiscarded.result.pending.map(r => r.localId)).toEqual([
            'run-q-1',
            'run-q-2',
            'run-q-3',
            'run-d-visible',
        ]);

        expect(runListQueuedOnly.result.ok).toBe(true);
        if (!runListQueuedOnly.result.ok) throw new Error(runListQueuedOnly.result.error);
        expect(runListQueuedOnly.result.targetPendingState).toEqual({
            pendingCount: 3,
            pendingBlockedCount: 1,
            pendingVersion: expectedPendingVersion,
        });
        expect(runListQueuedOnly.result.pending.map(r => r.localId)).toEqual([
            'run-q-1',
            'run-q-2',
            'run-q-3',
        ]);

        expect(primaryList.result.ok).toBe(true);
        if (!primaryList.result.ok) throw new Error(primaryList.result.error);
        expect(primaryList.result.pending.map(r => r.localId)).toEqual(['primary-q-1']);

        // Cost & tx-serialization assertions (FAIL on unmodified HEAD)
        expect(runListWithDiscarded.maxConcurrentTxOps).toBe(1);
        expect(runListWithDiscarded.overlaps).toEqual([]);
        expect(runListWithDiscarded.countFor('SessionPendingMessage', 'aggregate')).toBe(0);
        expect(runListWithDiscarded.countFor('SessionPendingMessage', 'groupBy')).toBe(0);
        expect(runListWithDiscarded.countFor('SessionPendingMessage', 'findMany')).toBe(2);

        expect(runListQueuedOnly.maxConcurrentTxOps).toBe(1);
        expect(runListQueuedOnly.overlaps).toEqual([]);
        expect(runListQueuedOnly.countFor('SessionPendingMessage', 'aggregate')).toBe(0);
        expect(runListQueuedOnly.countFor('SessionPendingMessage', 'groupBy')).toBe(0);
        expect(runListQueuedOnly.countFor('SessionPendingMessage', 'findMany')).toBe(1);

        expect(primaryList.maxConcurrentTxOps).toBe(1);
        expect(primaryList.overlaps).toEqual([]);

        // Cross-account security refusal parity
        expect(await listPendingMessages({
            actorUserId: outsider.id,
            sessionId: session.id,
            targetExecutionRunId: runId,
            includeDiscarded: true,
            authentication,
        })).toEqual({ ok: false, error: 'session-not-found' });
        expect(await listPendingMessages({
            actorUserId: outsider.id,
            sessionId: session.id,
            includeDiscarded: false,
            authentication,
        })).toEqual({ ok: false, error: 'session-not-found' });
    });

    it('delivers two waiting Run inputs in order without interrupting the first turn or writing to the Session', async () => {
        const { owner, session, publisherAuthority } = await createBoundSessionFixture();
        const runId = `run-${randomUUID()}`;
        const sidechainId = randomUUID();
        const firstId = 'waiting-first';
        const secondId = 'waiting-second';
        const target = { actorUserId: owner.id, sessionId: session.id, targetExecutionRunId: runId };
        for (const localId of [firstId, secondId]) {
            expect(await enqueuePendingMessage({
                ...target, localId, authentication, requestedAction: { v: 1, kind: 'send_now' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId }, meta: {
                    happier: { kind: 'participant_message.v1', payload: { recipient: { kind: 'execution_run', runId } } },
                } } },
            })).toMatchObject({ ok: true, didWrite: true });
        }

        const claim = (foregroundState: 'ready' | 'active_unsteerable', waitingSendNowLocalIds: readonly string[]) =>
            materializeNextPendingMessage({ ...target, expectedSidechainId: sidechainId, publisherAuthority,
                deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState, waitingSendNowLocalIds });
        const accept = async (localId: string) => {
            const delivery = { kind: 'newTurn', turnId: `turn-${localId}` } as const;
            expect(await resolveAcceptedPendingDelivery({ ...target, expectedSidechainId: sidechainId, publisherAuthority, localId,
                acceptedTurn: delivery, acceptedDelivery: { t: 'plain', v: { v: 1, acceptedAtMs: 1, delivery } },
            })).toMatchObject({ ok: true, didResolve: true });
        };
        const first = await claim('ready', []);
        expect(first).toMatchObject({ ok: true, didMaterialize: true, message: { localId: firstId, providerAction: 'send' } });
        if (!first.ok || !first.didMaterialize) throw new Error('First input was not claimed');
        await accept(firstId);
        expect(await claim('active_unsteerable', first.waitingSendNowLocalIds ?? [])).toMatchObject({
            ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn',
        });
        expect(await claim('ready', [])).toMatchObject({ ok: true, didMaterialize: true,
            message: { localId: secondId, providerAction: 'send' },
        });
        await accept(secondId);
        expect(await claim('ready', [])).toMatchObject({ ok: true, didMaterialize: false });
        expect(await db.sessionMessage.findMany({ where: { sessionId: session.id }, orderBy: { seq: 'asc' },
            select: { localId: true, sidechainId: true },
        })).toEqual([{ localId: firstId, sidechainId }, { localId: secondId, sidechainId }]);
    });

    it('collapses dual COUNT(*) into 1 same-snapshot groupBy and enforces maxConcurrentTxOps === 1 across enqueue, block, materialize, accept, recovery, returnedAnswer, and activation authorization', async () => {
        vi.spyOn(eventRouter, 'emitEphemeral').mockImplementation(() => undefined);
        const { owner, outsider, machine, session, publisherAuthority } = await createBoundSessionFixture();
        const runId = `run-pipe-${randomUUID()}`;
        const sidechainId = `sidechain-${randomUUID()}`;

        const runMeta = {
            happier: {
                kind: 'participant_message.v1',
                payload: { recipient: { kind: 'execution_run', runId } },
            },
        } as const;

        // 2A. Machine enqueue (pendingMessageService.ts:1211) + activation controller lock lookup (pendingActivationAuthorization.ts:125)
        const enqueueRun1 = await measureTxAndSql('enqueuePendingMessageByAuthenticatedMachine(run-1)', () =>
            enqueuePendingMessageByAuthenticatedMachine({
                accountId: owner.id,
                sourceMachineId: machine.id,
                targetMachineId: machine.id,
                sessionId: session.id,
                targetExecutionRunId: runId,
                localId: 'pipe-run-1',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'step 1' }, meta: runMeta } },
                requestedAction: { v: 1, kind: 'enqueue' },
            }),
        );
        console.info('[W95A6-METRIC] enqueuePendingMessageByAuthenticatedMachine(run-1)', JSON.stringify({
            maxConcurrentTxOps: enqueueRun1.maxConcurrentTxOps,
            totalTxOps: enqueueRun1.totalTxOps,
        }));
        expect(enqueueRun1.result).toEqual({ status: 'accepted', localId: 'pipe-run-1' });

        // Enqueue 2 more messages onto the same run target
        expect(await enqueuePendingMessage({
            actorUserId: owner.id,
            sessionId: session.id,
            targetExecutionRunId: runId,
            localId: 'pipe-run-2',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'step 2' }, meta: runMeta } },
            requestedAction: { v: 1, kind: 'enqueue' },
            authentication,
        })).toMatchObject({ ok: true, didWrite: true });
        expect(await enqueuePendingMessage({
            actorUserId: owner.id,
            sessionId: session.id,
            targetExecutionRunId: runId,
            localId: 'pipe-run-3',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'step 3' }, meta: runMeta } },
            requestedAction: { v: 1, kind: 'enqueue' },
            authentication,
        })).toMatchObject({ ok: true, didWrite: true });

        // 2B. blockPendingDelivery on run target -> withTargetPendingStateInTx (pendingMessageService.ts:4030)
        const blockRun = await measureTxAndSql('blockPendingDelivery(run)', () =>
            blockPendingDelivery({
                actorUserId: owner.id,
                sessionId: session.id,
                targetExecutionRunId: runId,
                publisherAuthority,
                localId: 'pipe-run-3',
                reason: 'delivery_outcome_uncertain',
            }),
        );
        console.info('[W95A6-METRIC] blockPendingDelivery(run)', JSON.stringify({
            maxConcurrentTxOps: blockRun.maxConcurrentTxOps,
            totalTxOps: blockRun.totalTxOps,
            pendingCountQueries: blockRun.countFor('SessionPendingMessage', 'aggregate'),
            pendingGroupByQueries: blockRun.countFor('SessionPendingMessage', 'groupBy'),
        }));

        // 2C. materializeNextPendingMessage on run target -> materializeNextPendingMessage.ts:423
        const materializeRun = await measureTxAndSql('materializeNextPendingMessage(run)', () =>
            materializeNextPendingMessage({
                actorUserId: owner.id,
                sessionId: session.id,
                targetExecutionRunId: runId,
                expectedSidechainId: sidechainId,
                publisherAuthority,
                deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready',
                foregroundState: 'ready',
            }),
        );
        console.info('[W95A6-METRIC] materializeNextPendingMessage(run)', JSON.stringify({
            maxConcurrentTxOps: materializeRun.maxConcurrentTxOps,
            totalTxOps: materializeRun.totalTxOps,
            pendingCountQueries: materializeRun.countFor('SessionPendingMessage', 'aggregate'),
            pendingGroupByQueries: materializeRun.countFor('SessionPendingMessage', 'groupBy'),
        }));

        // 2D. resolveAcceptedPendingDelivery on run target -> withTargetPendingStateInTx (pendingMessageService.ts:4030)
        const acceptRun = await measureTxAndSql('resolveAcceptedPendingDelivery(run)', () =>
            resolveAcceptedPendingDelivery({
                actorUserId: owner.id,
                sessionId: session.id,
                targetExecutionRunId: runId,
                expectedSidechainId: sidechainId,
                publisherAuthority,
                localId: 'pipe-run-1',
                acceptedTurn: { kind: 'followUp', turnId: 'run-turn-1' },
                acceptedDelivery: {
                    t: 'plain',
                    v: { v: 1, acceptedAtMs: 1, delivery: { kind: 'followUp', turnId: 'run-turn-1' } },
                },
            }),
        );
        console.info('[W95A6-METRIC] resolveAcceptedPendingDelivery(run)', JSON.stringify({
            maxConcurrentTxOps: acceptRun.maxConcurrentTxOps,
            totalTxOps: acceptRun.totalTxOps,
            pendingCountQueries: acceptRun.countFor('SessionPendingMessage', 'aggregate'),
            pendingGroupByQueries: acceptRun.countFor('SessionPendingMessage', 'groupBy'),
        }));

        // 2E. Primary-session updatePendingRequestedAction + materializeNextPendingMessage (dual COUNT(*) -> 1 groupBy)
        expect(await enqueuePendingMessage({
            actorUserId: owner.id,
            sessionId: session.id,
            localId: 'primary-p-1',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'primary 1' } } },
            requestedAction: { v: 1, kind: 'enqueue' },
            authentication,
        })).toMatchObject({ ok: true, didWrite: true });
        expect(await enqueuePendingMessage({
            actorUserId: owner.id,
            sessionId: session.id,
            localId: 'primary-p-2',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'primary 2' } } },
            requestedAction: { v: 1, kind: 'enqueue' },
            authentication,
        })).toMatchObject({ ok: true, didWrite: true });
        expect(await blockPendingDelivery({
            actorUserId: owner.id,
            sessionId: session.id,
            publisherAuthority,
            localId: 'primary-p-2',
            reason: 'delivery_outcome_uncertain',
        })).toMatchObject({ ok: true, didUpdate: true });

        const updateActionPrimary = await measureTxAndSql('updatePendingRequestedAction(primary)', () =>
            updatePendingRequestedAction({
                actorUserId: owner.id,
                sessionId: session.id,
                localId: 'primary-p-1',
                requestedAction: { v: 1, kind: 'send_now' },
                authentication,
            }),
        );
        console.info('[W95A6-METRIC] updatePendingRequestedAction(primary)', JSON.stringify({
            maxConcurrentTxOps: updateActionPrimary.maxConcurrentTxOps,
            pendingCountQueries: updateActionPrimary.countFor('SessionPendingMessage', 'aggregate'),
            pendingGroupByQueries: updateActionPrimary.countFor('SessionPendingMessage', 'groupBy'),
        }));

        const materializePrimary = await measureTxAndSql('materializeNextPendingMessage(primary)', () =>
            materializeNextPendingMessage({
                actorUserId: owner.id,
                sessionId: session.id,
                publisherAuthority,
                deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready',
                foregroundState: 'ready',
            }),
        );
        console.info('[W95A6-METRIC] materializeNextPendingMessage(primary)', JSON.stringify({
            maxConcurrentTxOps: materializePrimary.maxConcurrentTxOps,
            pendingCountQueries: materializePrimary.countFor('SessionPendingMessage', 'aggregate'),
            pendingGroupByQueries: materializePrimary.countFor('SessionPendingMessage', 'groupBy'),
        }));

        // 2F. pendingActivationAuthorization.ts:125 (readPendingActivationControllerAccountIdsInTx)
        const activationControllers = await measureTxAndSql('readPendingActivationControllerAccountIdsInTx', () =>
            inReadSnapshot(tx => readPendingActivationControllerAccountIdsInTx(tx, machine.id)),
        );
        console.info('[W95A6-METRIC] readPendingActivationControllerAccountIdsInTx', JSON.stringify({
            maxConcurrentTxOps: activationControllers.maxConcurrentTxOps,
            totalTxOps: activationControllers.totalTxOps,
        }));

        // 2G. recovery path (pendingMessageService.ts:1784) on a clean idle session
        const recoveryFixture = await createBoundSessionFixture();
        await db.session.update({
            where: { id: recoveryFixture.session.id },
            data: { runtimeActivityState: 'idle', latestTurnId: 'rec-turn-1', latestTurnStatus: 'completed', seq: 1 },
        });
        await db.sessionTurn.create({
            data: {
                sessionId: recoveryFixture.session.id,
                turnId: 'rec-turn-1',
                status: 'completed',
                startedAt: 1n,
                updatedAt: 2n,
                transcriptAnchorsJson: JSON.stringify({
                    startSeqInclusive: 1,
                    endSeqInclusive: 1,
                    userMessageSeqs: [1],
                    finalAssistantMessageSeq: null,
                    toolsRan: false,
                }),
            },
        });
        const recContent = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Recover me' } } } as const;
        await db.sessionMessage.create({
            data: {
                sessionId: recoveryFixture.session.id,
                seq: 1,
                localId: 'rec-orig',
                messageRole: 'user',
                content: recContent,
                acceptedTurnId: 'rec-turn-1',
                acceptedTurnKind: 'newTurn',
            },
        });
        const recoveryEnqueue = await measureTxAndSql('enqueuePendingMessageByAuthenticatedMachine(recovery)', () =>
            enqueuePendingMessageByAuthenticatedMachine({
                accountId: recoveryFixture.owner.id,
                sourceMachineId: recoveryFixture.machine.id,
                targetMachineId: recoveryFixture.machine.id,
                sessionId: recoveryFixture.session.id,
                localId: 'rec-retry',
                content: recContent,
                requestedAction: { v: 1, kind: 'enqueue' },
                recovery: { kind: 'emptyReply', turnId: 'rec-turn-1', originalLocalId: 'rec-orig' },
            }),
        );
        console.info('[W95A6-METRIC] enqueuePendingMessageByAuthenticatedMachine(recovery)', JSON.stringify({
            maxConcurrentTxOps: recoveryEnqueue.maxConcurrentTxOps,
            totalTxOps: recoveryEnqueue.totalTxOps,
        }));

        // 2H. returnedAnswer path (pendingMessageService.ts:2395)
        const reqSession = await db.session.create({
            data: {
                accountId: recoveryFixture.owner.id,
                tag: `req-${randomUUID()}`,
                metadata: '{}',
                encryptionMode: 'plain',
                seq: 1,
            },
        });
        const reqLocalId = 'req-for-return';
        const acceptedTurnId = 'ans-turn-1';
        await db.sessionMessage.create({
            data: {
                sessionId: reqSession.id,
                seq: 1,
                localId: reqLocalId,
                messageRole: 'user',
                acceptedTurnId,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'ask' } } },
                replyDisposition: 'return_pending',
                replyProgress: {
                    v: 1,
                    mode: 'return',
                    disposition: 'return_pending',
                    acceptedTurnId,
                    humanOrigin: { sessionId: recoveryFixture.session.id },
                    outcome: { kind: 'answer', result: { sessionId: reqSession.id, messageId: 'm1' } },
                },
            },
        });
        const returnLocalId = deriveSessionMessageReplyReturnLocalIdV1({
            sessionId: reqSession.id,
            localId: reqLocalId,
            acceptedTurnId,
        });
        const returnedAnswerEnqueue = await measureTxAndSql('enqueuePendingMessageByAuthenticatedMachine(returnedAnswer)', () =>
            enqueuePendingMessageByAuthenticatedMachine({
                accountId: recoveryFixture.owner.id,
                sourceMachineId: recoveryFixture.machine.id,
                targetMachineId: recoveryFixture.machine.id,
                sessionId: recoveryFixture.session.id,
                localId: returnLocalId,
                content: {
                    t: 'plain',
                    v: {
                        role: 'user',
                        content: { type: 'text', text: 'returned answer' },
                        meta: {
                            happierSessionMessageProvenanceV1: {
                                v: 1,
                                kind: 'returned_answer',
                                senderSessionId: reqSession.id,
                                requestSessionId: reqSession.id,
                                requestLocalId: reqLocalId,
                                outcome: 'answer',
                            },
                        },
                    },
                },
                requestedAction: { v: 1, kind: 'enqueue' },
            }),
        );
        console.info('[W95A6-METRIC] enqueuePendingMessageByAuthenticatedMachine(returnedAnswer)', JSON.stringify({
            maxConcurrentTxOps: returnedAnswerEnqueue.maxConcurrentTxOps,
            totalTxOps: returnedAnswerEnqueue.totalTxOps,
        }));

        // Functional parity assertions
        expect(blockRun.result).toMatchObject({
            ok: true,
            didUpdate: true,
            targetPendingState: { pendingCount: 3, pendingBlockedCount: 1 },
        });
        expect(materializeRun.result).toMatchObject({
            ok: true,
            didMaterialize: true,
            pendingCount: 3,
            pendingBlockedCount: 1,
        });
        expect(acceptRun.result).toMatchObject({
            ok: true,
            didResolve: true,
            targetPendingState: { pendingCount: 2, pendingBlockedCount: 1 },
        });
        expect(updateActionPrimary.result).toMatchObject({
            ok: true,
            pendingCount: 2,
            pendingBlockedCount: 1,
        });
        expect(materializePrimary.result).toMatchObject({
            ok: true,
            didMaterialize: true,
            pendingCount: 2,
            pendingBlockedCount: 1,
        });
        expect(activationControllers.result).toEqual([owner.id]);
        expect(recoveryEnqueue.result).toEqual({ status: 'accepted', localId: 'rec-retry' });
        expect(returnedAnswerEnqueue.result).toEqual({ status: 'accepted', localId: returnLocalId });

        // Unauthorized / revoked machine & cross-account refusal parity
        const revokedMachine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                installationId: randomUUID(),
                revokedAt: new Date(),
                metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        expect(await enqueuePendingMessageByAuthenticatedMachine({
            accountId: owner.id,
            sourceMachineId: revokedMachine.id,
            targetMachineId: machine.id,
            sessionId: session.id,
            targetExecutionRunId: runId,
            localId: 'revoked-attempt',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'nope' } } },
            requestedAction: { v: 1, kind: 'enqueue' },
        })).toMatchObject({ status: 'rejected', code: 'session_input_unauthorized' });
        expect(await enqueuePendingMessageByAuthenticatedMachine({
            accountId: outsider.id,
            sourceMachineId: machine.id,
            targetMachineId: machine.id,
            sessionId: session.id,
            targetExecutionRunId: runId,
            localId: 'outsider-attempt',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'nope' } } },
            requestedAction: { v: 1, kind: 'enqueue' },
        })).toMatchObject({ status: 'rejected', code: 'session_input_unauthorized' });

        // Cost & tx-serialization assertions (FAIL on unmodified HEAD)
        expect(enqueueRun1.maxConcurrentTxOps).toBe(1);
        expect(enqueueRun1.overlaps).toEqual([]);

        expect(blockRun.maxConcurrentTxOps).toBe(1);
        expect(blockRun.overlaps).toEqual([]);
        expect(blockRun.countFor('SessionPendingMessage', 'aggregate')).toBe(0);
        expect(blockRun.countFor('SessionPendingMessage', 'groupBy')).toBe(1);

        expect(materializeRun.maxConcurrentTxOps).toBe(1);
        expect(materializeRun.overlaps).toEqual([]);
        expect(materializeRun.countFor('SessionPendingMessage', 'aggregate')).toBe(0);
        // 1 groupBy for primary session counter update + 1 groupBy for execution-run target counts (down from 4 COUNT(*) on HEAD)
        expect(materializeRun.countFor('SessionPendingMessage', 'groupBy')).toBe(2);

        expect(acceptRun.maxConcurrentTxOps).toBe(1);
        expect(acceptRun.overlaps).toEqual([]);
        expect(acceptRun.countFor('SessionPendingMessage', 'aggregate')).toBe(0);
        expect(acceptRun.countFor('SessionPendingMessage', 'groupBy')).toBe(1);

        expect(updateActionPrimary.maxConcurrentTxOps).toBe(1);
        expect(updateActionPrimary.countFor('SessionPendingMessage', 'aggregate')).toBe(0);
        expect(updateActionPrimary.countFor('SessionPendingMessage', 'groupBy')).toBe(1);

        expect(materializePrimary.maxConcurrentTxOps).toBe(1);
        expect(materializePrimary.countFor('SessionPendingMessage', 'aggregate')).toBe(0);
        expect(materializePrimary.countFor('SessionPendingMessage', 'groupBy')).toBe(1);

        expect(activationControllers.maxConcurrentTxOps).toBe(1);
        expect(activationControllers.overlaps).toEqual([]);

        expect(recoveryEnqueue.maxConcurrentTxOps).toBe(1);
        expect(recoveryEnqueue.overlaps).toEqual([]);

        expect(returnedAnswerEnqueue.maxConcurrentTxOps).toBe(1);
        expect(returnedAnswerEnqueue.overlaps).toEqual([]);
    });

    it('enforces maxConcurrentTxOps === 1 across all 5 sessionMessageReply transaction sites with full reply & authorization parity', async () => {
        vi.spyOn(eventRouter, 'emitEphemeral').mockImplementation(() => undefined);
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });

        const sourceSession = await db.session.create({
            data: { accountId: owner.id, tag: `src-${randomUUID()}`, encryptionMode: 'plain', metadata: '{}', seq: 2 },
        });
        const participantSession = await db.session.create({
            data: { accountId: owner.id, tag: `part-${randomUUID()}`, encryptionMode: 'plain', metadata: '{}', seq: 1 },
        });
        const sourceTurnId = `turn-${randomUUID()}`;
        await db.sessionTurn.create({
            data: {
                sessionId: sourceSession.id,
                turnId: sourceTurnId,
                status: 'completed',
                initiator: 'user',
                workDepth: 0,
                startedAt: BigInt(Date.now()),
                terminalAt: BigInt(Date.now()),
                updatedAt: BigInt(Date.now()),
            },
        });

        const discussion = await db.discussion.create({
            data: {
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                encryptionMode: 'plain',
                dataEncryptionKey: new Uint8Array(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                titleContent: { t: 'plain', v: { v: 1, title: 'W95A6 reply discussion' } },
                messageSeq: 1,
                lastMessageAt: new Date(),
            },
        });
        await db.discussionParticipant.create({
            data: {
                discussionId: discussion.id,
                participantSlotId: randomUUID(),
                sessionId: participantSession.id,
                answerPolicy: 'every_message',
            },
        });
        const question = await db.discussionMessage.create({
            data: {
                discussionId: discussion.id,
                seq: 1,
                authorAccountId: owner.id,
                localId: `q-${randomUUID()}`,
                content: { t: 'plain', v: { v: 1, body: 'please answer' } },
                addressingV1: { throughSeq: 1, participantSessionIds: [participantSession.id] },
                requestEqualityEvidenceV1: {},
            },
        });
        const discussionAddress = {
            discussionId: discussion.id,
            messageId: question.id,
            throughSeq: 1,
            participantSessionId: participantSession.id,
        };

        // Seed observing pending + message replies for sourceTurnId, plus a discussion reply to withdraw
        await db.sessionPendingMessage.create({
            data: {
                sessionId: participantSession.id,
                localId: 'obs-return-pending',
                position: 1,
                status: 'queued',
                messageRole: 'user',
                authorAccountId: owner.id,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'obs-ret' } } },
                requestedAction: { v: 1, kind: 'enqueue' },
                replyDisposition: 'observing',
                replySourceSessionId: sourceSession.id,
                replySourceTurnId: sourceTurnId,
                replyProgress: {
                    v: 1,
                    mode: 'return',
                    disposition: 'observing',
                    sourceSession: { sourceSessionId: sourceSession.id, sourceTurnId, via: 'action' },
                },
            },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: participantSession.id,
                seq: 1,
                localId: 'obs-wait-msg',
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'obs-wait' } } },
                replyDisposition: 'observing',
                replySourceSessionId: sourceSession.id,
                replySourceTurnId: sourceTurnId,
                replyProgress: {
                    v: 1,
                    mode: 'wait',
                    disposition: 'observing',
                    sourceSession: { sourceSessionId: sourceSession.id, sourceTurnId, via: 'action' },
                },
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: participantSession.id,
                localId: 'disc-reply-1',
                position: 2,
                status: 'queued',
                messageRole: 'user',
                authorAccountId: owner.id,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'disc-reply' } } },
                requestedAction: { v: 1, kind: 'enqueue' },
                replyDisposition: 'return_pending',
                replyProgress: {
                    v: 1,
                    mode: 'return',
                    disposition: 'return_pending',
                    discussion: discussionAddress,
                },
            },
        });

        // 3A. readSessionMessageRepliesInTx -> readOriginalRows (sessionMessageReply.ts:79)
        const readReplies = await measureTxAndSql('readSessionMessageRepliesInTx', () =>
            inReadSnapshot(tx => readSessionMessageRepliesInTx(tx, {
                accountId: owner.id,
                requests: [
                    { sessionId: participantSession.id, localId: 'obs-return-pending' },
                    { sessionId: participantSession.id, localId: 'obs-wait-msg' },
                ],
                authentication,
            })),
        );
        console.info('[W95A6-METRIC] readSessionMessageRepliesInTx', JSON.stringify({
            maxConcurrentTxOps: readReplies.maxConcurrentTxOps,
            totalTxOps: readReplies.totalTxOps,
        }));

        // 3B. prepareDiscussionReplyDestinationsInTx (sessionMessageReply.ts:512)
        const prepDest = await measureTxAndSql('prepareDiscussionReplyDestinationsInTx', () =>
            inReadSnapshot(tx => prepareDiscussionReplyDestinationsInTx(tx, {
                accountId: owner.id,
                destinationSessionId: participantSession.id,
                discussionIds: [discussion.id],
                authentication,
            })),
        );
        console.info('[W95A6-METRIC] prepareDiscussionReplyDestinationsInTx', JSON.stringify({
            maxConcurrentTxOps: prepDest.maxConcurrentTxOps,
            totalTxOps: prepDest.totalTxOps,
        }));

        // 3C. isDiscussionReplyDestinationCurrentInTx (sessionMessageReply.ts:600)
        const admitDest = await measureTxAndSql('isDiscussionReplyDestinationCurrentInTx', () =>
            inReadSnapshot(tx => isDiscussionReplyDestinationCurrentInTx(tx, {
                accountId: owner.id,
                discussion: discussionAddress,
                authentication,
            })),
        );
        console.info('[W95A6-METRIC] isDiscussionReplyDestinationCurrentInTx', JSON.stringify({
            maxConcurrentTxOps: admitDest.maxConcurrentTxOps,
            totalTxOps: admitDest.totalTxOps,
        }));

        // Cross-account refusal parity on discussion reply destination admission.
        // Measuring outsiderAdmit isolates sessionMessageReply.ts:600 (4-way Promise.all on HEAD -> 1 after fix)
        // before line 622 delegates to Wave 96B-owned sessionContextInjection.ts:93.
        const outsiderPrep = await measureTxAndSql('prepareDiscussionReplyDestinationsInTx(outsider)', () =>
            inReadSnapshot(tx => prepareDiscussionReplyDestinationsInTx(tx, {
                accountId: outsider.id,
                destinationSessionId: participantSession.id,
                discussionIds: [discussion.id],
                authentication,
            })),
        );
        const outsiderAdmit = await measureTxAndSql('isDiscussionReplyDestinationCurrentInTx(outsider)', () =>
            inReadSnapshot(tx => isDiscussionReplyDestinationCurrentInTx(tx, {
                accountId: outsider.id,
                discussion: discussionAddress,
                authentication,
            })),
        );
        console.info('[W95A6-METRIC] isDiscussionReplyDestinationCurrentInTx(outsider)', JSON.stringify({
            maxConcurrentTxOps: outsiderAdmit.maxConcurrentTxOps,
            totalTxOps: outsiderAdmit.totalTxOps,
        }));
        expect(outsiderPrep.result.participantAnswerPolicyByDiscussionId.size).toBe(0);
        expect(outsiderAdmit.result).toBe(false);

        // 3D. withdrawDiscussionInputRepliesInTx (sessionMessageReply.ts:688)
        const withdrawReplies = await measureTxAndSql('withdrawDiscussionInputRepliesInTx', () =>
            inTx(tx => withdrawDiscussionInputRepliesInTx(tx, {
                discussionId: discussion.id,
                participantSessionId: participantSession.id,
            })),
        );
        console.info('[W95A6-METRIC] withdrawDiscussionInputRepliesInTx', JSON.stringify({
            maxConcurrentTxOps: withdrawReplies.maxConcurrentTxOps,
            totalTxOps: withdrawReplies.totalTxOps,
        }));

        // 3E. projectSessionInputRepliesFromTurnInTx -> releaseSessionInputReplyObserversForSourceInTx (sessionMessageReply.ts:1276)
        const releaseObservers = await measureTxAndSql('projectSessionInputRepliesFromTurnInTx(releaseObservers)', () =>
            inTx(tx => projectSessionInputRepliesFromTurnInTx(tx, {
                sessionId: sourceSession.id,
                turnId: sourceTurnId,
                status: 'completed',
                transcriptAnchorsJson: null,
                lastRuntimeIssueJson: null,
            })),
        );
        console.info('[W95A6-METRIC] projectSessionInputRepliesFromTurnInTx(releaseObservers)', JSON.stringify({
            maxConcurrentTxOps: releaseObservers.maxConcurrentTxOps,
            totalTxOps: releaseObservers.totalTxOps,
        }));

        // Parity assertions
        expect(readReplies.result).toHaveLength(2);
        expect(prepDest.result.participantAnswerPolicyByDiscussionId.get(discussion.id)).toBe('every_message');
        expect(admitDest.result).toBe(true);

        const withdrawnRow = await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: participantSession.id, localId: 'disc-reply-1' } },
        });
        expect(withdrawnRow.replyDisposition).toBe('released');
        expect(withdrawnRow.replyProgress).toMatchObject({ disposition: 'released', outcome: { kind: 'cancelled' } });

        const releasedPending = await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: participantSession.id, localId: 'obs-return-pending' } },
        });
        expect(releasedPending.replyDisposition).toBe('return_pending');

        const releasedMsg = await db.sessionMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: participantSession.id, localId: 'obs-wait-msg' } },
        });
        expect(releasedMsg.replyDisposition).toBe('released');

        // Tx-serialization assertions across all 5 sessionMessageReply sites (FAIL on unmodified HEAD)
        expect(readReplies.maxConcurrentTxOps).toBe(1);
        expect(readReplies.overlaps).toEqual([]);
        expect(prepDest.maxConcurrentTxOps).toBe(1);
        expect(prepDest.overlaps).toEqual([]);
        expect(outsiderPrep.maxConcurrentTxOps).toBe(1);
        expect(outsiderPrep.overlaps).toEqual([]);
        expect(outsiderAdmit.maxConcurrentTxOps).toBe(1);
        expect(outsiderAdmit.overlaps).toEqual([]);
        // sessionMessageReply.ts:600's 4-way Promise.all (DiscussionMessage + DiscussionParticipant + Discussion + context)
        // is completely serialized (remaining 2-way overlap in authorized admitDest is inside Wave 96B's sessionContextInjection.ts:93).
        expect(admitDest.overlaps.filter(o => o.includes('DiscussionMessage') || o.includes('DiscussionParticipant'))).toEqual([]);
        expect(withdrawReplies.maxConcurrentTxOps).toBe(1);
        expect(withdrawReplies.overlaps).toEqual([]);
        expect(releaseObservers.maxConcurrentTxOps).toBe(1);
        expect(releaseObservers.overlaps).toEqual([]);
    });
});

import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import {
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows';

import {
    automationAccountCurrentnessSelect,
    deriveAutomationAccountCurrentnessWitness,
} from '@/app/automations/automationAccountCurrentness';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';

import { spendWorkflowRequesterConfirmationInTx } from './workflowRequesterConfirmation';
import {
    admitWorkflowRun,
    getCurrentWorkflowRunInvocation,
    initializeWorkflowRunExecution,
    recoverWorkflowInvocations,
} from './workflowRunService';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    args: unknown;
}>;

const definition = {
    version: 1 as const,
    inputs: [],
    defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    blocks: [{ kind: 'step' as const, id: 'step', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } }],
};

async function acceptedEnvelope(params: Readonly<{ accountId: string; runId: string; machineId: string }>) {
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: params.accountId, runId: params.runId },
        acceptedSnapshot: await materializeWorkflowAcceptedSnapshotFixture({
            definition,
            context: {
                source: { kind: 'inline' },
                inputs: {},
                machineId: params.machineId,
                executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: params.machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' },
                authorization: { principal: { kind: 'host' } },
            },
        }),
    }));
}

function checkpointEnvelope(accountId: string, runId: string, rootRecordId: string, nextSequence: bigint) {
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId },
        checkpoint: {
            kind: 'happier.workflow-checkpoint.v1',
            rootRecordId,
            nextSequence: nextSequence.toString(),
            frontier: { nextBlockOrdinal: Number(nextSequence), paused: false },
        },
    }));
}

function progressEnvelope(params: Readonly<{
    accountId: string;
    runId: string;
    id: string;
    sequence: bigint;
    parentRecordId: string | null;
    memberOrdinal: bigint;
    attempt?: bigint;
    previousAttemptRecordId?: string;
    logicalInvocationRecordId?: string;
    blockKind?: 'root' | 'step' | 'parallel';
    blockId?: string;
    container?: { kind: 'parallel'; nextBranchOrdinal: string };
    reason?: string;
}>) {
    const attempt = params.attempt ?? 0n;
    const isStructuralRoot = params.parentRecordId === null && attempt === 0n;
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: {
            v: 1,
            purpose: 'invocation_progress',
            accountId: params.accountId,
            runId: params.runId,
            recordId: params.id,
            sequence: params.sequence.toString(),
            parentRecordId: params.parentRecordId,
            memberOrdinal: params.memberOrdinal.toString(),
            attempt: attempt.toString(),
        },
        progress: {
            kind: 'happier.workflow-progress.v1',
            invocationPath: { blockId: params.blockId ?? (isStructuralRoot ? '$root' : 'step'), scope: [] },
            blockKind: params.blockKind ?? (isStructuralRoot ? 'root' : 'step'),
            attempt: attempt.toString(),
            ...(params.container ? { container: params.container } : {}),
            ...(params.reason ? { reason: { code: params.reason } } : {}),
            ...(params.previousAttemptRecordId ? { previousAttemptRecordId: params.previousAttemptRecordId } : {}),
            logicalInvocationRecordId: params.logicalInvocationRecordId ?? params.id,
        },
    }));
}

function readRecordField(value: unknown, key: string): unknown {
    if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
    return (value as Record<string, unknown>)[key];
}

function isCurrentnessFindFirst(query: ObservedQuery): boolean {
    if (query.model !== 'WorkflowRunInvocation' || query.action !== 'findFirst') return false;
    const where = readRecordField(query.args, 'where');
    if (typeof where !== 'object' || where === null) return false;
    const record = where as Record<string, unknown>;
    if ('attempt' in record) return true;
    if (Array.isArray(record.OR)) {
        return record.OR.some((branch) => typeof branch === 'object' && branch !== null && 'attempt' in branch);
    }
    return false;
}

describe('W5-4 — Batched recoverWorkflowInvocations and lean requester confirmation select (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    async function observeOperation<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action, args }) => {
                queries.push({ model, action, args });
            },
        });
        try {
            const result = await run();
            return { result, queries, sqlStatements: [...observedSql] };
        } finally {
            stop();
        }
    }

    async function seedAccountAndMachine() {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const installationId = randomUUID();
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId,
                installationPublicKey: new Uint8Array(tweetnacl.sign.keyPair().publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'workflow-recovery-test',
                    platform: 'linux',
                    happyCliVersion: '0.3.0',
                    homeDir: '/home/test',
                    happyHomeDir: '/home/test/.happier',
                }),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            },
            select: { id: true, installationId: true },
        });
        return { accountId: account.id, machineId: machine.id, installationId: machine.installationId! };
    }

    async function accountCurrentness(accountId: string) {
        const account = await db.account.findUniqueOrThrow({
            where: { id: accountId },
            select: automationAccountCurrentnessSelect,
        });
        const witness = deriveAutomationAccountCurrentnessWitness(account);
        if (!witness) throw new Error('Expected a current workflow test Account');
        return witness;
    }

    async function seedInterruptedRunWithTree(params: Readonly<{
        accountId: string;
        machineId: string;
        childCount: number;
    }>) {
        const runId = randomUUID();
        const rootId = randomUUID();
        const parentId = randomUUID();
        const childIds = Array.from({ length: params.childCount }, () => randomUUID());
        const completedSiblingId = randomUUID();
        const witness = await accountCurrentness(params.accountId);

        await admitWorkflowRun({
            accountId: params.accountId,
            runId,
            origin: { kind: 'direct' },
            machineId: params.machineId,
            accountCurrentness: witness,
            acceptedEnvelope: await acceptedEnvelope({
                accountId: params.accountId,
                runId,
                machineId: params.machineId,
            }),
        });
        await db.automationRun.update({
            where: { id: runId },
            data: { state: 'claimed', claimedByMachineId: params.machineId, attempt: 1 },
        });
        await initializeWorkflowRunExecution({
            accountId: params.accountId,
            runId,
            machineId: params.machineId,
            parentAttempt: 1,
            expectedRevision: 0,
            accountCurrentness: witness,
            checkpointEnvelope: checkpointEnvelope(params.accountId, runId, rootId, BigInt(params.childCount + 3)),
            rootInvocation: {
                id: rootId,
                contentEnvelope: progressEnvelope({
                    accountId: params.accountId,
                    runId,
                    id: rootId,
                    sequence: 0n,
                    parentRecordId: null,
                    memberOrdinal: 0n,
                }),
            },
        });
        await db.workflowRunInvocation.update({
            where: { id: rootId },
            data: { lifecycle: 'needs_attention' },
        });
        await db.workflowRunDestination.createMany({
            data: [
                { rootRecordId: rootId, ordinal: 0, contentEnvelope: '{"t":"plain","v":{"destination":"primary"}}' },
                { rootRecordId: rootId, ordinal: 1, contentEnvelope: '{"t":"plain","v":{"destination":"secondary"}}' },
            ],
        });
        await db.workflowRunInvocation.create({
            data: {
                id: parentId,
                runId,
                sequence: 1n,
                parentRecordId: rootId,
                memberOrdinal: 0n,
                attempt: 0n,
                lifecycle: 'needs_attention',
                contentEnvelope: progressEnvelope({
                    accountId: params.accountId,
                    runId,
                    id: parentId,
                    sequence: 1n,
                    parentRecordId: rootId,
                    memberOrdinal: 0n,
                    blockKind: 'parallel',
                    blockId: 'parallel-1',
                    container: { kind: 'parallel', nextBranchOrdinal: String(params.childCount + 1) },
                }),
            },
        });
        if (childIds.length > 0) {
            await db.workflowRunInvocation.createMany({
                data: childIds.map((id, index) => ({
                    id,
                    runId,
                    sequence: BigInt(index + 2),
                    parentRecordId: parentId,
                    memberOrdinal: BigInt(index),
                    attempt: 0n,
                    lifecycle: index % 2 === 0 ? ('failed' as const) : ('cancelled' as const),
                    contentEnvelope: progressEnvelope({
                        accountId: params.accountId,
                        runId,
                        id,
                        sequence: BigInt(index + 2),
                        parentRecordId: parentId,
                        memberOrdinal: BigInt(index),
                        reason: index % 2 === 0 ? 'step_failed' : `container_fail_stop:${parentId}`,
                    }),
                })),
            });
        }
        const completedSequence = BigInt(params.childCount + 2);
        const completedEnvelope = progressEnvelope({
            accountId: params.accountId,
            runId,
            id: completedSiblingId,
            sequence: completedSequence,
            parentRecordId: parentId,
            memberOrdinal: BigInt(params.childCount),
        });
        await db.workflowRunInvocation.create({
            data: {
                id: completedSiblingId,
                runId,
                sequence: completedSequence,
                parentRecordId: parentId,
                memberOrdinal: BigInt(params.childCount),
                attempt: 0n,
                lifecycle: 'completed',
                contentEnvelope: completedEnvelope,
            },
        });
        await db.automationRun.update({
            where: { id: runId },
            data: { state: 'interrupted' },
        });

        const firstRecoverySequence = completedSequence + 1n;
        const newRootId = randomUUID();
        const newParentId = randomUUID();
        const newChildIds = childIds.map(() => randomUUID());

        const buildRecoveries = (firstSequence: bigint) => [
            {
                invocationId: rootId,
                newInvocationId: newRootId,
                contentEnvelope: progressEnvelope({
                    accountId: params.accountId,
                    runId,
                    id: newRootId,
                    sequence: firstSequence,
                    parentRecordId: null,
                    memberOrdinal: 0n,
                    attempt: 1n,
                    previousAttemptRecordId: rootId,
                    logicalInvocationRecordId: rootId,
                    blockKind: 'root',
                    blockId: '$root',
                }),
            },
            {
                invocationId: parentId,
                newInvocationId: newParentId,
                contentEnvelope: progressEnvelope({
                    accountId: params.accountId,
                    runId,
                    id: newParentId,
                    sequence: firstSequence + 1n,
                    parentRecordId: newRootId,
                    memberOrdinal: 0n,
                    attempt: 1n,
                    previousAttemptRecordId: parentId,
                    logicalInvocationRecordId: parentId,
                    blockKind: 'parallel',
                    blockId: 'parallel-1',
                    container: { kind: 'parallel', nextBranchOrdinal: String(params.childCount + 1) },
                }),
            },
            ...childIds.map((childId, index) => ({
                invocationId: childId,
                newInvocationId: newChildIds[index]!,
                contentEnvelope: progressEnvelope({
                    accountId: params.accountId,
                    runId,
                    id: newChildIds[index]!,
                    sequence: firstSequence + BigInt(index + 2),
                    parentRecordId: newParentId,
                    memberOrdinal: BigInt(index),
                    attempt: 1n,
                    previousAttemptRecordId: childId,
                    logicalInvocationRecordId: childId,
                }),
            })),
        ];

        const recoveries = buildRecoveries(firstRecoverySequence);

        return {
            runId,
            rootId,
            parentId,
            childIds,
            completedSiblingId,
            completedEnvelope,
            newRootId,
            newParentId,
            newChildIds,
            recoveries,
            buildRecoveries,
            checkpoint: checkpointEnvelope(
                params.accountId,
                runId,
                newRootId,
                firstRecoverySequence + BigInt(recoveries.length),
            ),
        };
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w5-workflow-recovery-batch-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
        });
        await getOrCreateServerIdentityId();
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await db.workflowRunDestination.deleteMany();
        await db.workflowRunInvocation.deleteMany();
        await db.automationWorkerClaimReceipt.deleteMany();
        await db.automationRunAssignment.deleteMany();
        await db.automationRun.deleteMany();
        await db.accountChange.deleteMany();
        await db.machineGrant.deleteMany();
        await db.userRelationship.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    it('batches recoverWorkflowInvocations to O(1) SQL queries across N=2 and N=6 recovered invocations while preserving destinations, parent-before-child order, and replay parity', async () => {
        const seeded = await seedAccountAndMachine();
        const witness = await accountCurrentness(seeded.accountId);

        const small = await seedInterruptedRunWithTree({
            accountId: seeded.accountId,
            machineId: seeded.machineId,
            childCount: 0, // N = 2 recoveries (root + parent)
        });
        const large = await seedInterruptedRunWithTree({
            accountId: seeded.accountId,
            machineId: seeded.machineId,
            childCount: 4, // N = 6 recoveries (root + parent + 4 children)
        });

        const smallObserved = await observeOperation(() =>
            recoverWorkflowInvocations({
                accountId: seeded.accountId,
                runId: small.runId,
                expectedRevision: 1,
                checkpointEnvelope: small.checkpoint,
                accountCurrentness: witness,
                recoveries: small.recoveries,
            }),
        );
        const largeObserved = await observeOperation(() =>
            recoverWorkflowInvocations({
                accountId: seeded.accountId,
                runId: large.runId,
                expectedRevision: 1,
                checkpointEnvelope: large.checkpoint,
                accountCurrentness: witness,
                recoveries: large.recoveries,
            }),
        );

        // O(1) batched SQL queries inside recoverWorkflowInvocations for both N=2 and N=6 (fails RED where per-row loops emit N each).
        for (const observed of [smallObserved, largeObserved]) {
            expect(observed.queries.filter(isCurrentnessFindFirst)).toHaveLength(1);
            expect(
                observed.queries.filter((q) => q.model === 'WorkflowRunInvocation' && q.action === 'updateMany'),
            ).toHaveLength(1);
            expect(
                observed.queries.filter(
                    (q) => q.model === 'WorkflowRunInvocation' && (q.action === 'create' || q.action === 'createOne'),
                ),
            ).toHaveLength(0);
            expect(
                observed.queries.filter((q) => q.model === 'WorkflowRunInvocation' && q.action === 'createMany'),
            ).toHaveLength(1);
            expect(
                observed.queries.filter((q) => q.model === 'WorkflowRunDestination' && q.action === 'findMany'),
            ).toHaveLength(1);
            expect(
                observed.queries.filter((q) => q.model === 'WorkflowRunDestination' && q.action === 'createMany'),
            ).toHaveLength(1);

            const invocationUpdates = observed.sqlStatements.filter(
                (sql) => /\bUPDATE\b/i.test(sql) && /["`]WorkflowRunInvocation["`]/i.test(sql),
            );
            const invocationInserts = observed.sqlStatements.filter(
                (sql) => /\bINSERT\b/i.test(sql) && /["`]WorkflowRunInvocation["`]/i.test(sql),
            );
            expect(invocationUpdates).toHaveLength(1);
            expect(invocationInserts).toHaveLength(1);
        }

        // Exact O(1) invariance: N=6 executes the exact same count of WorkflowRunInvocation queries as N=2.
        const smallInvQueries = smallObserved.queries.filter((q) => q.model === 'WorkflowRunInvocation');
        const largeInvQueries = largeObserved.queries.filter((q) => q.model === 'WorkflowRunInvocation');
        expect(largeInvQueries.length).toBe(smallInvQueries.length);

        // Verify full structural & persistence parity on the N=6 tree.
        expect(largeObserved.result).toMatchObject({
            disposition: 'accepted',
            run: { id: large.runId, state: 'queued', revision: 2 },
            invocations: [
                { id: large.newRootId, parentRecordId: null, attempt: '1', lifecycle: 'pending', contentRevision: '0' },
                { id: large.newParentId, parentRecordId: large.newRootId, attempt: '1', lifecycle: 'pending', contentRevision: '0' },
                ...large.newChildIds.map((id, index) => ({
                    id,
                    parentRecordId: large.newParentId,
                    memberOrdinal: String(index),
                    attempt: '1',
                    lifecycle: 'pending',
                    contentRevision: '0',
                })),
            ],
        });

        // All 6 prior rows are superseded with incremented contentRevision; completed sibling is untouched.
        const supersededRows = await db.workflowRunInvocation.findMany({
            where: { id: { in: [large.rootId, large.parentId, ...large.childIds] } },
            select: { id: true, lifecycle: true, contentRevision: true },
        });
        expect(supersededRows).toHaveLength(6);
        for (const row of supersededRows) {
            expect(row.lifecycle).toBe('superseded');
            expect(row.contentRevision).toBe(1n);
        }
        await expect(
            getCurrentWorkflowRunInvocation({
                accountId: seeded.accountId,
                runId: large.runId,
                parentRecordId: large.parentId,
                memberOrdinal: 4n,
            }),
        ).resolves.toMatchObject({
            invocation: {
                index: { id: large.completedSiblingId, lifecycle: 'completed', attempt: '0' },
                contentEnvelope: large.completedEnvelope,
            },
        });

        // Root destinations copied identically to newRootId.
        const copiedDestinations = await db.workflowRunDestination.findMany({
            where: { rootRecordId: large.newRootId },
            orderBy: { ordinal: 'asc' },
            select: { ordinal: true, contentEnvelope: true },
        });
        expect(copiedDestinations).toEqual([
            { ordinal: 0, contentEnvelope: '{"t":"plain","v":{"destination":"primary"}}' },
            { ordinal: 1, contentEnvelope: '{"t":"plain","v":{"destination":"secondary"}}' },
        ]);

        // Idempotent replay rejoins with disposition: 'existing' and exact projected invocations.
        const replay = await recoverWorkflowInvocations({
            accountId: seeded.accountId,
            runId: large.runId,
            expectedRevision: 1,
            checkpointEnvelope: large.checkpoint,
            accountCurrentness: witness,
            recoveries: large.recoveries,
        });
        expect(replay).toMatchObject({
            disposition: 'existing',
            run: { id: large.runId, revision: 2, state: 'queued' },
            invocations: largeObserved.result.invocations.map(({ id, parentRecordId, attempt }) => ({
                id,
                parentRecordId,
                attempt,
            })),
        });
    });

    it('preserves non-current ineligible_state mapping, parent-before-child ordering, and atomic rollback on invalid envelopes', async () => {
        const seeded = await seedAccountAndMachine();
        const witness = await accountCurrentness(seeded.accountId);

        // 1. Non-current invocation maps batch currentness_conflict -> ineligible_state and rolls back cleanly.
        const staleRun = await seedInterruptedRunWithTree({
            accountId: seeded.accountId,
            machineId: seeded.machineId,
            childCount: 2,
        });
        const newerChildId = randomUUID();
        await db.workflowRunInvocation.create({
            data: {
                id: newerChildId,
                runId: staleRun.runId,
                sequence: 99n,
                parentRecordId: staleRun.parentId,
                memberOrdinal: 1n,
                attempt: 1n,
                lifecycle: 'cancelled',
                contentEnvelope: progressEnvelope({
                    accountId: seeded.accountId,
                    runId: staleRun.runId,
                    id: newerChildId,
                    sequence: 99n,
                    parentRecordId: staleRun.parentId,
                    memberOrdinal: 1n,
                    attempt: 1n,
                    previousAttemptRecordId: staleRun.childIds[1]!,
                    logicalInvocationRecordId: staleRun.childIds[1]!,
                }),
            },
        });
        await expect(
            recoverWorkflowInvocations({
                accountId: seeded.accountId,
                runId: staleRun.runId,
                expectedRevision: 1,
                checkpointEnvelope: checkpointEnvelope(seeded.accountId, staleRun.runId, staleRun.newRootId, 104n),
                accountCurrentness: witness,
                recoveries: staleRun.buildRecoveries(100n),
            }),
        ).rejects.toMatchObject({ code: 'ineligible_state' });
        await expect(
            db.automationRun.findUniqueOrThrow({ where: { id: staleRun.runId }, select: { state: true, revision: true } }),
        ).resolves.toEqual({ state: 'interrupted', revision: 1 });
        expect(
            await db.workflowRunInvocation.count({ where: { id: { in: [staleRun.newRootId, staleRun.newParentId, ...staleRun.newChildIds] } } }),
        ).toBe(0);

        // 2. Child listed before its recovered parent rejects with invalid_input and rolls back cleanly.
        const badOrderRun = await seedInterruptedRunWithTree({
            accountId: seeded.accountId,
            machineId: seeded.machineId,
            childCount: 1,
        });
        await expect(
            recoverWorkflowInvocations({
                accountId: seeded.accountId,
                runId: badOrderRun.runId,
                expectedRevision: 1,
                checkpointEnvelope: badOrderRun.checkpoint,
                accountCurrentness: witness,
                recoveries: [badOrderRun.recoveries[2]!, badOrderRun.recoveries[1]!, badOrderRun.recoveries[0]!],
            }),
        ).rejects.toMatchObject({ code: 'invalid_input' });
        await expect(
            db.automationRun.findUniqueOrThrow({ where: { id: badOrderRun.runId }, select: { state: true, revision: true } }),
        ).resolves.toEqual({ state: 'interrupted', revision: 1 });

        // 3. Tampered outer envelope binding on a later recovery rolls back the entire transaction atomically.
        const badEnvelopeRun = await seedInterruptedRunWithTree({
            accountId: seeded.accountId,
            machineId: seeded.machineId,
            childCount: 1,
        });
        const tamperedRecoveries = [
            badEnvelopeRun.recoveries[0]!,
            badEnvelopeRun.recoveries[1]!,
            {
                ...badEnvelopeRun.recoveries[2]!,
                contentEnvelope: badEnvelopeRun.recoveries[0]!.contentEnvelope, // mismatched binding for child slot
            },
        ];
        await expect(
            recoverWorkflowInvocations({
                accountId: seeded.accountId,
                runId: badEnvelopeRun.runId,
                expectedRevision: 1,
                checkpointEnvelope: badEnvelopeRun.checkpoint,
                accountCurrentness: witness,
                recoveries: tamperedRecoveries,
            }),
        ).rejects.toThrow();
        await expect(
            db.automationRun.findUniqueOrThrow({ where: { id: badEnvelopeRun.runId }, select: { state: true, revision: true } }),
        ).resolves.toEqual({ state: 'interrupted', revision: 1 });
        expect(
            await db.workflowRunInvocation.count({
                where: { id: { in: [badEnvelopeRun.newRootId, badEnvelopeRun.newParentId, ...badEnvelopeRun.newChildIds] } },
            }),
        ).toBe(0);
        await expect(
            db.workflowRunInvocation.findUniqueOrThrow({
                where: { id: badEnvelopeRun.rootId },
                select: { lifecycle: true, contentRevision: true },
            }),
        ).resolves.toEqual({ lifecycle: 'needs_attention', contentRevision: 0n });
    });

    it('narrows spendWorkflowRequesterConfirmationInTx receipt create to select: { id: true } while enforcing single-spend and access-class parity', async () => {
        const owner = await seedAccountAndMachine();
        const guest = await seedAccountAndMachine();

        await makeShareEligibleForTest(owner.accountId, guest.accountId);
        await inTx((tx) =>
            setMachineAccessGrantInTx(tx, {
                actorAccountId: owner.accountId,
                machineId: owner.machineId,
                principal: { kind: 'account', accountId: guest.accountId },
                level: 'view',
            }),
        );

        const runId = randomUUID();
        const root = {
            accountId: guest.accountId,
            machineId: owner.machineId,
            installationId: owner.installationId,
            workflowRequesterConfirmation: {
                runId,
                inputDigest: 'a'.repeat(43),
                requesterDisclosure: {
                    custodianAccountId: owner.accountId,
                    effectiveAccessClass: 'full' as const,
                },
            },
        };

        const firstSpend = await observeOperation(() =>
            inTx((tx) => spendWorkflowRequesterConfirmationInTx(tx, root)),
        );
        expect(firstSpend.result).toBe(true);

        const receiptCreates = firstSpend.queries.filter(
            (q) => q.model === 'AutomationWorkerClaimReceipt' && (q.action === 'create' || q.action === 'createOne'),
        );
        expect(receiptCreates).toHaveLength(1);
        expect(readRecordField(receiptCreates[0]!.args, 'select')).toEqual({ id: true });

        const receiptInserts = firstSpend.sqlStatements.filter(
            (sql) => /\bINSERT\b/i.test(sql) && /["`]AutomationWorkerClaimReceipt["`]/i.test(sql),
        );
        expect(receiptInserts).toHaveLength(1);
        const returningSegment = receiptInserts[0]!.split(/\bRETURNING\b/i)[1] ?? '';
        for (const omitted of ['claimResultJson', 'accountId', 'machineId', 'machineInstallationId', 'expiresAt', 'createdAt']) {
            expect(returningSegment, `RETURNING clause must omit unused column ${omitted}`).not.toMatch(
                new RegExp(`["\`]${omitted}["\`]`),
            );
        }

        // Single-spend: second call with the same confirmation returns false and does not create a duplicate receipt.
        const secondSpend = await observeOperation(() =>
            inTx((tx) => spendWorkflowRequesterConfirmationInTx(tx, root)),
        );
        expect(secondSpend.result).toBe(false);
        expect(
            secondSpend.queries.filter(
                (q) => q.model === 'AutomationWorkerClaimReceipt' && (q.action === 'create' || q.action === 'createOne'),
            ),
        ).toHaveLength(0);

        // Changed access class refuses without creating a receipt.
        const freshRunId = randomUUID();
        await db.machine.update({ where: { id: owner.machineId }, data: { accessClass: 'restricted' } });
        const mismatchedClass = await inTx((tx) =>
            spendWorkflowRequesterConfirmationInTx(tx, {
                ...root,
                workflowRequesterConfirmation: {
                    ...root.workflowRequesterConfirmation,
                    runId: freshRunId,
                },
            }),
        );
        expect(mismatchedClass).toBe(false);
        expect(
            await db.automationWorkerClaimReceipt.findUnique({ where: { id: `workflow-start:${freshRunId}` } }),
        ).toBeNull();
    });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    AutomationRunCauseSchema,
    deriveAutomationOccurrenceKeyV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from '@happier-dev/protocol';
import { buildAutomationRunSummaryChangeEntityIdV1 } from '@happier-dev/protocol/changes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { encodeAutomationRunCause } from './automationRunCauseCodec';
import { supersedeQueuedAutomationRunsTx } from './automationRunSucceeded';

type ObservedCall = Readonly<{ model?: string; action: string }>;

function serializePlainRecipe(): string {
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        workflow: {
            t: 'plain',
            v: {
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: 'action',
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal', value: 'R5-1 supersede batch cost test' } },
                    }],
                },
            },
        },
    });
    if (recipe.kind !== 'available') throw new Error('Failed to serialize workflow recipe');
    return recipe.serialized;
}

async function recordCalls<T>(fn: () => Promise<T>): Promise<{ result: T; calls: ObservedCall[] }> {
    const calls: ObservedCall[] = [];
    const stop = observeSqliteRequests({
        before: (req) => {
            calls.push({ model: req.model, action: req.action });
        },
    });
    try {
        const result = await fn();
        return { result, calls };
    } finally {
        stop();
    }
}

describe('supersedeQueuedAutomationRunsTx AccountChange batching cost contract (R5-1)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-wf-perf-r5-1-' });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it('batches AccountChange writes in O(1) instead of 2N sequential upserts when superseding N=5 queued runs', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Supersede batch cost',
                enabled: true,
                templateCiphertext: serializePlainRecipe(),
                templateVersion: 1,
            },
        });

        const triggerId = `trg-r5-1-${randomUUID()}`;
        const now = new Date('2026-11-30T21:00:00.000Z');
        const runIds: string[] = [];
        const N = 5;

        for (let i = 0; i < N; i += 1) {
            const occurredAt = now.getTime() + i * 1_000;
            const evidence = {
                v: 1 as const,
                kind: 'schedule' as const,
                scheduledFor: occurredAt,
            };
            const cause = AutomationRunCauseSchema.parse({
                kind: 'trigger',
                triggerKind: 'schedule',
                triggerId,
                triggerRevision: 1,
                occurredAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
                evidence: { scheduledFor: occurredAt },
            });
            const created = await db.automationRun.create({
                data: {
                    accountId: account.id,
                    automationId: automation.id,
                    originKind: 'automation',
                    state: 'queued',
                    scheduledAt: new Date(occurredAt),
                    dueAt: new Date(occurredAt),
                    workflowCustodyState: null,
                    workflowAcceptedSnapshotEnvelope: null,
                    executionInputEnvelope: '{}',
                    ...encodeAutomationRunCause(cause),
                },
            });
            runIds.push(created.id);
        }

        const { calls } = await recordCalls(() =>
            inTx(async (tx) => {
                await supersedeQueuedAutomationRunsTx({
                    tx,
                    accountId: account.id,
                    triggerId,
                    now,
                });
            }),
        );

        const accountChangeUpserts = calls.filter(
            (call) => call.model === 'AccountChange' && (call.action === 'upsert' || call.action === 'upsertOne'),
        );
        const accountChangeCreateManys = calls.filter(
            (call) => call.model === 'AccountChange' && call.action === 'createMany',
        );
        const accountPointUpdates = calls.filter(
            (call) => call.model === 'Account' && (call.action === 'update' || call.action === 'updateOne'),
        );

        // Cost contract: batched O(1) publication (0 point upserts, 0 point Account.update, 2 batch createManys: account + automation).
        expect(accountChangeUpserts).toHaveLength(0);
        expect(accountPointUpdates).toHaveLength(0);
        expect(accountChangeCreateManys).toHaveLength(2);

        // Correctness & real-change control: all 5 runs are skipped and all 10 AccountChange rows exist with exact kinds/entityIds/hints.
        const updatedRuns = await db.automationRun.findMany({
            where: { id: { in: runIds } },
            select: { id: true, state: true, errorCode: true, revision: true, finishedAt: true },
        });
        expect(updatedRuns).toHaveLength(N);
        for (const run of updatedRuns) {
            expect(run.state).toBe('skipped');
            expect(run.errorCode).toBe('superseded_by_newer_occurrence');
            expect(run.revision).toBe(1);
            expect(run.finishedAt?.getTime()).toBe(now.getTime());
        }

        const changes = await db.accountChange.findMany({
            where: { accountId: account.id },
            orderBy: { cursor: 'asc' },
            select: { kind: true, entityId: true, cursor: true, hint: true },
        });
        const expectedAccountEntities = runIds.map((id) => `workflow-run:${id}`).sort();
        const expectedAutomationEntities = runIds
            .map((id) => buildAutomationRunSummaryChangeEntityIdV1(automation.id, id))
            .sort();

        const actualAccountChanges = changes.filter((c) => c.kind === 'account');
        const actualAutomationChanges = changes.filter((c) => c.kind === 'automation');
        expect(actualAccountChanges.map((c) => c.entityId).sort()).toEqual(expectedAccountEntities);
        expect(actualAutomationChanges.map((c) => c.entityId).sort()).toEqual(expectedAutomationEntities);
        expect(actualAccountChanges.every((c) => c.hint === null)).toBe(true);
        expect(actualAutomationChanges.every((c) => c.hint === null)).toBe(true);
        expect(new Set(changes.map((c) => c.cursor)).size).toBe(2 * N);
    });

    it('skips workflow-run account projection batch when all superseded runs already have workflowAcceptedSnapshotEnvelope', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Supersede initialized workflow',
                enabled: true,
                templateCiphertext: serializePlainRecipe(),
                templateVersion: 1,
            },
        });

        const triggerId = `trg-r5-1-init-${randomUUID()}`;
        const now = new Date('2026-11-30T21:10:00.000Z');
        const runIds: string[] = [];
        const N = 3;

        for (let i = 0; i < N; i += 1) {
            const occurredAt = now.getTime() + i * 1_000;
            const evidence = {
                v: 1 as const,
                kind: 'schedule' as const,
                scheduledFor: occurredAt,
            };
            const cause = AutomationRunCauseSchema.parse({
                kind: 'trigger',
                triggerKind: 'schedule',
                triggerId,
                triggerRevision: 1,
                occurredAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
                evidence: { scheduledFor: occurredAt },
            });
            const created = await db.automationRun.create({
                data: {
                    accountId: account.id,
                    automationId: automation.id,
                    originKind: 'automation',
                    state: 'queued',
                    scheduledAt: new Date(occurredAt),
                    dueAt: new Date(occurredAt),
                    workflowCustodyState: 'pending',
                    workflowAcceptedSnapshotEnvelope: '{}',
                    executionInputEnvelope: '{}',
                    ...encodeAutomationRunCause(cause),
                },
            });
            runIds.push(created.id);
        }

        const { calls } = await recordCalls(() =>
            inTx(async (tx) => {
                await supersedeQueuedAutomationRunsTx({
                    tx,
                    accountId: account.id,
                    triggerId,
                    now,
                });
            }),
        );

        expect(
            calls.filter((call) => call.model === 'AccountChange' && (call.action === 'upsert' || call.action === 'upsertOne')),
        ).toHaveLength(0);
        expect(calls.filter((call) => call.model === 'AccountChange' && call.action === 'createMany')).toHaveLength(1);

        const changes = await db.accountChange.findMany({
            where: { accountId: account.id },
            select: { kind: true, entityId: true },
        });
        expect(changes.filter((c) => c.kind === 'account')).toHaveLength(0);
        expect(changes.filter((c) => c.kind === 'automation').map((c) => c.entityId).sort()).toEqual(
            runIds.map((id) => buildAutomationRunSummaryChangeEntityIdV1(automation.id, id)).sort(),
        );
    });
});

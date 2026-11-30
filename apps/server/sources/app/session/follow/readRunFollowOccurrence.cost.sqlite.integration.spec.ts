import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { readRunFollowOccurrenceInTx } from './sessionFollowEdgeService';

type ObservedCall = Readonly<{ model?: string; action: string }>;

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

describe('readRunFollowOccurrenceInTx AutomationRun read cost contract (R5-2)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-wf-perf-r5-2-' });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it('reads AutomationRun once (not twice) for running workflow runs with and without attention invocations', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const now = new Date('2026-11-30T21:20:00.000Z');

        const needsAttentionRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                originKind: 'direct',
                causeKind: null,
                state: 'running',
                revision: 2,
                scheduledAt: now,
                dueAt: now,
                startedAt: now,
                workflowCustodyState: 'pending',
                workflowAcceptedSnapshotEnvelope: '{}',
            },
        });
        await db.workflowRunInvocation.create({
            data: {
                runId: needsAttentionRun.id,
                sequence: 1n,
                memberOrdinal: 0n,
                lifecycle: 'waiting_for_approval',
                contentEnvelope: '{}',
            },
        });

        const healthyRunningRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                originKind: 'direct',
                causeKind: null,
                state: 'running',
                revision: 3,
                scheduledAt: now,
                dueAt: now,
                startedAt: now,
                workflowCustodyState: 'pending',
                workflowAcceptedSnapshotEnvelope: '{}',
            },
        });
        await db.workflowRunInvocation.create({
            data: {
                runId: healthyRunningRun.id,
                sequence: 1n,
                memberOrdinal: 0n,
                lifecycle: 'running',
                contentEnvelope: '{}',
            },
        });

        const cancelledWithHeldInvocation = await db.automationRun.create({
            data: {
                accountId: account.id,
                originKind: 'direct',
                causeKind: null,
                state: 'cancelled',
                revision: 4,
                scheduledAt: now,
                dueAt: now,
                finishedAt: now,
                workflowCustodyState: 'settled',
                workflowAcceptedSnapshotEnvelope: '{}',
            },
        });
        await db.workflowRunInvocation.create({
            data: {
                runId: cancelledWithHeldInvocation.id,
                sequence: 1n,
                memberOrdinal: 0n,
                lifecycle: 'waiting_for_approval',
                contentEnvelope: '{}',
            },
        });

        const queuedRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                originKind: 'direct',
                causeKind: null,
                state: 'queued',
                revision: 1,
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: 'pending',
                workflowAcceptedSnapshotEnvelope: '{}',
            },
        });

        // Case 1: running + attention invocation -> needs_you in 1 AutomationRun query.
        const attentionRead = await recordCalls(() =>
            inTx((tx) => readRunFollowOccurrenceInTx(tx, {
                source: { kind: 'workflow_run', runId: needsAttentionRun.id },
            })),
        );
        expect(attentionRead.result).toEqual({
            original: { source: { kind: 'workflow_run', runId: needsAttentionRun.id }, revision: 2 },
            event: { kind: 'needs_you', type: 'decision' },
        });
        const attentionRunQueries = attentionRead.calls.filter((call) => call.model === 'AutomationRun');
        expect(attentionRunQueries).toHaveLength(1);
        expect(attentionRunQueries[0]?.action).toBe('findUnique');

        // Case 2: running + no attention invocation -> update_posted in 1 AutomationRun query.
        const healthyRead = await recordCalls(() =>
            inTx((tx) => readRunFollowOccurrenceInTx(tx, {
                source: { kind: 'workflow_run', runId: healthyRunningRun.id },
            })),
        );
        expect(healthyRead.result).toEqual({
            original: { source: { kind: 'workflow_run', runId: healthyRunningRun.id }, revision: 3 },
            event: { kind: 'update_posted' },
        });
        const healthyRunQueries = healthyRead.calls.filter((call) => call.model === 'AutomationRun');
        expect(healthyRunQueries).toHaveLength(1);
        expect(healthyRunQueries[0]?.action).toBe('findUnique');

        // Case 3: cancelled run with held invocation stays failed_or_stopped (never needs_you).
        const cancelledRead = await recordCalls(() =>
            inTx((tx) => readRunFollowOccurrenceInTx(tx, {
                source: { kind: 'workflow_run', runId: cancelledWithHeldInvocation.id },
            })),
        );
        expect(cancelledRead.result).toEqual({
            original: { source: { kind: 'workflow_run', runId: cancelledWithHeldInvocation.id }, revision: 4 },
            event: { kind: 'failed_or_stopped' },
        });
        expect(cancelledRead.calls.filter((call) => call.model === 'AutomationRun')).toHaveLength(1);

        // Case 4: queued run with no attention invocation -> occurrence_absent in 1 AutomationRun query.
        let unavailableCode: string | undefined;
        const queuedRead = await recordCalls(() =>
            inTx((tx) => readRunFollowOccurrenceInTx(tx, {
                source: { kind: 'workflow_run', runId: queuedRun.id },
                onUnavailable: (code) => { unavailableCode = code; },
            })),
        );
        expect(queuedRead.result).toBeNull();
        expect(unavailableCode).toBe('occurrence_absent');
        expect(queuedRead.calls.filter((call) => call.model === 'AutomationRun')).toHaveLength(1);
    });
});

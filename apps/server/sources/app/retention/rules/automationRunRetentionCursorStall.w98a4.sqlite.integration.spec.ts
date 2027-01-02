import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveAutomationManualOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';

import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import { runRetentionSweep } from '@/app/retention/runtime/runRetentionSweep';
import { readFromSimpleCache, writeToSimpleCache } from '@/storage/cache/simpleCache';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { logger } from '@/utils/logging/log';

import { createAutomationRunRetentionRule } from './automationRunRetentionRule';

const AUTOMATION_RUN_RETENTION_CURSOR_KEY = 'server.retention.automation-runs.cursor.v1';

function createPolicy(overrides?: Partial<RetentionPolicy>): RetentionPolicy {
    const keepForever = { mode: 'keep_forever' as const };
    return {
        enabled: true,
        intervalMs: 60_000,
        batchSize: 5,
        dryRun: false,
        maxDeletesPerRulePerRun: 50,
        maxCandidatesPerRulePerRun: 50,
        sweepTimeBudgetMs: 30_000,
        domains: {
            sessions: keepForever,
            sessionSidechainMessages: keepForever,
            toolOutputs: keepForever,
            accountChanges: keepForever,
            usageEvents: keepForever,
            providerAccountUsageHistory: keepForever,
            voiceSessionLeases: keepForever,
            userFeedItems: keepForever,
            publicShareAccessLogs: keepForever,
            terminalAuthRequests: keepForever,
            accountAuthRequests: keepForever,
            authPairingSessions: keepForever,
            repeatKeys: keepForever,
            globalLocks: keepForever,
            automationRuns: { mode: 'delete_older_than', days: 1 },
            automationRunEvents: keepForever,
            homeAdministrationEvents: keepForever,
            reviews: keepForever,
        },
        ...overrides,
    };
}

function encodeRunLifecycleCause(params: {
    automationId: string;
    idempotencyKey: string;
    sourceRunId: string;
    occurredAt: Date;
}) {
    return encodeAutomationRunCause(AutomationRunCauseSchema.parse({
        kind: 'trigger',
        triggerKind: 'runLifecycle',
        triggerId: `trigger-${params.idempotencyKey}`,
        triggerRevision: 1,
        occurrenceKey: deriveAutomationManualOccurrenceKeyV1({
            automationId: params.automationId,
            idempotencyKey: params.idempotencyKey,
        }),
        occurredAt: params.occurredAt.getTime(),
        evidence: {
            source: { kind: 'workflow_run', runId: params.sourceRunId },
            condition: 'terminal',
            sourceRevision: 1,
        },
    }));
}

describe('W98A-4: automationRunRetentionRule keyset cursor stall regression (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    const now = new Date('2026-12-13T12:00:00.000Z');
    const expiredFinishedAt = new Date('2026-12-01T00:00:00.000Z');
    const recentFinishedAt = new Date('2026-12-13T11:00:00.000Z');

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-automation-retention-w98a4-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.keyChallengeV2.deleteMany();
        await db.simpleCache.deleteMany();
        await db.accountSessionFollow.deleteMany();
        await db.automationRun.deleteMany();
        await db.automation.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness?.close();
        vi.unstubAllEnvs();
    });

    async function seedProtectedHeadAndEligibleTail(prefix: string) {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: `W98A4 live automation ${prefix}`,
                enabled: true,
                templateCiphertext: '{}',
                templateVersion: 1,
            },
            select: { id: true },
        });

        // 5 lower-id expired terminal Runs chained as cause ancestors of one live Run.
        const protectedIds: string[] = [];
        for (let i = 1; i <= 5; i += 1) {
            const id = `${prefix}-01-protected-${String(i).padStart(2, '0')}`;
            const previousId = protectedIds[protectedIds.length - 1];
            const cause = previousId
                ? encodeRunLifecycleCause({
                    automationId: automation.id,
                    idempotencyKey: `protected-${i}`,
                    sourceRunId: previousId,
                    occurredAt: expiredFinishedAt,
                })
                : { causeKind: 'manual' as const, causeOccurredAt: expiredFinishedAt };
            await db.automationRun.create({
                data: {
                    id,
                    accountId: account.id, linkedAccountId: account.id,
                    automationId: automation.id,
                    state: 'succeeded',
                    workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}',
                    scheduledAt: expiredFinishedAt,
                    dueAt: expiredFinishedAt,
                    finishedAt: expiredFinishedAt,
                    ...cause,
                },
            });
            protectedIds.push(id);
        }

        // Live descendant that keeps all 5 expired head ancestors in retainedRunIds.
        const liveChildId = `${prefix}-03-live-child`;
        await db.automationRun.create({
            data: {
                id: liveChildId,
                accountId: account.id, linkedAccountId: account.id,
                automationId: automation.id,
                state: 'running',
                workflowCustodyState: 'pending',
                workflowAcceptedSnapshotEnvelope: '{}',
                scheduledAt: recentFinishedAt,
                dueAt: recentFinishedAt,
                finishedAt: null,
                ...encodeRunLifecycleCause({
                    automationId: automation.id,
                    idempotencyKey: 'live-child',
                    sourceRunId: protectedIds[protectedIds.length - 1]!,
                    occurredAt: recentFinishedAt,
                }),
            },
        });

        // 5 higher-id deletable expired terminal Runs.
        const eligibleIds: string[] = [];
        for (let i = 1; i <= 5; i += 1) {
            const id = `${prefix}-02-eligible-${String(i).padStart(2, '0')}`;
            await db.automationRun.create({
                data: {
                    id,
                    accountId: account.id, linkedAccountId: account.id,
                    automationId: automation.id,
                    state: 'succeeded',
                    causeKind: 'manual',
                    causeOccurredAt: expiredFinishedAt,
                    workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}',
                    scheduledAt: expiredFinishedAt,
                    dueAt: expiredFinishedAt,
                    finishedAt: expiredFinishedAt,
                },
            });
            eligibleIds.push(id);
        }

        // 2 recent unexpired terminal Runs that must never be deleted.
        const unexpiredIds: string[] = [];
        for (let i = 1; i <= 2; i += 1) {
            const id = `${prefix}-04-unexpired-${String(i).padStart(2, '0')}`;
            await db.automationRun.create({
                data: {
                    id,
                    accountId: account.id, linkedAccountId: account.id,
                    automationId: automation.id,
                    state: 'succeeded',
                    causeKind: 'manual',
                    causeOccurredAt: recentFinishedAt,
                    workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}',
                    scheduledAt: recentFinishedAt,
                    dueAt: recentFinishedAt,
                    finishedAt: recentFinishedAt,
                },
            });
            unexpiredIds.push(id);
        }

        return { account, automation, protectedIds, eligibleIds, liveChildId, unexpiredIds };
    }

    it('advances past a live-cause protected head of size batchSize, deletes higher-id eligible Runs, and resets cleanly on the next sweep', async () => {
        const seeded = await seedProtectedHeadAndEligibleTail('w98a4-cause');
        const policy = createPolicy({ batchSize: 5, maxDeletesPerRulePerRun: 50, maxCandidatesPerRulePerRun: 50 });

        const finalizeSpy = vi.spyOn(db.automation, 'findMany');
        let sweep1: Awaited<ReturnType<typeof runRetentionSweep>>;
        let finalizeCallsSweep1: number;
        try {
            sweep1 = await runRetentionSweep({ policy, now });
            finalizeCallsSweep1 = finalizeSpy.mock.calls.length;
        } finally {
            finalizeSpy.mockRestore();
        }

        console.log('W98A4_LIVE_CAUSE_SWEEP1', JSON.stringify({
            deleted: sweep1.byRule.automationRuns,
            detail: sweep1.details.automationRuns,
            finalizeCalls: finalizeCallsSweep1,
            persistedCursor: await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY),
        }));

        expect(sweep1.byRule.automationRuns).toBe(5);
        expect(sweep1.details.automationRuns).toEqual({
            deleted: 5,
            removed: 5,
            moreRemain: false,
            candidatesExamined: 10,
            batches: 2,
            stopReason: 'exhausted',
        });
        // finalizeDeletedAutomationDefinitions runs once per sweep when no soft-deleted
        // automation Runs are deleted on later batches.
        expect(finalizeCallsSweep1).toBe(1);

        const remainingAfterSweep1 = (await db.automationRun.findMany({
            where: { accountId: seeded.account.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingAfterSweep1).toEqual([
            ...seeded.protectedIds,
            seeded.liveChildId,
            ...seeded.unexpiredIds,
        ]);

        // Settle the blocking live cause Run: the next sweep must start from the beginning
        // and prune all 5 previously protected head Runs.
        await db.automationRun.update({
            where: { id: seeded.liveChildId },
            data: {
                state: 'succeeded',
                workflowCustodyState: 'settled',
                finishedAt: recentFinishedAt,
            },
        });

        const sweep2 = await runRetentionSweep({ policy, now });
        console.log('W98A4_LIVE_CAUSE_SWEEP2', JSON.stringify({
            deleted: sweep2.byRule.automationRuns,
            detail: sweep2.details.automationRuns,
        }));

        expect(sweep2.byRule.automationRuns).toBe(5);
        expect(sweep2.details.automationRuns).toEqual({
            deleted: 5,
            removed: 5,
            moreRemain: false,
            candidatesExamined: 5,
            batches: 1,
            stopReason: 'exhausted',
        });

        const remainingAfterSweep2 = (await db.automationRun.findMany({
            where: { accountId: seeded.account.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingAfterSweep2).toEqual([
            seeded.liveChildId,
            ...seeded.unexpiredIds,
        ]);
    });

    it('advances past an encryption-transition fenced Account head without starving healthy Accounts', async () => {
        // Account A has inconsistent e2ee binding -> acquireAccountEncryptionTransitionFenceInTx returns account_inconsistent.
        const fencedAccount = await db.account.create({
            data: {
                publicKey: randomUUID(),
                encryptionMode: 'e2ee',
                contentPublicKey: null,
                contentPublicKeySig: null,
                seq: 0,
            },
            select: { id: true },
        });
        const healthyAccount = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });

        const fencedIds: string[] = [];
        for (let i = 1; i <= 5; i += 1) {
            const id = `w98a4-fence-01-blocked-${String(i).padStart(2, '0')}`;
            await db.automationRun.create({
                data: {
                    id,
                    accountId: fencedAccount.id, linkedAccountId: fencedAccount.id,
                    automationId: null,
                    originKind: 'direct',
                    causeKind: null,
                    state: 'succeeded',
                    workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}',
                    scheduledAt: expiredFinishedAt,
                    dueAt: expiredFinishedAt,
                    finishedAt: expiredFinishedAt,
                },
            });
            fencedIds.push(id);
        }

        const healthyEligibleIds: string[] = [];
        for (let i = 1; i <= 5; i += 1) {
            const id = `w98a4-fence-02-healthy-${String(i).padStart(2, '0')}`;
            await db.automationRun.create({
                data: {
                    id,
                    accountId: healthyAccount.id, linkedAccountId: healthyAccount.id,
                    automationId: null,
                    originKind: 'direct',
                    causeKind: null,
                    state: 'succeeded',
                    workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}',
                    scheduledAt: expiredFinishedAt,
                    dueAt: expiredFinishedAt,
                    finishedAt: expiredFinishedAt,
                },
            });
            healthyEligibleIds.push(id);
        }

        const healthyUnexpiredIds: string[] = [];
        for (let i = 1; i <= 2; i += 1) {
            const id = `w98a4-fence-03-unexpired-${String(i).padStart(2, '0')}`;
            await db.automationRun.create({
                data: {
                    id,
                    accountId: healthyAccount.id, linkedAccountId: healthyAccount.id,
                    automationId: null,
                    originKind: 'direct',
                    causeKind: null,
                    state: 'succeeded',
                    workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}',
                    scheduledAt: recentFinishedAt,
                    dueAt: recentFinishedAt,
                    finishedAt: recentFinishedAt,
                },
            });
            healthyUnexpiredIds.push(id);
        }

        const policy = createPolicy({ batchSize: 5, maxDeletesPerRulePerRun: 50, maxCandidatesPerRulePerRun: 50 });
        const sweep = await runRetentionSweep({ policy, now });

        console.log('W98A4_FENCED_ACCOUNT_SWEEP', JSON.stringify({
            deleted: sweep.byRule.automationRuns,
            detail: sweep.details.automationRuns,
        }));

        expect(sweep.byRule.automationRuns).toBe(5);
        expect(sweep.details.automationRuns).toEqual({
            deleted: 5,
            removed: 5,
            moreRemain: false,
            candidatesExamined: 10,
            batches: 2,
            stopReason: 'exhausted',
        });

        const remainingFenced = (await db.automationRun.findMany({
            where: { accountId: fencedAccount.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingFenced).toEqual(fencedIds);

        const remainingHealthy = (await db.automationRun.findMany({
            where: { accountId: healthyAccount.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingHealthy).toEqual(healthyUnexpiredIds);
    });

    it('preserves dryRun keyset pagination semantics without deleting Runs, finalizing soft-deleted Automations, or touching SimpleCache', async () => {
        const seeded = await seedProtectedHeadAndEligibleTail('w98a4-dry');
        await db.automation.create({
            data: {
                id: 'w98a4-dry-stranded-automation',
                accountId: seeded.account.id,
                name: 'Stranded soft-deleted during dryRun',
                enabled: false,
                deletedAt: expiredFinishedAt,
                templateCiphertext: '{}',
                templateVersion: 1,
            },
        });

        const policy = createPolicy({
            batchSize: 5,
            dryRun: true,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 50,
        });
        const sweep = await runRetentionSweep({ policy, now });

        console.log('W98A4_DRY_RUN_SWEEP', JSON.stringify({
            deleted: sweep.byRule.automationRuns,
            detail: sweep.details.automationRuns,
            persistedCursor: await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY),
        }));

        expect(sweep.byRule.automationRuns).toBe(5);
        expect(sweep.details.automationRuns).toEqual({
            deleted: 5,
            removed: 0,
            moreRemain: false,
            candidatesExamined: 10,
            batches: 2,
            stopReason: 'exhausted',
        });

        const remainingRunCount = await db.automationRun.count({
            where: { accountId: seeded.account.id },
        });
        expect(remainingRunCount).toBe(13);
        expect(await db.automation.count({ where: { id: 'w98a4-dry-stranded-automation' } })).toBe(1);
        expect(await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY)).toBeNull();

        // Even when a persisted live cursor is present, dryRun must never read or mutate it.
        const seededCursor = JSON.stringify({ v: 1, afterId: seeded.protectedIds[4] });
        await writeToSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY, seededCursor);
        const sweepWithPreexistingCursor = await runRetentionSweep({ policy, now });
        expect(sweepWithPreexistingCursor.details.automationRuns).toEqual({
            deleted: 5,
            removed: 0,
            moreRemain: false,
            candidatesExamined: 10,
            batches: 2,
            stopReason: 'exhausted',
        });
        expect(await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY)).toBe(seededCursor);
    });

    it('finalizes stranded parents once on batch 1, skips redundant calls on live-automation follow-up batches, and resets reused rule cursor after exhaustion', async () => {
        const seeded = await seedProtectedHeadAndEligibleTail('w98a4-reuse');
        const policy = createPolicy({ batchSize: 5, maxDeletesPerRulePerRun: 50, maxCandidatesPerRulePerRun: 50 });
        const rule = createAutomationRunRetentionRule();

        const finalizeSpy = vi.spyOn(db.automation, 'findMany');
        let batch1: Awaited<ReturnType<typeof rule.run>>;
        let batch1FinalizeCalls: number;
        let batch2: Awaited<ReturnType<typeof rule.run>>;
        let batch2FinalizeCalls: number;
        try {
            batch1 = await rule.run({
                policy,
                batchSize: 5,
                maxDeletesPerRulePerRun: 50,
                maxCandidatesPerRulePerRun: 50,
                dryRun: false,
                now,
            });
            batch1FinalizeCalls = finalizeSpy.mock.calls.length;
            finalizeSpy.mockClear();

            batch2 = await rule.run({
                policy,
                batchSize: 5,
                maxDeletesPerRulePerRun: 50,
                maxCandidatesPerRulePerRun: 50,
                dryRun: false,
                now,
            });
            batch2FinalizeCalls = finalizeSpy.mock.calls.length;
        } finally {
            finalizeSpy.mockRestore();
        }

        console.log('W98A4_REUSED_RULE_BATCH1_2', JSON.stringify({
            batch1: { ...batch1, finalizeCalls: batch1FinalizeCalls },
            batch2: { ...batch2, finalizeCalls: batch2FinalizeCalls },
        }));

        expect(batch1).toEqual({
            id: 'automationRuns',
            deleted: 0,
            candidatesExamined: 5,
            hasMore: true,
        });
        expect(batch1FinalizeCalls).toBe(1);

        expect(batch2).toEqual({
            id: 'automationRuns',
            deleted: 5,
            candidatesExamined: 5,
            hasMore: false,
        });
        expect(batch2FinalizeCalls).toBe(0);

        // Now settle the live child and reuse the exact same rule instance:
        // its cursor must have reset on !hasMore so it deletes the 5 earlier head Runs.
        await db.automationRun.update({
            where: { id: seeded.liveChildId },
            data: {
                state: 'succeeded',
                workflowCustodyState: 'settled',
                finishedAt: recentFinishedAt,
            },
        });

        const batch3 = await rule.run({
            policy,
            batchSize: 5,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 50,
            dryRun: false,
            now,
        });
        console.log('W98A4_REUSED_RULE_BATCHES', JSON.stringify({
            batch1: { ...batch1, finalizeCalls: batch1FinalizeCalls },
            batch2: { ...batch2, finalizeCalls: batch2FinalizeCalls },
            batch3,
        }));

        expect(batch3).toEqual({
            id: 'automationRuns',
            deleted: 5,
            candidatesExamined: 5,
            hasMore: false,
        });
    });

    it('persists cursor across budget-limited sweeps to make forward progress and wraps around after exhaustion', async () => {
        const seeded = await seedProtectedHeadAndEligibleTail('w98a4-budget');
        const budgetPolicy = createPolicy({
            batchSize: 5,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 5,
        });

        // Sweep 1: protected prefix fills the candidate budget (0 deleted, 5 examined).
        const sweep1 = await runRetentionSweep({ policy: budgetPolicy, now });
        const cursorAfterSweep1 = await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY);

        // Sweep 2 (fresh runRetentionSweep / fresh registry): must resume past the protected
        // prefix, delete all 5 eligible higher-id Runs, and clear persisted cursor to null.
        const sweep2 = await runRetentionSweep({ policy: budgetPolicy, now });
        const cursorAfterSweep2 = await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY);

        console.log('W98A4_V2_BUDGET_SWEEPS_1_2', JSON.stringify({
            sweep1: {
                deleted: sweep1.byRule.automationRuns,
                detail: sweep1.details.automationRuns,
                persistedCursor: cursorAfterSweep1,
            },
            sweep2: {
                deleted: sweep2.byRule.automationRuns,
                detail: sweep2.details.automationRuns,
                persistedCursor: cursorAfterSweep2,
            },
        }));

        expect(sweep1.byRule.automationRuns).toBe(0);
        expect(sweep1.details.automationRuns).toEqual({
            deleted: 0,
            removed: 0,
            moreRemain: true,
            candidatesExamined: 5,
            batches: 1,
            stopReason: 'candidate_budget',
        });
        expect(cursorAfterSweep1).toBe(JSON.stringify({ v: 1, afterId: seeded.protectedIds[4] }));

        expect(sweep2.byRule.automationRuns).toBe(5);
        expect(sweep2.details.automationRuns).toEqual({
            deleted: 5,
            removed: 5,
            moreRemain: false,
            candidatesExamined: 5,
            batches: 1,
            stopReason: 'exhausted',
        });
        expect(cursorAfterSweep2).toBe(JSON.stringify({ v: 1, afterId: null }));

        const remainingAfterSweep2 = (await db.automationRun.findMany({
            where: { accountId: seeded.account.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingAfterSweep2).toEqual([
            ...seeded.protectedIds,
            seeded.liveChildId,
            ...seeded.unexpiredIds,
        ]);

        // Settle the live cause child: Sweep 3 must wrap back to the start and delete all 5
        // previously protected head Runs.
        await db.automationRun.update({
            where: { id: seeded.liveChildId },
            data: {
                state: 'succeeded',
                workflowCustodyState: 'settled',
                finishedAt: recentFinishedAt,
            },
        });

        const sweep3 = await runRetentionSweep({ policy: budgetPolicy, now });
        console.log('W98A4_V2_BUDGET_SWEEP3_WRAP', JSON.stringify({
            deleted: sweep3.byRule.automationRuns,
            detail: sweep3.details.automationRuns,
            persistedCursor: await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY),
        }));

        expect(sweep3.byRule.automationRuns).toBe(5);
        expect(sweep3.details.automationRuns).toEqual({
            deleted: 5,
            removed: 5,
            moreRemain: false,
            candidatesExamined: 5,
            batches: 1,
            stopReason: 'exhausted',
        });
        const remainingAfterSweep3 = (await db.automationRun.findMany({
            where: { accountId: seeded.account.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingAfterSweep3).toEqual([
            seeded.liveChildId,
            ...seeded.unexpiredIds,
        ]);
    });

    it('finalizes a stranded soft-deleted Automation with zero Runs on a budget-limited first batch and finalizes a soft-deleted Automation whose last Run is deleted on a later batch', async () => {
        const seeded = await seedProtectedHeadAndEligibleTail('w98a4-stranded');
        const strandedZeroRunsId = 'w98a4-stranded-zero-runs-automation';
        await db.automation.create({
            data: {
                id: strandedZeroRunsId,
                accountId: seeded.account.id,
                name: 'Stranded soft-deleted Automation (0 Runs)',
                enabled: false,
                deletedAt: expiredFinishedAt,
                templateCiphertext: '{}',
                templateVersion: 1,
            },
        });

        const budgetPolicy = createPolicy({
            batchSize: 5,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 5,
        });

        const finalizeSpy = vi.spyOn(db.automation, 'findMany');
        let sweep1: Awaited<ReturnType<typeof runRetentionSweep>>;
        let finalizeCallsSweep1: number;
        try {
            sweep1 = await runRetentionSweep({ policy: budgetPolicy, now });
            finalizeCallsSweep1 = finalizeSpy.mock.calls.length;
        } finally {
            finalizeSpy.mockRestore();
        }

        const strandedRemainingAfterSweep1 = await db.automation.count({
            where: { id: strandedZeroRunsId },
        });
        console.log('W98A4_V2_STRANDED_PARENT_SWEEP1', JSON.stringify({
            deleted: sweep1.byRule.automationRuns,
            detail: sweep1.details.automationRuns,
            finalizeCalls: finalizeCallsSweep1,
            strandedRemainingAfterSweep1,
        }));

        expect(sweep1.byRule.automationRuns).toBe(0);
        expect(sweep1.details.automationRuns).toEqual({
            deleted: 0,
            removed: 0,
            moreRemain: true,
            candidatesExamined: 5,
            batches: 1,
            stopReason: 'candidate_budget',
        });
        expect(finalizeCallsSweep1).toBe(1);
        expect(strandedRemainingAfterSweep1).toBe(0);
        expect(await db.automation.count({ where: { id: seeded.automation.id } })).toBe(1);

        // Now verify a soft-deleted Automation whose last expired Run sits on a later batch
        // (batch 3 after 5 protected head runs + 5 live-automation eligible runs) is also
        // finalized in the same sweep without redundant finalize calls on live-only batch 2.
        await db.simpleCache.deleteMany();
        const laterBatchSoftDeletedId = 'w98a4-stranded-later-batch-automation';
        await db.automation.create({
            data: {
                id: laterBatchSoftDeletedId,
                accountId: seeded.account.id,
                name: 'Soft-deleted Automation cleared on batch 3',
                enabled: false,
                deletedAt: expiredFinishedAt,
                templateCiphertext: '{}',
                templateVersion: 1,
            },
        });
        await db.automationRun.create({
            data: {
                id: 'w98a4-stranded-05-soft-deleted-tail-run',
                accountId: seeded.account.id, linkedAccountId: seeded.account.id,
                automationId: laterBatchSoftDeletedId,
                state: 'succeeded',
                causeKind: 'manual',
                causeOccurredAt: expiredFinishedAt,
                workflowCustodyState: 'settled',
                workflowAcceptedSnapshotEnvelope: '{}',
                scheduledAt: expiredFinishedAt,
                dueAt: expiredFinishedAt,
                finishedAt: expiredFinishedAt,
            },
        });

        const fullSweepPolicy = createPolicy({
            batchSize: 5,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 50,
        });
        const finalizeSpyMulti = vi.spyOn(db.automation, 'findMany');
        let multiSweep: Awaited<ReturnType<typeof runRetentionSweep>>;
        let finalizeCallsMulti: number;
        try {
            multiSweep = await runRetentionSweep({ policy: fullSweepPolicy, now });
            finalizeCallsMulti = finalizeSpyMulti.mock.calls.length;
        } finally {
            finalizeSpyMulti.mockRestore();
        }

        const laterBatchRemaining = await db.automation.count({
            where: { id: laterBatchSoftDeletedId },
        });
        console.log('W98A4_V2_LATER_BATCH_SOFT_DELETED', JSON.stringify({
            deleted: multiSweep.byRule.automationRuns,
            detail: multiSweep.details.automationRuns,
            finalizeCalls: finalizeCallsMulti,
            laterBatchRemaining,
        }));

        expect(multiSweep.byRule.automationRuns).toBe(6);
        expect(multiSweep.details.automationRuns).toEqual({
            deleted: 6,
            removed: 6,
            moreRemain: false,
            candidatesExamined: 11,
            batches: 3,
            stopReason: 'exhausted',
        });
        // Batch 1 finalizes stranded parents once, Batch 2 (live-only) skips finalize,
        // Batch 3 deletes the soft-deleted parent's last Run and finalizes it.
        expect(finalizeCallsMulti).toBe(2);
        expect(laterBatchRemaining).toBe(0);
    });

    it('preserves completed checkpoint when elapsed-time budget expires at the post-account boundary so the next budget-limited sweep deletes higher-id eligible Runs', async () => {
        const seeded = await seedProtectedHeadAndEligibleTail('w98a4-elapsed');
        const elapsedProbePolicy = createPolicy({
            batchSize: 5,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 50,
            sweepTimeBudgetMs: 100,
        });

        // Expire the sweep clock right at the post-account boundary after all 5 protected
        // head candidates have been inspected inside inTx:
        // check #1 = pre-account, checks #2..#6 = 5 protected candidates, check #7 = post-account.
        let clockMs = 1_000;
        let checksInsideAutomationRuns = 0;
        const findManySpy = vi.spyOn(db.automationRun, 'findMany');
        let sweep1: Awaited<ReturnType<typeof runRetentionSweep>>;
        try {
            sweep1 = await runRetentionSweep({
                policy: elapsedProbePolicy,
                now,
                scheduled: true,
                readClockMs: () => {
                    if (findManySpy.mock.calls.length > 0) {
                        checksInsideAutomationRuns += 1;
                        if (checksInsideAutomationRuns >= 7) {
                            clockMs = 1_100;
                        }
                    }
                    return clockMs;
                },
            });
        } finally {
            findManySpy.mockRestore();
        }
        const cursorAfterSweep1 = await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY);

        // Ordinary follow-up scheduled sweep with a 5-candidate cap must resume past the
        // saved checkpoint and delete all 5 higher-id eligible Runs.
        const ordinaryBudgetPolicy = createPolicy({
            batchSize: 5,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 5,
        });
        const sweep2 = await runRetentionSweep({
            policy: ordinaryBudgetPolicy,
            now,
            scheduled: true,
        });
        const cursorAfterSweep2 = await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY);

        console.log('W98A4_V3_ELAPSED_POST_ACCOUNT', JSON.stringify({
            sweep1: {
                deleted: sweep1.byRule.automationRuns,
                detail: sweep1.details.automationRuns,
                persistedCursor: cursorAfterSweep1,
            },
            sweep2: {
                deleted: sweep2.byRule.automationRuns,
                detail: sweep2.details.automationRuns,
                persistedCursor: cursorAfterSweep2,
            },
        }));

        expect(sweep1.byRule.automationRuns).toBe(0);
        expect(sweep1.details.automationRuns).toEqual({
            deleted: 0,
            removed: 0,
            moreRemain: true,
            candidatesExamined: 5,
            batches: 1,
            stopReason: 'time_budget',
        });
        expect(cursorAfterSweep1).toBe(JSON.stringify({ v: 1, afterId: seeded.protectedIds[4] }));

        expect(sweep2.byRule.automationRuns).toBe(5);
        expect(sweep2.details.automationRuns).toEqual({
            deleted: 5,
            removed: 5,
            moreRemain: false,
            candidatesExamined: 5,
            batches: 1,
            stopReason: 'exhausted',
        });
        expect(cursorAfterSweep2).toBe(JSON.stringify({ v: 1, afterId: null }));

        const remainingAfterSweep2 = (await db.automationRun.findMany({
            where: { accountId: seeded.account.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingAfterSweep2).toEqual([
            ...seeded.protectedIds,
            seeded.liveChildId,
            ...seeded.unexpiredIds,
        ]);
    });

    it('advances cursor only across the longest contiguous completed prefix on partial multi-account interruption without skipping unprocessed lower-id Runs', async () => {
        // Account A (fenced) owns interleaved ids [01, 03]; Account B (healthy) owns [02, 04].
        // When Account A finishes and the sweep expires before Account B runs, the cursor must
        // advance only to id-01 so unprocessed id-02 is never skipped.
        const fencedAccountA = await db.account.create({
            data: {
                publicKey: randomUUID(),
                encryptionMode: 'e2ee',
                contentPublicKey: null,
                contentPublicKeySig: null,
                seq: 0,
            },
            select: { id: true },
        });
        const healthyAccountB = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });

        const rows = [
            { id: 'w98a4-partial-01', accountId: fencedAccountA.id },
            { id: 'w98a4-partial-02', accountId: healthyAccountB.id },
            { id: 'w98a4-partial-03', accountId: fencedAccountA.id },
            { id: 'w98a4-partial-04', accountId: healthyAccountB.id },
        ] as const;
        for (const row of rows) {
            await db.automationRun.create({
                data: {
                    id: row.id,
                    accountId: row.accountId, linkedAccountId: row.accountId,
                    automationId: null,
                    originKind: 'direct',
                    causeKind: null,
                    state: 'succeeded',
                    workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}',
                    scheduledAt: expiredFinishedAt,
                    dueAt: expiredFinishedAt,
                    finishedAt: expiredFinishedAt,
                },
            });
        }

        const partialProbePolicy = createPolicy({
            batchSize: 4,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 50,
            sweepTimeBudgetMs: 100,
        });

        // Fenced Account A returns from inTx without per-candidate shouldContinue checks:
        // check #1 = pre-Account-A (true), check #2 = post-Account-A before Account B (false).
        let clockMs = 1_000;
        let checksInsideAutomationRuns = 0;
        const findManySpy = vi.spyOn(db.automationRun, 'findMany');
        let sweep1: Awaited<ReturnType<typeof runRetentionSweep>>;
        try {
            sweep1 = await runRetentionSweep({
                policy: partialProbePolicy,
                now,
                scheduled: true,
                readClockMs: () => {
                    if (findManySpy.mock.calls.length > 0) {
                        checksInsideAutomationRuns += 1;
                        if (checksInsideAutomationRuns >= 2) {
                            clockMs = 1_100;
                        }
                    }
                    return clockMs;
                },
            });
        } finally {
            findManySpy.mockRestore();
        }
        const cursorAfterSweep1 = await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY);

        const sweep2 = await runRetentionSweep({
            policy: createPolicy({
                batchSize: 4,
                maxDeletesPerRulePerRun: 50,
                maxCandidatesPerRulePerRun: 50,
            }),
            now,
            scheduled: true,
        });
        const cursorAfterSweep2 = await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY);

        console.log('W98A4_V3_PARTIAL_MULTI_ACCOUNT', JSON.stringify({
            sweep1: {
                deleted: sweep1.byRule.automationRuns,
                detail: sweep1.details.automationRuns,
                persistedCursor: cursorAfterSweep1,
            },
            sweep2: {
                deleted: sweep2.byRule.automationRuns,
                detail: sweep2.details.automationRuns,
                persistedCursor: cursorAfterSweep2,
            },
        }));

        expect(sweep1.byRule.automationRuns).toBe(0);
        expect(sweep1.details.automationRuns).toEqual({
            deleted: 0,
            removed: 0,
            moreRemain: true,
            candidatesExamined: 2,
            batches: 1,
            stopReason: 'time_budget',
        });
        expect(cursorAfterSweep1).toBe(JSON.stringify({ v: 1, afterId: 'w98a4-partial-01' }));

        expect(sweep2.byRule.automationRuns).toBe(2);
        expect(sweep2.details.automationRuns).toEqual({
            deleted: 2,
            removed: 2,
            moreRemain: false,
            candidatesExamined: 3,
            batches: 1,
            stopReason: 'exhausted',
        });
        expect(cursorAfterSweep2).toBe(JSON.stringify({ v: 1, afterId: null }));

        const remainingHealthy = (await db.automationRun.findMany({
            where: { accountId: healthyAccountB.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingHealthy).toEqual([]);

        const remainingFenced = (await db.automationRun.findMany({
            where: { accountId: fencedAccountA.id },
            orderBy: { id: 'asc' },
            select: { id: true },
        })).map((row) => row.id);
        expect(remainingFenced).toEqual(['w98a4-partial-01', 'w98a4-partial-03']);
    });

    it('isolates invalid persisted cursor failures to automationRuns with a structured warning diagnostic without blocking sibling KeyChallengeV2 expiry', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const guardRunId = 'w98a4-v3-invalid-cursor-guard-run';
        await db.automationRun.create({
            data: {
                id: guardRunId,
                accountId: account.id, linkedAccountId: account.id,
                automationId: null,
                originKind: 'direct',
                causeKind: null,
                state: 'succeeded',
                workflowCustodyState: 'settled',
                workflowAcceptedSnapshotEnvelope: '{}',
                scheduledAt: expiredFinishedAt,
                dueAt: expiredFinishedAt,
                finishedAt: expiredFinishedAt,
            },
        });

        const policy = createPolicy({
            batchSize: 5,
            maxDeletesPerRulePerRun: 50,
            maxCandidatesPerRulePerRun: 5,
        });

        // Case 1: Invalid JSON in SimpleCache must fail closed for automationRuns, emit a warn
        // diagnostic, keep the corrupt cache entry intact, and let keyChallengeV2Expiry run.
        const expiredChallenge1 = 'w98a4-v3-expired-kc-json';
        await db.keyChallengeV2.create({
            data: {
                id: expiredChallenge1,
                nonce: 'nonce-w98a4-v3-json',
                issuedAt: new Date('2026-12-13T10:00:00.000Z'),
                expiresAt: new Date('2026-12-13T11:00:00.000Z'),
                audienceOrigin: 'https://w98a4-test.happier.dev',
            },
        });
        await writeToSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY, '{not-valid-json');

        const warnSpy1 = vi.spyOn(logger, 'warn');
        let sweep1: Awaited<ReturnType<typeof runRetentionSweep>>;
        let warnCalls1: unknown[][];
        try {
            sweep1 = await runRetentionSweep({ policy, now, scheduled: true });
            warnCalls1 = [...warnSpy1.mock.calls];
        } finally {
            warnSpy1.mockRestore();
        }

        const remainingKc1 = await db.keyChallengeV2.count({ where: { id: expiredChallenge1 } });
        const remainingGuardAfter1 = await db.automationRun.count({ where: { id: guardRunId } });
        const persistedCursorAfter1 = await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY);

        console.log('W98A4_V3_INVALID_CURSOR_JSON', JSON.stringify({
            automationRuns: sweep1.details.automationRuns,
            keyChallengeV2Deleted: sweep1.byRule.keyChallengeV2Expiry,
            remainingKc1,
            remainingGuardAfter1,
            persistedCursorAfter1,
            warnMatched: warnCalls1.some(
                ([entry]) => typeof entry === 'object' && entry !== null
                    && (entry as Record<string, unknown>).errorCode === 'automation_run_retention_cursor_invalid'
                    && (entry as Record<string, unknown>).reason === 'invalid_json',
            ),
        }));

        expect(sweep1.byRule.automationRuns).toBe(0);
        expect(sweep1.details.automationRuns).toEqual({
            deleted: 0,
            removed: 0,
            moreRemain: null,
            candidatesExamined: 0,
            batches: 1,
            stopReason: 'exhausted',
        });
        expect(sweep1.byRule.keyChallengeV2Expiry).toBe(1);
        expect(remainingKc1).toBe(0);
        expect(remainingGuardAfter1).toBe(1);
        expect(persistedCursorAfter1).toBe('{not-valid-json');
        expect(warnCalls1).toContainEqual([
            expect.objectContaining({
                module: 'retention',
                errorCode: 'automation_run_retention_cursor_invalid',
                rule: 'automationRuns',
                key: AUTOMATION_RUN_RETENTION_CURSOR_KEY,
                reason: 'invalid_json',
            }),
            expect.any(String),
        ]);

        // Case 2: Invalid cursor schema/version in SimpleCache must likewise isolate the failure
        // and still allow sibling keyChallengeV2Expiry to prune expired challenges.
        const expiredChallenge2 = 'w98a4-v3-expired-kc-schema';
        await db.keyChallengeV2.create({
            data: {
                id: expiredChallenge2,
                nonce: 'nonce-w98a4-v3-schema',
                issuedAt: new Date('2026-12-13T10:00:00.000Z'),
                expiresAt: new Date('2026-12-13T11:00:00.000Z'),
                audienceOrigin: 'https://w98a4-test.happier.dev',
            },
        });
        const badSchemaCursor = JSON.stringify({ v: 2, afterId: 'bad-version' });
        await writeToSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY, badSchemaCursor);

        const warnSpy2 = vi.spyOn(logger, 'warn');
        let sweep2: Awaited<ReturnType<typeof runRetentionSweep>>;
        let warnCalls2: unknown[][];
        try {
            sweep2 = await runRetentionSweep({ policy, now, scheduled: true });
            warnCalls2 = [...warnSpy2.mock.calls];
        } finally {
            warnSpy2.mockRestore();
        }

        expect(sweep2.byRule.automationRuns).toBe(0);
        expect(sweep2.byRule.keyChallengeV2Expiry).toBe(1);
        expect(await db.keyChallengeV2.count({ where: { id: expiredChallenge2 } })).toBe(0);
        expect(await db.automationRun.count({ where: { id: guardRunId } })).toBe(1);
        expect(await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY)).toBe(badSchemaCursor);
        expect(warnCalls2).toContainEqual([
            expect.objectContaining({
                module: 'retention',
                errorCode: 'automation_run_retention_cursor_invalid',
                rule: 'automationRuns',
                key: AUTOMATION_RUN_RETENTION_CURSOR_KEY,
                reason: 'invalid_cursor',
            }),
            expect.any(String),
        ]);

        // Clearing the corrupt cursor key allows the next sweep to resume normal pruning.
        await db.simpleCache.deleteMany({ where: { key: AUTOMATION_RUN_RETENTION_CURSOR_KEY } });
        const sweep3 = await runRetentionSweep({ policy, now, scheduled: true });
        expect(sweep3.byRule.automationRuns).toBe(1);
        expect(await db.automationRun.count({ where: { id: guardRunId } })).toBe(0);
    });
});

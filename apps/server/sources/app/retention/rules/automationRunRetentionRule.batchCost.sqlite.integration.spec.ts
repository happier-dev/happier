import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { createAutomationRunRetentionRule } from './automationRunRetentionRule';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function createPolicy(days = 1): RetentionPolicy {
    const keepForever = { mode: 'keep_forever' as const };
    return {
        enabled: true,
        intervalMs: 60_000,
        batchSize: 100,
        dryRun: false,
        maxDeletesPerRulePerRun: 100,
        domains: {
            sessions: keepForever,
            sessionSidechainMessages: keepForever,
            toolOutputs: keepForever,
            accountChanges: keepForever,
            usageEvents: keepForever,
            providerAccountUsageHistory: { mode: 'keep_forever' },
            voiceSessionLeases: keepForever,
            userFeedItems: keepForever,
            publicShareAccessLogs: keepForever,
            terminalAuthRequests: keepForever,
            accountAuthRequests: keepForever,
            authPairingSessions: keepForever,
            repeatKeys: keepForever,
            globalLocks: keepForever,
            automationRuns: { mode: 'delete_older_than', days },
            automationRunEvents: keepForever,
            homeAdministrationEvents: keepForever,
            reviews: keepForever,
        },
    };
}

describe('Automation run retention sweep batch SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-automation-retention-batch-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.accountSessionFollow.deleteMany();
        await db.automationRun.deleteMany();
        await db.automation.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches 16 expired automation runs and 16 expired standalone workflow runs in O(1) SQL', async () => {
        const now = new Date('2026-12-08T12:00:00.000Z');
        const expiredFinishedAt = new Date('2026-10-01T12:00:00.000Z');
        const recentFinishedAt = new Date('2026-12-08T11:00:00.000Z');

        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const follower = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: owner.id,
                name: 'Batch retention target',
                enabled: true,
                templateCiphertext: '{}',
                templateVersion: 1,
            },
            select: { id: true },
        });

        const expiredAutomationRunIds: string[] = [];
        for (let i = 0; i < 16; i += 1) {
            const run = await db.automationRun.create({
                data: {
                    accountId: owner.id, linkedAccountId: owner.id,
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
                select: { id: true },
            });
            expiredAutomationRunIds.push(run.id);
        }

        const expiredStandaloneRunIds: string[] = [];
        for (let i = 0; i < 16; i += 1) {
            const run = await db.automationRun.create({
                data: {
                    accountId: owner.id, linkedAccountId: owner.id,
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
                select: { id: true },
            });
            expiredStandaloneRunIds.push(run.id);
            if (i < 4) {
                await db.accountSessionFollow.create({
                    data: {
                        accountId: follower.id,
                        sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: run.id }),
                        sourceWorkflowRunId: run.id,
                    },
                });
            }
        }

        const survivor = await db.automationRun.create({
            data: {
                accountId: owner.id, linkedAccountId: owner.id,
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
            select: { id: true },
        });

        const rule = createAutomationRunRetentionRule();
        const measured = await captureSqlTelemetry(() =>
            rule.run({
                policy: createPolicy(1),
                batchSize: 100,
                maxDeletesPerRulePerRun: 100,
                dryRun: false,
                now,
            }),
        );

        expect(measured.result.deleted).toBe(32);
        const remainingRuns = await db.automationRun.findMany({
            where: { accountId: owner.id },
            select: { id: true },
        });
        expect(remainingRuns.map((r) => r.id)).toEqual([survivor.id]);

        const ownerChanges = await db.accountChange.findMany({
            where: { accountId: owner.id },
            select: { kind: true, entityId: true },
        });
        expect(ownerChanges.some((c) => c.kind === 'automation' && c.entityId === automation.id)).toBe(true);
        for (const standaloneId of expiredStandaloneRunIds) {
            expect(ownerChanges.some((c) => c.kind === 'account' && c.entityId === `workflow-run:${standaloneId}`)).toBe(true);
        }
        const followerChanges = await db.accountChange.findMany({
            where: { accountId: follower.id },
            select: { kind: true, entityId: true },
        });
        expect(followerChanges.length).toBeGreaterThanOrEqual(1);

        const summary = measured.summary!;
        expect(countTableVerb(summary, 'SELECT', 'AutomationRun')).toBeLessThanOrEqual(6);
        expect(countTableVerb(summary, 'DELETE', 'AutomationRun')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'Account')).toBeLessThanOrEqual(5);
    });

    it('deletes only Runs that ended before the limit, not at it and not unfinished ones', async () => {
        const now = new Date('2026-12-13T12:00:00.000Z');
        const limit = now.getTime() - 24 * 60 * 60 * 1000;
        for (const automationRunRetention of ['thirtyDays', 'keepForever'] as const) {
            const owner = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', automationRunRetention },
                select: { id: true },
            });
            const add = (name: string, finishedAt: Date | null) => db.automationRun.create({
                data: {
                    id: `${automationRunRetention}-${name}`, accountId: owner.id, linkedAccountId: owner.id,
                    originKind: 'direct', causeKind: null, state: 'succeeded', workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}', scheduledAt: new Date(0), dueAt: new Date(0), finishedAt,
                },
                select: { id: true },
            });
            await add('before', new Date(limit - 1));
            await add('at', new Date(limit));
            await add('after', new Date(limit + 1));
            await add('unfinished', null);
        }

        const { deleted } = await createAutomationRunRetentionRule().run({
            policy: createPolicy(1), batchSize: 100, maxDeletesPerRulePerRun: 100, dryRun: false, now,
        });

        expect(deleted).toBe(2);
        const kept = await db.automationRun.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
        expect(kept.map(run => run.id)).toEqual([
            'keepForever-after', 'keepForever-at', 'keepForever-unfinished',
            'thirtyDays-after', 'thirtyDays-at', 'thirtyDays-unfinished',
        ]);
    });

    it('looks for expired Runs by age, not by reading every finished Run', async () => {
        const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
        let queries: string[];
        try {
            await createAutomationRunRetentionRule().run({
                policy: createPolicy(1), batchSize: 100, maxDeletesPerRulePerRun: 100, dryRun: false, now: new Date(),
            });
            queries = prepare.mock.calls.map(([sql]) => sql)
                .filter(sql => /^\s*SELECT\b/i.test(sql) && sql.includes('`finishedAt` < ?'));
        } finally {
            prepare.mockRestore();
        }
        expect(queries).toHaveLength(1);
        const connection = new DatabaseSync(harness!.dbPath, { readOnly: true });
        try {
            const plan = connection.prepare(`EXPLAIN QUERY PLAN ${queries[0]}`)
                .all(...Array.from(queries[0]!.matchAll(/\?/g), () => null)).map(row => String(row.detail));
            expect(plan[0]).toMatch(/SEARCH .*AutomationRun_state_finishedAt_idx \(state=\? AND finishedAt<\?\)/);
        } finally {
            connection.close();
        }
    });
});

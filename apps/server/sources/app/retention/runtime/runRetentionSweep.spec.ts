import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import { createDbMocks, installDbModuleMock } from '@/app/api/testkit/dbMocks';

const findMany = vi.fn();
const deleteMany = vi.fn();

const dbMocks = createDbMocks({
    globalLock: ['findMany', 'deleteMany'],
    authPairingSession: ['findMany', 'deleteMany'],
    repeatKey: ['findMany', 'deleteMany'],
    automationWorkerClaimReceipt: ['findMany', 'deleteMany'],
    accountLiveActivityTarget: ['findMany', 'deleteMany'],
    automationRun: ['findMany'],
    automation: ['findMany'],
    simpleCache: ['findUnique', 'findMany', 'upsert'],
    session: ['findMany'],
} as const);

dbMocks.db.globalLock.findMany.mockImplementation((...args: unknown[]) => findMany(...args));
dbMocks.db.globalLock.deleteMany.mockImplementation((...args: unknown[]) => deleteMany(...args));
// Intrinsically expired pairing requests are swept even when their retention mode is keep_forever.
dbMocks.db.authPairingSession.findMany.mockResolvedValue([]);
dbMocks.db.authPairingSession.deleteMany.mockResolvedValue({ count: 0 });
dbMocks.db.repeatKey.findMany.mockResolvedValue([]);
dbMocks.db.repeatKey.deleteMany.mockResolvedValue({ count: 0 });
// Expiry and Account-owned automation retention run independently of operator keep_forever.
dbMocks.db.automationWorkerClaimReceipt.findMany.mockResolvedValue([]);
dbMocks.db.automationWorkerClaimReceipt.deleteMany.mockResolvedValue({ count: 0 });
dbMocks.db.accountLiveActivityTarget.findMany.mockResolvedValue([]);
dbMocks.db.accountLiveActivityTarget.deleteMany.mockResolvedValue({ count: 0 });
dbMocks.db.automationRun.findMany.mockResolvedValue([]);
dbMocks.db.automation.findMany.mockResolvedValue([]);
dbMocks.db.simpleCache.findUnique.mockResolvedValue(null);
dbMocks.db.simpleCache.findMany.mockResolvedValue([]);
dbMocks.db.simpleCache.upsert.mockResolvedValue({ key: '' });
installDbModuleMock({ db: dbMocks.db });

const { runRetentionSweep } = await import('./runRetentionSweep');

function createPolicy(): RetentionPolicy {
    return {
        enabled: true,
        intervalMs: 60_000,
        batchSize: 10,
        dryRun: false,
        maxDeletesPerRulePerRun: 25,
        domains: {
            sessions: { mode: 'keep_forever' },
            sessionSidechainMessages: { mode: 'keep_forever' },
            toolOutputs: { mode: 'keep_forever' },
            accountChanges: { mode: 'keep_forever' },
            usageEvents: { mode: 'keep_forever' },
            providerAccountUsageHistory: { mode: 'keep_forever' },
            voiceSessionLeases: { mode: 'keep_forever' },
            userFeedItems: { mode: 'keep_forever' },
            publicShareAccessLogs: { mode: 'keep_forever' },
            terminalAuthRequests: { mode: 'keep_forever' },
            accountAuthRequests: { mode: 'keep_forever' },
            authPairingSessions: { mode: 'keep_forever' },
            repeatKeys: { mode: 'keep_forever' },
            globalLocks: { mode: 'delete_older_than', days: 7 },
            automationRuns: { mode: 'keep_forever' },
            automationRunEvents: { mode: 'keep_forever' },
            homeAdministrationEvents: { mode: 'keep_forever' },
            reviews: { mode: 'keep_forever' },
        },
    };
}

describe('runRetentionSweep', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('continues through bounded database batches until the per-domain row budget is reached', async () => {
        findMany
            .mockResolvedValueOnce(Array.from({ length: 10 }, (_, index) => ({ key: `lock-${index}` })))
            .mockResolvedValueOnce(Array.from({ length: 10 }, (_, index) => ({ key: `lock-${index + 10}` })))
            .mockResolvedValueOnce(Array.from({ length: 5 }, (_, index) => ({ key: `lock-${index + 20}` })));
        deleteMany
            .mockResolvedValueOnce({ count: 10 })
            .mockResolvedValueOnce({ count: 10 })
            .mockResolvedValueOnce({ count: 5 });

        const result = await runRetentionSweep({
            policy: createPolicy(),
            now: new Date('2025-01-08T00:00:00.000Z'),
        });

        expect(result.byRule.globalLocks).toBe(25);
        expect(deleteMany).toHaveBeenCalledTimes(3);
        expect(result.details.globalLocks).toMatchObject({
            deleted: 25,
            removed: 25,
            moreRemain: true,
            candidatesExamined: 25,
            batches: 3,
            stopReason: 'row_budget',
        });
    });

    it('reports an exhausted partial batch and separates preview counts from removal', async () => {
        const policy = createPolicy();
        const now = new Date('2025-01-08T00:00:00.000Z');
        findMany.mockResolvedValueOnce([{ key: 'lock-1' }]).mockResolvedValueOnce([{ key: 'lock-2' }]);
        deleteMany.mockResolvedValueOnce({ count: 1 });

        const applied = await runRetentionSweep({ policy, now });
        const preview = await runRetentionSweep({ policy: { ...policy, dryRun: true }, now });

        expect(applied.details.globalLocks).toMatchObject({ removed: 1, moreRemain: false });
        expect(preview.details.globalLocks).toMatchObject({ deleted: 1, removed: 0, moreRemain: false });
        expect(findMany).toHaveBeenCalledTimes(2);
        expect(deleteMany).toHaveBeenCalledTimes(1);
    });

    it('says the time ran out, not that a rule stalled, when a round without progress outlasts the budget', async () => {
        let clockMs = 0;
        dbMocks.db.session.findMany.mockImplementationOnce(async () => {
            clockMs += 2_000;
            return [{ id: 'session-1', accountId: 'account-1' }];
        });
        const policy = createPolicy();

        const result = await runRetentionSweep({
            policy: {
                ...policy, startsAt: 0, noticeDays: 1, sweepTimeBudgetMs: 1_000,
                domains: { ...policy.domains, sessions: { mode: 'delete_inactive', inactivityDays: 7 } },
            },
            now: new Date('2025-01-08T00:00:00.000Z'),
            readClockMs: () => clockMs,
        });

        expect(result.details.sessions).toMatchObject({ candidatesExamined: 0, stopReason: 'time_budget' });
        expect(result.details.globalLocks).toMatchObject({ removed: 0, moreRemain: null, stopReason: 'time_budget' });
    });
});

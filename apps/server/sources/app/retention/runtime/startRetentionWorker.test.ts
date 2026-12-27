import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createDbMocks,
    createDbTransactionMock,
    inTxPostgresControlStatementMock,
    installDbModuleMock,
} from '@/app/api/testkit/dbMocks';

// The worker's first import loads the full storage and B2 runtime in this suite.
vi.setConfig({ testTimeout: 60_000 });

const maybeCaptureSentryMonitorCheckIn = vi.fn(async ({ run }: { run: () => Promise<void> }) => {
    await run();
});
const readRetentionPolicyFromEnv = vi.fn();
const resolveEffectiveRetentionEnabled = vi.fn();
const hasRetentionRulesThatRunWhenGlobalPolicyIsDisabled = vi.fn();
const runRetentionSweep = vi.fn(async () => ({ deleted: 0, byRule: {}, details: {} }));
const logRetentionSweepCompleted = vi.fn();
const logRetentionSweepFailed = vi.fn();
const acquireRetentionSweepLock = vi.fn();

const { db } = createDbMocks({ simpleCache: ['findMany'] } as const);
db.simpleCache.findMany.mockResolvedValue([]);
const transaction = createDbTransactionMock(() => ({ ...db, ...inTxPostgresControlStatementMock }));
installDbModuleMock({ db: transaction.wrapDb(db) });

vi.mock('@/app/monitoring/sentryMonitors', () => ({
    maybeCaptureSentryMonitorCheckIn,
}));

vi.mock('@/app/retention/config/readRetentionPolicyFromEnv', () => ({
    readRetentionPolicyFromEnv,
}));

vi.mock('@/app/retention/config/retentionPolicyState', () => ({
    resolveEffectiveRetentionEnabled,
}));

vi.mock('@/app/retention/config/retentionDomains', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/app/retention/config/retentionDomains')>()),
    hasRetentionRulesThatRunWhenGlobalPolicyIsDisabled,
}));

vi.mock('./runRetentionSweep', () => ({
    runRetentionSweep,
}));

vi.mock('./retentionRunLogging', () => ({
    logRetentionSweepCompleted,
    logRetentionSweepFailed,
}));

vi.mock('./retentionSweepLock', () => ({
    acquireRetentionSweepLock,
}));

// The Home settings row is the database boundary; each sweep reads an empty Home here.
const readEnv = async () => ({});

function createPolicy(intervalMs: number) {
    return {
        enabled: true,
        intervalMs,
        batchSize: 100,
        dryRun: false,
        maxDeletesPerRulePerRun: 1000,
        domains: {
            sessions: { mode: 'keep_forever' },
            sessionSidechainMessages: { mode: 'keep_forever' },
            toolOutputs: { mode: 'keep_forever' },
            accountChanges: { mode: 'keep_forever' },
            usageEvents: { mode: 'keep_forever' },
            providerAccountUsageHistory: { mode: 'keep_forever' },
            voiceSessionLeases: { mode: 'delete_older_than', days: 7 },
            userFeedItems: { mode: 'keep_forever' },
            publicShareAccessLogs: { mode: 'keep_forever' },
            terminalAuthRequests: { mode: 'keep_forever' },
            accountAuthRequests: { mode: 'keep_forever' },
            authPairingSessions: { mode: 'keep_forever' },
            repeatKeys: { mode: 'keep_forever' },
            globalLocks: { mode: 'keep_forever' },
            automationRuns: { mode: 'keep_forever' },
            automationRunEvents: { mode: 'keep_forever' },
            homeAdministrationEvents: { mode: 'keep_forever' },
            reviews: { mode: 'keep_forever' },
        },
    };
}

describe('startRetentionWorker', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        resolveEffectiveRetentionEnabled.mockReturnValue(true);
        hasRetentionRulesThatRunWhenGlobalPolicyIsDisabled.mockReturnValue(false);
        acquireRetentionSweepLock.mockResolvedValue({
            release: vi.fn(async () => {}),
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('uses a lock ttl floor that is longer than very short retention intervals', async () => {
        readRetentionPolicyFromEnv.mockReturnValue(createPolicy(15_000));

        const { startRetentionWorker } = await import('./startRetentionWorker');

        const worker = startRetentionWorker({ readEnv });
        await vi.advanceTimersByTimeAsync(0);

        expect(acquireRetentionSweepLock).toHaveBeenCalledWith({
            ttlMs: 30 * 60 * 1000,
        });
        worker?.stop();
    });

    it('retries on the next interval after lock acquisition throws', async () => {
        readRetentionPolicyFromEnv.mockReturnValue(createPolicy(15_000));
        acquireRetentionSweepLock
            .mockRejectedValueOnce(new Error('lock unavailable'))
            .mockResolvedValueOnce({ release: vi.fn(async () => {}) });

        const { startRetentionWorker } = await import('./startRetentionWorker');
        const worker = startRetentionWorker({ readEnv });
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(15_000);

        expect(acquireRetentionSweepLock).toHaveBeenCalledTimes(2);
        expect(runRetentionSweep).toHaveBeenCalledTimes(1);
        worker?.stop();
    });

    it('does not materialize costs when another replica owns the sweep lock', async () => {
        readRetentionPolicyFromEnv.mockReturnValue(createPolicy(15_000));
        acquireRetentionSweepLock.mockResolvedValue(null);
        const { startRetentionWorker } = await import('./startRetentionWorker');
        const worker = startRetentionWorker({ readEnv: async () => ({ HAPPIER_PLANS__CONFIG: 'cloud' }) });
        for (let i = 0; i < 4; i++) await Promise.resolve();
        expect(acquireRetentionSweepLock).toHaveBeenCalledTimes(1);
        expect(logRetentionSweepFailed).not.toHaveBeenCalled();
        worker.stop();
    });

    it('reclaims SQLite free pages inside each retention sweep instead of on its own timer', async () => {
        readRetentionPolicyFromEnv.mockReturnValue(createPolicy(60 * 60 * 1000));
        const reclaimStorage = vi.fn(async () => {});

        const { startRetentionWorker } = await import('./startRetentionWorker');
        const worker = startRetentionWorker({ readEnv, reclaimStorage });
        await vi.advanceTimersByTimeAsync(0);
        expect(reclaimStorage).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
        expect(reclaimStorage).toHaveBeenCalledTimes(2);
        expect(runRetentionSweep).toHaveBeenCalledTimes(2);
        worker?.stop();
    });

    it('waits the whole 30-day interval before the next sweep', async () => {
        const intervalMs = 30 * 24 * 60 * 60 * 1000;
        readRetentionPolicyFromEnv.mockReturnValue(createPolicy(intervalMs));
        const { startRetentionWorker } = await import('./startRetentionWorker');
        const worker = startRetentionWorker({ readEnv });
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(runRetentionSweep).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(intervalMs - 60_001);
        expect(runRetentionSweep).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(runRetentionSweep).toHaveBeenCalledTimes(2);

        worker.stop();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('starts the Automation retention sweep when global retention is disabled', async () => {
        const policy = { ...createPolicy(15_000), enabled: false };
        readRetentionPolicyFromEnv.mockReturnValue(policy);
        resolveEffectiveRetentionEnabled.mockReturnValue(false);
        hasRetentionRulesThatRunWhenGlobalPolicyIsDisabled.mockReturnValue(true);

        const { startRetentionWorker } = await import('./startRetentionWorker');
        const worker = startRetentionWorker({ readEnv });
        await vi.advanceTimersByTimeAsync(0);

        expect(worker).not.toBeNull();
        expect(acquireRetentionSweepLock).toHaveBeenCalledTimes(1);
        expect(runRetentionSweep).toHaveBeenCalledWith({ policy, env: expect.any(Object), scheduled: true });
        worker?.stop();
    });
});

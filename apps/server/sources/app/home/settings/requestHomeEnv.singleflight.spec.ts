import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDbTransactionMock, inTxPostgresControlStatementMock } from '@/app/api/testkit/dbMocks';
import { homeConfigSnapshotPostgresQueryMock } from './homeConfigSnapshot.testkit';

const boundary = vi.hoisted(() => ({ settings: vi.fn(), policy: vi.fn(), account: vi.fn() }));

vi.mock('@/storage/db', () => {
    const tables = {
        ...inTxPostgresControlStatementMock,
        ...homeConfigSnapshotPostgresQueryMock,
        homeSettings: { findUnique: boundary.settings },
        homeGovernancePolicy: { findUnique: boundary.policy },
        account: { findUnique: boundary.account },
    };
    return { db: createDbTransactionMock(() => tables).wrapDb(tables) };
});

import { initEncrypt } from '@/modules/encrypt';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { enforceLoginEligibility, invalidateLoginEligibilityPositiveCache } from '@/app/auth/enforceLoginEligibility';
import { readRequestHomeEnv, readRequestHomeFlag } from './requestHomeEnv';

const flag = SERVER_CONFIG.HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS;

describe('W15-C HomeSettings singleflight and eligibility TTL cost contracts', () => {
    beforeAll(async () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'w15c-request-home-env-fixture-secret');
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        await initEncrypt();
    });

    afterAll(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
    });

    beforeEach(() => {
        vi.useRealTimers();
        vi.stubEnv('HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS', undefined);
        vi.stubEnv('HAPPY_AUTH_DECORATOR_DIAGNOSTIC_LOGS', undefined);
        vi.stubEnv('AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS', undefined);
        boundary.settings.mockReset();
        boundary.policy.mockReset().mockResolvedValue(null);
        boundary.account.mockReset().mockResolvedValue({ id: 'acct-1', status: 'active' });
        invalidateLoginEligibilityPositiveCache();
    });

    it('coalesces concurrent in-flight HomeSettings reads across distinct requests while keeping sequential reads fresh', async () => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        boundary.settings.mockImplementationOnce(async () => {
            await gate;
            return { revision: 1, values: { HAPPIER_HOME_DISPLAY_NAME: 'burst-1' }, encryptedSecrets: null };
        });

        const reads = Array.from({ length: 10 }, () => readRequestHomeEnv({}));
        release();
        const envs = await Promise.all(reads);
        expect(envs.every(env => env.HAPPIER_HOME_DISPLAY_NAME === 'burst-1')).toBe(true);
        // All 10 concurrent in-flight requests share 1 DB read instead of 10.
        expect(boundary.settings).toHaveBeenCalledTimes(1);

        // Next sequential request after completion reads fresh from DB (zero stale cross-request cache).
        boundary.settings.mockResolvedValueOnce({
            revision: 2,
            values: { HAPPIER_HOME_DISPLAY_NAME: 'fresh-2' },
            encryptedSecrets: null,
        });
        const nextEnv = await readRequestHomeEnv({});
        expect(nextEnv.HAPPIER_HOME_DISPLAY_NAME).toBe('fresh-2');
        expect(boundary.settings).toHaveBeenCalledTimes(2);
    });

    it('does not poison later requests when a coalesced in-flight HomeSettings read fails', async () => {
        const failure = new Error('transient home settings error');
        boundary.settings.mockRejectedValueOnce(failure);
        const [first, second] = await Promise.allSettled([
            readRequestHomeFlag({}, flag),
            readRequestHomeFlag({}, flag),
        ]);
        expect(first.status).toBe('rejected');
        expect(second.status).toBe('rejected');
        expect(boundary.settings).toHaveBeenCalledTimes(1);

        boundary.settings.mockResolvedValueOnce({ revision: 1, values: { [flag.key]: true }, encryptedSecrets: null });
        await expect(readRequestHomeFlag({}, flag)).resolves.toBe(true);
        expect(boundary.settings).toHaveBeenCalledTimes(2);
    });

    it('keeps positive login eligibility cached past typical 1.4s think intervals (default >= 10s) and invalidates immediately on policy change', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-06T00:00:00.000Z'));

        const readEnv = vi.fn(async () => ({ AUTH_REQUIRED_LOGIN_PROVIDERS: '' }));
        expect(await enforceLoginEligibility({ accountId: 'acct-ttl', readEnv })).toEqual({ ok: true });
        expect(readEnv).toHaveBeenCalledTimes(1);

        // Advance 5 seconds (> old 1s default TTL, well within new 15s default TTL).
        vi.advanceTimersByTime(5_000);
        expect(await enforceLoginEligibility({ accountId: 'acct-ttl', readEnv })).toEqual({ ok: true });
        expect(readEnv).toHaveBeenCalledTimes(1);

        // Policy change invalidates immediately despite active TTL.
        invalidateLoginEligibilityPositiveCache();
        expect(await enforceLoginEligibility({ accountId: 'acct-ttl', readEnv })).toEqual({ ok: true });
        expect(readEnv).toHaveBeenCalledTimes(2);
    });
});

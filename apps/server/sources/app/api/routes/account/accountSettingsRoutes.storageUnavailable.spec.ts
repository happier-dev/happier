import { ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { homeConfigSnapshotPostgresQueryMock } from '@/app/home/settings/homeConfigSnapshot.testkit';
import { TransactionDeadlineExceededError } from '@/storage/transactionErrors';
import { currentAccountStoredContentCompatibilityHeaders } from '../../testkit/accountStoredContentCompatibility';
import { installDbModuleMock } from '../../testkit/dbMocks';

const storage = vi.fn();
// Substitute the persistent connection, retaining the real routes and HTTP error projection.
installDbModuleMock({ db: {
    account: { findUnique: storage }, $transaction: storage,
    ...homeConfigSnapshotPostgresQueryMock,
    homeSettings: { findUnique: async () => null }, homeGovernancePolicy: { findUnique: async () => null },
} });

const { createAuthenticatedTestApp } = await import('../../testkit/sqliteFastify');
const { registerAccountSettingsRoutes } = await import('./registerAccountSettingsRoutes');
const { registerAccountSettingsHistoryRoutes } = await import('./registerAccountSettingsHistoryRoutes');

const purge = {
    expectedSettingsVersion: 1,
    expectedProfileTransferRevision: 'absent',
    expectedEncryptionCurrentness: { mode: 'plain', signingKeyFingerprint: null, contentKeyFingerprint: null },
    operation: { kind: 'purge' },
};

describe('Account settings storage unavailability', () => {
    beforeEach(() => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        // Route projection is under test; transaction retry timing has its own owner suite.
        vi.stubEnv('HAPPIER_DB_TX_MAX_RETRIES', '0');
    });

    afterEach(() => {
        storage.mockReset();
        vi.unstubAllEnvs();
    });

    const unreachable = [
        Object.assign(new Error('private database details'), { code: 'P2024' }),
        { error: 'database_connection_unavailable', statusCode: 503 },
    ] as const;
    const rolledBack = [
        new TransactionDeadlineExceededError(new Error('private database details'), undefined, 'rolled_back'),
        { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' },
    ] as const;
    it.each([
        ['GET', '/v1/account/settings', undefined, ...unreachable],
        ['POST', '/v1/account/settings', { settings: null, expectedVersion: 1 }, ...rolledBack],
        ['GET', '/v2/account/settings', undefined, ...unreachable],
        ['POST', '/v2/account/settings', { content: null, expectedVersion: 1 }, ...rolledBack],
        ['GET', '/v2/account/settings/history', undefined, ...unreachable],
        ['GET', '/v2/account/settings/history/3', undefined, ...unreachable],
        ['POST', '/v2/account/settings/history/3/mutate', purge, ...rolledBack],
        ['POST', ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH, { mutations: [{ version: 3, mutation: purge }] }, ...rolledBack],
    ] as const)('answers %s %s with the typed storage failure', async (method, url, payload, error, body) => {
        storage.mockRejectedValue(error);
        const app = createAuthenticatedTestApp();
        registerAccountSettingsRoutes(app);
        registerAccountSettingsHistoryRoutes(app);
        try {
            const response = await app.inject({
                method, url, ...(payload ? { payload } : {}),
                headers: { 'x-test-user-id': 'account-1', ...currentAccountStoredContentCompatibilityHeaders },
            });
            expect(response.json()).toEqual(body);
            expect(response.statusCode).toBe(503);
        } finally {
            await app.close();
        }
    });
});

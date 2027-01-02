import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { db, initDbPostgres } from '@/storage/db';
import { assertExactWorkerAssignmentDeletion, assertScheduledComposerAfterHomeRestart, assertScheduledComposerOccurrence, assertScheduledComposerSelectionAndMigration, assertScheduledMessageMutation, assertScheduledStartAfterLeaseExpiry } from './scheduledComposer.test-support';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('scheduled composer occurrence (PostgreSQL)', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => {
        vi.unstubAllEnvs();
        await db.$disconnect();
    });
    it.each(['press', 'clock', 'late-clock'] as const)('uses the saved occurrence when the %s goes first', assertScheduledComposerOccurrence);
    it.each([
        ['time', 'mutation'], ['time', 'claim'], ['text', 'mutation'],
        ['text', 'claim'], ['delete', 'mutation'], ['delete', 'claim'],
    ] as const)('settles %s when %s wins', assertScheduledMessageMutation);
    it('answers only proven owned deletions from the exact worker assignment route', assertExactWorkerAssignmentDeletion);
    it.each(['offline-at-due', 'reconnected', 'unchanged'] as const)(
        'uses the saved clock claim after lease expiry (presence: %s, PostgreSQL)', assertScheduledStartAfterLeaseExpiry,
    );
    it.each(['press', 'clock'] as const)(
        'handles elapsed due times after a Home restart (%s first, PostgreSQL)', assertScheduledComposerAfterHomeRestart,
    );
    it('pages scheduled starts with their last Run and owned Session through encryption migration', assertScheduledComposerSelectionAndMigration);
});

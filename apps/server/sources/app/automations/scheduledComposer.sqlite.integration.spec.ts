import { it } from 'vitest';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { assertExactWorkerAssignmentDeletion, assertScheduledComposerAfterHomeRestart, assertScheduledComposerOccurrence, assertScheduledComposerSelectionAndMigration, assertScheduledMessageMutation, assertScheduledStartAfterLeaseExpiry } from './scheduledComposer.test-support';

it.each(['press', 'clock', 'late-clock'] as const)('uses the saved occurrence when the %s goes first (SQLite)', async first => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-scheduled-composer-',
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' },
    });
    try {
        await assertScheduledComposerOccurrence(first);
    } finally {
        await harness.close();
    }
}, 120_000);

it('pages starts with a fixed number of reads and keeps them through the Automation encryption migration', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-scheduled-composer-selection-',
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_SQL_TELEMETRY: '1' },
    });
    try {
        await assertScheduledComposerSelectionAndMigration();
    } finally {
        await harness.close();
    }
}, 120_000);

it.each([
    ['time', 'mutation'], ['time', 'claim'], ['text', 'mutation'],
    ['text', 'claim'], ['delete', 'mutation'], ['delete', 'claim'],
] as const)('settles %s when %s wins (SQLite)', async (change, first) => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-scheduled-composer-mutation-',
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' },
    });
    try {
        await assertScheduledMessageMutation(change, first);
    } finally {
        await harness.close();
    }
}, 120_000);


it.each(['offline-at-due', 'reconnected', 'unchanged'] as const)('uses the saved clock claim after lease expiry (presence: %s, SQLite)', async presence => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-scheduled-start-reconnect-',
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' },
    });
    try {
        await assertScheduledStartAfterLeaseExpiry(presence);
    } finally {
        await harness.close();
    }
}, 120_000);

it.each(['press', 'clock'] as const)('handles elapsed due times after a Home restart (%s first, SQLite)', async first => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-scheduled-home-restart-',
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' },
    });
    try {
        await assertScheduledComposerAfterHomeRestart(first);
    } finally {
        await harness.close();
    }
}, 120_000);

it('answers only proven owned deletions from the exact worker assignment route', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-scheduled-worker-deletion-',
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' },
    });
    try {
        await assertExactWorkerAssignmentDeletion();
    } finally {
        await harness.close();
    }
}, 120_000);

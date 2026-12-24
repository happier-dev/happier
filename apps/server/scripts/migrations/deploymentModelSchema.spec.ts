import { describe, expect, it } from 'vitest';
import { assertDeploymentStorage } from './deploymentStorage.testkit';
import { openCurrentDatabase } from './releasedUpgrade.testkit';

describe('deployment storage', () => {
    it.each(['sqlite', 'postgres'] as const)('keeps targets, receipts, deployers and Domains consistent on %s', async provider => {
        const db = await openCurrentDatabase(provider);
        try {
            await assertDeploymentStorage(provider, db);
            if (provider === 'sqlite') expect(await db.query('PRAGMA foreign_key_check')).toEqual([]);
        } finally {
            await db.close();
        }
    }, 60_000);
});

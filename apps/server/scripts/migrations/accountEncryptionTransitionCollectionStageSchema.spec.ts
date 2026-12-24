import { describe, expect, it } from 'vitest';
import { openCurrentDatabase } from './releasedUpgrade.testkit';

const now = 'CURRENT_TIMESTAMP';

describe('Account encryption transition storage', () => {
    it.each(['sqlite', 'postgres'] as const)('allows one active transition per Account and removes its Collection stages with it on %s', async provider => {
        const db = await openCurrentDatabase(provider);
        const transition = (id: string, fields: Partial<{ from: string; status: string; active: string }> = {}) => db.execute(`
            INSERT INTO "AccountEncryptionTransition" ("id","accountId","fromEncryptionMode","toEncryptionMode","sourceAccountVersion",
                "sourceSettingsVersion","status","activeAccountId","preparedAt","expiresAt","updatedAt")
            VALUES ('${id}','account','${fields.from ?? 'e2ee'}','plain',11,13,'${fields.status ?? 'cancelled'}',${fields.active ? `'${fields.active}'` : 'NULL'},${now},${now},${now})`);
        const stage = (id: string, rowId: string, sourceRevision: number) => db.execute(`
            INSERT INTO "AccountEncryptionTransitionCollectionStage" ("id","transitionId","pluginId","collectionId","rowId","sourceRevision",
                "sourceEnvelope","schemaVersion","contractDigest","sourceEncodedBytes","updatedAt")
            VALUES ('${id}','active','plugin','tasks','${rowId}',${sourceRevision},'{"t":"encrypted","c":"source"}',1,'${'A'.repeat(43)}',24,${now})`);
        try {
            await db.execute(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES ('account','account',${now})`);
            await transition('active', { status: 'preparing', active: 'account' });
            await expect(transition('second-active', { status: 'authorized', active: 'account' })).rejects.toThrow();
            await expect(transition('unknown-status', { status: 'unknown' })).rejects.toThrow();
            await expect(transition('unknown-mode', { from: 'unknown' })).rejects.toThrow();
            // The complete source census is stored before any target exists.
            await stage('stage', 'task', 7);
            await expect(stage('duplicate', 'task', 7)).rejects.toThrow();
            await expect(stage('invalid-revision', 'other-task', 0)).rejects.toThrow();
            await db.execute(`DELETE FROM "AccountEncryptionTransition" WHERE "id"='active'`);
            expect(await db.query('SELECT "id" FROM "AccountEncryptionTransitionCollectionStage"')).toEqual([]);
        } finally {
            await db.close();
        }
    }, 60_000);
});

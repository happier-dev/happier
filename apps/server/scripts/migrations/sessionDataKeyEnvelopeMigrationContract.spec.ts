import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';

import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';

import { applyPostgresMigrations, applySqliteMigrations } from '../prismaMigrations';
import released from '../migrationsConsistency.released.json';

const providerMigrationsDir = {
    postgres: join(import.meta.dirname, '..', '..', 'prisma', 'migrations'),
    sqlite: join(import.meta.dirname, '..', '..', 'prisma', 'sqlite', 'migrations'),
} as const;
const envelopeTable = 'SessionDataKeyEnvelope';
describe('released Session data-key envelope upgrade', () => {
    it.each(['sqlite', 'postgres'] as const)('preserves exact bytes, null absence, self-share collapse and public-link isolation on %s', async (provider) => {
        const temporaryRoot = await mkdtemp(join(tmpdir(), 'happier-session-envelope-migration-'));
        const databasePath = join(temporaryRoot, 'test.sqlite');
        const migrationsDir = join(temporaryRoot, 'migrations');
        const sqlite = provider === 'sqlite' ? new DatabaseSync(databasePath) : null;
        const postgres = provider === 'postgres' ? new PGlite() : null;
        const exec = async (statement: string) => {
            if (sqlite) sqlite.exec(statement);
            else await postgres!.exec(statement);
        };
        const query = async (statement: string): Promise<Record<string, unknown>[]> => {
            if (sqlite) return sqlite.prepare(statement).all();
            return (await postgres!.query<Record<string, unknown>>(statement)).rows;
        };
        const bytes = (hex: string) => provider === 'sqlite' ? `X'${hex}'` : `decode('${hex}', 'hex')`;
        const deploy = (migrationsDir: string) => sqlite
            ? applySqliteMigrations({ databasePath, migrationsDir })
            : applyPostgresMigrations({ db: postgres!, migrationsDir });
        try {
            await mkdir(migrationsDir);
            for (const migration of Object.keys(released.providers[provider])) {
                await cp(join(providerMigrationsDir[provider], migration), join(migrationsDir, migration), { recursive: true });
            }
            await deploy(migrationsDir);
            await exec(`
                INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES
                    ('owner', 'owner', CURRENT_TIMESTAMP), ('recipient', 'recipient', CURRENT_TIMESTAMP);
                INSERT INTO "Session" ("id", "accountId", "tag", "metadata", "dataEncryptionKey", "archivedAt", "updatedAt") VALUES
                    ('archived', 'owner', 'archived', '{}', ${bytes('00ff0080')}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
                    ('legacy-null', 'owner', 'legacy-null', '{}', NULL, NULL, CURRENT_TIMESTAMP),
                    ('empty', 'owner', 'empty', '{}', ${bytes('')}, NULL, CURRENT_TIMESTAMP);
                INSERT INTO "SessionShare" ("id", "sessionId", "sharedByUserId", "sharedWithUserId", "encryptedDataKey", "updatedAt") VALUES
                    ('owner-share', 'archived', 'owner', 'owner', ${bytes('0102')}, CURRENT_TIMESTAMP),
                    ('recipient-share', 'archived', 'owner', 'recipient', ${bytes('ff00010280')}, CURRENT_TIMESTAMP);
                INSERT INTO "PublicSessionShare" ("id", "sessionId", "createdByUserId", "tokenHash", "encryptedDataKey", "updatedAt")
                    VALUES ('link', 'archived', 'owner', ${bytes('dead')}, ${bytes('deadbeef')}, CURRENT_TIMESTAMP);
            `);
            await deploy(providerMigrationsDir[provider]);
            expect(await deploy(providerMigrationsDir[provider])).toEqual({ applied: [] });
            expect(await query(`SELECT "sessionId", "recipientAccountId", "encryptedDataKey" FROM "${envelopeTable}" ORDER BY "sessionId", "recipientAccountId"`)).toEqual([
                { sessionId: 'archived', recipientAccountId: 'owner', encryptedDataKey: new Uint8Array([0, 255, 0, 128]) },
                { sessionId: 'archived', recipientAccountId: 'recipient', encryptedDataKey: new Uint8Array([255, 0, 1, 2, 128]) },
                { sessionId: 'empty', recipientAccountId: 'owner', encryptedDataKey: new Uint8Array() },
            ]);
            expect(await query('SELECT "encryptedDataKey" FROM "PublicSessionShare"')).toEqual([{ encryptedDataKey: new Uint8Array([222, 173, 190, 239]) }]);
            const columns = provider === 'sqlite'
                ? await query(`PRAGMA table_info('Session')`)
                : await query(`SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'Session'`);
            expect(columns.map((column) => column.name)).not.toContain('dataEncryptionKey');
            const shareColumns = provider === 'sqlite'
                ? await query(`PRAGMA table_info('SessionShare')`)
                : await query(`SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'SessionShare'`);
            expect(shareColumns.map((column) => column.name)).not.toContain('encryptedDataKey');
            const indexes = provider === 'sqlite'
                ? await query(`PRAGMA index_list('SessionDataKeyEnvelope')`)
                : await query(`SELECT indexname AS name FROM pg_indexes WHERE tablename = 'SessionDataKeyEnvelope'`);
            expect(indexes.map((index) => index.name)).toContain('SessionDataKeyEnvelope_recipientAccountId_sessionId_idx');
            await expect(exec(`INSERT INTO "${envelopeTable}" VALUES ('archived', 'recipient', ${bytes('01')})`)).rejects.toThrow();
            await exec(`DELETE FROM "SessionShare" WHERE "sharedWithUserId" = 'recipient'; DELETE FROM "Account" WHERE "id" = 'recipient'`);
            expect(await query(`SELECT "recipientAccountId" FROM "${envelopeTable}" WHERE "sessionId" = 'archived'`)).toEqual([{ recipientAccountId: 'owner' }]);
            await exec(`DELETE FROM "Session" WHERE "id" = 'archived'`);
            expect(await query(`SELECT "sessionId" FROM "${envelopeTable}"`)).toEqual([{ sessionId: 'empty' }]);
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(temporaryRoot, { recursive: true, force: true });
        }
    }, 60_000);
});

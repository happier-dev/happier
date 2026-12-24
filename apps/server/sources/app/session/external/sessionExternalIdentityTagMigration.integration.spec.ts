import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

import released from '../../../../scripts/migrationsConsistency.released.json';
import { applyPostgresMigrations, applySqliteMigrations } from '../../../../scripts/prismaMigrations';

const DIRECT_A = `direct:v1:${'a'.repeat(64)}`;
const DIRECT_B = `direct:v1:${'b'.repeat(64)}`;

it.each(['sqlite', 'postgres'] as const)('backfills released direct creation tags and keeps their Account uniqueness on %s', async (provider) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-session-identity-'));
    const databasePath = join(directory, 'test.sqlite');
    const migrationsDir = join(directory, 'migrations');
    const source = join(import.meta.dirname, '../../../../prisma', ...(provider === 'sqlite' ? ['sqlite'] : []), 'migrations');
    const sqlite = provider === 'sqlite' ? new DatabaseSync(databasePath) : null;
    const postgres = provider === 'postgres' ? new PGlite() : null;
    const exec = async (sql: string) => {
        if (sqlite) sqlite.exec(sql);
        else await postgres!.exec(sql);
    };
    const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows;
    const deploy = () => sqlite ? applySqliteMigrations({ databasePath, migrationsDir })
        : applyPostgresMigrations({ db: postgres!, migrationsDir });
    const stage = (name: string) => cp(join(source, name), join(migrationsDir, name), { recursive: true });
    const releasedNames = new Set(Object.keys(released.providers[provider]));
    try {
        for (const name of releasedNames) await stage(name);
        await deploy();
        await exec(`
            INSERT INTO "Account" ("id","publicKey","encryptionMode","updatedAt")
                VALUES ('owner','owner','plain',CURRENT_TIMESTAMP),('other','other','plain',CURRENT_TIMESTAMP);
            INSERT INTO "Session" ("id","accountId","tag","metadata","updatedAt")
                VALUES ('direct-other-account','other','${DIRECT_A}','{}',CURRENT_TIMESTAMP),
                       ('direct-owner','owner','${DIRECT_A}','{}',CURRENT_TIMESTAMP),
                       ('direct-owner-second','owner','${DIRECT_B}','{}',CURRENT_TIMESTAMP),
                       ('ordinary-owner','owner','ordinary-tag','{}',CURRENT_TIMESTAMP);
        `);
        for (const entry of await readdir(source, { withFileTypes: true })) {
            if (entry.isDirectory() && !releasedNames.has(entry.name)) await stage(entry.name);
        }
        await deploy();
        expect(await query('SELECT "id","externalIdentityTag" FROM "Session" ORDER BY "id"')).toEqual([
            { id: 'direct-other-account', externalIdentityTag: DIRECT_A },
            { id: 'direct-owner', externalIdentityTag: DIRECT_A },
            { id: 'direct-owner-second', externalIdentityTag: DIRECT_B },
            { id: 'ordinary-owner', externalIdentityTag: null },
        ]);
        await expect(exec(`UPDATE "Session" SET "externalIdentityTag"='${DIRECT_A}' WHERE "id"='ordinary-owner'`)).rejects.toThrow();
    } finally {
        sqlite?.close();
        await postgres?.close();
        await rm(directory, { recursive: true, force: true });
    }
}, 60_000);

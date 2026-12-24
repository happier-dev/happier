import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

import released from '../migrationsConsistency.released.json';
import { applyPostgresMigrations, applySqliteMigrations } from '../prismaMigrations';

it.each(['sqlite', 'postgres'] as const)('preserves a released Automation and queued Run through the consolidated %s upgrade', async (provider) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-automation-upgrade-'));
    const databasePath = join(directory, 'test.sqlite');
    const migrationsDir = join(directory, 'migrations');
    const source = join(import.meta.dirname, '../../prisma', ...(provider === 'sqlite' ? ['sqlite'] : []), 'migrations');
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
                VALUES ('owner','owner','plain',CURRENT_TIMESTAMP);
            INSERT INTO "Machine" ("id","accountId","metadata","updatedAt")
                VALUES ('machine','owner','{}',CURRENT_TIMESTAMP);
            INSERT INTO "Automation" ("id","accountId","name","scheduleKind","timezone","targetType","templateCiphertext","updatedAt")
                VALUES ('automation','owner','Released Automation','manual','UTC','new_session','opaque-template',CURRENT_TIMESTAMP);
            INSERT INTO "AutomationAssignment" ("id","automationId","machineId","updatedAt")
                VALUES ('assignment','automation','machine',CURRENT_TIMESTAMP);
            INSERT INTO "AutomationRun" ("id","automationId","accountId","state","scheduledAt","dueAt","updatedAt")
                VALUES ('queued','automation','owner','queued',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
        `);
        for (const entry of await readdir(source, { withFileTypes: true })) {
            if (entry.isDirectory() && !releasedNames.has(entry.name)) await stage(entry.name);
        }
        await deploy();

        expect(await query(`
            SELECT "name","targetType","templateCiphertext","managedTargetIndexed","managedTargetHomeId","managedTargetManagedId"
            FROM "Automation" WHERE "id"='automation'
        `)).toEqual([{
            name: 'Released Automation', targetType: 'new_session', templateCiphertext: 'opaque-template',
            managedTargetIndexed: sqlite ? 1 : true, managedTargetHomeId: null, managedTargetManagedId: null,
        }]);
        expect(await query('SELECT "automationId","machineId" FROM "AutomationAssignment" WHERE "id"=\'assignment\'')).toEqual([
            { automationId: 'automation', machineId: 'machine' },
        ]);
        expect(await query(`
            SELECT "automationId","state","executionInputEnvelope","automationScopeSessionId"
            FROM "AutomationRun" WHERE "id"='queued'
        `)).toEqual([{ automationId: 'automation', state: 'queued', executionInputEnvelope: null, automationScopeSessionId: null }]);
        await expect(exec(`UPDATE "AutomationRun" SET "startedAt"=CURRENT_TIMESTAMP WHERE "id"='queued'`)).rejects.toThrow();
        expect(await deploy()).toEqual({ applied: [] });
        if (sqlite) {
            expect(await query('PRAGMA foreign_key_check')).toEqual([]);
            expect(await query('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
        }
    } finally {
        sqlite?.close();
        await postgres?.close();
        await rm(directory, { recursive: true, force: true });
    }
}, 60_000);

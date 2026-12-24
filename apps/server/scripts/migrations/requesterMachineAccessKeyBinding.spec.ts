import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";
import released from "../migrationsConsistency.released.json";

const root = join(import.meta.dirname, "../..");

describe("requester Machine AccessKey migration", () => {
    it.each(["sqlite", "postgres"] as const)("preserves predecessor tuples while separating requester from custodian on %s", async (provider) => {
        const temporaryRoot = await mkdtemp(join(tmpdir(), 'happier-access-key-upgrade-'));
        const databasePath = join(temporaryRoot, 'home.sqlite');
        const releasedRoot = join(temporaryRoot, 'released');
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const execute = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query<Record<string, unknown>>(sql)).rows;
        const migrations = join(root, provider === "sqlite" ? "prisma/sqlite/migrations" : "prisma/migrations");
        const deploy = (migrationsDir: string) => sqlite
            ? applySqliteMigrations({ databasePath, migrationsDir })
            : applyPostgresMigrations({ db: postgres!, migrationsDir });
        try {
            await mkdir(releasedRoot);
            for (const migration of Object.keys(released.providers[provider])) {
                await cp(join(migrations, migration), join(releasedRoot, migration), { recursive: true });
            }
            await deploy(releasedRoot);
            if (sqlite) sqlite.exec("PRAGMA foreign_keys=ON");
            await execute(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES ('alice','alice',CURRENT_TIMESTAMP),('bob','bob',CURRENT_TIMESTAMP);
                INSERT INTO "Machine" ("id","accountId","metadata","updatedAt") VALUES ('alice-machine','alice','{}',CURRENT_TIMESTAMP);
                INSERT INTO "Session" ("id","accountId","tag","metadata","updatedAt") VALUES ('alice-session','alice','alice-session','{}',CURRENT_TIMESTAMP),('bob-session','bob','bob-session','{}',CURRENT_TIMESTAMP);
                INSERT INTO "AccessKey" ("id","accountId","machineId","sessionId","data","dataVersion","createdAt","updatedAt")
                    VALUES ('old-key','alice','alice-machine','alice-session','opaque-predecessor',7,'2026-01-01 12:00:00','2026-01-02 12:00:00');`);
            const before = await query('SELECT * FROM "AccessKey"');
            await deploy(migrations);
            await expect(deploy(migrations)).resolves.toEqual({ applied: [] });
            expect(await query('SELECT * FROM "AccessKey"')).toEqual(before.map(row => ({ ...row, machineEnvelope: null })));
            const insert = (id: string, accountId = "bob", machineId = "alice-machine", sessionId = "bob-session") => execute(
                `INSERT INTO "AccessKey" ("id","accountId","machineId","sessionId","data","dataVersion","updatedAt") VALUES ('${id}','${accountId}','${machineId}','${sessionId}','opaque-requester',9,CURRENT_TIMESTAMP)`,
            );
            await insert("new-key");
            expect(await query('SELECT "accountId","machineId","sessionId","dataVersion" FROM "AccessKey" WHERE "id"=\'new-key\''))
                .toEqual([{ accountId: "bob", machineId: "alice-machine", sessionId: "bob-session", dataVersion: 9 }]);
            await expect(insert("duplicate")).rejects.toThrow();
            await expect(insert("missing-machine", "bob", "missing")).rejects.toThrow();
            await expect(insert("missing-account", "missing")).rejects.toThrow();
            await expect(insert("missing-session", "bob", "alice-machine", "missing")).rejects.toThrow();
            await expect(execute('DELETE FROM "Machine" WHERE "id"=\'alice-machine\'')).rejects.toThrow();
            await expect(execute('DELETE FROM "Session" WHERE "id"=\'bob-session\'')).rejects.toThrow();
            await execute('DELETE FROM "AccessKey" WHERE "machineId"=\'alice-machine\'');
            expect(await query('SELECT "id" FROM "Session" ORDER BY "id"')).toEqual([{ id: "alice-session" }, { id: "bob-session" }]);
            if (sqlite) expect(await query("PRAGMA foreign_key_check")).toEqual([]);
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(temporaryRoot, { recursive: true, force: true });
        }
    }, 60_000);
});

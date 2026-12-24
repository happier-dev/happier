import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

const root = join(import.meta.dirname, "../..");

describe("derived Usage accounting projection migration", () => {
    it.each(["sqlite", "postgres"] as const)("stores isolated rebuildable state on %s", async provider => {
        const dir = await mkdtemp(join(tmpdir(), "happier-usage-projection-"));
        const databasePath = join(dir, "usage.sqlite");
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const execute = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows;
        const migrations = sqlite ? "prisma/sqlite/migrations" : "prisma/migrations";
        try {
            const migrationsDir = join(root, migrations);
            if (sqlite) await applySqliteMigrations({ databasePath, migrationsDir });
            else await applyPostgresMigrations({ db: postgres!, migrationsDir });
            if (sqlite) sqlite.exec("PRAGMA foreign_keys=ON");
            await execute(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES ('alice','alice',CURRENT_TIMESTAMP),('bob','bob',CURRENT_TIMESTAMP)`);
            const payload = JSON.stringify({ subject: "native/" + "機".repeat(1000), exact: "0.0000000000000000001", body: "p".repeat(70_000) });
            const insert = (recordKey: string, accountId: string, kind: string, full: boolean) => execute(`INSERT INTO "UsageAccountingProjection"
                ("recordKey","accountId","kind","subjectHash","itemKey","sessionId","observedAtMs","validFromMs","validUntilMs","ordinal","payload")
                VALUES ('${recordKey}','${accountId}','${kind}',${full ? `'${"c".repeat(64)}','${"d".repeat(64)}','historical-session'` : 'NULL,NULL,NULL'},1702018460000,1700000000000,${full ? '1702018460001,7' : 'NULL,NULL'},'${payload}')`);
            await insert("a".repeat(64), "alice", "contribution", true);
            await insert("b".repeat(64), "bob", "state", false);
            const rows = await query('SELECT "accountId","payload","sessionId","ordinal" FROM "UsageAccountingProjection" ORDER BY "accountId"');
            expect(rows).toEqual([{ accountId: "alice", payload, sessionId: "historical-session", ordinal: 7 },
                { accountId: "bob", payload, sessionId: null, ordinal: null }]);
            await expect(insert("a".repeat(64), "bob", "state", false)).rejects.toThrow();
            await expect(insert("e".repeat(64), "missing", "checkpoint", false)).rejects.toThrow();
            const indexes = sqlite
                ? (await query(`SELECT name FROM pragma_index_list('UsageAccountingProjection') WHERE origin='c'`)).map(row => row.name)
                : (await query(`SELECT indexname AS name FROM pg_indexes WHERE tablename='UsageAccountingProjection' AND indexname NOT LIKE '%pkey'`)).map(row => row.name);
            expect(indexes.sort()).toEqual([
                "UsageAccountingProjection_accountId_kind_itemKey_idx",
                "UsageAccountingProjection_accountId_kind_observedAtMs_idx",
                "UsageAccountingProjection_accountId_kind_sessionId_idx",
                "UsageAccountingProjection_accountId_kind_subjectHash_idx",
            ]);
            await execute(`DELETE FROM "Account" WHERE "id"='alice'`);
            expect(await query('SELECT "accountId" FROM "UsageAccountingProjection"')).toEqual([{ accountId: "bob" }]);
            if (sqlite) expect(await query("PRAGMA foreign_key_check")).toEqual([]);
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(dir, { recursive: true, force: true });
        }
    }, 60_000);
});

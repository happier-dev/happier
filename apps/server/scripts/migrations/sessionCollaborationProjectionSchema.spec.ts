import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

import released from "../migrationsConsistency.released.json";

const serverRoot = join(import.meta.dirname, "../..");

describe("Session collaboration projection migration", () => {
    it.each(["sqlite", "postgres"] as const)("preserves existing Sessions and enforces nullable identity relations on %s", async (provider) => {
        const directory = await mkdtemp(join(tmpdir(), "happier-collaboration-schema-"));
        const migrationsDir = join(directory, "migrations");
        const databasePath = join(directory, "test.sqlite");
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const sourceRoot = join(serverRoot, provider === "sqlite" ? "prisma/sqlite/migrations" : "prisma/migrations");
        const exec = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows;
        const deploy = (root: string) => sqlite
            ? applySqliteMigrations({ databasePath, migrationsDir: root })
            : applyPostgresMigrations({ db: postgres!, migrationsDir: root });
        const stage = async (name: string) => {
            await mkdir(join(migrationsDir, name), { recursive: true });
            await writeFile(join(migrationsDir, name, "migration.sql"), await readFile(join(sourceRoot, name, "migration.sql")));
        };
        try {
            // Retained released migration bytes establish Account/Session/Message,
            // rather than a test reconstruction of their foreign keys.
            for (const name of Object.keys(released.providers[provider])) await stage(name);
            await deploy(migrationsDir);
            if (sqlite) sqlite.exec("PRAGMA foreign_keys=ON");
            await exec(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES
                ('owner','owner-key',CURRENT_TIMESTAMP),('author','author-key',CURRENT_TIMESTAMP),
                ('responsible','responsible-key',CURRENT_TIMESTAMP);
                INSERT INTO "Session" ("id","tag","accountId","metadata","updatedAt")
                VALUES ('existing','existing','owner','{}',CURRENT_TIMESTAMP);
                INSERT INTO "SessionMessage" ("id","sessionId","seq","content","updatedAt")
                VALUES ('message','existing',1,'{}',CURRENT_TIMESTAMP);`);
            await deploy(sourceRoot);
            expect(await query(`SELECT "primaryTeamId" FROM "Session" WHERE "id"='existing'`)).toEqual([{ primaryTeamId: null }]);
            expect(await query(`SELECT "authorAccountId" FROM "SessionMessage" WHERE "id"='message'`)).toEqual([{ authorAccountId: null }]);
            await expect(deploy(sourceRoot)).resolves.toEqual({ applied: [] });

            await expect(exec(`UPDATE "Session" SET "primaryTeamId"='missing' WHERE "id"='existing'`)).rejects.toThrow();
            await expect(exec(`UPDATE "SessionMessage" SET "authorAccountId"='missing' WHERE "id"='message'`)).rejects.toThrow();
            await exec(`INSERT INTO "Team" ("id","name","updatedAt") VALUES ('context','Context',CURRENT_TIMESTAMP);
                UPDATE "Session" SET "primaryTeamId"='context' WHERE "id"='existing';
                UPDATE "Session" SET "responsibleAccountId"='responsible' WHERE "id"='existing';
                UPDATE "SessionMessage" SET "authorAccountId"='author' WHERE "id"='message';`);
            expect(await query(`SELECT "primaryTeamId","responsibleAccountId","accountId" FROM "Session" WHERE "id"='existing'`)).toEqual([
                { primaryTeamId: "context", responsibleAccountId: "responsible", accountId: "owner" },
            ]);
            expect(await query(`SELECT "sessionId" FROM "SessionMessage" WHERE "authorAccountId"='author'`)).toEqual([{ sessionId: "existing" }]);
            await exec(`DELETE FROM "Team" WHERE "id"='context';
                DELETE FROM "Account" WHERE "id"='responsible';
                DELETE FROM "Account" WHERE "id"='author';`);
            expect(await query(`SELECT "primaryTeamId","responsibleAccountId" FROM "Session" WHERE "id"='existing'`)).toEqual([
                { primaryTeamId: null, responsibleAccountId: null },
            ]);
            expect(await query(`SELECT "authorAccountId","content" FROM "SessionMessage" WHERE "id"='message'`)).toEqual([
                { authorAccountId: null, content: sqlite ? "{}" : {} },
            ]);
            if (sqlite) {
                expect(await query("PRAGMA foreign_key_check")).toEqual([]);
                expect(await query("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
                expect((await query(`PRAGMA index_info('SessionMessage_authorAccountId_sessionId_idx')`)).map((row) => row.name)).toEqual(["authorAccountId", "sessionId"]);
                expect((await query(`PRAGMA index_info('Session_primaryTeamId_idx')`)).map((row) => row.name)).toEqual(["primaryTeamId"]);
            } else {
                const indexes = await query(`SELECT indexname FROM pg_indexes WHERE schemaname='public'
                    AND indexname IN ('SessionMessage_authorAccountId_sessionId_idx','Session_primaryTeamId_idx') ORDER BY indexname`);
                expect(indexes).toEqual([{ indexname: "SessionMessage_authorAccountId_sessionId_idx" }, { indexname: "Session_primaryTeamId_idx" }]);
            }
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);
});

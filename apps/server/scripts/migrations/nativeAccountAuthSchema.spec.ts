import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

const serverRoot = join(import.meta.dirname, "../..");

describe("native Account authentication persistence", () => {
    it.each(["postgres", "sqlite"] as const)("preserves full-length locators, evidence cardinality, credential CAS and cascade on %s", async (provider) => {
        const directory = await mkdtemp(join(tmpdir(), "happier-native-account-"));
        const databasePath = join(directory, "account.sqlite");
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const exec = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite
            ? sqlite.prepare(sql).all()
            : (await postgres!.query(sql)).rows;
        const migrationsDir = join(serverRoot, sqlite ? "prisma/sqlite/migrations" : "prisma/migrations");
        try {
            if (sqlite) {
                await applySqliteMigrations({ databasePath, migrationsDir });
                sqlite.exec("PRAGMA foreign_keys=ON");
            } else {
                await applyPostgresMigrations({ db: postgres!, migrationsDir });
            }
            const email = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.${"e".repeat(63)}`;
            expect(email.length).toBe(320);
            const changedEmail = `z${email.slice(1)}`;
            const opaqueSubject = "S".repeat(512);
            const providerLogin = "l".repeat(320);
            await exec(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES ('one','one',CURRENT_TIMESTAMP), ('two','two',CURRENT_TIMESTAMP);
                INSERT INTO "AccountIdentity" ("id", "accountId", "provider", "providerUserId", "updatedAt")
                VALUES ('identity', 'one', 'email', '${email}', CURRENT_TIMESTAMP);
                INSERT INTO "AccountIdentity" ("id", "accountId", "provider", "providerUserId", "providerLogin", "updatedAt")
                VALUES ('external-identity', 'two', 'workos', '${opaqueSubject}', '${providerLogin}', CURRENT_TIMESTAMP);
                INSERT INTO "AccountEmail" ("accountId", "address", "normalizedEmail")
                VALUES ('one', '${email}', '${email}'), ('two', '${email}', '${email}');
                INSERT INTO "AccountPasswordCredential" ("accountId", "credential") VALUES ('one', '{"v":1}');
                INSERT INTO "AccountApiToken" ("id", "accountId", "displayPrefix", "secretDigest", "label") VALUES ('token', 'one', 'prefix', 'digest', 'label');
                INSERT INTO "KeyChallengeV2" ("id", "nonce", "issuedAt", "expiresAt", "audienceOrigin") VALUES ('login', 'nonce', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'https://example.test');`);
            expect(await query(`SELECT "accountId" FROM "AccountIdentity" WHERE "provider"='email' AND "providerUserId"='${email}'`)).toEqual([{ accountId: "one" }]);
            expect(await query(`SELECT "accountId" FROM "AccountIdentity" WHERE "provider"='workos' AND "providerUserId"='${opaqueSubject}'`)).toEqual([{ accountId: "two" }]);
            expect(await query(`SELECT "providerLogin" FROM "AccountIdentity" WHERE "id"='external-identity'`)).toEqual([{ providerLogin }]);
            expect(await query(`SELECT "accountId" FROM "AccountEmail" WHERE "normalizedEmail"='${email}' ORDER BY "accountId"`)).toEqual([{ accountId: "one" }, { accountId: "two" }]);
            await expect(exec(`INSERT INTO "AccountEmail" ("accountId", "address", "normalizedEmail") VALUES ('one','${email}','${email}')`)).rejects.toThrow();
            await expect(exec(`INSERT INTO "AccountIdentity" ("id", "accountId", "provider", "providerUserId", "updatedAt") VALUES ('collision','two','email','${email}',CURRENT_TIMESTAMP)`)).rejects.toThrow();
            await exec(`UPDATE "AccountIdentity" SET "providerUserId"='${changedEmail}' WHERE "id"='identity'`);
            expect(await query(`SELECT "providerUserId" FROM "AccountIdentity" WHERE "accountId"='one'`)).toEqual([{ providerUserId: changedEmail }]);
            expect(await query(`SELECT "encryptionAccess", "authenticationEvidence" FROM "AccountApiToken"`)).toEqual([{
                encryptionAccess: null,
                authenticationEvidence: null,
            }]);
            expect(await query(`SELECT "authenticationEvidence", "approvalTokenEpoch" FROM "TerminalAuthRequest"`)).toEqual([]);
            expect(await query(`SELECT "operationKind", "operationDigest", "verifiedNativeMethodId" FROM "KeyChallengeV2"`)).toEqual([{
                operationKind: null,
                operationDigest: null,
                verifiedNativeMethodId: null,
            }]);
            await exec(`BEGIN;
                UPDATE "AccountPasswordCredential" SET "revision"=2 WHERE "accountId"='one' AND "revision"=1;
                UPDATE "KeyChallengeV2" SET "consumedAt"=CURRENT_TIMESTAMP WHERE "id"='login';
                ROLLBACK;`);
            expect(await query(`SELECT "revision" FROM "AccountPasswordCredential"`)).toEqual([{ revision: 1 }]);
            expect(await query(`SELECT "consumedAt" FROM "KeyChallengeV2"`)).toEqual([{ consumedAt: null }]);
            await exec(`UPDATE "AccountPasswordCredential" SET "revision"=2 WHERE "accountId"='one' AND "revision"=1;
                UPDATE "AccountPasswordCredential" SET "revision"=3 WHERE "accountId"='one' AND "revision"=1;`);
            expect(await query(`SELECT "revision" FROM "AccountPasswordCredential"`)).toEqual([{ revision: 2 }]);
            await expect(exec(`INSERT INTO "AccountPasswordCredential" ("accountId","credential") VALUES ('missing','{}')`)).rejects.toThrow();
            await exec(`DELETE FROM "Account" WHERE "id"='one'`);
            expect(await query(`SELECT "accountId" FROM "AccountPasswordCredential"`)).toEqual([]);
            expect(await query(`SELECT "accountId" FROM "AccountIdentity"`)).toEqual([{ accountId: "two" }]);
            expect(await query(`SELECT "accountId" FROM "AccountEmail"`)).toEqual([{ accountId: "two" }]);
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(directory, { recursive: true, force: true });
        }
    });
});

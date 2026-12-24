import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

const serverRoot = join(import.meta.dirname, "../..");

describe("Machine sharing storage constraints", () => {
    it.each(["sqlite", "postgres"] as const)("enforces principal tuples, roles and envelope lifetimes on %s", async (provider) => {
        const directory = await mkdtemp(join(tmpdir(), "happier-machine-grants-"));
        const databasePath = join(directory, "test.sqlite");
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const execute = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows;
        const migrationRoot = join(serverRoot, provider === "sqlite" ? "prisma/sqlite/migrations" : "prisma/migrations");
        try {
            if (sqlite) {
                await applySqliteMigrations({ databasePath, migrationsDir: migrationRoot });
                sqlite.exec("PRAGMA foreign_keys=ON");
            } else {
                await applyPostgresMigrations({ db: postgres!, migrationsDir: migrationRoot });
            }
            await execute(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES ('owner','owner',CURRENT_TIMESTAMP),('recipient','recipient',CURRENT_TIMESTAMP);
                INSERT INTO "Machine" ("id","accountId","metadata","updatedAt") VALUES ('machine','owner','{}',CURRENT_TIMESTAMP);
                INSERT INTO "Team" ("id","name","updatedAt") VALUES ('team','Team',CURRENT_TIMESTAMP);
                INSERT INTO "TeamGroup" ("id","teamId","name","updatedAt") VALUES ('group','team','Group',CURRENT_TIMESTAMP);`);
            for (const [kind, principalColumn, principal] of [
                ["account", "accountId", "recipient"],
                ["team", "teamId", "team"],
                ["group", "teamGroupId", "group"],
            ] as const) {
                let serial = 0;
                const insert = (machine = "machine", recipient: string = principal, role = "view", creator = "owner") => execute(
                    `INSERT INTO "MachineGrant" ("id","machineId","principalKind","${principalColumn}","accessLevel","createdByAccountId")
                     VALUES ('grant-${kind}-${serial++}','${machine}','${kind}','${recipient}','${role}','${creator}')`,
                );
                await expect(insert("machine", principal, "edit")).rejects.toThrow();
                await expect(insert("missing")).rejects.toThrow();
                await expect(insert("machine", "missing")).rejects.toThrow();
                await expect(insert("machine", principal, "view", "missing")).rejects.toThrow();
                await insert();
                await expect(insert()).rejects.toThrow();
                await execute(`UPDATE "MachineGrant" SET "accessLevel"='admin' WHERE "principalKind"='${kind}'`);
                expect(await query(`SELECT "accessLevel" FROM "MachineGrant" WHERE "principalKind"='${kind}'`)).toEqual([{ accessLevel: "admin" }]);
            }
            const envelope = (machine = "machine", recipient = "recipient") => execute(
                `INSERT INTO "MachineKeyEnvelope" ("machineId","recipientAccountId","encryptedDataKey","machineOwnerEnvelopeFingerprint","recipientContentPublicKeyFingerprint","updatedAt")
                VALUES ('${machine}','${recipient}',${sqlite ? "X'0102'" : "decode('0102','hex')"},'owner-envelope','recipient-binding',CURRENT_TIMESTAMP)`,
            );
            await expect(envelope("missing")).rejects.toThrow();
            await expect(envelope("machine", "missing")).rejects.toThrow();
            await envelope();
            await expect(envelope()).rejects.toThrow();
            expect(await query('SELECT "machineOwnerEnvelopeFingerprint","recipientContentPublicKeyFingerprint" FROM "MachineKeyEnvelope"'))
                .toEqual([{ machineOwnerEnvelopeFingerprint: "owner-envelope", recipientContentPublicKeyFingerprint: "recipient-binding" }]);
            await execute('DELETE FROM "Account" WHERE "id"=\'recipient\'');
            expect(await query('SELECT * FROM "MachineKeyEnvelope"')).toEqual([]);
            await execute('DELETE FROM "Machine" WHERE "id"=\'machine\'');
            expect(await query('SELECT * FROM "MachineGrant"')).toEqual([]);
            if (sqlite) expect(await query("PRAGMA foreign_key_check")).toEqual([]);
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);
});

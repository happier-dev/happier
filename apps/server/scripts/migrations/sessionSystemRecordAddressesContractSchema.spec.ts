import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

const serverRoot = join(import.meta.dirname, "..", "..");


async function read(relativePath: string): Promise<string> {
    return await readFile(join(serverRoot, relativePath), "utf8");
}

function model(schema: string, name: string): string {
    const match = schema.match(new RegExp(`model\\s+${name}\\s+\\{([\\s\\S]*?)\\n\\}`, "m"));
    if (!match?.[1]) {
        throw new Error(`model ${name} not found`);
    }
    return match[1];
}

describe("Session System Record final address constraints", () => {
    const schemaPaths = [
        "prisma/schema.prisma",
        "prisma/sqlite/schema.prisma",
        "prisma/mysql/schema.prisma",
    ] as const;

    it.each(schemaPaths)("makes the derived address the only persistence identity in %s", async (schemaPath) => {
        const sessionSystemRecord = model(await read(schemaPath), "SessionSystemRecord");

        expect(sessionSystemRecord).toMatch(/^\s*ownerKind\s+String\b(?!\?)(?:\s+@db\.[^\s]+)?\s*$/m);
        expect(sessionSystemRecord).toMatch(/^\s*pluginId\s+String\?(?:\s+@db\.[^\s]+)?\s*$/m);
        expect(sessionSystemRecord).toMatch(/^\s*namespaceAddressKey\s+Bytes\b(?!\?)(?:\s+@db\.[^\s]+)?\s*$/m);
        expect(sessionSystemRecord).toMatch(/^\s*recordAddressKey\s+Bytes\b(?!\?)(?:\s+@db\.[^\s]+)?\s*$/m);
        expect(sessionSystemRecord).toMatch(/^\s*permissionTurnId\s+String\?(?:\s+@db\.[^\s]+)?\s*$/m);
        expect(sessionSystemRecord).toMatch(/^\s*permissionRequestId\s+String\?(?:\s+@db\.[^\s]+)?\s*$/m);
        if (schemaPath === "prisma/mysql/schema.prisma") {
            expect(sessionSystemRecord).toMatch(/^\s*permissionTurnId\s+String\?\s+@db\.VarChar\(191\)\s*$/m);
            expect(sessionSystemRecord).toMatch(/^\s*permissionRequestId\s+String\?\s+@db\.VarChar\(256\)\s*$/m);
        }
        expect(sessionSystemRecord).toContain(
            '@@unique([accountId, sessionId, recordAddressKey], map: "SessionSystemRecord_account_session_record_key")',
        );
        expect(sessionSystemRecord).toContain(
            '@@index([accountId, sessionId, namespaceAddressKey, kind, updatedAt',
        );
        expect(sessionSystemRecord).toContain(
            'map: "SessionSystemRecord_account_namespace_kind_updated_idx")',
        );
        expect(sessionSystemRecord).toContain(
            '@@index([sessionId], map: "SessionSystemRecord_sessionId_idx")',
        );
        expect(sessionSystemRecord).not.toContain(
            "@@unique([accountId, sessionId, namespace, localId])",
        );
        expect(sessionSystemRecord).not.toContain(
            "SessionSystemRecord_sessionId_namespace_kind_updatedAt_id_idx",
        );
    });

    it("enforces derived address uniqueness and permission identity in final SQLite", async () => {
        const directory = await mkdtemp(join(tmpdir(), "happier-system-record-schema-"));
        const databasePath = join(directory, "home.sqlite");
        const db = new DatabaseSync(databasePath);
        try {
            await applySqliteMigrations({ databasePath, migrationsDir: join(serverRoot, "prisma/sqlite/migrations") });
            db.exec("PRAGMA foreign_keys = ON");
            db.exec(`
                INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('account-1', 'public-key', CURRENT_TIMESTAMP);
                INSERT INTO "Session" ("id", "tag", "metadata", "accountId", "updatedAt")
                    VALUES ('session-1', 'tag', '{}', 'account-1', CURRENT_TIMESTAMP);
                INSERT INTO "SessionSystemRecord" (
                    "id", "accountId", "sessionId", "namespace", "kind", "localId", "content",
                    "ownerKind", "pluginId", "namespaceAddressKey", "recordAddressKey", "version", "updatedAt"
                ) VALUES (
                    'record-1', 'account-1', 'session-1', 'activity', 'workflow', 'one', '{}',
                    'host', NULL, zeroblob(32), zeroblob(32), 1, CURRENT_TIMESTAMP
                );
            `);

            expect(db.prepare(`
                SELECT "ownerKind", "permissionTurnId", "permissionRequestId",
                    length("namespaceAddressKey") AS namespaceBytes,
                    length("recordAddressKey") AS recordBytes
                FROM "SessionSystemRecord" WHERE "id" = 'record-1'
            `).get()).toEqual({
                ownerKind: "host",
                permissionTurnId: null,
                permissionRequestId: null,
                namespaceBytes: 32,
                recordBytes: 32,
            });
            const indexNames = db.prepare(`
                SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'SessionSystemRecord'
            `).all().map((row) => (row as { name: string }).name);
            expect(indexNames).toContain("SessionSystemRecord_account_session_record_key");
            expect(indexNames).toContain("SessionSystemRecord_account_namespace_kind_updated_idx");
            expect(indexNames).toContain("SessionSystemRecord_sessionId_idx");
            expect(indexNames).not.toContain("SessionSystemRecord_accountId_sessionId_namespace_localId_key");
            expect(indexNames).not.toContain("SessionSystemRecord_account_kind_updated_idx");
            expect(indexNames).not.toContain("SessionSystemRecord_sessionId_namespace_kind_updatedAt_id_idx");

            expect(() => db.exec(`
                INSERT INTO "SessionSystemRecord" (
                    "id", "accountId", "sessionId", "namespace", "kind", "localId", "content",
                    "permissionTurnId", "permissionRequestId", "ownerKind",
                    "namespaceAddressKey", "recordAddressKey", "version", "updatedAt"
                ) VALUES (
                    'permission-record-missing-request', 'account-1', 'session-1',
                    'permission', 'remote_settlement.v1', 'one', '{}',
                    'turn-1', NULL, 'host',
                    X'0101010101010101010101010101010101010101010101010101010101010101',
                    X'1111111111111111111111111111111111111111111111111111111111111111',
                    1, CURRENT_TIMESTAMP
                );
            `)).toThrow(/SessionSystemRecord_permission_mediation_identity_check/i);

            db.exec(`
                INSERT INTO "SessionSystemRecord" (
                    "id", "accountId", "sessionId", "namespace", "kind", "localId", "content",
                    "permissionTurnId", "permissionRequestId", "ownerKind",
                    "namespaceAddressKey", "recordAddressKey", "version", "updatedAt"
                ) VALUES (
                    'permission-record-complete', 'account-1', 'session-1',
                    'permission', 'remote_settlement.v1', 'two', '{}',
                    'turn-1', 'request-1', 'host',
                    X'0202020202020202020202020202020202020202020202020202020202020202',
                    X'2222222222222222222222222222222222222222222222222222222222222222',
                    1, CURRENT_TIMESTAMP
                );
            `);
            expect(db.prepare(`
                SELECT "permissionTurnId", "permissionRequestId"
                FROM "SessionSystemRecord" WHERE "id" = 'permission-record-complete'
            `).get()).toEqual({ permissionTurnId: "turn-1", permissionRequestId: "request-1" });

            expect(() => db.exec(`
                INSERT INTO "SessionSystemRecord" (
                    "id", "accountId", "sessionId", "namespace", "kind", "localId", "content",
                    "permissionTurnId", "permissionRequestId", "ownerKind",
                    "namespaceAddressKey", "recordAddressKey", "version", "updatedAt"
                ) VALUES (
                    'activity-record-with-permission-identity', 'account-1', 'session-1',
                    'activity', 'workflow', 'three', '{}',
                    'turn-1', 'request-1', 'host',
                    X'0303030303030303030303030303030303030303030303030303030303030303',
                    X'3333333333333333333333333333333333333333333333333333333333333333',
                    1, CURRENT_TIMESTAMP
                );
            `)).toThrow(/SessionSystemRecord_permission_mediation_identity_check/i);

            expect(() => db.exec(`
                INSERT INTO "SessionSystemRecord" (
                    "id", "accountId", "sessionId", "namespace", "kind", "localId", "content",
                    "ownerKind", "namespaceAddressKey", "recordAddressKey", "version", "updatedAt"
                ) VALUES (
                    'record-2', 'account-1', 'session-1', 'different', 'workflow', 'two', '{}',
                    'host', zeroblob(32), zeroblob(32), 1, CURRENT_TIMESTAMP
                );
            `)).toThrow();
        } finally {
            db.close();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it("enforces derived address uniqueness and key widths in final PostgreSQL", async () => {
        const db = new PGlite();
        try {
            await applyPostgresMigrations({ db, migrationsDir: join(serverRoot, "prisma/migrations") });
            await db.exec(`
                INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('account-1', 'public-key', CURRENT_TIMESTAMP);
                INSERT INTO "Session" ("id", "tag", "metadata", "accountId", "updatedAt")
                    VALUES ('session-1', 'tag', '{}', 'account-1', CURRENT_TIMESTAMP);
                INSERT INTO "SessionSystemRecord" (
                    "id", "accountId", "sessionId", "namespace", "kind", "localId", "content",
                    "ownerKind", "pluginId", "namespaceAddressKey", "recordAddressKey", "version", "updatedAt"
                ) VALUES (
                    'record-1', 'account-1', 'session-1', 'activity', 'workflow', 'one', '{}'::jsonb,
                    'host', NULL, decode(repeat('00', 32), 'hex'), decode(repeat('01', 32), 'hex'), 1, NOW()
                );
            `);

            const indexNames = await db.query<{ indexname: string }>(`
                SELECT indexname
                FROM pg_indexes
                WHERE tablename = 'SessionSystemRecord'
            `);
            expect(indexNames.rows.map((row) => row.indexname)).toContain(
                "SessionSystemRecord_account_session_record_key",
            );
            expect(indexNames.rows.map((row) => row.indexname)).toContain(
                "SessionSystemRecord_account_namespace_kind_updated_idx",
            );
            expect(indexNames.rows.map((row) => row.indexname)).toContain(
                "SessionSystemRecord_sessionId_idx",
            );
            expect(indexNames.rows.map((row) => row.indexname)).not.toContain(
                "SessionSystemRecord_accountId_sessionId_namespace_localId_key",
            );

            await expect(db.exec(`
                INSERT INTO "SessionSystemRecord" (
                    "id", "accountId", "sessionId", "namespace", "kind", "localId", "content",
                    "ownerKind", "namespaceAddressKey", "recordAddressKey", "version", "updatedAt"
                ) VALUES (
                    'record-2', 'account-1', 'session-1', 'different', 'workflow', 'two', '{}'::jsonb,
                    'host', decode('00', 'hex'), decode(repeat('02', 32), 'hex'), 1, NOW()
                );
            `)).rejects.toThrow();
            await expect(db.exec(`
                INSERT INTO "SessionSystemRecord" (
                    "id", "accountId", "sessionId", "namespace", "kind", "localId", "content",
                    "ownerKind", "namespaceAddressKey", "recordAddressKey", "version", "updatedAt"
                ) VALUES (
                    'record-3', 'account-1', 'session-1', 'different', 'workflow', 'three', '{}'::jsonb,
                    'host', decode(repeat('00', 32), 'hex'), decode(repeat('01', 32), 'hex'), 1, NOW()
                );
            `)).rejects.toThrow();
        } finally {
            await db.close();
        }
    });
});

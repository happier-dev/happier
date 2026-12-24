import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import released from "../migrationsConsistency.released.json";
import { applySqliteMigrations } from "../prismaMigrations";

const catalog = join(import.meta.dirname, "../../prisma/sqlite/migrations");

describe("released SQLite Session storage", () => {
    it("preserves Session, Pin, Pending, Message and Turn rows across the merged upgrade", async () => {
        const directory = await mkdtemp(join(tmpdir(), "happier-released-sessions-"));
        const releasedCatalog = join(directory, "released");
        const databasePath = join(directory, "home.sqlite");
        try {
            await mkdir(releasedCatalog);
            for (const migration of Object.keys(released.providers.sqlite)) {
                await cp(join(catalog, migration), join(releasedCatalog, migration), { recursive: true });
            }
            await applySqliteMigrations({ databasePath, migrationsDir: releasedCatalog });
            const old = new DatabaseSync(databasePath);
            try {
                old.exec(`
                    INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('account', 'public-key', CURRENT_TIMESTAMP);
                    INSERT INTO "Session" ("id", "accountId", "tag", "metadata", "active", "updatedAt")
                        VALUES ('session', 'account', 'retained-tag', 'retained-metadata', TRUE, CURRENT_TIMESTAMP);
                    INSERT INTO "SessionPin" ("id", "accountId", "sessionId", "sortKey", "updatedAt")
                        VALUES ('pin', 'account', 'session', 'saved-rank', CURRENT_TIMESTAMP);
                    INSERT INTO "SessionMessage" ("id", "sessionId", "localId", "seq", "content", "updatedAt")
                        VALUES ('message', 'session', 'message-local', 1, '{"original":"message"}', CURRENT_TIMESTAMP);
                    INSERT INTO "SessionPendingMessage" ("id", "sessionId", "localId", "content", "position", "requestedAction", "updatedAt")
                        VALUES ('pending', 'session', 'pending-local', '{"original":"pending"}', 1, '{"v":1,"kind":"enqueue"}', CURRENT_TIMESTAMP);
                    INSERT INTO "SessionTurn" ("id", "sessionId", "turnId", "status", "startedAt", "updatedAt")
                        VALUES ('turn', 'session', 'retained-turn', 'completed', 1, 10);
                `);
            } finally { old.close(); }

            await applySqliteMigrations({ databasePath, migrationsDir: catalog });
            await expect(applySqliteMigrations({ databasePath, migrationsDir: catalog })).resolves.toEqual({ applied: [] });
            const upgraded = new DatabaseSync(databasePath);
            try {
                expect(upgraded.prepare(`SELECT "metadata", "active", "originKind", "runtimeActivityState" FROM "Session"`).get())
                    .toEqual({ metadata: "retained-metadata", active: 1, originKind: "none", runtimeActivityState: "unknown" });
                expect(upgraded.prepare(`SELECT "id", "sortKey", "listPinned", "railPinned" FROM "SessionPin"`).get())
                    .toEqual({ id: "pin", sortKey: "saved-rank", listPinned: 1, railPinned: 0 });
                expect(upgraded.prepare(`SELECT "localId", json("content") AS "content", "deliveryResolution" FROM "SessionMessage"`).get())
                    .toEqual({ localId: "message-local", content: '{"original":"message"}', deliveryResolution: null });
                expect(upgraded.prepare(`SELECT "localId", json("content") AS "content", "deliveryState", json("requestedAction") AS "requestedAction"
                    FROM "SessionPendingMessage"`).get())
                    .toEqual({ localId: "pending-local", content: '{"original":"pending"}', deliveryState: null, requestedAction: '{"v":1,"kind":"enqueue"}' });
                expect(upgraded.prepare(`SELECT "turnId", "status", "initiator", "workflowInvocationJson" FROM "SessionTurn"`).get())
                    .toEqual({ turnId: "retained-turn", status: "completed", initiator: "user", workflowInvocationJson: null });
                expect(upgraded.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
            } finally { upgraded.close(); }
        } finally { await rm(directory, { recursive: true, force: true }); }
    });
});

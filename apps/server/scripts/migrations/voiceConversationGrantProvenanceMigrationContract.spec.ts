import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import released from "../migrationsConsistency.released.json";
import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

const prismaRoot = join(import.meta.dirname, "../../prisma");
const insertLeases = `
    INSERT INTO "VoiceSessionLease" ("id", "accountId", "grantedBy", "periodKey", "elevenLabsAgentId", "expiresAt")
    VALUES ('lease-free', 'account', 'free', '2026-07', 'agent', CURRENT_TIMESTAMP),
           ('lease-subscription', 'account', 'subscription', '2026-07', 'agent', CURRENT_TIMESTAMP);
`;
const insertConversations = `
    INSERT INTO "VoiceConversation" ("id", "accountId", "leaseId", "providerId", "providerConversationId", "durationSeconds")
    VALUES ('conversation-free', 'account', 'lease-free', 'elevenlabs_agents', 'provider-free', 1),
           ('conversation-subscription', 'account', 'lease-subscription', 'elevenlabs_agents', 'provider-subscription', 1),
           ('conversation-pruned', 'account', NULL, 'elevenlabs_agents', 'provider-pruned', 1);
`;

describe("released VoiceConversation grant provenance", () => {
    it.each(["sqlite", "postgres"] as const)("preserves released grant provenance and account cascades on %s", async (provider) => {
        const directory = await mkdtemp(join(tmpdir(), "happier-voice-grant-"));
        const releasedCatalog = join(directory, "released");
        const databasePath = join(directory, "voice.sqlite");
        const catalog = join(prismaRoot, ...(provider === "sqlite" ? ["sqlite", "migrations"] : ["migrations"]));
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const apply = (migrationsDir: string) => postgres
            ? applyPostgresMigrations({ db: postgres, migrationsDir })
            : applySqliteMigrations({ databasePath, migrationsDir });
        const exec = async (sql: string) => {
            if (postgres) await postgres.exec(sql);
            else sqlite!.exec(sql);
        };
        const rows = async (sql: string) => postgres
            ? (await postgres.query(sql)).rows
            : sqlite!.prepare(sql).all();
        try {
            await mkdir(releasedCatalog);
            for (const migration of Object.keys(released.providers[provider])) {
                await cp(join(catalog, migration), join(releasedCatalog, migration), { recursive: true });
            }
            await apply(releasedCatalog);
            sqlite?.exec("PRAGMA foreign_keys = ON");
            await exec(`INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('account', 'voice-key', CURRENT_TIMESTAMP);`);
            await exec(insertLeases);
            await exec(insertConversations);

            await apply(catalog);
            await exec(`DELETE FROM "VoiceSessionLease" WHERE "id" = 'lease-free'`);
            expect(await rows(`
                SELECT "id", "leaseId", "grantedBy", "grantPeriodKey" FROM "VoiceConversation" ORDER BY "id"
            `)).toEqual([
                { id: "conversation-free", leaseId: null, grantedBy: "free", grantPeriodKey: "2026-07" },
                { id: "conversation-pruned", leaseId: null, grantedBy: null, grantPeriodKey: null },
                { id: "conversation-subscription", leaseId: "lease-subscription", grantedBy: "subscription", grantPeriodKey: "2026-07" },
            ]);
            await exec(`DELETE FROM "Account" WHERE "id" = 'account'`);
            expect(await rows(`SELECT "id" FROM "VoiceConversation"`)).toEqual([]);
            expect(await rows(`SELECT "id" FROM "VoiceSessionLease"`)).toEqual([]);
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(directory, { recursive: true, force: true });
        }
    });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

const serverRoot = join(import.meta.dirname, "../..");

function decodeJson(value: unknown): unknown {
    return typeof value === "string" ? JSON.parse(value) : value;
}

describe("ephemeral Runner persistence", () => {
    it.each(["sqlite", "postgres"] as const)("deploys twice and preserves reservation/materialization invariants on %s", async (provider) => {
        const directory = await mkdtemp(join(tmpdir(), "happier-ephemeral-runner-schema-"));
        const databasePath = join(directory, "test.sqlite");
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const exec = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows;
        const migrationsDir = join(serverRoot, provider === "sqlite" ? "prisma/sqlite/migrations" : "prisma/migrations");
        const deploy = () => sqlite
            ? applySqliteMigrations({ databasePath, migrationsDir })
            : applyPostgresMigrations({ db: postgres!, migrationsDir });

        try {
            await deploy();
            await expect(deploy()).resolves.toEqual({ applied: [] });
            if (sqlite) sqlite.exec("PRAGMA foreign_keys=ON");

            await exec(`
                INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES
                    ('activation-account', 'activation-account', CURRENT_TIMESTAMP),
                    ('machine-account', 'machine-account', CURRENT_TIMESTAMP);
                INSERT INTO "Machine" ("id", "accountId", "metadata", "updatedAt")
                VALUES ('preexisting-machine', 'machine-account', '{}', CURRENT_TIMESTAMP);
            `);

            expect(await query(`SELECT "kind" FROM "Machine" WHERE "id"='preexisting-machine'`))
                .toEqual([{ kind: "persistent" }]);
            await exec(`
                INSERT INTO "Machine" ("id", "accountId", "metadata", "kind", "runnerContentKeyBinding", "updatedAt")
                VALUES ('runner-machine', 'machine-account', '{}', 'ephemeral_session_runner', '{"v":1}', CURRENT_TIMESTAMP);
                INSERT INTO "EphemeralRunnerActivation" (
                    "id", "creatorAccountId", "creatorTokenEpoch", "draftId", "sessionId", "machineId", "state",
                    "progressPhase", "workspacePolicy",
                    "homeServerIdentityId", "activationSigningPublicKey", "authoringCommitment", "artifact",
                    "endpointFactsRecipient", "authenticationEvidence", "claim", "endpointFacts", "credentialSelection", "review", "consent", "readiness",
                    "sealedBootstrap", "updatedAt"
                ) VALUES (
                    'activation', 'activation-account', 7, 'draft', 'reserved-session', 'reserved-machine', 'materialized',
                    'creating_session', 'choose_on_endpoint',
                    'home', 'public-key', 'commitment', '{"v":1}', '{"v":1}', '{"v":1}', '{"v":1}', '{"v":1}',
                    '{"v":1}', '{"v":1}', '{"v":1}', '{"v":1}', '{"v":1}', CURRENT_TIMESTAMP
                );
            `);

            const activationRows = await query(`
                SELECT "progressPhase", "artifact", "endpointFactsRecipient", "authenticationEvidence", "claim", "endpointFacts", "credentialSelection", "review", "consent", "readiness", "sealedBootstrap"
                FROM "EphemeralRunnerActivation" WHERE "id"='activation'
            `) as Array<Record<string, unknown>>;
            expect(activationRows).toHaveLength(1);
            expect(activationRows[0]!.progressPhase).toBe("creating_session");
            const { progressPhase: _progressPhase, ...storedEnvelopes } = activationRows[0]!;
            for (const value of Object.values(storedEnvelopes)) {
                expect(decodeJson(value)).toEqual({ v: 1 });
            }

            await expect(exec(`
                INSERT INTO "EphemeralRunnerActivation" (
                    "id", "creatorAccountId", "creatorTokenEpoch", "draftId", "sessionId", "machineId", "state",
                    "homeServerIdentityId", "activationSigningPublicKey", "authoringCommitment", "artifact",
                    "endpointFactsRecipient", "updatedAt"
                ) VALUES (
                    'duplicate-session', 'activation-account', 7, 'draft-2', 'reserved-session', 'different-machine', 'pending',
                    'home', 'public-key', 'commitment', '{}', '{}', CURRENT_TIMESTAMP
                )
            `)).rejects.toThrow();
            await expect(exec(`
                INSERT INTO "EphemeralRunnerActivation" (
                    "id", "creatorAccountId", "creatorTokenEpoch", "draftId", "sessionId", "machineId", "state",
                    "homeServerIdentityId", "activationSigningPublicKey", "authoringCommitment", "artifact",
                    "endpointFactsRecipient", "updatedAt"
                ) VALUES (
                    'duplicate-machine', 'activation-account', 7, 'draft-3', 'different-session', 'reserved-machine', 'pending',
                    'home', 'public-key', 'commitment', '{}', '{}', CURRENT_TIMESTAMP
                )
            `)).rejects.toThrow();

            await expect(exec(`DELETE FROM "Account" WHERE "id"='activation-account'`)).rejects.toThrow();
            expect(await query(`SELECT "id" FROM "EphemeralRunnerActivation"`)).toEqual([{ id: "activation" }]);
            await exec(`DELETE FROM "EphemeralRunnerActivation" WHERE "id"='activation'`);
            await exec(`DELETE FROM "Account" WHERE "id"='activation-account'`);
            expect(await query(`SELECT "kind" FROM "Machine" ORDER BY "id"`)).toEqual([
                { kind: "persistent" },
                { kind: "ephemeral_session_runner" },
            ]);

            if (sqlite) {
                expect(await query("PRAGMA foreign_key_check")).toEqual([]);
                expect(await query("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
            }
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);
});

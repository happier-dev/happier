import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

const serverRoot = join(import.meta.dirname, "../..");

describe("managed identity provider persistence", () => {
    it.each(["sqlite", "postgres"] as const)("deploys twice and enforces exact same-Team source ownership on %s", async (provider) => {
        const directory = await mkdtemp(join(tmpdir(), "happier-managed-identity-schema-"));
        const migrationsDir = join(serverRoot, provider === "sqlite" ? "prisma/sqlite/migrations" : "prisma/migrations");
        const databasePath = join(directory, "test.sqlite");
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const exec = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows;
        const deploy = () => sqlite
            ? applySqliteMigrations({ databasePath, migrationsDir })
            : applyPostgresMigrations({ db: postgres!, migrationsDir });
        const longPresentation = `Unicode 人 🚀 ${"x".repeat(499)}`;

        try {
            await deploy();
            await expect(deploy()).resolves.toEqual({ applied: [] });
            if (sqlite) sqlite.exec("PRAGMA foreign_keys=ON");

            await exec(`
                INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES
                    ('account-a', 'account-a', CURRENT_TIMESTAMP),
                    ('account-b', 'account-b', CURRENT_TIMESTAMP);
                INSERT INTO "Team" ("id", "name", "updatedAt") VALUES
                    ('team-a', 'Team A', CURRENT_TIMESTAMP),
                    ('team-b', 'Team B', CURRENT_TIMESTAMP);
                INSERT INTO "TeamMembership" ("id", "teamId", "accountId", "role") VALUES
                    ('membership-a', 'team-a', 'account-a', 'member'),
                    ('membership-b', 'team-b', 'account-b', 'member');
                INSERT INTO "IdentityProviderInstance" ("id", "ownerTeamId", "kind", "displayName", "config", "updatedAt") VALUES
                    ('provider-a', 'team-a', 'workos_sso', 'WorkOS A', '{}', CURRENT_TIMESTAMP),
                    ('provider-b', 'team-b', 'workos_sso', 'WorkOS B', '{}', CURRENT_TIMESTAMP);
                INSERT INTO "TeamIdentityConnection" ("id", "teamId", "providerInstanceId", "externalReference", "settings", "updatedAt") VALUES
                    ('connection-a', 'team-a', 'provider-a', '{"v":1,"kind":"workos_sso","organizationId":"org-a","connectionId":"connection-a"}', '{"v":1,"kind":"workos_sso"}', CURRENT_TIMESTAMP),
                    ('connection-b', 'team-b', 'provider-b', '{"v":1,"kind":"workos_sso","organizationId":"org-b","connectionId":"connection-b"}', '{"v":1,"kind":"workos_sso"}', CURRENT_TIMESTAMP);
                INSERT INTO "TeamDirectorySource" ("id", "teamId", "kind", "displayName", "externalSourceKey", "bindingConfig", "teamIdentityConnectionId", "updatedAt") VALUES
                    ('source-a', 'team-a', 'workos_directory', 'Directory', 'workos:source-a', '{"v":1,"kind":"workos_directory","workosDirectoryId":"directory"}', 'connection-a', CURRENT_TIMESTAMP);
            `);

            await expect(exec(`
                INSERT INTO "TeamDirectorySource" ("id", "teamId", "kind", "displayName", "externalSourceKey", "bindingConfig", "teamIdentityConnectionId", "updatedAt")
                VALUES ('wrong-team-source', 'team-a', 'workos_directory', 'Wrong', 'workos:wrong', '{"v":1,"kind":"workos_directory","workosDirectoryId":"wrong"}', 'connection-b', CURRENT_TIMESTAMP)
            `)).rejects.toThrow();

            await expect(exec(`
                INSERT INTO "TeamMembershipIdentityConnectionManagement" ("teamMembershipId", "teamId", "teamIdentityConnectionId")
                VALUES ('membership-a', 'team-a', 'connection-b')
            `)).rejects.toThrow();
            await exec(`
                INSERT INTO "TeamMembershipIdentityConnectionManagement" ("teamMembershipId", "teamId", "teamIdentityConnectionId")
                VALUES ('membership-a', 'team-a', 'connection-a')
            `);

            await expect(exec(`
                INSERT INTO "TeamProvisionedIdentity" ("id", "directorySourceId", "teamId", "externalUserId", "state", "teamMembershipId", "teamMembershipTeamId", "updatedAt")
                VALUES ('wrong-team', 'source-a', 'team-a', 'wrong-team-user', 'active', 'membership-b', 'team-a', CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            await expect(exec(`
                INSERT INTO "TeamProvisionedIdentity" ("id", "directorySourceId", "teamId", "externalUserId", "state", "teamMembershipId", "teamMembershipTeamId", "updatedAt")
                VALUES ('cross-team-membership', 'source-a', 'team-a', 'cross-team-user', 'active', 'membership-b', 'team-b', CURRENT_TIMESTAMP)
            `)).rejects.toThrow();

            await exec(`
                INSERT INTO "TeamProvisionedIdentity" ("id", "directorySourceId", "teamId", "externalUserId", "displayName", "externalLogin", "normalizedEmail", "state", "boundAccountId", "teamMembershipId", "teamMembershipTeamId", "updatedAt")
                VALUES ('identity-a', 'source-a', 'team-a', 'CaseSensitive', '${longPresentation}', '${longPresentation}', '${longPresentation}', 'active', 'account-a', 'membership-a', 'team-a', CURRENT_TIMESTAMP);
                INSERT INTO "TeamProvisionedIdentity" ("id", "directorySourceId", "teamId", "externalUserId", "state", "updatedAt")
                VALUES ('identity-case', 'source-a', 'team-a', 'casesensitive', 'active', CURRENT_TIMESTAMP);
                INSERT INTO "TeamDirectoryGroup" ("id", "directorySourceId", "externalGroupId", "externalDisplayName", "state", "updatedAt")
                VALUES ('group-a', 'source-a', 'CaseSensitive', '${longPresentation}', 'active', CURRENT_TIMESTAMP);
                INSERT INTO "TeamDirectoryGroup" ("id", "directorySourceId", "externalGroupId", "externalDisplayName", "state", "updatedAt")
                VALUES ('group-case', 'source-a', 'casesensitive', 'case', 'active', CURRENT_TIMESTAMP);
            `);
            expect(await query(`SELECT "displayName", "externalLogin", "normalizedEmail" FROM "TeamProvisionedIdentity" WHERE "id"='identity-a'`))
                .toEqual([{ displayName: longPresentation, externalLogin: longPresentation, normalizedEmail: longPresentation }]);

            await exec(`DELETE FROM "TeamMembership" WHERE "id"='membership-a'`);
            expect(await query(`SELECT "teamId", "teamMembershipId" FROM "TeamProvisionedIdentity" WHERE "id"='identity-a'`))
                .toEqual([{ teamId: "team-a", teamMembershipId: null }]);
            await exec(`DELETE FROM "TeamDirectorySource" WHERE "id"='source-a'`);
            expect(await query(`SELECT "id" FROM "TeamProvisionedIdentity"`)).toEqual([]);
            expect(await query(`SELECT "id" FROM "Team" ORDER BY "id"`)).toEqual([{ id: "team-a" }, { id: "team-b" }]);
            expect(await query(`SELECT "id" FROM "Account" ORDER BY "id"`)).toEqual([{ id: "account-a" }, { id: "account-b" }]);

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

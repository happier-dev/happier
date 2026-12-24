import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import released from "./migrationsConsistency.released.json";
import { describe, expect, it } from "vitest";

import {
    MYSQL_VOICE_IDENTITY_TARGET_MIGRATION,
    resolveMysqlVoiceIdentityMigrationSequence,
} from "./voiceProviderConversationIdentityMysqlUpgradeContract";

describe("MySQL voice identity legacy-upgrade contract sequencing", () => {
    it("starts from exactly the released MySQL migrations", () => {
        const migrationsDir = join(process.cwd(), "prisma", "mysql", "migrations");
        const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
        const sequence = resolveMysqlVoiceIdentityMigrationSequence({
            migrationNames,
            targetMigration: MYSQL_VOICE_IDENTITY_TARGET_MIGRATION,
        });

        expect(sequence.preTarget).toEqual(Object.keys(released.providers.mysql).sort());
        expect(sequence.target).toBe(MYSQL_VOICE_IDENTITY_TARGET_MIGRATION);
        expect(sequence.remaining.filter(name => name.includes("_v03_consolidated"))).toEqual([sequence.remaining[0]]);
        for (const migrationName of [...sequence.preTarget, sequence.target, ...sequence.remaining]) {
            expect(existsSync(join(migrationsDir, migrationName, "migration.sql")), migrationName).toBe(true);
        }
    });

    it("fails closed when the target migration is missing or duplicated", () => {
        expect(() => resolveMysqlVoiceIdentityMigrationSequence({
            migrationNames: ["20260710150000_before", "20260711100000_after"],
            targetMigration: MYSQL_VOICE_IDENTITY_TARGET_MIGRATION,
        })).toThrow(/exactly once/);
        expect(() => resolveMysqlVoiceIdentityMigrationSequence({
            migrationNames: [MYSQL_VOICE_IDENTITY_TARGET_MIGRATION, MYSQL_VOICE_IDENTITY_TARGET_MIGRATION],
            targetMigration: MYSQL_VOICE_IDENTITY_TARGET_MIGRATION,
        })).toThrow(/exactly once/);
    });
});

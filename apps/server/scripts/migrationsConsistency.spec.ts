import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

function readText(path: string): string {
    return readFileSync(path, "utf-8");
}

function listMigrationNames(migrationsDir: string): string[] {
    return readdirSync(migrationsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^\d{14}_/u.test(e.name))
        .map((e) => e.name)
        .sort();
}

function listMigrationSqlFiles(migrationsDir: string): string[] {
    return listMigrationNames(migrationsDir).map((name) => join(migrationsDir, name, "migration.sql"));
}

type MigrationProvider = "postgres" | "mysql" | "sqlite";

const MIGRATION_PROVIDER_DIRS: Record<MigrationProvider, string[]> = {
    postgres: ["prisma", "migrations"],
    mysql: ["prisma", "mysql", "migrations"],
    sqlite: ["prisma", "sqlite", "migrations"],
};

interface ReleasedMigrationsFixture {
    tag: string;
    commit: string;
    providers: Record<MigrationProvider, Record<string, string>>;
}

/**
 * `migrationsConsistency.released.json` pins every migration that shipped in the newest released
 * server tag, per provider, as `<name>: sha256(migration.sql)`. Released migrations are immutable
 * (`docs/compatibility.md` §Migration history): a released database records each name in
 * `_prisma_migrations`, so a deleted or edited released migration fails `migrate deploy` on every
 * supported database before any new migration runs. Regenerate only when a newer server tag is
 * released: for each provider directory in MIGRATION_PROVIDER_DIRS, list
 * `git ls-tree --name-only <tag> -- apps/server/<dir>/` and record
 * `git show <tag>:apps/server/<dir>/<name>/migration.sql | sha256sum` under that provider.
 */
function readReleasedMigrationsFixture(root: string): ReleasedMigrationsFixture {
    const parsed: unknown = JSON.parse(readText(join(root, "scripts", "migrationsConsistency.released.json")));
    if (typeof parsed !== "object" || parsed === null) {
        throw new Error("released migrations fixture must be an object");
    }
    const fixture = parsed as Partial<ReleasedMigrationsFixture>;
    if (typeof fixture.tag !== "string" || typeof fixture.commit !== "string" || typeof fixture.providers !== "object" || fixture.providers === null) {
        throw new Error("released migrations fixture must carry tag, commit and providers");
    }
    for (const provider of Object.keys(MIGRATION_PROVIDER_DIRS) as MigrationProvider[]) {
        const entries = fixture.providers[provider];
        if (typeof entries !== "object" || entries === null || Object.values(entries).some((digest) => !/^[0-9a-f]{64}$/u.test(String(digest)))) {
            throw new Error(`released migrations fixture provider ${provider} must map names to sha256 digests`);
        }
    }
    return fixture as ReleasedMigrationsFixture;
}

function sha256Hex(path: string): string {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function anyFileContains(paths: string[], patterns: string[]): boolean {
    for (const p of paths) {
        let text = "";
        try {
            text = readText(p);
        } catch {
            continue;
        }
        if (patterns.every((pat) => text.includes(pat))) {
            return true;
        }
    }
    return false;
}

function expectNoFileContains(paths: string[], pattern: string): void {
    for (const p of paths) {
        let text = "";
        try {
            text = readText(p);
        } catch {
            continue;
        }
        expect(text, `${p} must not contain ${pattern}`).not.toContain(pattern);
    }
}

describe("migrations (provider completeness)", () => {
    it("indexes shared folder ancestry, placement and every grant audience across providers", () => {
        for (const [provider, directory] of Object.entries(MIGRATION_PROVIDER_DIRS)) {
            const quote = provider === "mysql" ? "`" : '"';
            const source = listMigrationSqlFiles(join(process.cwd(), ...directory)).map(readText).join("\n");
            const indexes = new Map([
                ["Artifact_sharedFolderId_idx", ["sharedFolderId"]],
                ["ArtifactSharedFolder_parentId_idx", ["parentId"]],
                ["ArtifactSharedFolder_accountId_idx", ["accountId"]],
                ["ArtifactSharedFolderGrant_accountId_folderId_idx", ["accountId", "folderId"]],
                ["ArtifactSharedFolderGrant_teamId_folderId_idx", ["teamId", "folderId"]],
                ["ArtifactSharedFolderGrant_teamGroupId_folderId_idx", ["teamGroupId", "folderId"]],
            ]);
            for (const [name, columns] of indexes) {
                const ddl = source.split("\n").find(line => line.includes(`${provider === "mysql" ? "KEY" : "INDEX"} ${quote}${name}${quote}`));
                expect(ddl?.replace(/ ASC\b|\s/g, ""), `${provider} ${name}`).toContain(`(${columns.map(column => `${quote}${column}${quote}`).join(",")})`);
            }
        }
    });

    it("keeps Community Index exact versions and public-read indexes across providers", () => {
        for (const [provider, directory] of Object.entries(MIGRATION_PROVIDER_DIRS)) {
            const sql = listMigrationSqlFiles(join(process.cwd(), ...directory)).map(readText).join("\n");
            const quote = provider === "mysql" ? "`" : '"';
            const columns = (...names: string[]) => `(${names.map(name => `${quote}${name}${quote}`).join(", ")})`;
            const indexes = [
                { name: "CommunityIndexListing_slug_key", table: "CommunityIndexListing", labels: ["slug"], unique: true },
                { name: "community_version_exact", table: "CommunityIndexVersion", labels: ["listingId", "version"], unique: true },
                { name: "community_listing_publisher_order", table: "CommunityIndexListing", labels: ["publisherAccountId", "updatedAt", "id"], unique: false },
                { name: "community_listing_discovery", table: "CommunityIndexListing", labels: ["status", "slug"], unique: false },
                { name: "community_report_queue", table: "CommunityIndexReport", labels: ["status", "createdAt", "id"], unique: false },
                { name: "community_follow_follower_first", table: "CommunityIndexFollow", labels: ["followerAccountId", "creatorAccountId"], unique: false },
            ];
            for (const index of indexes) {
                const prefix = `${index.unique ? "UNIQUE " : ""}${provider === "mysql" ? "KEY" : "INDEX"} ${quote}${index.name}${quote}`;
                const target = provider === "mysql" ? "" : ` ON ${quote}${index.table}${quote}`;
                expect(sql.replace(/ ASC\b|\s/g, ""), provider).toContain(`${prefix}${target}${columns(...index.labels)}`.replace(/\s/g, ""));
            }
            if (provider === "mysql") {
                expect(sql).toMatch(/`version` varchar\(191\) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL/i);
                expect(sql).toMatch(/`payloadBytes` longblob NOT NULL/i);
            }
        }
    });

    it("includes AccountChange entity FK columns across providers", () => {
        const root = process.cwd();
        const schema = readText(join(root, "prisma", "schema.prisma"));
        expect(schema).toContain("sessionId");
        expect(schema).toContain("machineId");
        expect(schema).toContain("artifactId");

        const pgFiles = listMigrationSqlFiles(join(root, "prisma", "migrations"));
        expect(
            anyFileContains(pgFiles, [
                'ALTER TABLE "AccountChange" ADD COLUMN',
                '"sessionId"',
                '"machineId"',
                '"artifactId"',
            ]),
        ).toBe(true);

        const sqliteFiles = listMigrationSqlFiles(join(root, "prisma", "sqlite", "migrations"));
        expect(
            anyFileContains(sqliteFiles, [
                'CREATE TABLE "AccountChange"',
                '"sessionId"',
                '"machineId"',
                '"artifactId"',
            ]),
        ).toBe(true);

        const mysqlFiles = listMigrationSqlFiles(join(root, "prisma", "mysql", "migrations"));
        expect(
            anyFileContains(mysqlFiles, [
                "CREATE TABLE `AccountChange`",
                "`sessionId`",
                "`machineId`",
                "`artifactId`",
            ]),
        ).toBe(true);
    });

    it("includes AccountPushToken.clientServerUrl across providers", () => {
        const root = process.cwd();
        expect(readText(join(root, "prisma", "schema.prisma"))).toContain("clientServerUrl String?");
        expect(readText(join(root, "prisma", "sqlite", "schema.prisma"))).toContain("clientServerUrl String?");
        expect(readText(join(root, "prisma", "mysql", "schema.prisma"))).toContain("clientServerUrl String?");

        const pgFiles = listMigrationSqlFiles(join(root, "prisma", "migrations"));
        expect(
            anyFileContains(pgFiles, [
                'ALTER TABLE "AccountPushToken" ADD COLUMN',
                '"clientServerUrl"',
            ]),
        ).toBe(true);

        const sqliteFiles = listMigrationSqlFiles(join(root, "prisma", "sqlite", "migrations"));
        expect(
            anyFileContains(sqliteFiles, [
                'ALTER TABLE "AccountPushToken" ADD COLUMN',
                '"clientServerUrl"',
            ]),
        ).toBe(true);

        const mysqlFiles = listMigrationSqlFiles(join(root, "prisma", "mysql", "migrations"));
        expect(
            anyFileContains(mysqlFiles, [
                "ALTER TABLE `AccountPushToken` ADD COLUMN",
                "`clientServerUrl`",
            ]),
        ).toBe(true);
    });

    it("backfills Session.meaningfulActivityAt from pending rows across providers", () => {
        const root = process.cwd();

        const pgFiles = listMigrationSqlFiles(join(root, "prisma", "migrations"));
        expect(
            anyFileContains(pgFiles, [
                'ALTER TABLE "Session" ADD COLUMN "meaningfulActivityAt"',
                'FROM "SessionPendingMessage"',
                'MAX("createdAt")',
            ]),
        ).toBe(true);

        const sqliteFiles = listMigrationSqlFiles(join(root, "prisma", "sqlite", "migrations"));
        expect(
            anyFileContains(sqliteFiles, [
                'ALTER TABLE "Session" ADD COLUMN "meaningfulActivityAt"',
                'FROM "SessionPendingMessage"',
                'MAX("createdAt")',
            ]),
        ).toBe(true);

        const mysqlFiles = listMigrationSqlFiles(join(root, "prisma", "mysql", "migrations"));
        expect(
            anyFileContains(mysqlFiles, [
                "ALTER TABLE `Session` ADD COLUMN `meaningfulActivityAt`",
                "FROM `SessionPendingMessage`",
                "MAX(`createdAt`)",
            ]),
        ).toBe(true);
    });

    it("stores SessionTurn runtime issues and mutation receipts with the v2 durable contract across providers", () => {
        const root = process.cwd();
        for (const schemaPath of [
            join(root, "prisma", "schema.prisma"),
            join(root, "prisma", "sqlite", "schema.prisma"),
            join(root, "prisma", "mysql", "schema.prisma"),
        ]) {
            const schema = readText(schemaPath);
            expect(schema).toContain("lastRuntimeIssueJson");
            expect(schema).toContain("agentRollbackOrdinal    Int?");
            expect(schema).not.toContain("rollbackProviderOrdinal");
            expect(schema).toContain("decision   String");
            expect(schema).toContain("observedAt BigInt");
            expect(schema).toContain("appliedAt  BigInt");
            expect(schema).toContain("@@index([sessionId, status])");
            expect(schema).toContain("@@index([sessionId, rollbackState])");
            expect(schema).toContain("@@index([sessionId, agentId, agentTurnId])");
            expect(schema).toContain("@@index([sessionId, appliedAt])");
        }

        const pgFiles = listMigrationSqlFiles(join(root, "prisma", "migrations"));
        expectNoFileContains(pgFiles, "rollbackProviderOrdinal");
        expect(
            anyFileContains(pgFiles, [
                'CREATE TABLE "SessionTurn"',
                '"lastRuntimeIssueJson"',
                '"providerRollbackOrdinal"',
                'CREATE INDEX "SessionTurn_sessionId_provider_providerTurnId_idx"',
            ]),
        ).toBe(true);
        expect(
            anyFileContains(pgFiles, [
                'RENAME COLUMN "providerRollbackOrdinal" TO "agentRollbackOrdinal"',
                'RENAME TO "SessionTurn_sessionId_agentId_agentTurnId_idx"',
            ]),
        ).toBe(true);
        expect(
            anyFileContains(pgFiles, [
                'CREATE TABLE "SessionTurnMutationReceipt"',
                '"decision" TEXT NOT NULL',
                '"observedAt" BIGINT NOT NULL',
                '"appliedAt" BIGINT NOT NULL',
                'CREATE INDEX "SessionTurnMutationReceipt_sessionId_appliedAt_idx"',
            ]),
        ).toBe(true);

        const sqliteFiles = listMigrationSqlFiles(join(root, "prisma", "sqlite", "migrations"));
        expectNoFileContains(sqliteFiles, "rollbackProviderOrdinal");
        expect(
            anyFileContains(sqliteFiles, [
                'CREATE TABLE "SessionTurn"',
                '"lastRuntimeIssueJson"',
                '"providerRollbackOrdinal"',
                'CREATE INDEX "SessionTurn_sessionId_provider_providerTurnId_idx"',
            ]),
        ).toBe(true);
        expect(
            anyFileContains(sqliteFiles, [
                'RENAME COLUMN "providerRollbackOrdinal" TO "agentRollbackOrdinal"',
                'CREATE INDEX "SessionTurn_sessionId_agentId_agentTurnId_idx"',
            ]),
        ).toBe(true);
        expect(
            anyFileContains(sqliteFiles, [
                'CREATE TABLE "SessionTurnMutationReceipt"',
                '"decision" TEXT NOT NULL',
                '"observedAt" BIGINT NOT NULL',
                '"appliedAt" BIGINT NOT NULL',
                'CREATE INDEX "SessionTurnMutationReceipt_sessionId_appliedAt_idx"',
            ]),
        ).toBe(true);

        const mysqlFiles = listMigrationSqlFiles(join(root, "prisma", "mysql", "migrations"));
        expectNoFileContains(mysqlFiles, "rollbackProviderOrdinal");
        expect(
            anyFileContains(mysqlFiles, [
                "CREATE TABLE `SessionTurn`",
                "`lastRuntimeIssueJson`",
                "`providerRollbackOrdinal`",
                "CREATE INDEX `SessionTurn_sessionId_provider_providerTurnId_idx`",
            ]),
        ).toBe(true);
        expect(
            anyFileContains(mysqlFiles, [
                "RENAME COLUMN `providerRollbackOrdinal` TO `agentRollbackOrdinal`",
                "TO `SessionTurn_sessionId_agentId_agentTurnId_idx`",
            ]),
        ).toBe(true);
        expect(
            anyFileContains(mysqlFiles, [
                "CREATE TABLE `SessionTurnMutationReceipt`",
                "`decision` VARCHAR(191) NOT NULL",
                "`observedAt` BIGINT NOT NULL",
                "`appliedAt` BIGINT NOT NULL",
                "CREATE INDEX `SessionTurnMutationReceipt_sessionId_appliedAt_idx`",
            ]),
        ).toBe(true);
    });

    it("does not ship primary turn projection state schema artifacts", () => {
        const root = process.cwd();
        for (const schemaPath of [
            join(root, "prisma", "schema.prisma"),
            join(root, "prisma", "sqlite", "schema.prisma"),
            join(root, "prisma", "mysql", "schema.prisma"),
        ]) {
            expect(readText(schemaPath), schemaPath).not.toContain("primaryTurnProjectionStateJson");
        }

        for (const providerPath of [
            join(root, "prisma"),
            join(root, "prisma", "sqlite"),
            join(root, "prisma", "mysql"),
        ]) {
            expect(
                existsSync(join(providerPath, "migrations", "20260517190000_add_primary_turn_projection_state", "migration.sql")),
                providerPath,
            ).toBe(false);
            expectNoFileContains(listMigrationSqlFiles(join(providerPath, "migrations")), "primaryTurnProjectionStateJson");
        }
    });
});

describe("migrations (released set and provider parity)", () => {
    const root = process.cwd();
    const released = readReleasedMigrationsFixture(root);

    it("keeps every released migration present with unchanged bytes in each provider tree", () => {
        for (const [provider, dirSegments] of Object.entries(MIGRATION_PROVIDER_DIRS) as [MigrationProvider, string[]][]) {
            const migrationsDir = join(root, ...dirSegments);
            for (const [name, releasedDigest] of Object.entries(released.providers[provider])) {
                const sqlPath = join(migrationsDir, name, "migration.sql");
                expect(existsSync(sqlPath), `${released.tag} shipped ${provider}/${name}; it must exist on disk`).toBe(true);
                expect(sha256Hex(sqlPath), `${provider}/${name} bytes must equal ${released.tag}`).toBe(releasedDigest);
            }
        }
    });

    it("matches the approved set of migrations after the released baseline", () => {
        const released = readReleasedMigrationsFixture(root);
        const expectedCount: Record<MigrationProvider, number> = {
            postgres: 8,
            sqlite: 3,
            mysql: 2,
        };
        for (const provider of Object.keys(MIGRATION_PROVIDER_DIRS) as MigrationProvider[]) {
            const names = listMigrationNames(join(root, ...MIGRATION_PROVIDER_DIRS[provider]));
            const unreleased = names.filter(name => !Object.hasOwn(released.providers[provider], name));
            const consolidated = unreleased.slice(0, expectedCount[provider]);
            expect(consolidated, provider).toHaveLength(expectedCount[provider]);
            expect(consolidated.every(name => name.includes("_v03_consolidated")), provider).toBe(true);
            // Later steps run after the merged set and never become part of it.
            expect(unreleased.slice(expectedCount[provider]).filter(name => name.includes("_v03_consolidated")), provider).toEqual([]);
        }
    });

    it("leaves no uncorrected PostgreSQL identifier beyond the 63-character NAMEDATALEN limit", () => {
        const postgresMigrationsDir = join(root, ...MIGRATION_PROVIDER_DIRS.postgres);
        const overLength = new Map<string, string>();
        for (const name of listMigrationNames(postgresMigrationsDir)) {
            const sqlPath = join(postgresMigrationsDir, name, "migration.sql");
            // Applied history is immutable: an explicit forward rename repairs a truncated index.
            // Consume the old reference with the rename so it is not treated as a new declaration.
            for (const match of readText(sqlPath).matchAll(/ALTER\s+INDEX\s+"([A-Za-z0-9_]+)"\s+RENAME\s+TO\s+"([A-Za-z0-9_]+)"|"([A-Za-z0-9_]{64,})"/giu)) {
                if (match[1]) overLength.delete(match[1]);
                const identifier = match[2] ?? match[3]!;
                if (identifier.length <= 63) continue;
                overLength.set(identifier, `${name}: ${identifier}`);
            }
        }
        expect([...overLength.values()], "PostgreSQL truncates these identifiers without a later corrective rename").toEqual([]);
    });
});

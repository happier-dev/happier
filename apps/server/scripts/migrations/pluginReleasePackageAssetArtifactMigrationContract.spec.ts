import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { applyPostgresMigrations, applySqliteMigrations } from "../prismaMigrations";

const serverRoot = join(import.meta.dirname, "..", "..");
const relationName = "AccountPluginReleasePackageAsset";

async function read(relativePath: string): Promise<string> {
    return await readFile(join(serverRoot, relativePath), "utf8");
}

function model(schema: string, name: string): string {
    const match = schema.match(new RegExp(`model\\s+${name}\\s+\\{([\\s\\S]*?)\\n\\}`, "m"));
    if (!match?.[1]) throw new Error(`model ${name} not found`);
    return match[1];
}

describe("plugin release package-asset Artifact custody", () => {
    it.each(["prisma/schema.prisma", "prisma/mysql/schema.prisma", "prisma/sqlite/schema.prisma"])(
        "declares the optional descriptor and unique protected Artifact relation in %s",
        async (path) => {
            const schema = await read(path);
            const release = model(schema, "AccountPluginRelease");
            const artifact = model(schema, "Artifact");
            expect(release).toMatch(/^\s*packageAssetArchive\s+Json\?\s*$/m);
            expect(release).toMatch(/^\s*packageAssetArtifactId\s+String\?\s+@unique\s*$/m);
            expect(release).toContain(`@relation("${relationName}", fields: [packageAssetArtifactId], references: [id], onDelete: Restrict)`);
            expect(artifact).toContain(`@relation("${relationName}")`);
        },
    );

    it.each(["sqlite", "postgres"] as const)("enforces nullable, unique and restricted Artifact custody on %s", async (provider) => {
        const directory = await mkdtemp(join(tmpdir(), "happier-plugin-package-asset-"));
        const databasePath = join(directory, "asset.sqlite");
        const sqlite = provider === "sqlite" ? new DatabaseSync(databasePath) : null;
        const postgres = provider === "postgres" ? new PGlite() : null;
        const execute = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows;
        try {
            if (sqlite) {
                await applySqliteMigrations({ databasePath, migrationsDir: join(serverRoot, "prisma/sqlite/migrations") });
                sqlite.exec("PRAGMA foreign_keys=ON");
            } else {
                await applyPostgresMigrations({ db: postgres!, migrationsDir: join(serverRoot, "prisma/migrations") });
            }
            const bytes = sqlite ? "X'01'" : "decode('01','hex')";
            await execute(`
                INSERT INTO "Account" ("id","publicKey","encryptionMode","updatedAt")
                VALUES ('owner','owner-key','plain',CURRENT_TIMESTAMP);
                INSERT INTO "Artifact" ("id","accountId","header","body","dataEncryptionKey","updatedAt")
                VALUES ('asset','owner',${bytes},${bytes},${bytes},CURRENT_TIMESTAMP);
                INSERT INTO "AccountPluginRelease"
                    ("id","accountId","pluginId","version","archiveDigestSha256","normalizedManifest","collectionContracts","uiSlots")
                VALUES ('release-one','owner','fixture.plugin','1','fixture','{}','[]','[]'),
                    ('release-two','owner','fixture.plugin','2','fixture','{}','[]','[]');
            `);
            const descriptor = { archiveDigestSha256: `sha256:${"a".repeat(64)}`, resources: [] };
            await execute(`
                UPDATE "AccountPluginRelease" SET
                    "packageAssetArchive" = '${JSON.stringify(descriptor)}', "packageAssetArtifactId" = 'asset'
                WHERE "id" = 'release-one';
            `);
            const rows = await query(`SELECT "packageAssetArchive","packageAssetArtifactId" FROM "AccountPluginRelease" ORDER BY "id"`);
            expect(rows).toEqual([
                { packageAssetArchive: sqlite ? JSON.stringify(descriptor) : descriptor, packageAssetArtifactId: "asset" },
                { packageAssetArchive: null, packageAssetArtifactId: null },
            ]);
            await expect(execute(`UPDATE "AccountPluginRelease" SET "packageAssetArtifactId" = 'asset' WHERE "id" = 'release-two'`)).rejects.toThrow();
            await expect(execute(`DELETE FROM "Artifact" WHERE "id" = 'asset'`)).rejects.toThrow();
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);
});

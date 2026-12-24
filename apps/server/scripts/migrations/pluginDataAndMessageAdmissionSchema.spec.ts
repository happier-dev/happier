import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { encodePluginCollectionIndexSortKeyV1 } from "@happier-dev/protocol";
import { openCurrentDatabase } from "./releasedUpgrade.testkit";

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

const validContractDigest = "A".repeat(43);
const invalidContractDigest = "A".repeat(42);
const unicodeRowId = "café-東京";
const unicodeTargetRowId = "mål-δ";
const indexedStringContainingNul = "before\u0000after";
const nulEscapedIndexedSortKey = encodePluginCollectionIndexSortKeyV1({
    fields: [{ kind: "string", value: indexedStringContainingNul }],
    rowId: unicodeRowId,
});
const nulEscapedIndexedSortKeyHex = Array.from(
    nulEscapedIndexedSortKey,
    (byte) => byte.toString(16).padStart(2, "0"),
).join("");

describe("plugin data and message-admission persistence contract", () => {
    const schemaPaths = [
        "prisma/schema.prisma",
        "prisma/sqlite/schema.prisma",
        "prisma/mysql/schema.prisma",
    ] as const;

    it.each(schemaPaths)("keeps collection records and nullable admission evidence in %s", async (schemaPath) => {
        const schema = await read(schemaPath);

        for (const collectionModel of [
            "PluginCollectionContract",
            "PluginCollectionRow",
            "PluginCollectionProjection",
            "PluginCollectionIndexState",
            "PluginCollectionIndexEntry",
            "PluginCollectionRelation",
        ]) {
            expect(model(schema, collectionModel)).toBeTruthy();
        }
        for (const artifactModel of [
            "AccountPluginIntent",
            "AccountPluginRelease",
            "AccountPluginUiArtifact",
            "PluginMachineMaterialization",
        ]) {
            expect(model(schema, artifactModel)).toBeTruthy();
        }

        expect(model(schema, "SessionMessage")).toMatch(
            /^\s*inputAdmissionReceipt\s+Json\?\s*$/m,
        );
        expect(model(schema, "SessionMessage")).toMatch(
            /^\s*requestEqualityEvidenceV1\s+Json\?\s*$/m,
        );
        expect(model(schema, "SessionPendingMessage")).toMatch(
            /^\s*inputAdmissionReceipt\s+Json\?\s*$/m,
        );
        expect(model(schema, "SessionPendingMessage")).toMatch(
            /^\s*requestEqualityEvidenceV1\s+Json\?\s*$/m,
        );
        expect(model(schema, "Machine")).toMatch(
            /^\s*operationProtocolCapabilities\s+Json\?\s*$/m,
        );
        expect(model(schema, "Machine")).toMatch(
            /^\s*operationProtocolCapabilitiesRevision\s+Int\?\s*$/m,
        );
        expect(model(schema, "Machine")).toMatch(
            /^\s*pluginMaterializationRevision\s+BigInt\?\s*$/m,
        );
        expect(model(schema, "AccountPluginUiArtifact")).toMatch(
            /^\s*releaseId\s+String\b/m,
        );
        expect(model(schema, "AccountPluginUiArtifact")).toMatch(
            /^\s*artifactId\s+String\b/m,
        );
        expect(model(schema, "Artifact")).toMatch(
            /^\s*pluginUiArtifact\s+AccountPluginUiArtifact\?\s*$/m,
        );
        expect(model(schema, "PluginMachineMaterialization")).not.toMatch(
            /^\s*releaseFacts\s+Json\?\s*$/m,
        );
        expect(model(schema, "PluginMachineMaterialization")).toMatch(
            /^\s*archiveDigestSha256\s+String\?(?:\s|$)/m,
        );
        for (const field of ["normalizedManifest", "collectionContracts", "uiSlots"]) {
            expect(model(schema, "AccountPluginRelease")).toMatch(
                new RegExp(`^\\s*${field}\\s+Json\\b`, "m"),
            );
        }

        // Candidate preparation is the one approved plugin-data stage. Keep the
        // policy closed so similarly named Collection or Account-KV staging
        // models cannot silently become another persistence owner.
        expect(Array.from(
            schema.matchAll(/^model\s+(Plugin(?:Collection|AccountKv)\S*Stage\S*)\s+\{/gm),
            ([, name]) => name,
        )).toEqual(["PluginCollectionCandidatePreparationStage"]);
        // Materialization rows reconstruct a machine snapshot; no fifth snapshot record exists.
        expect(schema).not.toContain("PluginMachineMaterializationSnapshot");
    });

    it("keeps contract digests exact and MySQL row identity binary-UTF-8", async () => {
        const [postgresSchema, sqliteSchema, mysqlSchema] = await Promise.all([
            read("prisma/schema.prisma"),
            read("prisma/sqlite/schema.prisma"),
            read("prisma/mysql/schema.prisma"),
        ]);

        for (const schema of [postgresSchema, sqliteSchema]) {
            for (const collectionModel of [
                "PluginCollectionContract",
                "PluginCollectionRow",
                "PluginCollectionIndexState",
            ]) {
                expect(model(schema, collectionModel)).toMatch(/^\s*contractDigest\s+String\b/m);
            }
        }
        for (const collectionModel of [
            "PluginCollectionContract",
            "PluginCollectionRow",
            "PluginCollectionIndexState",
        ]) {
            expect(model(mysqlSchema, collectionModel)).toMatch(
                /^\s*contractDigest\s+String\s+@db\.VarChar\(43\)(?:\s|$)/m,
            );
        }

        for (const [collectionModel, field] of [
            ["PluginCollectionRow", "rowId"],
            ["PluginCollectionProjection", "rowId"],
            ["PluginCollectionIndexEntry", "rowId"],
            ["PluginCollectionRelation", "sourceRowId"],
            ["PluginCollectionRelation", "targetRowId"],
        ] as const) {
            expect(model(mysqlSchema, collectionModel)).toMatch(
                new RegExp(`^\\s*${field}\\s+String\\??\\s+@db\\.VarChar\\(256\\)(?:\\s|$)`, "m"),
            );
        }
        for (const schema of [postgresSchema, sqliteSchema]) {
            expect(model(schema, "PluginCollectionIndexEntry")).toMatch(
                /^\s*encodedSortKey\s+Bytes\b/m,
            );
        }
        expect(model(mysqlSchema, "PluginCollectionIndexEntry")).toMatch(
            /^\s*encodedSortKey\s+Bytes\s+@db\.VarBinary\(2318\)(?:\s|$)/m,
        );
        expect(model(mysqlSchema, "PluginMachineMaterialization")).toMatch(
            /^\s*archiveDigestSha256\s+String\?\s+@db\.VarChar\(71\)(?:\s|$)/m,
        );
    });

    it.each(["sqlite", "postgres"] as const)("keeps Unicode row identity and rejects malformed contract digests on %s", async (provider) => {
        const db = await openCurrentDatabase(provider);
        const contract = (id: string, digest: string) => db.execute(`
            INSERT INTO "PluginCollectionContract" ("id", "pluginId", "collectionId", "schemaVersion", "contractDigest", "normalizedSchema", "indexes", "relations", "privacyProjection")
            VALUES ('${id}', 'plugin', '${id}', 1, '${digest}', '{}', '[]', '[]', '[]')`);
        const sortKey = provider === "sqlite" ? `X'${nulEscapedIndexedSortKeyHex}'` : `decode('${nulEscapedIndexedSortKeyHex}', 'hex')`;
        const encodedSortKeyHex = provider === "sqlite" ? 'lower(hex(entry."encodedSortKey"))' : `encode(entry."encodedSortKey", 'hex')`;
        try {
            await db.execute(`INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('account', 'account', CURRENT_TIMESTAMP)`);
            await contract("contract", validContractDigest);
            await db.execute(`
                INSERT INTO "PluginCollectionRow" ("id", "accountId", "pluginId", "collectionId", "rowId", "schemaVersion", "revision", "contractId", "contractDigest", "contentEnvelope", "updatedAt")
                VALUES ('row', 'account', 'plugin', 'collection', '${unicodeRowId}', 1, 1, 'contract', '${validContractDigest}', '{}', CURRENT_TIMESTAMP);
                INSERT INTO "PluginCollectionProjection" ("id", "rowDbId", "accountId", "pluginId", "collectionId", "rowId", "fieldId", "typedEncodedValue", "rowRevision", "updatedAt")
                VALUES ('projection', 'row', 'account', 'plugin', 'collection', '${unicodeRowId}', 'field', 'value', 1, CURRENT_TIMESTAMP);
                INSERT INTO "PluginCollectionIndexState" ("id", "accountId", "pluginId", "collectionId", "indexId", "contractId", "contractDigest", "buildState", "updatedAt")
                VALUES ('state', 'account', 'plugin', 'collection', 'index', 'contract', '${validContractDigest}', 'ready', CURRENT_TIMESTAMP);
                INSERT INTO "PluginCollectionIndexEntry" ("id", "indexStateId", "encodedSortKey", "rowId", "rowRevision")
                VALUES ('entry', 'state', ${sortKey}, '${unicodeRowId}', 1);
                INSERT INTO "PluginCollectionRelation" ("id", "accountId", "sourceRowDbId", "sourcePluginId", "sourceCollectionId", "sourceRowId", "relationId", "targetKind", "targetPluginId", "targetCollectionId", "targetRowId", "sourceRevision", "updatedAt")
                VALUES ('relation', 'account', 'row', 'plugin', 'collection', '${unicodeRowId}', 'related', 'collection', 'plugin', 'collection', '${unicodeTargetRowId}', 1, CURRENT_TIMESTAMP);
            `);
            expect(await db.query(`
                SELECT row."rowId", projection."rowId" AS "projectionRowId", entry."rowId" AS "indexRowId", ${encodedSortKeyHex} AS "encodedSortKeyHex", relation."sourceRowId", relation."targetRowId"
                FROM "PluginCollectionRow" row
                JOIN "PluginCollectionProjection" projection ON projection."rowDbId" = row."id"
                JOIN "PluginCollectionIndexEntry" entry ON entry."id" = 'entry'
                JOIN "PluginCollectionRelation" relation ON relation."id" = 'relation'
            `)).toEqual([{
                rowId: unicodeRowId,
                projectionRowId: unicodeRowId,
                indexRowId: unicodeRowId,
                encodedSortKeyHex: nulEscapedIndexedSortKeyHex,
                sourceRowId: unicodeRowId,
                targetRowId: unicodeTargetRowId,
            }]);
            await expect(contract("short-digest", invalidContractDigest)).rejects.toThrow();
            await expect(contract("unicode-digest", "é".repeat(43))).rejects.toThrow();
        } finally {
            await db.close();
        }
    }, 60_000);

    it.each(schemaPaths)("keeps private SessionMessage row revision additive in %s", async (schemaPath) => {
        expect(model(await read(schemaPath), "SessionMessage")).toMatch(
            /^\s*rowRevision\s+BigInt\s+@default\(0\)\s*$/m,
        );
    });
});

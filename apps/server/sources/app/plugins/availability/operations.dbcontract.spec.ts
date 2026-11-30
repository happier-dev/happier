import { createHash, randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, PluginAvailabilityActionHttpPathsV1, PluginReleaseFactsV1Schema } from "@happier-dev/protocol";
import { createPackageAssetArchiveV1, encodePackageAssetArchiveBodyV1 } from "@happier-dev/protocol/plugins/availability";
import {
    PluginAvailabilityCollectionWritersClaimActionOutputV1Schema,
    PluginAvailabilityMaterializationsReadActionOutputV1Schema,
} from "@happier-dev/protocol/plugins/availability/actions";
import {
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1,
    PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1,
    PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
    PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1,
    PluginCollectionCandidatePreparationSourcePageResultV1Schema,
    PluginCollectionCandidatePreparationStageResultV1Schema,
    PluginCollectionContractReadAnswerV1Schema,
    PluginCollectionGetResultV1Schema,
} from "@happier-dev/protocol/plugins/data/collectionsV1";
import {
    ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
} from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import {
    digestPluginMachineUiArtifactSetV1,
    PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
} from "@happier-dev/protocol/plugins/availability/v1";
import { encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import type { PluginAvailabilityIntentSetActionInputV1, PluginAvailabilityReleasePublishActionInputV1 } from "@happier-dev/protocol/plugins/availability/actions";
import { decodeBase64 } from "privacy-kit";

import { pluginDataRoutes } from "@/app/api/routes/plugins/data/pluginDataRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { initEncrypt } from "@/modules/encrypt";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { createDbMaintenanceClient } from "@/storage/prismaClientConstruction";
import { recordDriverStatements } from "@/testkit/driverStatements";
import type { Tx } from "@/storage/inTx";

import cut62TriageSessionLinks from "./cut62TriageSessionLinks.fixture.json";
import { createPluginAvailabilityOperations } from "./operations";
import { registerPluginAvailabilityRoutes } from "./routes";

function resolveContractProvider(): "postgres" | "mysql" {
    const raw = (process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? "postgres")
        .trim()
        .toLowerCase();
    if (raw === "postgres" || raw === "postgresql") return "postgres";
    if (raw === "mysql") return "mysql";
    throw new Error(`Unsupported Availability contract provider: ${raw}`);
}

function deferred(): Readonly<{
    promise: Promise<void>;
    resolve: () => void;
}> {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

const provider = resolveContractProvider();
const accountIdPrefix = "plugin-availability-interleave-";

describe("plugin Availability report transaction contract", () => {
    let activeAccountId: string | null = null;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) {
            throw new Error("Missing DATABASE_URL for Availability DB contract test");
        }
        if (provider === "postgres" && process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Use the disposable PostgreSQL DB-contract harness");
        }
        if (provider === "mysql") await initDbMysql();
        else initDbPostgres();
        await db.$connect();
    });

    afterEach(async () => {
        if (activeAccountId !== null) {
            await db.machine.deleteMany({ where: { accountId: activeAccountId } });
            await db.account.deleteMany({ where: { id: activeAccountId } });
            activeAccountId = null;
        }
    });

    afterAll(async () => {
        await db.$disconnect();
    });

    it.skipIf(provider !== "postgres")("batches a scoped Materialization census without aggregating each Machine's JSON", async () => {
        const accountId = `${accountIdPrefix}${randomUUID()}`;
        activeAccountId = accountId;
        const serverIdentityId = "srv_materializationContract";
        const pluginId = "com.acme.selected";
        const uiArtifacts = [{
            contributionId: "panel", artifactId: "panel", tier: "hostedWeb", platform: "web",
            artifactDigest: `sha256:${"d".repeat(64)}`, hostUiApiRange: "^1.0.0",
        }] as const;
        const [first, second, empty, revoked] = ["a", "b", "empty", "revoked"].map(suffix => `${accountId}-${suffix}`);
        await db.account.create({ data: { id: accountId } });
        await db.machine.createMany({ data: [first!, second!, empty!, revoked!].map(id => ({
            id, accountId, metadata: "", pluginMaterializationRevision: 1n,
            ...(id === revoked ? { revokedAt: new Date(1) } : {}),
        })) });
        await db.pluginMachineMaterialization.createMany({ data: [first!, second!, revoked!].flatMap(machineId =>
            [pluginId, "com.acme.other"].map(id => ({
                accountId, serverIdentityId, machineId, pluginId: id, materializationId: id, version: "1.0.0",
                sourceClass: "bundledFirstParty", portableRelease: false, enabled: true, trustState: "trusted",
                observedAt: new Date(1), uiArtifacts: id === pluginId ? [...uiArtifacts] : [],
            }))) });
        const statements: string[] = [];
        const client = await createDbMaintenanceClient("postgres", undefined, {
            onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
        });
        const transaction = db.$transaction;
        try {
            db.$transaction = new Proxy(transaction, {
                apply(_target, _receiver, args) { return Reflect.apply(client.$transaction, client, args); },
            });
            const operations = createPluginAvailabilityOperations({ resolveServerIdentityId: async () => serverIdentityId });
            await withAuthenticatedTestApp(app => registerPluginAvailabilityRoutes(app, { operations }), async app => {
                const path = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.materializations.read"];
                const post = (url: string, accept = "application/json") => app.inject({
                    method: "POST", url,
                    headers: { "x-test-user-id": accountId, accept },
                    payload: { pluginIds: [pluginId] },
                });
                const response = await post(path);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.headers["content-type"]).toContain("application/json");
                expect(response.headers["server-timing"]).toMatch(
                    /^inventory;dur=\d+\.\d+, projection;dur=\d+\.\d+, serialize;dur=\d+\.\d+, total;dur=\d+\.\d+$/,
                );
                const result = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(response.json());
                expect(result.inventoryComplete).toBe(true);
                expect(result.snapshots.map(({ machineId, materializations }) => [machineId, materializations.map(row => row.pluginId)]))
                    .toEqual([[first, [pluginId]], [second, [pluginId]], [empty, []]]);
                const reads = statements.filter(sql => /^\s*SELECT\b/i.test(sql));
                expect(reads).toHaveLength(3);
                expect(reads.filter(sql => /"PluginMachineMaterialization"/.test(sql))).toHaveLength(1);
                expect(reads.some(sql => /JOIN LATERAL|JSONB_AGG/i.test(sql))).toBe(false);
                const machineRead = reads.find(sql => /FROM\s+(?:"[^"]+"\.)?"Machine"/.test(sql));
                expect(machineRead).toBeDefined();
                expect(machineRead!.split(/\sFROM\s/i, 1)[0]).not.toContain('"pluginMaterializationRevision"');

                const compact = await post(path, PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE);
                expect(compact.statusCode, compact.body).toBe(200);
                const digest = digestPluginMachineUiArtifactSetV1(uiArtifacts);
                expect(compact.json().uiArtifactSets).toEqual([digest]);
                const compactResult = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(compact.json());
                expect(compactResult).toEqual({
                    ...result,
                    snapshots: result.snapshots.map(snapshot => ({ ...snapshot,
                        materializations: snapshot.materializations.map(row => ({
                            ...row, uiArtifacts: [], uiArtifactSetDigest: digest,
                        })),
                    })),
                });

                const shared = await post(`${path}?inventoryFormat=2`, PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE);
                expect(shared.statusCode, shared.body).toBe(200);
                expect(shared.json().materializationTemplates).toHaveLength(1);
                expect(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(shared.json())).toEqual(compactResult);

                const defaultFormat = await post(`${path}?inventoryFormat=2`);
                expect(defaultFormat.statusCode, defaultFormat.body).toBe(200);
                expect(defaultFormat.json()).not.toHaveProperty("materializationTemplates");
                expect(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(defaultFormat.json())).toEqual(result);

                const combined = await post(`${path}?includeIntentCensus=1`);
                expect(combined.statusCode, combined.body).toBe(200);
                expect(combined.headers["server-timing"]).toMatch(/, intent;dur=\d+\.\d+, serialize;dur=/);
                const { intentCensus, ...inventory } = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(combined.json());
                expect(inventory).toEqual(result);
                expect(intentCensus?.intentReads.map(({ pluginId }) => pluginId)).toEqual([pluginId]);

                const facts = PluginReleaseFactsV1Schema.parse({
                    ref: { pluginId, version: "1.0.0" },
                    archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                    normalizedManifest: {
                        schemaVersion: 2, id: pluginId, version: "1.0.0", displayName: "Selected",
                        engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 }, contributes: {},
                    },
                    collectionContracts: [],
                    uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${"b".repeat(64)}`, resources: [] },
                });
                await operations.publishRelease({ accountId, input: { facts, sourceClass: "registryPackage" } });
                await db.pluginMachineMaterialization.updateMany({
                    where: { accountId, machineId: first!, pluginId },
                    data: {
                        sourceClass: "versionedArchive", portableRelease: true,
                        archiveDigestSha256: facts.archiveDigestSha256, uiArtifacts: [],
                    },
                });

                statements.length = 0;
                const portable = await post(path);
                expect(portable.statusCode, portable.body).toBe(200);
                expect(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(portable.json()).releases)
                    .toEqual([facts]);
                const releaseReads = statements.filter(sql => /FROM\s+(?:"[^"]+"\.)?"AccountPluginRelease"/.test(sql));
                expect(releaseReads).toHaveLength(1);
                expect(releaseReads[0]!.split(/\sFROM\s/i, 1)[0]).not.toMatch(/"AccountPluginRelease"\."(?:id|accountId)"/);
            });
        } finally {
            db.$transaction = transaction;
            await client.$disconnect();
        }
    });

    it("identifies the retained Triage session-links contract when Cut 64c widens its query at v2", async () => {
        const accountId = `${accountIdPrefix}${randomUUID()}`;
        activeAccountId = accountId;
        await db.account.create({ data: { id: accountId, encryptionMode: "plain" } });
        const pluginId = "happier.triage";
        // Cut 62 bundled manifest (58f3bad1683). The Cut 64c source change
        // e31a0aafc0a widened these two bounds while still declaring v2.
        const incumbent = cut62TriageSessionLinks;
        const widened = {
            ...incumbent,
            schema: {
                ...incumbent.schema,
                properties: {
                    ...incumbent.schema.properties,
                    sessionId: { ...incumbent.schema.properties.sessionId, maxLength: 191 },
                },
            },
            uiQueries: incumbent.uiQueries.map(query => ({
                ...query,
                parameters: { sessionId: { ...query.parameters.sessionId, maxUtf8Bytes: 191 } },
            })),
        };
        const claimPath = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"];

        await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async (app) => {
            const claim = (collection: typeof incumbent) => app.inject({
                method: "POST",
                url: claimPath,
                headers: { "x-test-user-id": accountId },
                payload: { manifest: {
                    schemaVersion: 2, id: pluginId, version: "1.0.0", displayName: "Triage",
                    engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 },
                    contributes: { accountCollections: [collection] },
                } },
            });
            const original = await claim(incumbent);
            expect(original.statusCode, original.body).toBe(200);
            const originalRefs = original.json().intent.writableCollections;

            const conflicting = await claim(widened);
            expect(conflicting.statusCode, conflicting.body).toBe(409);
            expect(conflicting.json()).toEqual({
                error: "plugin_collection_contract_conflict",
                collectionId: "session-links",
            });
            expect(await db.accountPluginIntent.findUniqueOrThrow({
                where: { accountId_pluginId: { accountId, pluginId } },
            })).toMatchObject({ writableCollections: originalRefs, revision: 0n });

            const migrated = await claim({
                ...widened,
                schemaVersion: 3,
                readableSchemaVersions: [1, 2, 3],
                migrations: [...incumbent.migrations, { id: "session-links-v2-to-v3", fromSchemaVersion: 2, toSchemaVersion: 3 }],
            });
            expect(migrated.statusCode, migrated.body).toBe(200);
            expect(migrated.json().intent).toMatchObject({
                revision: "1",
                writableCollections: [{ pluginId, collectionId: "session-links", schemaVersion: 3 }],
            });
        });
    });

    it("reads the retained Triage writer and promotes its staged Session link through Availability", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        activeAccountId = account.id;
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const ownedSession = await db.session.create({ data: {
            accountId: account.id, tag: "retained", metadata: "{}", encryptionMode: "plain",
        } });
        const foreignSession = await db.session.create({ data: {
            accountId: other.id, tag: "foreign", metadata: "{}", encryptionMode: "plain",
        } });
        const sourceDeclaration = cut62TriageSessionLinks;
        const pluginId = "happier.triage";
        const collectionId = sourceDeclaration.id;
        const manifest = (collection: typeof sourceDeclaration) => ({
            schemaVersion: 2, id: pluginId, version: "0.0.0", displayName: "Triage",
            engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 },
            contributes: { accountCollections: [collection] },
        });
        const sourceManifest = manifest(sourceDeclaration);
        const targetManifest = manifest({
            ...sourceDeclaration,
            schemaVersion: 3,
            readableSchemaVersions: [1, 2, 3],
            schema: {
                ...sourceDeclaration.schema,
                properties: {
                    ...sourceDeclaration.schema.properties,
                    sessionId: { ...sourceDeclaration.schema.properties.sessionId, maxLength: 191 },
                },
            },
            uiQueries: sourceDeclaration.uiQueries.map(query => ({
                ...query,
                parameters: { sessionId: { ...query.parameters.sessionId, maxUtf8Bytes: 191 } },
            })),
            migrations: [...sourceDeclaration.migrations, { id: "session-links-v2-to-v3", fromSchemaVersion: 2, toSchemaVersion: 3 }],
        });
        const claimPath = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"];
        const tag = (value: string) => createHash("sha256").update(value).digest("base64url");
        const rowId = tag("retained-link");
        const entryRef = { source: { pluginId: "example.forge", localId: "fixture" }, kindId: "pull-request", collisionScope: "fixture/repo", entryId: "42" };
        try {
            await withAuthenticatedTestApp(app => {
                registerPluginAvailabilityRoutes(app);
                pluginDataRoutes(app);
            }, async app => {
                const post = (url: string, payload: unknown) => app.inject({
                    method: "POST", url, payload,
                    headers: {
                        "x-test-user-id": account.id,
                        [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION),
                    },
                });
                const incumbent = await post(claimPath, { manifest: sourceManifest });
                expect(incumbent.statusCode, incumbent.body).toBe(200);
                const [source] = PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(incumbent.json()).intent.writableCollections;
                expect(source).toMatchObject({ schemaVersion: 2, contractDigest: "o4tMMJ7XXsR2FnJ8M1lwnqfhXyxr2nedhHRD77Jh_ow" });
                if (!source) throw new Error("Missing retained writer");
                const write = await post(PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, {
                    pluginId, collectionId, writerContext: { schemaVersion: source.schemaVersion, contractDigest: source.contractDigest },
                    operations: [{
                        kind: "put", rowId, expectedRevision: "absent", expectedAbsenceEpoch: 0,
                        content: { t: "plain", v: { entryRef, identityEntryRef: entryRef, displayPathAtLink: "fixture/repo" } },
                        projection: { entryTag: tag("entry"), sessionId: ownedSession.id, linkedAtMs: 1 },
                    }],
                });
                expect(write.statusCode, write.body).toBe(200);
                expect(write.json()).toMatchObject({ status: "updated" });
                const readContract = (ref: typeof source) => post(PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, { ref, omitContract: true });
                expect(PluginCollectionContractReadAnswerV1Schema.parse((await readContract(source)).json())).toEqual({ access: "writable" });

                const initial = await post(claimPath, { manifest: targetManifest });
                expect(initial.json()).toEqual({ error: "plugin_intent_writable_collections_not_ready" });
                const preparation = await post(claimPath, { manifest: targetManifest, prepare: true });
                expect(preparation.statusCode, preparation.body).toBe(200);
                const candidate = PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(preparation.json()).preparation?.[0];
                if (!candidate) throw new Error("Missing migration candidate");
                const { binding } = candidate;
                expect(binding.target).toMatchObject({ schemaVersion: 3, contractDigest: "4hxBZfNpWITnooLBLIWY-i2Sxczzji5AtwY7CQsV4OM" });
                const compatibleRead = await readContract(binding.target);
                expect.soft(compatibleRead.statusCode, compatibleRead.body).toBe(200);
                if (compatibleRead.statusCode === 200) {
                    expect(PluginCollectionContractReadAnswerV1Schema.parse(compatibleRead.json())).toEqual({ access: "readOnly" });
                }

                const page = await post(PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1, { binding });
                expect(page.statusCode, page.body).toBe(200);
                const [row] = PluginCollectionCandidatePreparationSourcePageResultV1Schema.parse(page.json()).rows;
                if (!row) throw new Error("Missing retained row");
                const stage = async (sessionId: string) => {
                    const result = await post(PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1, { binding, items: [{
                        source: { rowId, revision: row.revision },
                        target: { content: row.content, projection: { ...row.projection, sessionId } },
                    }] });
                    expect(result.statusCode, result.body).toBe(200);
                    expect(PluginCollectionCandidatePreparationStageResultV1Schema.parse(result.json()).results)
                        .toMatchObject([{ status: "staged" }]);
                };
                await stage(foreignSession.id);
                const refused = await post(claimPath, { manifest: targetManifest });
                expect(refused.json()).toEqual({ error: "plugin_intent_writable_collections_not_ready" });
                expect(PluginCollectionContractReadAnswerV1Schema.parse((await readContract(source)).json())).toEqual({ access: "writable" });
                const retired = await post(PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1, { binding });
                expect(retired.statusCode, retired.body).toBe(200);

                await stage(ownedSession.id);
                const promoted = await post(claimPath, { manifest: targetManifest });
                expect(promoted.statusCode, promoted.body).toBe(200);
                expect(PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(promoted.json()).intent.writableCollections)
                    .toEqual([binding.target]);
                expect(PluginCollectionContractReadAnswerV1Schema.parse((await readContract(binding.target)).json())).toEqual({ access: "writable" });
                const get = await post(PLUGIN_COLLECTION_GET_HTTP_PATH_V1, { pluginId, collectionId, readerContext: binding.target, rowId });
                expect(get.statusCode, get.body).toBe(200);
                expect(PluginCollectionGetResultV1Schema.parse(get.json()).row).toMatchObject({
                    rowId, revision: row.revision + 1, content: row.content, projection: row.projection,
                });
                expect(await db.pluginCollectionRelation.findMany({
                    where: { accountId: account.id, sourceRowId: rowId, deletedAt: null },
                    select: { targetKind: true, targetRowId: true, sourceRevision: true },
                })).toEqual([{ targetKind: "host:session", targetRowId: ownedSession.id, sourceRevision: row.revision + 1 }]);
            });
        } finally {
            await db.session.deleteMany({ where: { id: { in: [ownedSession.id, foreignSession.id] } } });
            await db.account.delete({ where: { id: other.id } });
        }
    });

    it("persists changed writer claims and clears declarations on release selection", async () => {
        const accountId = `${accountIdPrefix}${randomUUID()}`;
        activeAccountId = accountId;
        await db.account.create({ data: { id: accountId, encryptionMode: "plain" } });
        const pluginId = `com.acme.intent-write-${randomUUID()}`;
        const manifest = { schemaVersion: 2 as const, id: pluginId, version: "1.0.0",
            displayName: "Intent storage", engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 }, contributes: {},
            metadata: { body: "writer-claim-body" } };
        const operations = createPluginAvailabilityOperations();
        await operations.claimCollectionWriters({ accountId, input: { manifest } });
        const initial = await db.accountPluginIntent.findUniqueOrThrow({ where: { accountId_pluginId: { accountId, pluginId } } });
        const changed = await operations.claimCollectionWriters({ accountId, input: { manifest: { ...manifest, version: "1.0.1" } } });
        expect(changed.intent).toMatchObject({ revision: "1", desiredVersion: null, enabled: true, writableCollections: [] });
        const stored = await db.accountPluginIntent.findUniqueOrThrow({ where: { accountId_pluginId: { accountId, pluginId } } });
        const bodies = await db.accountPluginDeclarationBody.findMany({
            where: { accountId, pluginId },
            select: { declarationDigest: true, manifest: true },
        });
        expect(bodies).toEqual([{
            declarationDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
            manifest: expect.objectContaining({ id: pluginId, version: "1.0.1", metadata: manifest.metadata }),
        }]);
        expect(stored.releaseLessDeclaration).toMatchObject({
            schemaVersion: 4,
            legacyDeclaration: { manifestDigestSha256: bodies[0]?.declarationDigest, manifest: { version: "1.0.1" } },
        });
        expect(JSON.stringify(stored.releaseLessDeclaration)).not.toContain("writer-claim-body");
        expect(stored.updatedAt.getTime()).toBeGreaterThanOrEqual(initial.updatedAt.getTime());
        const facts = PluginReleaseFactsV1Schema.parse({ ref: { pluginId, version: manifest.version },
            archiveDigestSha256: `sha256:${"a".repeat(64)}`, normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
            packageAssetArchive: { archiveDigestSha256: `sha256:${"b".repeat(64)}`, resources: [] } });
        await operations.publishRelease({ accountId, input: { facts, sourceClass: "registryPackage" } satisfies PluginAvailabilityReleasePublishActionInputV1 });
        const selected = await operations.setIntent({ accountId, input: { pluginId, desiredVersion: manifest.version,
            enabled: true, offlineUiHosting: "disabled", writableCollections: [], expectedRevision: changed.intent.revision } satisfies PluginAvailabilityIntentSetActionInputV1 });
        expect(selected.intent).toMatchObject({ revision: "2", desiredVersion: manifest.version });
        const released = await db.accountPluginIntent.findUniqueOrThrow({ where: { accountId_pluginId: { accountId, pluginId } } });
        expect(released.releaseLessDeclaration).toBeNull();
        expect(released.writableCollections).toEqual([]);
        await expect(db.accountPluginDeclarationBody.count({ where: { accountId, pluginId } })).resolves.toBe(0);
    });

    it("measures both kinds of hosted archives without reading their contents", async () => {
        vi.stubEnv("HANDY_MASTER_SECRET", "availability-hosting-capacity-test");
        try {
            await initEncrypt();
        } finally {
            vi.unstubAllEnvs();
        }
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        activeAccountId = accountId;
        const ref = { pluginId: "acme.hosting-capacity", version: "1.0.0" };
        const manifest = {
            schemaVersion: 2, id: ref.pluginId, version: ref.version, displayName: "Hosting capacity",
            engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 },
            contributes: { resources: [{ id: "logo", kind: "asset", path: "logo.png", contentType: "image/png" }] },
        };
        const archive = createPackageAssetArchiveV1({
            manifest, files: [{ path: "logo.png", bytes: new Uint8Array([1, 2, 3]) }],
        });
        if (!archive) throw new Error("Expected a package Asset archive");
        const artifact = {
            header: encodePlainArtifactStoredContent(archive.header),
            body: encodePlainArtifactStoredContent({ body: encodePackageAssetArchiveBodyV1(archive.body) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        };
        const candidateBytes = Object.values(artifact).reduce((sum, bytes) => sum + decodeBase64(bytes).byteLength, 0);
        const existingBytes = new Uint8Array(1024);
        const usedBytes = 6 * existingBytes.byteLength;
        const operations = (maxAccountBytes: number) => createPluginAvailabilityOperations({
            resolveHostingCapability: () => ({ enabled: true, maxArtifactBytes: candidateBytes, maxAccountBytes }),
        });
        const facts = PluginReleaseFactsV1Schema.parse({
            ref, archiveDigestSha256: "sha256:" + "a".repeat(64), normalizedManifest: manifest,
            collectionContracts: [], uiSlots: [], packageAssetArchive: archive.descriptor,
        });
        await operations(usedBytes + candidateBytes).publishRelease({ accountId, input: { facts, sourceClass: "registryPackage" } });
        await db.accountPluginIntent.create({ data: {
            accountId, pluginId: ref.pluginId, desiredVersion: ref.version, enabled: true,
            offlineUiHosting: "enabled", writableCollections: [],
        } });
        const [uiId, packageId, artifactId] = [randomUUID(), randomUUID(), randomUUID()];
        await db.artifact.createMany({ data: [uiId, packageId].map(id => ({
            id, accountId, header: existingBytes, body: existingBytes, dataEncryptionKey: existingBytes,
        })) });
        const retained = await db.accountPluginRelease.create({ data: {
            accountId, pluginId: "acme.retained-hosting", version: ref.version,
            archiveDigestSha256: facts.archiveDigestSha256,
            normalizedManifest: {}, collectionContracts: [], uiSlots: [],
            packageAssetArtifactId: packageId,
        } });
        await db.accountPluginUiArtifact.create({ data: {
            releaseId: retained.id, artifactId: uiId, contributionId: "panel", tier: "hostedWeb",
            platform: "web", artifactDigest: facts.archiveDigestSha256, compatibility: {},
        } });
        const statements: string[] = [];
        const client = provider === "postgres" ? await createDbMaintenanceClient("postgres", undefined, {
            onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
        }) : null;
        const transaction = db.$transaction;
        try {
            if (client) db.$transaction = new Proxy(transaction, {
                apply(_target, _receiver, args) {
                    return Reflect.apply(client.$transaction, client, args);
                },
            });
            const publish = (maxAccountBytes: number) => operations(maxAccountBytes)
                .publishPackageAsset({ accountId, input: { release: ref, artifactId, artifact } });
            await expect(publish(usedBytes + candidateBytes - 1)).rejects.toMatchObject({
                code: "plugin_package_asset_hosting_limit_exceeded",
            });
            const refusedStatements = statements.slice();
            await expect(publish(usedBytes + candidateBytes)).resolves.toMatchObject({ outcome: "created" });
            if (client) {
                const artifactReads = refusedStatements.filter(sql => /^\s*SELECT\b/i.test(sql) && /"Artifact"/.test(sql));
                expect(artifactReads.filter(sql => /\bSUM\s*\(/i.test(sql))).toHaveLength(1);
                // The incumbent exact-link read fetches versioned content. Capacity owns only the size projection.
                expect(artifactReads.filter(sql => /"body"/.test(sql)
                    && !/"headerVersion"|\bSUM\s*\(/i.test(sql))).toEqual([]);
            }
        } finally {
            db.$transaction = transaction;
            await client?.$disconnect();
            await db.accountPluginUiArtifact.deleteMany({ where: { releaseId: retained.id } });
            await db.accountPluginRelease.deleteMany({ where: { accountId } });
            await db.accountChange.deleteMany({ where: { accountId } });
            await db.artifact.deleteMany({ where: { id: { in: [uiId, packageId, artifactId] } } });
        }
    });

    it.skipIf(provider !== "postgres").each([
        { kind: "ui", change: "cursor" }, { kind: "package", change: "cursor" },
        { kind: "ui", change: "inconsistent-mode" }, { kind: "package", change: "inconsistent-mode" },
    ] as const)("preserves hosted $kind removal under $change contention", async ({ kind, change }) => {
        const suffix = randomUUID();
        const accountId = `${accountIdPrefix}${suffix}`;
        activeAccountId = accountId;
        await db.account.create({ data: { id: accountId, encryptionMode: "plain" } });
        const ref = { pluginId: `com.acme.removal-${suffix}`, version: "1.0.0" };
        const slot = { contributionId: "panel", artifactId: "panel", tier: "hostedWeb", platform: "web",
            artifactDigest: `sha256:${"b".repeat(64)}`, hostUiApiRange: "^1.0.0" };
        const facts = PluginReleaseFactsV1Schema.parse({
            ref, archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            normalizedManifest: { schemaVersion: 2, id: ref.pluginId, version: ref.version,
                displayName: "Removal fixture", engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 }, contributes: {} },
            collectionContracts: [], uiSlots: [slot],
            packageAssetArchive: { archiveDigestSha256: `sha256:${"c".repeat(64)}`, resources: [] },
        });
        const release = await db.accountPluginRelease.create({ data: { accountId, pluginId: ref.pluginId,
            version: ref.version, archiveDigestSha256: facts.archiveDigestSha256,
            normalizedManifest: facts.normalizedManifest, collectionContracts: [], uiSlots: facts.uiSlots,
            packageAssetArchive: facts.packageAssetArchive } });
        const artifactId = randomUUID();
        await db.artifact.create({ data: { id: artifactId, accountId,
            header: Buffer.from("header"), body: Buffer.from("body"), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        if (kind === "ui") {
            await db.accountPluginUiArtifact.create({ data: { releaseId: release.id, contributionId: slot.contributionId,
                tier: slot.tier, platform: slot.platform, artifactId, artifactDigest: slot.artifactDigest,
                compatibility: { hostUiApiRange: slot.hostUiApiRange } } });
        } else {
            await db.accountPluginRelease.update({ where: { id: release.id }, data: { packageAssetArtifactId: artifactId } });
        }
        const service = createPluginAvailabilityOperations();
        const original = db.$transaction;
        let advances = 0;
        db.$transaction = new Proxy(original, { apply(target, receiver, args: unknown[]) {
            const callback = args[0];
            if (typeof callback !== "function") return Reflect.apply(target, receiver, args);
            return Reflect.apply(target, receiver, [async (tx: Tx) => {
                const find = tx.account.findUnique.bind(tx.account);
                let observed = false;
                const account = new Proxy(tx.account, { get(owner, property, receiver) {
                    if (property !== "findUnique") return Reflect.get(owner, property, receiver);
                    return async (...values: Parameters<typeof find>) => {
                        const row = await find(...values);
                        if (!observed && (change === "cursor" || advances === 0)) {
                            observed = true;
                            await db.account.update({ where: { id: accountId }, data: change === "cursor"
                                ? { seq: { increment: 1 } } : { encryptionMode: "e2ee" } });
                            advances++;
                        }
                        return row;
                    };
                } });
                return callback(new Proxy(tx, { get(owner, property, receiver) {
                    return property === "account" ? account : Reflect.get(owner, property, receiver);
                } }));
            }, ...args.slice(1)]);
        } });
        try {
            const remove = async () => kind === "ui"
                ? await service.removeUiArtifact({ accountId, input: { release: ref, contributionId: slot.contributionId,
                    artifactId: slot.artifactId, tier: slot.tier, platform: slot.platform } })
                : await service.removePackageAsset({ accountId, input: { release: ref } });
            if (change === "inconsistent-mode") {
                await expect(remove()).rejects.toMatchObject({ code: kind === "ui"
                    ? "plugin_ui_artifact_invalid_content" : "plugin_package_asset_invalid_content" });
                expect(await db.artifact.count({ where: { id: artifactId } })).toBe(1);
                expect(await db.accountChange.count({ where: { accountId } })).toBe(0);
                return;
            }
            const result = await remove();
            expect(result.removed).toBe(true);
            expect(await db.artifact.count({ where: { id: artifactId } })).toBe(0);
            expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } }))
                .toEqual({ seq: advances + 1 });
            expect(await db.accountChange.count({ where: { accountId, kind: "pluginDomain" } })).toBe(1);
        } finally {
            db.$transaction = original;
            await db.accountPluginUiArtifact.deleteMany({ where: { artifactId } });
            await db.accountPluginRelease.update({ where: { id: release.id }, data: { packageAssetArtifactId: null } });
            await db.artifact.deleteMany({ where: { id: artifactId } });
        }
    });

    it.skipIf(provider !== "postgres").each(["account cursor", "machine metadata"] as const)("publishes despite an unrelated %s writer during every report attempt", async writer => {
        const suffix = randomUUID();
        const accountId = `${accountIdPrefix}${suffix}`;
        const machineId = `machine-${suffix}`;
        const serverIdentityId = `srv_availabilityContention_${suffix.replace(/-/gu, "")}`;
        const pluginId = `com.acme.availability-contention-${suffix}`;
        activeAccountId = accountId;
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: "plain" } });
        await db.machine.create({ data: { id: machineId, accountId, metadata: "{}" } });
        const service = createPluginAvailabilityOperations({
            resolveHostingCapability: () => ({ enabled: false }),
            resolveServerIdentityId: async () => serverIdentityId,
        });
        const originalTransaction = db.$transaction.bind(db);
        let interleavings = 0;
        // Interleave at the real database boundary, keeping reconciliation,
        // revision admission, publication and PostgreSQL transaction logic real.
        db.$transaction = (async (callback: (tx: Tx) => Promise<unknown>, options?: unknown) => (
            await originalTransaction(async tx => {
                const findMany = tx.pluginMachineMaterialization.findMany.bind(tx.pluginMachineMaterialization);
                tx.pluginMachineMaterialization.findMany = (async (args: Parameters<typeof findMany>[0]) => {
                    const rows = await findMany(args);
                    // This also represents a publisher on an older server;
                    // neither unrelated field is part of the report's CAS.
                    if (writer === "account cursor") {
                        await db.account.update({ where: { id: accountId }, data: { seq: { increment: 1 } } });
                    } else {
                        await db.machine.update({ where: { id: machineId }, data: { metadataVersion: { increment: 1 } } });
                    }
                    interleavings++;
                    return rows;
                }) as typeof tx.pluginMachineMaterialization.findMany;
                return await callback(tx);
            }, options as never)
        )) as typeof db.$transaction;
        try {
            await expect(service.reportMaterializations({ accountId, publisherMachineId: machineId, input: {
                expectedRevision: null,
                snapshot: { serverIdentityId, machineId, materializations: [{
                    serverIdentityId, machineId, materializationId: "installation", pluginId, version: "1.0.0",
                    sourceClass: "registryPackage", portableRelease: true, uiArtifacts: [], enabled: true,
                    trustState: "trusted", observedAt: 1_700_000_000_000,
                }] },
            } })).resolves.toEqual({ outcome: "replaced", revision: 1 });
        } finally {
            db.$transaction = originalTransaction;
        }
        expect(interleavings).toBeGreaterThan(0);
        const expectedCursor = writer === "account cursor" ? interleavings + 1 : 1;
        await expect(db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } }))
            .resolves.toEqual({ seq: expectedCursor });
        await expect(db.pluginMachineMaterialization.findMany({ where: { accountId, machineId }, select: { version: true } }))
            .resolves.toEqual([{ version: "1.0.0" }]);
        await expect(db.accountChange.findMany({ where: { accountId }, select: { cursor: true } }))
            .resolves.toEqual([{ cursor: expectedCursor }]);
    });

    it.each(["body", "revision"] as const)(`rejects a predecessor report paused after its %s read until its successor commits on ${provider}`, async pausedRead => {
        const suffix = randomUUID();
        const accountId = `${accountIdPrefix}${suffix}`;
        const machineId = `machine-${suffix}`;
        const serverIdentityId = `srv_availabilityInterleave_${suffix.replace(/-/gu, "")}`;
        const pluginId = `com.acme.availability-interleave-${suffix}`;
        activeAccountId = accountId;
        await db.account.create({
            data: {
                id: accountId,
                publicKey: null,
                encryptionMode: "plain",
            },
        });
        await db.machine.create({
            data: {
                id: machineId,
                accountId,
                metadata: "{}",
                installationId: `installation-${suffix}`,
            },
        });
        const service = createPluginAvailabilityOperations({
            resolveHostingCapability: () => ({ enabled: false }),
            resolveServerIdentityId: async () => serverIdentityId,
        });
        const materialization = (version: string, observedAt: number) => ({
            serverIdentityId,
            machineId,
            materializationId: "install-epoch-1",
            pluginId,
            version,
            sourceClass: "registryPackage" as const,
            portableRelease: true,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted" as const,
            observedAt,
        });
        const report = async (expectedRevision: number | null, version: string, observedAt: number) => (
            await service.reportMaterializations({
                accountId,
                publisherMachineId: machineId,
                input: {
                    expectedRevision,
                    snapshot: {
                        serverIdentityId,
                        machineId,
                        materializations: [materialization(version, observedAt)],
                    },
                },
            })
        );

        await expect(report(null, "1.0.0", 1_700_000_000_000))
            .resolves.toEqual({ outcome: "replaced", revision: 1 });

        const predecessorRead = deferred();
        const resumePredecessor = deferred();
        const runTransaction = db.$transaction.bind(db);
        let pauseRead = true;
        const pausingTransaction = (async (
            callback: (tx: Tx) => Promise<unknown>,
            options?: unknown,
        ) => await runTransaction(async (tx) => {
            const delegate = pausedRead === "body" ? tx.pluginMachineMaterialization : tx.machine;
            const pausedDelegate = new Proxy(delegate, {
                get(target, property, receiver) {
                    const value = Reflect.get(target, property, receiver);
                    if (property === (pausedRead === "body" ? "findMany" : "findFirst") && pauseRead) {
                        pauseRead = false;
                        return async (...args: unknown[]) => {
                            const rows = await Reflect.apply(value as (...input: unknown[]) => unknown, target, args);
                            predecessorRead.resolve();
                            await resumePredecessor.promise;
                            return rows;
                        };
                    }
                    return typeof value === "function" ? value.bind(target) : value;
                },
            });
            const pausedTx = new Proxy(tx, {
                get(target, property, receiver) {
                    if (property === (pausedRead === "body" ? "pluginMachineMaterialization" : "machine")) {
                        return pausedDelegate;
                    }
                    return Reflect.get(target, property, receiver);
                },
            });
            return await callback(pausedTx);
        }, options as never)) as typeof db.$transaction;

        db.$transaction = pausingTransaction;
        // Pausing the revision read makes the resumed body match the successor.
        // Its old revision must not be returned as an idempotent rejoin.
        const predecessor = report(1, pausedRead === "body" ? "1.1.0-predecessor" : "1.2.0-successor", 1_700_000_001_000);
        await predecessorRead.promise;
        db.$transaction = runTransaction as typeof db.$transaction;
        try {
            await expect(report(1, "1.2.0-successor", 1_700_000_002_000))
                .resolves.toEqual({ outcome: "replaced", revision: 2 });
        } finally {
            resumePredecessor.resolve();
        }
        await expect(predecessor).resolves.toEqual({ outcome: "conflict", revision: 2 });

        await expect(db.machine.findUnique({
            where: { id: machineId },
            select: { pluginMaterializationRevision: true },
        })).resolves.toEqual({ pluginMaterializationRevision: BigInt(2) });
        await expect(db.pluginMachineMaterialization.findMany({
            where: { accountId, machineId },
            select: { version: true, observedAt: true },
        })).resolves.toEqual([{
            version: "1.2.0-successor",
            observedAt: new Date(1_700_000_002_000),
        }]);
        await expect(db.account.findUnique({
            where: { id: accountId },
            select: { seq: true },
        })).resolves.toEqual({ seq: 2 });
        await expect(db.accountChange.findMany({
            where: { accountId, kind: "pluginDomain" },
            select: { cursor: true, hint: true },
        })).resolves.toEqual([{
            cursor: 2,
            hint: { pluginDomain: "availability", pluginId },
        }]);
    });
});

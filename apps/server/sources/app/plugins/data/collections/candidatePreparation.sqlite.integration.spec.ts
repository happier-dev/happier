import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { candidateRowQuotaCases, expectBuildsShareOneStagedCopy, expectCandidateRowQuota, expectPromotedRowsMatchOrdinaryWrites, expectPromotionKeepsOnlyTheCurrentIndex } from "./collectionLayoutChange.testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { buildPluginDomainAccountChangeEntityId, sealPluginCollectionPrivatePayloadV1, openPluginCollectionPrivatePayloadV1 } from "@happier-dev/protocol";
import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { sealEncryptedDataKeyEnvelopeV1, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';

import {
    materializePluginCollectionContractsFromManifestTx,
    preparePluginCollectionWritableContractsTx,
} from "./contracts";
import {
    pagePluginCollectionCandidatePreparationSource,
    promotePluginCollectionCandidatePreparationInTx,
    retirePluginCollectionCandidatePreparation,
    stagePluginCollectionCandidatePreparation,
} from "./candidatePreparation";
import { readPluginCollectionAccountActivationUsageInTx } from "./quota";
import { mutatePluginCollection } from "./mutation";
import { backfillPluginCollectionUsageTotalsInTx } from "./usageTotals";
import { assertPluginCollectionUsageTotalsMatchRows } from "./usageTotals.testkit";
import { getPluginCollection, queryPluginCollection } from "./uiQuery";
import { listSharedCollectionResources } from "./sharingResourceService";
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from "@happier-dev/protocol/plugins/data/collectionQueryWireV1";
import * as collectionContracts from "./contracts";
import { createPluginAvailabilityOperations } from "@/app/plugins/availability/operations";
import { readPluginsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";

const authentication = createPresentUserSessionAccessAuthentication();

const ACCOUNT_ID = "candidate-preparation-account";
const OTHER_ACCOUNT_ID = "candidate-preparation-other-account";
const PLUGIN_ID = "example.candidate-preparation";
const COLLECTION_ID = "tasks";
const SOURCE_VERSION = "1.0.0";
const TARGET_VERSION = "2.0.0";

const SOURCE_MANIFEST = {
    schemaVersion: 2,
    id: PLUGIN_ID,
    version: SOURCE_VERSION,
    displayName: "Candidate preparation fixture",
    engines: { happier: "^1.0.0" },
    runtime: { apiVersion: 1 },
    contributes: {
        accountCollections: [{
            id: COLLECTION_ID,
            schemaVersion: 1,
            rowIdField: "id",
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["closed", "open"] },
                    title: { type: "string", maxLength: 256 },
                },
                required: ["id", "status", "title"],
                additionalProperties: false,
            },
            serverReadable: ["id", "status", "title"],
            indexes: [],
            relations: [],
        }],
    },
} as const;

const TARGET_MANIFEST = {
    ...SOURCE_MANIFEST,
    version: TARGET_VERSION,
    contributes: {
        accountCollections: [{
            ...SOURCE_MANIFEST.contributes.accountCollections[0],
            schemaVersion: 2,
            readableSchemaVersions: [1],
            migrations: [{
                id: "upgrade-v1-to-v2",
                fromSchemaVersion: 1,
                toSchemaVersion: 2,
            }],
        }],
    },
} as const;

const NARROWER_TARGET_MANIFEST = {
    ...TARGET_MANIFEST,
    contributes: { accountCollections: [{
        ...TARGET_MANIFEST.contributes.accountCollections[0],
        schema: { ...TARGET_MANIFEST.contributes.accountCollections[0].schema, properties: {
            ...TARGET_MANIFEST.contributes.accountCollections[0].schema.properties,
            status: { type: "string", enum: ["closed"] },
        } },
    }] },
} as const;

const TARGET_MANIFEST_WITHOUT_ROW_MIGRATION = {
    ...SOURCE_MANIFEST,
    version: TARGET_VERSION,
    contributes: {
        accountCollections: [{
            ...SOURCE_MANIFEST.contributes.accountCollections[0],
            // This target deliberately does not declare source v1 as
            // readable. With no live source row, no row callback is
            // meaningful even though the target has a new immutable schema
            // and contract digest.
            schemaVersion: 2,
        }],
    },
} as const;

const TARGET_MANIFEST_OMITTING_CURRENT_COLLECTION = {
    ...SOURCE_MANIFEST,
    version: TARGET_VERSION,
    contributes: {
        accountCollections: [],
    },
} as const;

const TARGET_MANIFEST_REPLACING_CURRENT_COLLECTION = {
    ...SOURCE_MANIFEST,
    version: TARGET_VERSION,
    contributes: {
        accountCollections: [{
            ...SOURCE_MANIFEST.contributes.accountCollections[0],
            id: "projects",
            indexes: [{
                id: "by-status",
                fields: [{ field: "status", direction: "asc" }],
            }],
        }],
    },
} as const;

const TARGET_MANIFEST_WITH_INDEX = {
    ...TARGET_MANIFEST,
    contributes: {
        accountCollections: [{
            ...TARGET_MANIFEST.contributes.accountCollections[0],
            indexes: [{
                id: "by-status",
                fields: [{ field: "status", direction: "asc" }],
            }],
        }],
    },
} as const;

const OPTIONAL_PRIVATE_SOURCE_MANIFEST = {
    ...SOURCE_MANIFEST,
    contributes: {
        accountCollections: [{
            ...SOURCE_MANIFEST.contributes.accountCollections[0],
            readableSchemaVersions: [2],
            indexes: [{
                id: "by-status",
                fields: [{ field: "status", direction: "asc" }],
            }],
        }],
    },
} as const;

const OPTIONAL_PRIVATE_TARGET_MANIFEST = {
    ...OPTIONAL_PRIVATE_SOURCE_MANIFEST,
    version: TARGET_VERSION,
    contributes: {
        accountCollections: [{
            ...OPTIONAL_PRIVATE_SOURCE_MANIFEST.contributes.accountCollections[0],
            schemaVersion: 2,
            schema: {
                ...OPTIONAL_PRIVATE_SOURCE_MANIFEST.contributes.accountCollections[0].schema,
                properties: {
                    ...OPTIONAL_PRIVATE_SOURCE_MANIFEST.contributes.accountCollections[0].schema.properties,
                    note: { type: "string", maxLength: 256 },
                },
            },
            readableSchemaVersions: [1],
            migrations: [{
                id: "optional-private-v1-to-v2",
                fromSchemaVersion: 1,
                toSchemaVersion: 2,
            }],
        }],
    },
} as const;

const TARGET_MANIFEST_WITH_INDEX_AND_RELATION = {
    ...TARGET_MANIFEST_WITH_INDEX,
    contributes: {
        accountCollections: [{
            ...TARGET_MANIFEST_WITH_INDEX.contributes.accountCollections[0],
            indexes: [
                ...TARGET_MANIFEST_WITH_INDEX.contributes.accountCollections[0].indexes,
                {
                    id: "by-title",
                    fields: [{ field: "title", direction: "asc" }],
                },
            ],
            relations: [{
                id: "required-related-task",
                kind: "collection",
                field: "title",
                collectionId: COLLECTION_ID,
                required: true,
                onDelete: "restrict",
            }],
        }],
    },
} as const;

const TARGET_MANIFEST_WITH_UNIQUE_RELATION = {
    ...TARGET_MANIFEST_WITH_INDEX_AND_RELATION,
    contributes: {
        accountCollections: [{
            ...TARGET_MANIFEST_WITH_INDEX_AND_RELATION.contributes.accountCollections[0],
            relations: [{
                ...TARGET_MANIFEST_WITH_INDEX_AND_RELATION.contributes.accountCollections[0].relations[0],
                unique: true,
            }],
        }],
    },
} as const;

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError("Fixture JSON must be serializable.");
    return JSON.parse(serialized) as Prisma.InputJsonValue;
}

async function materialize(manifest: unknown) {
    return await inTx(async (tx) => (
        await materializePluginCollectionContractsFromManifestTx({ tx, manifest })
    ));
}

async function seedRelease(input: Readonly<{
    accountId: string;
    version: string;
    manifest: unknown;
    contracts: readonly unknown[];
}>): Promise<void> {
    await db.accountPluginRelease.create({
        data: {
            accountId: input.accountId,
            pluginId: PLUGIN_ID,
            version: input.version,
            archiveDigestSha256: `sha256:${(input.version === SOURCE_VERSION ? "a" : "b").repeat(64)}`,
            normalizedManifest: toPrismaJson(input.manifest),
            collectionContracts: toPrismaJson(input.contracts),
            uiSlots: [],
            packageAssetArchive: toPrismaJson({
                archiveDigestSha256: `sha256:${"c".repeat(64)}`,
                resources: [],
            }),
        },
    });
}

async function seedCurrentSource(input: Readonly<{
    accountId: string;
    source: Readonly<{
        pluginId: string;
        collectionId: string;
        schemaVersion: number;
        contractDigest: string;
    }>;
    enabled: boolean;
}>): Promise<Readonly<{ id: string }>> {
    const contract = await db.pluginCollectionContract.findFirstOrThrow({
        where: {
            pluginId: input.source.pluginId,
            collectionId: input.source.collectionId,
            schemaVersion: input.source.schemaVersion,
            contractDigest: input.source.contractDigest,
        },
        select: { id: true },
    });
    await db.accountPluginIntent.create({
        data: {
            accountId: input.accountId,
            pluginId: PLUGIN_ID,
            desiredVersion: SOURCE_VERSION,
            enabled: input.enabled,
            offlineUiHosting: "disabled",
            writableCollections: toPrismaJson([input.source]),
            revision: BigInt(0),
        },
    });
    return contract;
}

async function seedLiveSourceRow(input: Readonly<{
    accountId: string;
    contract: Readonly<{
        id: string;
        schemaVersion: number;
        contractDigest: string;
    }>;
    rowId: string;
    revision?: number;
}>): Promise<Readonly<{ id: string }>> {
    const revision = input.revision ?? 1;
    const row = await db.pluginCollectionRow.create({
        data: {
            accountId: input.accountId,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            rowId: input.rowId,
            schemaVersion: input.contract.schemaVersion,
            revision,
            contractId: input.contract.id,
            contractDigest: input.contract.contractDigest,
            contentEnvelope: { t: "plain", v: {} },
        },
        select: { id: true },
    });
    await db.pluginCollectionProjection.createMany({
        data: [
            { fieldId: "id", typedEncodedValue: JSON.stringify(input.rowId) },
            { fieldId: "status", typedEncodedValue: JSON.stringify("open") },
            { fieldId: "title", typedEncodedValue: JSON.stringify("Source title") },
        ].map((projection) => ({
            ...projection,
            rowDbId: row.id,
            accountId: input.accountId,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            rowId: input.rowId,
            rowRevision: revision,
        })),
    });
    return row;
}

function availabilityOperations() {
    return createPluginAvailabilityOperations({
        resolveHostingCapability: () => ({
            enabled: true,
            maxArtifactBytes: 1024 * 1024,
            maxAccountBytes: 4 * 1024 * 1024,
        }),
        resolveServerIdentityId: async () => "candidate-preparation-server",
    });
}

async function prepareAvailabilityPromotionFixture(input: Readonly<{
    targetManifest?: unknown;
    rowIds?: readonly string[];
    sourceRevisions?: readonly number[];
    targetTitles?: readonly string[];
}> = {}) {
    const [source] = await materialize(SOURCE_MANIFEST);
    const targetManifest = input.targetManifest ?? TARGET_MANIFEST_WITH_INDEX;
    const [target] = await materialize(targetManifest);
    if (!source || !target) throw new Error("Expected source and target contracts.");
    await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
    const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
    await seedRelease({
        accountId: ACCOUNT_ID,
        version: SOURCE_VERSION,
        manifest: SOURCE_MANIFEST,
        contracts: [source],
    });
    await seedRelease({
        accountId: ACCOUNT_ID,
        version: TARGET_VERSION,
        manifest: targetManifest,
        contracts: [target],
    });
    const rowIds = input.rowIds ?? ["task-a", "task-b"];
    const sourceRows: Array<Awaited<ReturnType<typeof seedLiveSourceRow>>> = [];
    for (const [index, rowId] of rowIds.entries()) {
        sourceRows.push(await seedLiveSourceRow({
            accountId: ACCOUNT_ID,
            contract: { ...sourceContract, ...source },
            rowId,
            revision: input.sourceRevisions?.[index],
        }));
    }
    const [first, second] = sourceRows;
    if (first && second) {
        await db.pluginCollectionRelation.create({
            data: {
                accountId: ACCOUNT_ID,
                sourceRowDbId: second.id,
                sourcePluginId: PLUGIN_ID,
                sourceCollectionId: COLLECTION_ID,
                sourceRowId: rowIds[1]!,
                relationId: "retired-source-edge",
                targetKind: "collection",
                targetPluginId: PLUGIN_ID,
                targetCollectionId: COLLECTION_ID,
                targetRowId: rowIds[0]!,
                sourceRevision: input.sourceRevisions?.[1] ?? 1,
            },
        });
    }
    const binding = {
        source,
        target,
        candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"a".repeat(64)}` },
    } as const;
    const targetTitles = input.targetTitles ?? ["Target A", "Target B"];
    await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: ACCOUNT_ID }));
    const stageItems = rowIds.map((rowId, index) => ({
        source: { rowId, revision: input.sourceRevisions?.[index] ?? 1 },
        target: {
            content: { t: "plain", v: {} },
            projection: { id: rowId, status: "open", title: targetTitles[index] ?? `Target ${rowId}` },
        },
    }));
    const maxBatchRows = readPluginsFeatureEnv(process.env).collectionLimits.maxBatchRows;
    for (let first = 0; first < stageItems.length; first += maxBatchRows) {
        await stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: { binding, items: stageItems.slice(first, first + maxBatchRows) },
        });
    }
    return { source, target, service: availabilityOperations() };
}

describe("plugin Collection candidate preparation", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-candidate-preparation-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.pluginCollectionCandidatePreparationStage.deleteMany(),
            () => db.pluginCollectionIndexEntry.deleteMany(),
            () => db.pluginCollectionProjection.deleteMany(),
            () => db.pluginCollectionRelation.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionIndexState.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("stores promoted rows exactly like ordinary writes", expectPromotedRowsMatchOrdinaryWrites, 120_000);

    it.each(candidateRowQuotaCases)("candidate row quota $name", expectCandidateRowQuota);

    it("stages one copy per layout, whichever build prepares it", expectBuildsShareOneStagedCopy, 120_000);

    it("keeps only the current layout's index and reads it once per promotion", expectPromotionKeepsOnlyTheCurrentIndex, 120_000);

    it("atomically adopts an optional-private target contract without rewriting live row content or revision", async () => {
        const [source] = await materialize(OPTIONAL_PRIVATE_SOURCE_MANIFEST);
        const [target] = await materialize(OPTIONAL_PRIVATE_TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected optional-private source and target contracts.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({
            accountId: ACCOUNT_ID,
            version: SOURCE_VERSION,
            manifest: OPTIONAL_PRIVATE_SOURCE_MANIFEST,
            contracts: [source],
        });
        await seedRelease({
            accountId: ACCOUNT_ID,
            version: TARGET_VERSION,
            manifest: OPTIONAL_PRIVATE_TARGET_MANIFEST,
            contracts: [target],
        });
        await inTx(async (tx) => {
            await preparePluginCollectionWritableContractsTx({
                tx,
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                contracts: [source],
            });
        });
        await mutatePluginCollection({
            accountId: ACCOUNT_ID,
            authentication,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                writerContext: {
                    schemaVersion: source.schemaVersion,
                    contractDigest: source.contractDigest,
                },
                operations: [{
                    kind: "put",
                    rowId: "task-optional-private",
                    expectedRevision: "absent",
                    expectedAbsenceEpoch: 0,
                    content: { t: "plain", v: {} },
                    projection: {
                        id: "task-optional-private",
                        status: "open",
                        title: "Original title",
                    },
                }],
            },
        });

        const rowBefore = await db.pluginCollectionRow.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, rowId: "task-optional-private" },
            select: {
                id: true,
                schemaVersion: true,
                revision: true,
                contractId: true,
                contractDigest: true,
                contentEnvelope: true,
            },
        });
        const projectionsBefore = await db.pluginCollectionProjection.findMany({
            where: { rowDbId: rowBefore.id },
            orderBy: { fieldId: "asc" },
        });
        const indexStateBefore = await db.pluginCollectionIndexState.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, indexId: "by-status" },
        });
        const indexEntriesBefore = await db.pluginCollectionIndexEntry.findMany({
            where: { indexStateId: indexStateBefore.id },
            orderBy: { id: "asc" },
        });

        const service = availabilityOperations();
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "1",
            },
        })).rejects.toMatchObject({ code: "plugin_intent_revision_conflict" });
        await expect(db.pluginCollectionRow.findFirstOrThrow({
            where: { id: rowBefore.id },
        })).resolves.toMatchObject({
            schemaVersion: source.schemaVersion,
            revision: rowBefore.revision,
            contractId: rowBefore.contractId,
            contractDigest: source.contractDigest,
            contentEnvelope: rowBefore.contentEnvelope,
        });
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({
            where: { id: indexStateBefore.id },
        })).resolves.toMatchObject({
            contractId: indexStateBefore.contractId,
            contractDigest: source.contractDigest,
        });

        await db.$executeRawUnsafe(`
            CREATE TRIGGER optional_private_late_intent_failure
            BEFORE UPDATE ON "AccountPluginIntent"
            WHEN NEW."desiredVersion" = '${TARGET_VERSION}'
            BEGIN
                SELECT RAISE(ABORT, 'late optional-private intent failure');
            END
        `);
        try {
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: TARGET_VERSION,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [target],
                    expectedRevision: "0",
                },
            })).rejects.toThrow();
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER IF EXISTS optional_private_late_intent_failure");
        }
        await expect(db.pluginCollectionRow.findFirstOrThrow({
            where: { id: rowBefore.id },
        })).resolves.toMatchObject({
            schemaVersion: source.schemaVersion,
            revision: rowBefore.revision,
            contractId: rowBefore.contractId,
            contractDigest: source.contractDigest,
            contentEnvelope: rowBefore.contentEnvelope,
        });
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({
            where: { id: indexStateBefore.id },
        })).resolves.toMatchObject({
            contractId: indexStateBefore.contractId,
            contractDigest: source.contractDigest,
        });

        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "0",
            },
        })).resolves.toMatchObject({
            intent: {
                desiredVersion: TARGET_VERSION,
                writableCollections: [target],
                revision: "1",
            },
        });

        const targetContract = await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                schemaVersion: target.schemaVersion,
                contractDigest: target.contractDigest,
            },
            select: { id: true },
        });
        await expect(db.pluginCollectionRow.findFirstOrThrow({
            where: { id: rowBefore.id },
            select: {
                schemaVersion: true,
                revision: true,
                contractId: true,
                contractDigest: true,
                contentEnvelope: true,
            },
        })).resolves.toEqual({
            schemaVersion: target.schemaVersion,
            revision: rowBefore.revision,
            contractId: targetContract.id,
            contractDigest: target.contractDigest,
            contentEnvelope: rowBefore.contentEnvelope,
        });
        await expect(db.pluginCollectionProjection.findMany({
            where: { rowDbId: rowBefore.id },
            orderBy: { fieldId: "asc" },
        })).resolves.toEqual(projectionsBefore);
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({
            where: { id: indexStateBefore.id },
        })).resolves.toMatchObject({
            contractId: targetContract.id,
            contractDigest: target.contractDigest,
            buildState: "ready",
            indexedThroughRevision: rowBefore.revision,
        });
        await expect(db.pluginCollectionIndexEntry.findMany({
            where: { indexStateId: indexStateBefore.id },
            orderBy: { id: "asc" },
        })).resolves.toEqual(indexEntriesBefore);

        // Transparent counter: reconstruction recomputes and validates the entire
        // contract. An identical reader/writer ref needs that work once per read.
        const reconstruct = vi.spyOn(collectionContracts, "readMaterializedPluginCollectionContract");
        const targetGet = await getPluginCollection({
            accountId: ACCOUNT_ID,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                readerContext: target,
                rowId: "task-optional-private",
            },
        });
        expect(targetGet.row).toMatchObject({ rowId: "task-optional-private", revision: rowBefore.revision });
        try {
            expect(reconstruct).toHaveBeenCalledTimes(1);
        } finally {
            reconstruct.mockRestore();
        }
        await expect(getPluginCollection({
            accountId: ACCOUNT_ID,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                readerContext: source,
                rowId: "task-optional-private",
            },
        })).resolves.toMatchObject({
            row: { rowId: "task-optional-private", revision: rowBefore.revision },
        });
        await expect(queryPluginCollection({
            accountId: ACCOUNT_ID,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                readerContext: target,
                indexId: "by-status",
                prefix: ["open"],
                order: "asc",
                limit: 10,
            },
        })).resolves.toMatchObject({
            rows: [{ rowId: "task-optional-private", revision: rowBefore.revision }],
        });
        const writerSnapshot = await queryPluginCollection({
            accountId: ACCOUNT_ID,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                readerContext: source,
                indexId: "by-status",
                prefix: ["open"],
                order: "asc",
                limit: 10,
                includeWriterContractRef: true,
            },
        });
        expect(writerSnapshot).toMatchObject({
            rows: [{ rowId: "task-optional-private", revision: rowBefore.revision }],
            writerContractRef: target,
        });
        await expect(inTx(async (tx) => await preparePluginCollectionWritableContractsTx({
            tx,
            accountId: ACCOUNT_ID,
            pluginId: PLUGIN_ID,
            contracts: [target],
        }))).resolves.toEqual({ contracts: [target] });

        await expect(mutatePluginCollection({
            accountId: ACCOUNT_ID,
            authentication,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                writerContext: {
                    schemaVersion: target.schemaVersion,
                    contractDigest: target.contractDigest,
                },
                operations: [{
                    kind: "put",
                    rowId: "task-optional-private",
                    expectedRevision: rowBefore.revision,
                    content: { t: "plain", v: { note: "Written by target" } },
                    projection: {
                        id: "task-optional-private",
                        status: "open",
                        title: "Updated title",
                    },
                }],
            },
        })).resolves.toMatchObject({
            results: [{ rowId: "task-optional-private", revision: rowBefore.revision + 1 }],
        });
    });

    it("re-upgrades an optional-private contract after an empty Availability roundtrip", async () => {
        const [source] = await materialize(OPTIONAL_PRIVATE_SOURCE_MANIFEST);
        const [target] = await materialize(OPTIONAL_PRIVATE_TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected optional-private source and target contracts.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        await seedRelease({
            accountId: ACCOUNT_ID,
            version: SOURCE_VERSION,
            manifest: OPTIONAL_PRIVATE_SOURCE_MANIFEST,
            contracts: [source],
        });
        await seedRelease({
            accountId: ACCOUNT_ID,
            version: TARGET_VERSION,
            manifest: OPTIONAL_PRIVATE_TARGET_MANIFEST,
            contracts: [target],
        });

        const service = availabilityOperations();
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: SOURCE_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [source],
                expectedRevision: null,
            },
        })).resolves.toMatchObject({ intent: { revision: "0" } });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "0",
            },
        })).resolves.toMatchObject({ intent: { revision: "1" } });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: SOURCE_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [source],
                expectedRevision: "1",
            },
        })).resolves.toMatchObject({ intent: { revision: "2" } });

        const emptyStates = await db.pluginCollectionIndexState.findMany({
            where: { accountId: ACCOUNT_ID, indexId: "by-status" },
            orderBy: { contractDigest: "asc" },
            select: {
                id: true,
                contractDigest: true,
                buildState: true,
                indexedThroughRevision: true,
            },
        });
        expect(emptyStates).toHaveLength(2);
        expect(emptyStates).toEqual(expect.arrayContaining([
            expect.objectContaining({
                contractDigest: source.contractDigest,
                buildState: "ready",
                indexedThroughRevision: 0,
            }),
            expect.objectContaining({
                contractDigest: target.contractDigest,
                buildState: "ready",
                indexedThroughRevision: 0,
            }),
        ]));

        await mutatePluginCollection({
            accountId: ACCOUNT_ID,
            authentication,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                writerContext: {
                    schemaVersion: source.schemaVersion,
                    contractDigest: source.contractDigest,
                },
                operations: [{
                    kind: "put",
                    rowId: "task-roundtrip",
                    expectedRevision: "absent",
                    expectedAbsenceEpoch: 0,
                    content: { t: "plain", v: {} },
                    projection: {
                        id: "task-roundtrip",
                        status: "open",
                        title: "Roundtrip title",
                    },
                }],
            },
        });
        const rowBefore = await db.pluginCollectionRow.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, rowId: "task-roundtrip" },
            select: {
                id: true,
                revision: true,
                contentEnvelope: true,
            },
        });
        const sourceState = emptyStates.find((state) => state.contractDigest === source.contractDigest);
        const dormantTargetState = emptyStates.find((state) => state.contractDigest === target.contractDigest);
        if (!sourceState || !dormantTargetState) throw new Error("Expected both roundtrip index states.");
        await expect(db.pluginCollectionIndexEntry.count({
            where: { indexStateId: sourceState.id },
        })).resolves.toBe(1);
        await expect(db.pluginCollectionIndexEntry.count({
            where: { indexStateId: dormantTargetState.id },
        })).resolves.toBe(0);

        const nonDormantEntry = await db.pluginCollectionIndexEntry.create({
            data: {
                indexStateId: dormantTargetState.id,
                encodedSortKey: Uint8Array.from([0]),
                rowId: "unexpected-target-row",
                rowRevision: 1,
            },
            select: { id: true },
        });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "2",
            },
        })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });
        await expect(db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: { desiredVersion: true, revision: true },
        })).resolves.toEqual({ desiredVersion: SOURCE_VERSION, revision: BigInt(2) });
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({
            where: { id: dormantTargetState.id },
        })).resolves.toMatchObject({
            contractDigest: target.contractDigest,
            buildState: "ready",
            indexedThroughRevision: 0,
        });
        await db.pluginCollectionIndexEntry.delete({ where: { id: nonDormantEntry.id } });

        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "2",
            },
        })).resolves.toMatchObject({
            intent: {
                desiredVersion: TARGET_VERSION,
                writableCollections: [target],
                revision: "3",
            },
        });

        await expect(db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: rowBefore.id },
            select: {
                schemaVersion: true,
                revision: true,
                contractDigest: true,
                contentEnvelope: true,
            },
        })).resolves.toEqual({
            schemaVersion: target.schemaVersion,
            revision: rowBefore.revision,
            contractDigest: target.contractDigest,
            contentEnvelope: rowBefore.contentEnvelope,
        });
        await expect(queryPluginCollection({
            accountId: ACCOUNT_ID,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                readerContext: target,
                indexId: "by-status",
                prefix: ["open"],
                order: "asc",
                limit: 10,
            },
        })).resolves.toMatchObject({
            rows: [{ rowId: "task-roundtrip", revision: rowBefore.revision }],
        });
        await expect(db.pluginCollectionIndexState.findMany({
            where: { accountId: ACCOUNT_ID, indexId: "by-status" },
            select: {
                id: true,
                contractDigest: true,
                buildState: true,
                indexedThroughRevision: true,
            },
        })).resolves.toEqual([{
            id: sourceState.id,
            contractDigest: target.contractDigest,
            buildState: "ready",
            indexedThroughRevision: rowBefore.revision,
        }]);
        await expect(db.pluginCollectionIndexEntry.count({
            where: { indexStateId: sourceState.id },
        })).resolves.toBe(1);
        await expect(db.pluginCollectionIndexState.findUnique({
            where: { id: dormantTargetState.id },
        })).resolves.toBeNull();
    });

    it("accepts a disabled but current source intent, keeps first targets for a bounded batch, and retires only its exact binding", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({
            accountId: ACCOUNT_ID,
            source,
            enabled: false,
        });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: TARGET_MANIFEST, contracts: [target] });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-1" });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-2" });

        const binding = {
            source,
            target,
            candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"a".repeat(64)}` },
        } as const;
        const first = await pagePluginCollectionCandidatePreparationSource({
            accountId: ACCOUNT_ID,
            request: { binding, limit: 10 },
        });
        expect(first).toMatchObject({
            rows: expect.arrayContaining([
                {
                    rowId: "task-1",
                    revision: 1,
                    content: { t: "plain", v: {} },
                    projection: { id: "task-1", status: "open", title: "Source title" },
                    alreadyStaged: false,
                },
                {
                    rowId: "task-2",
                    revision: 1,
                    content: { t: "plain", v: {} },
                    projection: { id: "task-2", status: "open", title: "Source title" },
                    alreadyStaged: false,
                },
            ]),
        });

        await expect(stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [
                    {
                        source: { rowId: "task-1", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-1", status: "open", title: "First target" },
                        },
                    },
                    {
                        source: { rowId: "task-2", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-2", status: "closed", title: "Second target" },
                        },
                    },
                ],
            },
        })).resolves.toEqual({ results: [{ status: "staged" }, { status: "staged" }] });
        await expect(stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [
                    {
                        source: { rowId: "task-1", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-1", status: "closed", title: "Replayed target" },
                        },
                    },
                    {
                        source: { rowId: "task-2", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-2", status: "open", title: "Replayed target two" },
                        },
                    },
                ],
            },
        })).resolves.toEqual({ results: [{ status: "staged" }, { status: "staged" }] });

        await expect(pagePluginCollectionCandidatePreparationSource({
            accountId: ACCOUNT_ID,
            request: { binding, limit: 10 },
        })).resolves.toMatchObject({
            rows: expect.arrayContaining([
                expect.objectContaining({ rowId: "task-1", alreadyStaged: true }),
                expect.objectContaining({ rowId: "task-2", alreadyStaged: true }),
            ]),
        });
        await expect(db.pluginCollectionCandidatePreparationStage.findMany({
            where: { accountId: ACCOUNT_ID },
            select: { rowId: true, targetProjection: true },
            orderBy: { rowId: "asc" },
        })).resolves.toEqual([
            {
                rowId: "task-1",
                targetProjection: { id: "task-1", status: "open", title: "First target" },
            },
            {
                rowId: "task-2",
                targetProjection: { id: "task-2", status: "closed", title: "Second target" },
            },
        ]);

        await retirePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: { binding: { ...binding, candidate: { ...binding.candidate, artifactDigest: `sha256:${"b".repeat(64)}` } } },
        });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(2);
        await retirePluginCollectionCandidatePreparation({ accountId: ACCOUNT_ID, request: { binding } });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
    });

    it("validates every stage item before a batch can insert any target", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: TARGET_MANIFEST, contracts: [target] });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-1" });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-2" });
        const binding = {
            source,
            target,
            candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"e".repeat(64)}` },
        } as const;

        await expect(stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [
                    {
                        source: { rowId: "task-1", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-1", status: "open", title: "Valid target" },
                        },
                    },
                    {
                        source: { rowId: "task-2", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-2", status: "open" },
                        },
                    },
                ],
            },
        })).rejects.toMatchObject({ code: "collection_candidate_preparation_invalid" });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
    });

    it("accepts duplicate source rows idempotently while retaining the first admitted target", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: TARGET_MANIFEST, contracts: [target] });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-1" });
        const binding = {
            source,
            target,
            candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"c".repeat(64)}` },
        } as const;

        await expect(stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [
                    {
                        source: { rowId: "task-1", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-1", status: "open", title: "First target" },
                        },
                    },
                    {
                        source: { rowId: "task-1", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-1", status: "closed", title: "Duplicate target" },
                        },
                    },
                ],
            },
        })).resolves.toEqual({
            results: [{ status: "staged" }, { status: "staged" }],
        });
        await expect(db.pluginCollectionCandidatePreparationStage.findMany({
            where: { accountId: ACCOUNT_ID },
            select: { targetProjection: true },
        })).resolves.toEqual([{
            targetProjection: { id: "task-1", status: "open", title: "First target" },
        }]);
    });

    it("rejects a source row that exists only under another Account", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        await db.account.createMany({
            data: [
                { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
                { id: OTHER_ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
            ],
        });
        const accountSource = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        const otherSource = await seedCurrentSource({ accountId: OTHER_ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: TARGET_MANIFEST, contracts: [target] });
        await seedRelease({ accountId: OTHER_ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: OTHER_ACCOUNT_ID, version: TARGET_VERSION, manifest: TARGET_MANIFEST, contracts: [target] });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...accountSource, ...source }, rowId: "account-task" });
        await seedLiveSourceRow({ accountId: OTHER_ACCOUNT_ID, contract: { ...otherSource, ...source }, rowId: "other-task" });

        const binding = {
            source,
            target,
            candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"a".repeat(64)}` },
        } as const;
        await expect(stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [
                    {
                        source: { rowId: "other-task", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "other-task", status: "open", title: "Must not stage" },
                        },
                    },
                    {
                        source: { rowId: "account-task", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "account-task", status: "open", title: "Stages after stale source" },
                        },
                    },
                ],
            },
        })).resolves.toEqual({ results: [{ status: "sourceChanged" }, { status: "staged" }] });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it.each([
        ["tombstone-only", true],
        ["never-populated", false],
    ] as const)("adopts a digest-only target for a %s source without requiring a row migration callback", async (_sourceState, seedTombstone) => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(TARGET_MANIFEST_WITHOUT_ROW_MIGRATION);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({
            accountId: ACCOUNT_ID,
            version: TARGET_VERSION,
            manifest: TARGET_MANIFEST_WITHOUT_ROW_MIGRATION,
            contracts: [target],
        });
        if (seedTombstone) {
            const tombstone = await seedLiveSourceRow({
                accountId: ACCOUNT_ID,
                contract: { ...sourceContract, ...source },
                rowId: "retained-tombstone",
            });
            await db.pluginCollectionRow.update({
                where: { id: tombstone.id },
                data: { deletedAt: new Date() },
            });
        }
        const binding = {
            source,
            target,
            candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"a".repeat(64)}` },
        } as const;

        await expect(pagePluginCollectionCandidatePreparationSource({
            accountId: ACCOUNT_ID,
            request: { binding, limit: 10 },
        })).resolves.toEqual({ rows: [] });

        const currentIntent = await db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: {
                pluginId: true,
                desiredVersion: true,
                enabled: true,
                offlineUiHosting: true,
                writableCollections: true,
                revision: true,
            },
        });
        await expect(inTx(async (tx) => {
            await promotePluginCollectionCandidatePreparationInTx({
                tx,
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                currentIntent,
                targetReleaseVersion: TARGET_VERSION,
                targetContracts: [target],
            });
            return await preparePluginCollectionWritableContractsTx({
                tx,
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                contracts: [target],
            });
        })).resolves.toEqual({ contracts: [target] });
    });

    it("transfers retained usage to a compatible contract and invalidates recipients without changing stored row bytes", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize({
            ...TARGET_MANIFEST_WITHOUT_ROW_MIGRATION,
            contributes: { accountCollections: [{
                ...SOURCE_MANIFEST.contributes.accountCollections[0],
                schema: {
                    ...SOURCE_MANIFEST.contributes.accountCollections[0].schema,
                    properties: {
                        ...SOURCE_MANIFEST.contributes.accountCollections[0].schema.properties,
                        title: { type: "string", maxLength: 512 },
                    },
                },
            }] },
        });
        if (!source || !target) throw new Error("Expected source and target contracts.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "retained-live" });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sharedRow = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: ACCOUNT_ID, rowId: 'retained-live' } });
        await db.pluginCollectionGrant.create({ data: { principalKind: 'account', rowDbId: sharedRow.id, accountId: recipient.id,
            accessLevel: 'view', createdByAccountId: ACCOUNT_ID } });
        await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: ACCOUNT_ID }));
        const before = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID },
            select: { pluginCollectionRows: true, pluginCollectionEncodedBytes: true } });
        const currentIntent = await db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
        });
        await inTx(tx => promotePluginCollectionCandidatePreparationInTx({
            tx, accountId: ACCOUNT_ID, pluginId: PLUGIN_ID, currentIntent,
            targetReleaseVersion: TARGET_VERSION, targetContracts: [target],
        }));
        await expect(db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: ACCOUNT_ID },
            select: { contractDigest: true, revision: true } })).resolves.toEqual({
            contractDigest: target.contractDigest, revision: 1,
        });
        await expect(db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID },
            select: { pluginCollectionRows: true, pluginCollectionEncodedBytes: true } })).resolves.toEqual(before);
        await assertPluginCollectionUsageTotalsMatchRows(ACCOUNT_ID);
        expect(await db.pluginCollectionGrant.count({ where: { rowDbId: sharedRow.id } })).toBe(1);
        expect(await db.accountChange.findMany({ where: { accountId: recipient.id, kind: 'pluginDomain' } })).toEqual(expect.arrayContaining([
            expect.objectContaining({ hint: expect.objectContaining({ pluginDomain: 'dataCollection',
                contractDigest: target.contractDigest, rowIds: ['retained-live'] }) }),
        ]));
    });

    it("preserves shared E2EE row keys across candidate staging and promotion and refuses an Account-key target", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(NARROWER_TARGET_MANIFEST);
        if (!source || !target) throw new Error('Expected source and target contracts');
        const identities = [ACCOUNT_ID, OTHER_ACCOUNT_ID].map(accountId => ({ accountId, keys: tweetnacl.box.keyPair() }));
        for (const identity of identities) await db.account.create({ data: { id: identity.accountId,
            encryptionMode: 'e2ee', ...createSignedAccountContentBinding(identity.keys.publicKey) } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: NARROWER_TARGET_MANIFEST, contracts: [target] });
        const row = await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: 'shared-candidate' });
        const dataKey = tweetnacl.randomBytes(32);
        const ciphertext = sealPluginCollectionPrivatePayloadV1({ resourceDataKey: dataKey,
            sealedFor: { ownerAccountId: ACCOUNT_ID, pluginId: source.pluginId, collectionId: source.collectionId, rowId: 'shared-candidate' }, payload: {}, randomBytes: tweetnacl.randomBytes });
        const content = { t: 'encrypted' as const, c: ciphertext, k: 'collection' as const };
        await db.pluginCollectionRow.update({ where: { id: row.id }, data: { contentEnvelope: content } });
        await db.pluginCollectionGrant.create({ data: { principalKind: 'account', rowDbId: row.id, accountId: OTHER_ACCOUNT_ID,
            accessLevel: 'view', createdByAccountId: ACCOUNT_ID } });
        for (const identity of identities) await db.pluginCollectionKeyEnvelope.create({ data: { rowDbId: row.id,
            recipientAccountId: identity.accountId, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(identity.keys.publicKey),
            encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'collection', suite: 'legacy', dataKey, recipientPublicKey: identity.keys.publicKey, randomBytes: tweetnacl.randomBytes }) } });
        await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: ACCOUNT_ID }));
        const before = await db.pluginCollectionKeyEnvelope.findMany({ where: { rowDbId: row.id }, orderBy: { recipientAccountId: 'asc' } });
        await db.account.update({ where: { id: ACCOUNT_ID }, data: { accountScopedWriteV2At: new Date() } });
        const binding = { source, target, candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${'a'.repeat(64)}` } } as const;
        const page = await pagePluginCollectionCandidatePreparationSource({ accountId: ACCOUNT_ID, request: { binding, limit: 10 } });
        const ownerEnvelope = before.find(envelope => envelope.recipientAccountId === ACCOUNT_ID)!;
        expect(page.rows).toEqual([expect.objectContaining({ rowId: 'shared-candidate', content,
            encryptedDataKey: privacyKit.encodeBase64(ownerEnvelope.encryptedDataKey) })]);
        const projection = { id: 'shared-candidate', status: 'closed', title: 'Promoted encrypted row' };
        await expect(stagePluginCollectionCandidatePreparation({ accountId: ACCOUNT_ID, request: { binding, items: [{
            source: { rowId: 'shared-candidate', revision: 1 }, target: { content: { t: 'encrypted', c: ciphertext }, projection },
        }] } })).rejects.toMatchObject({ code: 'collection_candidate_preparation_content_mode_mismatch' });
        await expect(stagePluginCollectionCandidatePreparation({ accountId: ACCOUNT_ID, request: { binding, items: [{
            source: { rowId: 'shared-candidate', revision: 1 }, target: { content, projection },
        }] } })).resolves.toEqual({ results: [{ status: 'staged' }] });
        const currentIntent = await db.accountPluginIntent.findUniqueOrThrow({ where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } } });
        await inTx(tx => promotePluginCollectionCandidatePreparationInTx({ tx, accountId: ACCOUNT_ID, pluginId: PLUGIN_ID,
            currentIntent, targetReleaseVersion: TARGET_VERSION, targetContracts: [target] }));
        const promoted = await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: row.id } });
        expect(promoted).toMatchObject({ revision: 2, contractDigest: target.contractDigest, contentEnvelope: content });
        const after = await db.pluginCollectionKeyEnvelope.findMany({ where: { rowDbId: row.id }, orderBy: { recipientAccountId: 'asc' } });
        expect(after).toEqual(before);
        for (const identity of identities) {
            const envelope = after.find(value => value.recipientAccountId === identity.accountId)!;
            const opened = openEncryptedDataKeyEnvelopeV1({ envelope: envelope.encryptedDataKey, recipientSecretKeyOrSeed: identity.keys.secretKey });
            expect(opened).toEqual(dataKey);
            expect(openPluginCollectionPrivatePayloadV1({ material: { type: 'dataKey', machineKey: opened! }, ciphertext })).toEqual({});
        }
        expect(await db.pluginCollectionGrant.count({ where: { rowDbId: row.id } })).toBe(1);
        expect(await db.accountChange.findMany({ where: { accountId: OTHER_ACCOUNT_ID, kind: 'pluginDomain' } })).toEqual(expect.arrayContaining([
            expect.objectContaining({ hint: expect.objectContaining({ rowIds: ['shared-candidate'], revision: 2 }) }),
        ]));
        await assertPluginCollectionUsageTotalsMatchRows(ACCOUNT_ID);
    });

    it("reconciles an Account-keyed Collection stage retained across the write switch", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(NARROWER_TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        await db.account.create({ data: {
            id: ACCOUNT_ID, encryptionMode: "e2ee", ...createSignedAccountContentBinding(),
        } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: NARROWER_TARGET_MANIFEST, contracts: [target] });
        const rowId = "retained-stage";
        const row = await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId });
        const material = { type: "dataKey" as const, machineKey: tweetnacl.randomBytes(32), contentRoot: tweetnacl.randomBytes(32) };
        const seal = (accountScopedWriteV2At: number | null) => ({
            t: "encrypted" as const,
            c: sealPluginCollectionPrivatePayloadV1({
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At }),
                material, payload: {}, randomBytes: tweetnacl.randomBytes,
            }),
        });
        const sourceContent = seal(null);
        await db.pluginCollectionRow.update({ where: { id: row.id }, data: { contentEnvelope: sourceContent } });
        await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: ACCOUNT_ID }));
        const binding = { source, target, candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"a".repeat(64)}` } } as const;
        const stage = (content: ReturnType<typeof seal>) => stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID, request: { binding, items: [{
                source: { rowId, revision: 1 },
                target: { content, projection: { id: rowId, status: "closed", title: "Replacement" } },
            }] },
        });
        await expect(stage(seal(null))).resolves.toEqual({ results: [{ status: "staged" }] });
        const switchedAt = new Date();
        await db.account.update({ where: { id: ACCOUNT_ID }, data: { accountScopedWriteV2At: switchedAt } });
        const currentIntent = await db.accountPluginIntent.findUniqueOrThrow({ where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } } });
        const promote = () => inTx(tx => promotePluginCollectionCandidatePreparationInTx({
            tx, accountId: ACCOUNT_ID, pluginId: PLUGIN_ID, currentIntent, targetReleaseVersion: TARGET_VERSION, targetContracts: [target],
        }));
        await expect(promote()).rejects.toMatchObject({ code: "collection_writer_contract_not_ready" });
        await expect(stage(seal(null))).rejects.toMatchObject({ code: "collection_candidate_preparation_content_mode_mismatch" });
        await expect(pagePluginCollectionCandidatePreparationSource({ accountId: ACCOUNT_ID, request: { binding, limit: 10 } }))
            .resolves.toMatchObject({ rows: [{ rowId, content: sourceContent, alreadyStaged: false }] });
        const current = seal(switchedAt.getTime());
        await expect(stage(current)).resolves.toEqual({ results: [{ status: "staged" }] });
        await expect(promote()).resolves.toMatchObject({ contracts: [{ ref: target }], promoted: true });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({ where: { id: row.id } }))
            .resolves.toMatchObject({ revision: 2, contentEnvelope: current });
    });

    it("counts the resulting layout when staged targets replace live rows at the Account quota", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        harness.resetEnv({
            HAPPIER_COLLECTION_MAX_ACCOUNT_ROWS: "2",
            HAPPIER_COLLECTION_MAX_BATCH_ROWS: "1",
        });
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: TARGET_MANIFEST, contracts: [target] });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-1" });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-2" });
        const binding = {
            source,
            target,
            candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"c".repeat(64)}` },
        } as const;

        const stage = (rowId: string) => stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [{
                    source: { rowId, revision: 1 },
                    target: {
                        content: { t: "plain", v: {} },
                        projection: { id: rowId, status: "open", title: "Target" },
                    },
                }],
            },
        });
        harness.resetEnv({ HAPPIER_COLLECTION_MAX_ACCOUNT_ROWS: "1", HAPPIER_COLLECTION_MAX_BATCH_ROWS: "1" });
        await expect(stage("task-1")).rejects.toMatchObject({
            code: "collection_quota_incompatible",
            dimension: "maxRows",
            effectiveMaximum: 1,
        });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
        harness.resetEnv({ HAPPIER_COLLECTION_MAX_ACCOUNT_ROWS: "2", HAPPIER_COLLECTION_MAX_BATCH_ROWS: "1" });
        await expect(stage("task-1")).resolves.toEqual({ results: [{ status: "staged" }] });
        await expect(stage("task-2")).resolves.toEqual({ results: [{ status: "staged" }] });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(2);
    });

    it("scans every live quota row through bounded compact activation pages", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        if (!source) throw new Error("Expected source contract.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        // More live rows than one page sized from the deployment row-byte
        // ceiling, so a census that stopped paging would be visible here.
        const seededRowIds = Array.from({ length: 40 }, (_, index) => `task-${String(index).padStart(3, "0")}`);
        for (const rowId of seededRowIds) {
            await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId });
        }

        await expect(inTx(async (tx) => {
            const requestedPageSizes: unknown[] = [];
            const rows = new Proxy(tx.pluginCollectionRow, {
                get(target, property, receiver) {
                    if (property !== "findMany") return Reflect.get(target, property, receiver);
                    const findMany = Reflect.get(target, property, target);
                    if (typeof findMany !== "function") {
                        throw new Error("Expected the Collection row delegate to expose findMany.");
                    }
                    return async (...args: unknown[]) => {
                        const request = args[0];
                        requestedPageSizes.push(
                            request && typeof request === "object" && "take" in request
                                ? (request as Readonly<{ take?: unknown }>).take
                                : undefined,
                        );
                        return await Reflect.apply(findMany, target, args);
                    };
                },
            });
            const boundedTx = new Proxy(tx, {
                get(target, property, receiver) {
                    if (property === "pluginCollectionRow") return rows;
                    return Reflect.get(target, property, receiver);
                },
            });
            const usage = await readPluginCollectionAccountActivationUsageInTx({
                tx: boundedTx,
                accountId: ACCOUNT_ID,
                deployment: readPluginsFeatureEnv(process.env).collectionLimits,
            });
            const collection = usage.collections.get(`${PLUGIN_ID}\u0000${COLLECTION_ID}`);
            return {
                rows: usage.rows,
                collectionRows: collection?.rows,
                retainsRowSizeMap: collection !== undefined && "rowEncodedBytesByRowId" in collection,
                // The first page is sized from the 512 KiB row ceiling, so 40
                // rows cannot arrive in one unbounded read.
                pages: requestedPageSizes.length,
                firstPageBounded: typeof requestedPageSizes[0] === "number" && requestedPageSizes[0] <= 64,
                everyPageBounded: requestedPageSizes.every((take) => typeof take === "number" && take >= 1),
            };
        })).resolves.toEqual({
            rows: 40,
            collectionRows: 40,
            retainsRowSizeMap: false,
            pages: 2,
            firstPageBounded: true,
            everyPageBounded: true,
        });
    });

    it("rejects an over-limit candidate stage batch before inserting any target", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        harness.resetEnv({ HAPPIER_COLLECTION_MAX_BATCH_ROWS: "1" });
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: TARGET_MANIFEST, contracts: [target] });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-1" });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-2" });
        const binding = {
            source,
            target,
            candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"f".repeat(64)}` },
        } as const;

        await expect(stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [
                    {
                        source: { rowId: "task-1", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-1", status: "open", title: "First target" },
                        },
                    },
                    {
                        source: { rowId: "task-2", revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: { id: "task-2", status: "open", title: "Second target" },
                        },
                    },
                ],
            },
        })).rejects.toMatchObject({
            code: "collection_quota_incompatible",
            dimension: "maxBatchRows",
            effectiveMaximum: 1,
        });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
    });

    it("lets a compatible reader delete a live row and its stage while the layout is over quota", async () => {
        const { target, service } = await prepareAvailabilityPromotionFixture();
        const selection = {
            pluginId: PLUGIN_ID, desiredVersion: TARGET_VERSION, enabled: true,
            offlineUiHosting: "disabled", writableCollections: [target], expectedRevision: "0",
        } as const;
        const request = { pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, readerContext: target, rowId: "task-b" };
        const row = await getPluginCollection({ accountId: ACCOUNT_ID, request });
        expect(row.row).toMatchObject({ revision: 1 });
        harness.resetEnv({ HAPPIER_COLLECTION_MAX_ACCOUNT_ROWS: "1", HAPPIER_COLLECTION_MAX_BATCH_ROWS: "1" });
        await expect(service.setIntent({ accountId: ACCOUNT_ID, input: selection }))
            .rejects.toMatchObject({ code: "collection_quota_incompatible" });

        const deleteAt = (expectedRevision: number, contractDigest = target.contractDigest) => mutatePluginCollection({
            accountId: ACCOUNT_ID,
            authentication,
            request: {
                pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
                writerContext: { schemaVersion: target.schemaVersion, contractDigest },
                operations: [{ kind: "delete", rowId: "task-b", expectedRevision }],
            },
        });
        await expect(deleteAt(1, "0".repeat(target.contractDigest.length))).rejects.toMatchObject({
            code: "collection_writer_contract_unavailable",
        });
        await expect(deleteAt(2)).resolves.toMatchObject({ status: "conflict" });
        await expect(deleteAt(1)).resolves.toMatchObject({
            status: "updated", results: [{ rowId: "task-b", revision: 2, deleted: true }],
        });
        await expect(getPluginCollection({ accountId: ACCOUNT_ID, request })).resolves.toMatchObject({ row: null });
        await expect(db.pluginCollectionCandidatePreparationStage.findMany({
            where: { accountId: ACCOUNT_ID }, select: { rowId: true },
        })).resolves.toEqual([{ rowId: "task-a" }]);
        await expect(service.setIntent({ accountId: ACCOUNT_ID, input: selection }))
            .resolves.toMatchObject({ intent: { writableCollections: [target] } });
    });

    it("retires an exact stage when the canonical source writer advances its revision", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        const [target] = await materialize(TARGET_MANIFEST);
        if (!source || !target) throw new Error("Expected source and target contracts.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        const sourceContract = await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({ accountId: ACCOUNT_ID, version: SOURCE_VERSION, manifest: SOURCE_MANIFEST, contracts: [source] });
        await seedRelease({ accountId: ACCOUNT_ID, version: TARGET_VERSION, manifest: TARGET_MANIFEST, contracts: [target] });
        await seedLiveSourceRow({ accountId: ACCOUNT_ID, contract: { ...sourceContract, ...source }, rowId: "task-1" });
        const binding = {
            source,
            target,
            candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"d".repeat(64)}` },
        } as const;
        await stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [{
                    source: { rowId: "task-1", revision: 1 },
                    target: {
                        content: { t: "plain", v: {} },
                        projection: { id: "task-1", status: "open", title: "Prepared target" },
                    },
                }],
            },
        });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);

        await mutatePluginCollection({
            accountId: ACCOUNT_ID,
            authentication,
            request: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                writerContext: {
                    schemaVersion: source.schemaVersion,
                    contractDigest: source.contractDigest,
                },
                operations: [{
                    kind: "put",
                    rowId: "task-1",
                    expectedRevision: 1,
                    content: { t: "plain", v: {} },
                    projection: { id: "task-1", status: "closed", title: "Current source" },
                }],
            },
        });
        await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
    });

    it("requires a copy of every row before promotion, whichever build staged it", async () => {
        const { source, target, service } = await prepareAvailabilityPromotionFixture();

        await db.pluginCollectionCandidatePreparationStage.deleteMany({
            where: { accountId: ACCOUNT_ID, rowId: "task-b" },
        });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "0",
            },
        })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });

        await stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding: {
                    source,
                    target,
                    candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"b".repeat(64)}` },
                },
                items: ["task-a", "task-b"].map((rowId) => ({
                    source: { rowId, revision: 1 },
                    target: {
                        content: { t: "plain", v: {} },
                        projection: { id: rowId, status: "open", title: `Second ${rowId}` },
                    },
                })),
            },
        });
        await stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding: {
                    source,
                    target,
                    candidate: { releaseVersion: TARGET_VERSION, artifactDigest: `sha256:${"a".repeat(64)}` },
                },
                items: [{
                    source: { rowId: "task-b", revision: 1 },
                    target: {
                        content: { t: "plain", v: {} },
                        projection: { id: "task-b", status: "open", title: "Target B" },
                    },
                }],
            },
        });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "0",
            },
        })).resolves.toMatchObject({ intent: { desiredVersion: TARGET_VERSION, writableCollections: [target] } });
    });

    it("materializes validated rows, indexes, and relations before Availability publishes the target intent", async () => {
        const { target, service } = await prepareAvailabilityPromotionFixture();

        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "0",
            },
        })).resolves.toMatchObject({
            intent: {
                desiredVersion: TARGET_VERSION,
                writableCollections: [target],
                revision: "1",
            },
        });
        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: {
                rowId: true,
                schemaVersion: true,
                revision: true,
                contractDigest: true,
                projections: {
                    orderBy: { fieldId: "asc" },
                    select: { fieldId: true, typedEncodedValue: true, rowRevision: true },
                },
            },
        })).resolves.toEqual([
            {
                rowId: "task-a",
                schemaVersion: 2,
                revision: 2,
                contractDigest: target.contractDigest,
                projections: [
                    { fieldId: "id", typedEncodedValue: "\"task-a\"", rowRevision: 2 },
                    { fieldId: "status", typedEncodedValue: "\"open\"", rowRevision: 2 },
                    { fieldId: "title", typedEncodedValue: "\"Target A\"", rowRevision: 2 },
                ],
            },
            {
                rowId: "task-b",
                schemaVersion: 2,
                revision: 2,
                contractDigest: target.contractDigest,
                projections: [
                    { fieldId: "id", typedEncodedValue: "\"task-b\"", rowRevision: 2 },
                    { fieldId: "status", typedEncodedValue: "\"open\"", rowRevision: 2 },
                    { fieldId: "title", typedEncodedValue: "\"Target B\"", rowRevision: 2 },
                ],
            },
        ]);
        const indexState = await db.pluginCollectionIndexState.findFirstOrThrow({
            where: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                indexId: "by-status",
                contractDigest: target.contractDigest,
            },
            select: { id: true, indexedThroughRevision: true },
        });
        expect(indexState.indexedThroughRevision).toBe(2);
        await expect(db.pluginCollectionIndexEntry.findMany({
            where: { indexStateId: indexState.id },
            orderBy: { rowId: "asc" },
            select: { rowId: true, rowRevision: true },
        })).resolves.toEqual([
            { rowId: "task-a", rowRevision: 2 },
            { rowId: "task-b", rowRevision: 2 },
        ]);
        await expect(db.pluginCollectionRelation.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, relationId: "retired-source-edge" },
            select: { deletedAt: true },
        })).resolves.toMatchObject({ deletedAt: expect.any(Date) });
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(0);
        const hint = {
            pluginDomain: "dataCollection" as const,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            contractDigest: target.contractDigest,
            revision: 2,
            full: true as const,
        };
        await expect(db.accountChange.findMany({
            where: { accountId: ACCOUNT_ID },
            select: { entityId: true, hint: true },
        })).resolves.toContainEqual({
            entityId: buildPluginDomainAccountChangeEntityId(hint),
            hint,
        });
        await expect(db.accountChange.count({
            where: {
                accountId: ACCOUNT_ID,
                kind: "pluginDomain",
                entityId: buildPluginDomainAccountChangeEntityId(hint),
            },
        })).resolves.toBe(1);
    });

    it("promotes a cross-page unique-relation swap atomically with one-row DB pages", async () => {
        const { target, service } = await prepareAvailabilityPromotionFixture({
            targetManifest: TARGET_MANIFEST_WITH_UNIQUE_RELATION,
            targetTitles: ["task-b", "task-a"],
        });
        harness.resetEnv({ HAPPIER_COLLECTION_MAX_BATCH_ROWS: "1" });

        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "0",
            },
        })).resolves.toMatchObject({ intent: { desiredVersion: TARGET_VERSION, revision: "1" } });

        await expect(db.pluginCollectionRelation.findMany({
            where: { accountId: ACCOUNT_ID, relationId: "required-related-task", deletedAt: null },
            orderBy: { sourceRowId: "asc" },
            select: { sourceRowId: true, targetRowId: true, sourceRevision: true },
        })).resolves.toEqual([
            { sourceRowId: "task-a", targetRowId: "task-b", sourceRevision: 2 },
            { sourceRowId: "task-b", targetRowId: "task-a", sourceRevision: 2 },
        ]);
    });

    it("rejects cross-page unique-relation duplicates and rolls back with one-row DB pages", async () => {
        const { source, target, service } = await prepareAvailabilityPromotionFixture({
            targetManifest: TARGET_MANIFEST_WITH_UNIQUE_RELATION,
            targetTitles: ["task-a", "task-a"],
        });
        harness.resetEnv({ HAPPIER_COLLECTION_MAX_BATCH_ROWS: "1" });

        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "0",
            },
        })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });

        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: { schemaVersion: true, revision: true, contractDigest: true },
        })).resolves.toEqual([
            { schemaVersion: source.schemaVersion, revision: 1, contractDigest: source.contractDigest },
            { schemaVersion: source.schemaVersion, revision: 1, contractDigest: source.contractDigest },
        ]);
        await expect(db.pluginCollectionRelation.findMany({
            where: { accountId: ACCOUNT_ID, relationId: "required-related-task", deletedAt: null },
        })).resolves.toEqual([]);
        await expect(db.pluginCollectionRelation.count({
            where: { accountId: ACCOUNT_ID, relationId: "retired-source-edge", deletedAt: null },
        })).resolves.toBe(1);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(2);
        await expect(db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: { desiredVersion: true, revision: true },
        })).resolves.toEqual({ desiredVersion: SOURCE_VERSION, revision: BigInt(0) });
    });

    it("pages every promoted row by recency for its owner and grantee", async () => {
        const rowIds = ["task-a", "task-b", "task-c"];
        const { target, service } = await prepareAvailabilityPromotionFixture({ rowIds });
        const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
        const rows = await db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            select: { id: true },
        });
        await db.pluginCollectionGrant.createMany({
            data: rows.map(row => ({
                rowDbId: row.id, principalKind: "account", accountId: recipient.id,
                accessLevel: "view", createdByAccountId: ACCOUNT_ID,
            })),
        });
        await service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID, desiredVersion: TARGET_VERSION, enabled: true,
                offlineUiHosting: "disabled", writableCollections: [target], expectedRevision: "0",
            },
        });

        const request = { pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, readerContext: target };
        const selection = { order: "desc", limit: 1 } as const;
        const readers = {
            owner: async (cursor?: string) => {
                const page = await queryPluginCollection({ accountId: ACCOUNT_ID, request: {
                    ...request, ...selection, prefix: [], indexId: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, cursor,
                } });
                return { rows: page.rows, nextCursor: page.nextCursor };
            },
            grantee: async (cursor?: string) => {
                const page = await listSharedCollectionResources(recipient.id, {
                    ...request, query: { ...selection, prefix: [], index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, cursor },
                });
                return { rows: page.resources.map(resource => resource.row), nextCursor: page.nextCursor };
            },
        };
        for (const [reader, pageFor] of Object.entries(readers)) {
            const seen: string[] = [];
            let cursor: string | undefined;
            for (let pageIndex = 0; pageIndex < rowIds.length; pageIndex++) {
                const page = await pageFor(cursor);
                expect.soft(page.rows, reader).toEqual([expect.objectContaining({ revision: 2 })]);
                seen.push(...page.rows.map(row => row.rowId));
                cursor = page.nextCursor ?? undefined;
                if (!cursor) break;
            }
            expect.soft(seen.sort(), reader).toEqual(rowIds);
            expect.soft(cursor, reader).toBeUndefined();
        }
        const timestamps = await db.$queryRaw<Array<{ rowType: string; projectionType: string; sameInstant: bigint }>>`
            SELECT typeof(r."updatedAt") AS "rowType", typeof(p."updatedAt") AS "projectionType",
                r."updatedAt" = p."updatedAt" AS "sameInstant"
            FROM "PluginCollectionRow" r JOIN "PluginCollectionProjection" p ON p."rowDbId" = r.id
            WHERE r."accountId" = ${ACCOUNT_ID}
        `;
        expect(timestamps).toEqual(Array.from({ length: 9 }, () => ({
            rowType: "integer", projectionType: "integer", sameInstant: 1n,
        })));
    });

    it.each([5, 151])("promotes %i staged rows without repeating reads or writes per source page", async (rowCount) => {
        const rowIds = Array.from({ length: rowCount }, (_, index) => `task-${index}`);
        const { target } = await prepareAvailabilityPromotionFixture({ rowIds });
        // The staging request's batch maximum must not multiply work in the final switch.
        harness.resetEnv({ HAPPIER_COLLECTION_MAX_BATCH_ROWS: "1" });
        const currentIntent = await db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: {
                pluginId: true,
                desiredVersion: true,
                enabled: true,
                offlineUiHosting: true,
                writableCollections: true,
                revision: true,
            },
        });
        const statements = { sourceReads: 0, stageReads: 0, rowUpdates: 0, stageRetirements: 0 };
        const stopObserving = observeSqliteRequests({ before: ({ model, action, rawSql }) => {
            if (model === "PluginCollectionRow" && action === "findMany") statements.sourceReads++;
            if (model === "PluginCollectionCandidatePreparationStage" && action === "findMany") statements.stageReads++;
            if (rawSql?.includes('UPDATE "PluginCollectionRow"')) statements.rowUpdates++;
            if (model === "PluginCollectionCandidatePreparationStage" && action === "deleteMany") statements.stageRetirements++;
        } });
        try {
            await inTx(tx => promotePluginCollectionCandidatePreparationInTx({
                tx,
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                currentIntent,
                targetReleaseVersion: TARGET_VERSION,
                targetContracts: [target],
            }));
        } finally {
            stopObserving();
        }
        await expect(db.pluginCollectionRow.count({
            where: { accountId: ACCOUNT_ID, schemaVersion: target.schemaVersion, revision: 2 },
        })).resolves.toBe(rowCount);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(0);
        await assertPluginCollectionUsageTotalsMatchRows(ACCOUNT_ID);
        // Read the source payload once, then verify the target index and resolve its sharing audience.
        expect(statements).toEqual({ sourceReads: 3, stageReads: 1, rowUpdates: 1, stageRetirements: 1 });
    });

    it("keeps a target index building until every promoted row has an index entry", async () => {
        const { target, service } = await prepareAvailabilityPromotionFixture();

        await db.$executeRawUnsafe(`
            CREATE TRIGGER candidate_promotion_target_index_requires_building
            BEFORE INSERT ON "PluginCollectionIndexEntry"
            WHEN COALESCE((
                SELECT "buildState"
                FROM "PluginCollectionIndexState"
                WHERE "id" = NEW."indexStateId"
            ), '') <> 'building'
            BEGIN
                SELECT RAISE(ABORT, 'target index entry requires a building state');
            END
        `);
        await db.$executeRawUnsafe(`
            CREATE TRIGGER candidate_promotion_target_index_requires_complete_entries
            BEFORE UPDATE OF "buildState" ON "PluginCollectionIndexState"
            WHEN OLD."buildState" = 'building'
                AND NEW."buildState" = 'ready'
                AND (
                    SELECT COUNT(*)
                    FROM "PluginCollectionIndexEntry"
                    WHERE "indexStateId" = NEW."id"
                ) <> (
                    SELECT COUNT(*)
                    FROM "PluginCollectionRow"
                    WHERE "accountId" = NEW."accountId"
                        AND "pluginId" = NEW."pluginId"
                        AND "collectionId" = NEW."collectionId"
                        AND "contractId" = NEW."contractId"
                        AND "contractDigest" = NEW."contractDigest"
                        AND "deletedAt" IS NULL
                )
            BEGIN
                SELECT RAISE(ABORT, 'target index became ready before all entries existed');
            END
        `);
        try {
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: TARGET_VERSION,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [target],
                    expectedRevision: "0",
                },
            })).resolves.toMatchObject({ intent: { desiredVersion: TARGET_VERSION, revision: "1" } });
        } finally {
            await db.$executeRawUnsafe(
                "DROP TRIGGER IF EXISTS candidate_promotion_target_index_requires_building",
            );
            await db.$executeRawUnsafe(
                "DROP TRIGGER IF EXISTS candidate_promotion_target_index_requires_complete_entries",
            );
        }

        await expect(db.pluginCollectionIndexState.findFirstOrThrow({
            where: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                indexId: "by-status",
                contractDigest: target.contractDigest,
            },
            select: { buildState: true, indexedThroughRevision: true },
        })).resolves.toEqual({ buildState: "ready", indexedThroughRevision: 2 });
    });

    it("rolls back promotion when the target index is missing a live row entry", async () => {
        const { source, target, service } = await prepareAvailabilityPromotionFixture();

        await db.$executeRawUnsafe(`
            CREATE TRIGGER candidate_promotion_missing_target_index_entry
            BEFORE INSERT ON "PluginCollectionIndexEntry"
            WHEN NEW."rowId" = 'task-b'
            BEGIN
                SELECT RAISE(IGNORE);
            END
        `);
        try {
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: TARGET_VERSION,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [target],
                    expectedRevision: "0",
                },
            })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });
        } finally {
            await db.$executeRawUnsafe(
                "DROP TRIGGER IF EXISTS candidate_promotion_missing_target_index_entry",
            );
        }

        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: { schemaVersion: true, revision: true, contractDigest: true },
        })).resolves.toEqual([
            { schemaVersion: source.schemaVersion, revision: 1, contractDigest: source.contractDigest },
            { schemaVersion: source.schemaVersion, revision: 1, contractDigest: source.contractDigest },
        ]);
        await expect(db.pluginCollectionIndexState.count({
            where: { accountId: ACCOUNT_ID, contractDigest: target.contractDigest },
        })).resolves.toBe(0);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(2);
        await expect(db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: { desiredVersion: true, revision: true },
        })).resolves.toEqual({ desiredVersion: SOURCE_VERSION, revision: BigInt(0) });
    });

    it("refuses an ordinary target release that omits a current Collection without mutating promotion state", async () => {
        const { service } = await prepareAvailabilityPromotionFixture();
        const [replacement] = await materialize(TARGET_MANIFEST_REPLACING_CURRENT_COLLECTION);
        if (!replacement) throw new Error("Expected replacement contract.");
        await db.accountPluginRelease.update({
            where: {
                accountId_pluginId_version: {
                    accountId: ACCOUNT_ID,
                    pluginId: PLUGIN_ID,
                    version: TARGET_VERSION,
                },
            },
            data: {
                normalizedManifest: toPrismaJson(TARGET_MANIFEST_REPLACING_CURRENT_COLLECTION),
                collectionContracts: toPrismaJson([replacement]),
            },
        });
        const readPromotionState = async () => await Promise.all([
            db.pluginCollectionRow.findMany({
                where: { accountId: ACCOUNT_ID },
                orderBy: { id: "asc" },
                select: { id: true, schemaVersion: true, revision: true, contractDigest: true },
            }),
            db.pluginCollectionCandidatePreparationStage.findMany({
                where: { accountId: ACCOUNT_ID },
                orderBy: { id: "asc" },
                select: { id: true, sourceRowDbId: true, sourceRevision: true, candidateIdentity: true },
            }),
            db.pluginCollectionIndexState.findMany({
                where: { accountId: ACCOUNT_ID },
                orderBy: { id: "asc" },
                select: { id: true, contractDigest: true, indexedThroughRevision: true },
            }),
            db.accountPluginIntent.findUniqueOrThrow({
                where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
                select: { desiredVersion: true, writableCollections: true, revision: true },
            }),
            db.accountChange.findMany({
                where: { accountId: ACCOUNT_ID },
                orderBy: [{ kind: "asc" }, { entityId: "asc" }],
                select: { kind: true, entityId: true, cursor: true, hint: true },
            }),
            db.account.findUniqueOrThrow({
                where: { id: ACCOUNT_ID },
                select: { seq: true },
            }),
        ]);
        const stateBefore = await readPromotionState();

        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [replacement],
                expectedRevision: "0",
            },
        })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });

        await expect(readPromotionState()).resolves.toEqual(stateBefore);
    });

    it("uses the maximum committed target revision in its Collection reread hint", async () => {
        const { target, service } = await prepareAvailabilityPromotionFixture({
            sourceRevisions: [1, 7],
        });

        let rowAggregates = 0;
        const stopObserving = observeSqliteRequests({ before: ({ model, action }) => {
            if (model === "PluginCollectionRow" && action === "aggregate") rowAggregates++;
        } });
        try {
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: TARGET_VERSION,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [target],
                    expectedRevision: "0",
                },
            })).resolves.toMatchObject({ intent: { desiredVersion: TARGET_VERSION, revision: "1" } });
        } finally {
            stopObserving();
        }
        const hint = {
            pluginDomain: "dataCollection" as const,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            contractDigest: target.contractDigest,
            revision: 8,
            full: true as const,
        };
        await expect(db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: ACCOUNT_ID,
                    kind: "pluginDomain",
                    entityId: buildPluginDomainAccountChangeEntityId(hint),
                },
            },
            select: { hint: true },
        })).resolves.toEqual({ hint });
        // Prisma's aggregate action also carries the initial live-row count.
        expect(rowAggregates).toBe(1);
    });

    it("refuses an ordinary target release that omits a current Collection even with zero live rows", async () => {
        const [source] = await materialize(SOURCE_MANIFEST);
        if (!source) throw new Error("Expected source contract.");
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        await seedCurrentSource({ accountId: ACCOUNT_ID, source, enabled: true });
        await seedRelease({
            accountId: ACCOUNT_ID,
            version: SOURCE_VERSION,
            manifest: SOURCE_MANIFEST,
            contracts: [source],
        });
        await seedRelease({
            accountId: ACCOUNT_ID,
            version: TARGET_VERSION,
            manifest: TARGET_MANIFEST_OMITTING_CURRENT_COLLECTION,
            contracts: [],
        });

        await expect(availabilityOperations().setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [],
                expectedRevision: "0",
            },
        })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });

        await expect(db.pluginCollectionRow.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(0);
        await expect(db.pluginCollectionIndexState.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
        await expect(db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: { desiredVersion: true, writableCollections: true, revision: true },
        })).resolves.toEqual({
            desiredVersion: SOURCE_VERSION,
            writableCollections: [source],
            revision: BigInt(0),
        });
        await expect(db.accountChange.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
        await expect(db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        })).resolves.toEqual({ seq: 0 });
    });

    it("promotes one deployment-maximal SQLite candidate batch setwise", async () => {
        const maximumBatchRows = readPluginsFeatureEnv(process.env).collectionLimits.maxBatchRows;
        const rowIds = Array.from({ length: maximumBatchRows }, (_, index) => `task-${index}`);
        const { target, service } = await prepareAvailabilityPromotionFixture({ rowIds, targetManifest: {
            ...TARGET_MANIFEST_WITH_INDEX,
            contributes: { accountCollections: [{
                ...TARGET_MANIFEST_WITH_INDEX.contributes.accountCollections[0],
                quota: { maxRowsByIndexPrefix: [{ indexId: "by-status", prefix: ["open"], maxRows: maximumBatchRows }] },
            }] },
        } });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: TARGET_VERSION,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [target],
                expectedRevision: "0",
            },
        })).resolves.toMatchObject({ intent: { desiredVersion: TARGET_VERSION, revision: "1" } });
        await expect(db.pluginCollectionRow.count({
            where: { accountId: ACCOUNT_ID, schemaVersion: target.schemaVersion, revision: 2 },
        })).resolves.toBe(maximumBatchRows);
        const indexState = await db.pluginCollectionIndexState.findFirstOrThrow({
            where: {
                accountId: ACCOUNT_ID,
                indexId: "by-status",
                contractDigest: target.contractDigest,
            },
            select: { id: true, indexedThroughRevision: true },
        });
        expect(indexState.indexedThroughRevision).toBe(2);
        await expect(db.pluginCollectionIndexEntry.count({
            where: { indexStateId: indexState.id, rowRevision: 2 },
        })).resolves.toBe(maximumBatchRows);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(0);
        await assertPluginCollectionUsageTotalsMatchRows(ACCOUNT_ID);
    });

    it("rolls back one deployment-maximal SQLite promotion when stage retirement fails late", async () => {
        const maximumBatchRows = readPluginsFeatureEnv(process.env).collectionLimits.maxBatchRows;
        const rowIds = Array.from({ length: maximumBatchRows }, (_, index) => `task-${index}`);
        const { source, target, service } = await prepareAvailabilityPromotionFixture({ rowIds });

        await db.$executeRawUnsafe(`
            CREATE TRIGGER candidate_preparation_maximum_late_retirement_failure
            BEFORE DELETE ON "PluginCollectionCandidatePreparationStage"
            BEGIN
                SELECT RAISE(ABORT, 'late maximal candidate promotion failure');
            END
        `);
        try {
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: TARGET_VERSION,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [target],
                    expectedRevision: "0",
                },
            })).rejects.toThrow(/pluginCollectionCandidatePreparationStage\.deleteMany/);
        } finally {
            await db.$executeRawUnsafe(
                "DROP TRIGGER IF EXISTS candidate_preparation_maximum_late_retirement_failure",
            );
        }

        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: { schemaVersion: true, revision: true, contractDigest: true },
        })).resolves.toEqual(rowIds.map(() => ({
            schemaVersion: source.schemaVersion,
            revision: 1,
            contractDigest: source.contractDigest,
        })));
        await expect(db.pluginCollectionProjection.count({
            where: { accountId: ACCOUNT_ID, rowRevision: 2 },
        })).resolves.toBe(0);
        await assertPluginCollectionUsageTotalsMatchRows(ACCOUNT_ID);
        await expect(db.pluginCollectionIndexState.count({
            where: { accountId: ACCOUNT_ID, contractDigest: target.contractDigest },
        })).resolves.toBe(0);
        await expect(db.pluginCollectionRelation.count({
            where: { accountId: ACCOUNT_ID, relationId: "retired-source-edge", deletedAt: null },
        })).resolves.toBe(1);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(maximumBatchRows);
        await expect(db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: { desiredVersion: true, revision: true },
        })).resolves.toEqual({ desiredVersion: SOURCE_VERSION, revision: BigInt(0) });
    });

    it("rejects a partial setwise row CAS before Availability can publish the target intent", async () => {
        const { source, target, service } = await prepareAvailabilityPromotionFixture();

        await db.$executeRawUnsafe(`
            CREATE TRIGGER candidate_promotion_partial_row_cas
            BEFORE UPDATE ON "PluginCollectionRow"
            WHEN NEW."schemaVersion" = ${target.schemaVersion} AND OLD."rowId" = 'task-b'
            BEGIN
                SELECT RAISE(IGNORE);
            END
        `);
        try {
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: TARGET_VERSION,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [target],
                    expectedRevision: "0",
                },
            })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER IF EXISTS candidate_promotion_partial_row_cas");
        }

        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: { schemaVersion: true, revision: true, contractDigest: true },
        })).resolves.toEqual([
            { schemaVersion: source.schemaVersion, revision: 1, contractDigest: source.contractDigest },
            { schemaVersion: source.schemaVersion, revision: 1, contractDigest: source.contractDigest },
        ]);
        await expect(db.pluginCollectionProjection.count({
            where: { accountId: ACCOUNT_ID, rowRevision: 2 },
        })).resolves.toBe(0);
        await expect(db.pluginCollectionIndexState.count({
            where: { accountId: ACCOUNT_ID, contractDigest: target.contractDigest },
        })).resolves.toBe(0);
        await expect(db.pluginCollectionRelation.count({
            where: { accountId: ACCOUNT_ID, relationId: "retired-source-edge", deletedAt: null },
        })).resolves.toBe(1);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(2);
        await expect(db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: { desiredVersion: true, revision: true },
        })).resolves.toEqual({ desiredVersion: SOURCE_VERSION, revision: BigInt(0) });
    });

    it("validates candidate relations before target derived-state writes", async () => {
        const { target, service } = await prepareAvailabilityPromotionFixture({
            targetManifest: TARGET_MANIFEST_WITH_INDEX_AND_RELATION,
            targetTitles: ["missing-task-a", "missing-task-b"],
        });

        await db.$executeRawUnsafe(`
            CREATE TRIGGER candidate_promotion_relation_preflight
            BEFORE INSERT ON "PluginCollectionIndexState"
            BEGIN
                SELECT RAISE(ABORT, 'target derived state was written before relation validation');
            END
        `);
        try {
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: TARGET_VERSION,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [target],
                    expectedRevision: "0",
                },
            })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER IF EXISTS candidate_promotion_relation_preflight");
        }
        await expect(db.pluginCollectionIndexState.count({
            where: { accountId: ACCOUNT_ID, contractDigest: target.contractDigest },
        })).resolves.toBe(0);
    });

    it("rolls back promoted rows and Collection hints when Availability intent publication fails late", async () => {
        const { target, service } = await prepareAvailabilityPromotionFixture();
        const rowsBefore = await db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: {
                id: true,
                rowId: true,
                schemaVersion: true,
                revision: true,
                contractId: true,
                contractDigest: true,
                contentEnvelope: true,
                deletedAt: true,
            },
        });
        const projectionsBefore = await db.pluginCollectionProjection.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: [{ rowId: "asc" }, { fieldId: "asc" }],
            select: { rowDbId: true, rowId: true, fieldId: true, typedEncodedValue: true, rowRevision: true },
        });
        const indexStatesBefore = await db.pluginCollectionIndexState.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { id: "asc" },
            select: { id: true, indexId: true, contractId: true, contractDigest: true, indexedThroughRevision: true },
        });
        const indexEntriesBefore = await db.pluginCollectionIndexEntry.findMany({
            orderBy: { id: "asc" },
            select: { indexStateId: true, rowId: true, rowRevision: true, encodedSortKey: true },
        });
        const relationsBefore = await db.pluginCollectionRelation.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { id: "asc" },
            select: {
                sourceRowDbId: true,
                relationId: true,
                targetKind: true,
                targetPluginId: true,
                targetCollectionId: true,
                targetRowId: true,
                sourceRevision: true,
                deletedAt: true,
            },
        });
        const stagesBefore = await db.pluginCollectionCandidatePreparationStage.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: { id: true, sourceRowDbId: true, sourceRevision: true, targetProjection: true },
        });
        const intentBefore = await db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: { desiredVersion: true, writableCollections: true, revision: true },
        });
        const accountChangesBefore = await db.accountChange.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: [{ kind: "asc" }, { entityId: "asc" }],
            select: { kind: true, entityId: true, cursor: true, hint: true },
        });
        const accountBefore = await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        });

        await db.$executeRawUnsafe(`
            CREATE TRIGGER candidate_preparation_late_intent_publication_failure
            BEFORE UPDATE ON "AccountPluginIntent"
            WHEN NEW."desiredVersion" = '${TARGET_VERSION}'
            BEGIN
                SELECT RAISE(ABORT, 'late intent publication failure');
            END
        `);
        try {
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: TARGET_VERSION,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [target],
                    expectedRevision: "0",
                },
            })).rejects.toThrow("late intent publication failure");
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER IF EXISTS candidate_preparation_late_intent_publication_failure");
        }

        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: {
                id: true,
                rowId: true,
                schemaVersion: true,
                revision: true,
                contractId: true,
                contractDigest: true,
                contentEnvelope: true,
                deletedAt: true,
            },
        })).resolves.toEqual(rowsBefore);
        await expect(db.pluginCollectionProjection.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: [{ rowId: "asc" }, { fieldId: "asc" }],
            select: { rowDbId: true, rowId: true, fieldId: true, typedEncodedValue: true, rowRevision: true },
        })).resolves.toEqual(projectionsBefore);
        await expect(db.pluginCollectionIndexState.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { id: "asc" },
            select: { id: true, indexId: true, contractId: true, contractDigest: true, indexedThroughRevision: true },
        })).resolves.toEqual(indexStatesBefore);
        await expect(db.pluginCollectionIndexEntry.findMany({
            orderBy: { id: "asc" },
            select: { indexStateId: true, rowId: true, rowRevision: true, encodedSortKey: true },
        })).resolves.toEqual(indexEntriesBefore);
        await expect(db.pluginCollectionRelation.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { id: "asc" },
            select: {
                sourceRowDbId: true,
                relationId: true,
                targetKind: true,
                targetPluginId: true,
                targetCollectionId: true,
                targetRowId: true,
                sourceRevision: true,
                deletedAt: true,
            },
        })).resolves.toEqual(relationsBefore);
        await expect(db.pluginCollectionCandidatePreparationStage.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: { id: true, sourceRowDbId: true, sourceRevision: true, targetProjection: true },
        })).resolves.toEqual(stagesBefore);
        await expect(db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            select: { desiredVersion: true, writableCollections: true, revision: true },
        })).resolves.toEqual(intentBefore);
        await expect(db.accountChange.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: [{ kind: "asc" }, { entityId: "asc" }],
            select: { kind: true, entityId: true, cursor: true, hint: true },
        })).resolves.toEqual(accountChangesBefore);
        await expect(db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        })).resolves.toEqual(accountBefore);
    });
});

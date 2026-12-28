import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION, decodeBase64 } from "@happier-dev/protocol";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/storage/artifactStoredContent";
import type { Prisma } from "@prisma/client";

import { artifactPluginCollectionHostReferenceAdapter } from "@/app/artifacts/artifactHostReference";
import { deleteArtifact } from "@/app/artifacts/artifactWriteService";
import * as privateFiles from "@/storage/blob/files";
import { pluginDataRoutes } from "@/app/api/routes/plugins/data/pluginDataRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import { materializePluginCollectionContractsFromManifestTx } from "./contracts";
import { resolvePluginCollectionHostReferencesForAuthenticationInTx } from "./hostReferenceResolver";

const authentication = createPresentUserSessionAccessAuthentication();
const V3_HEADERS = {
    "x-happier-account-stored-content-protocol": String(
        ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
    ),
} as const;

const MULTI_HOST_RELATION_MANIFEST = {
    schemaVersion: 2,
    id: "example.hostref-batch-test",
    version: "1.0.0",
    displayName: "HostRef batch fixture",
    engines: { happier: "^1.0.0" },
    runtime: { apiVersion: 1 },
    contributes: {
        accountCollections: [{
            id: "items",
            schemaVersion: 1,
            rowIdField: "id",
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    "artifact-id": { type: "string", maxLength: 256 },
                    "machine-id": { type: "string", maxLength: 256 },
                    "connected-account-id": { type: "string", maxLength: 256 },
                },
                required: ["id", "artifact-id", "machine-id", "connected-account-id"],
                additionalProperties: false,
            },
            serverReadable: ["id", "artifact-id", "machine-id", "connected-account-id"],
            indexes: [],
            relations: [
                { id: "artifact", kind: "host", field: "artifact-id", hostKind: "artifact" },
                { id: "machine", kind: "host", field: "machine-id", hostKind: "machine" },
                { id: "connectedAccount", kind: "host", field: "connected-account-id", hostKind: "connectedAccount" },
            ],
        }],
    },
} as const;

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

async function createPlainAccount(id: string): Promise<void> {
    await db.account.create({
        data: {
            id,
            publicKey: null,
            encryptionMode: "plain",
            seq: 0,
        },
    });
}

async function createArtifactRow(accountId: string, id: string): Promise<void> {
    await db.artifact.create({
        data: {
            id,
            accountId,
            header: Buffer.from("{}"),
            body: Buffer.from("{}"),
            dataEncryptionKey: Buffer.from("k"),
        },
    });
}

async function createConnectedAccountRow(accountId: string, id: string): Promise<void> {
    await db.serviceAccountToken.create({
        data: {
            id,
            accountId,
            servicePluginId: "happier.provider.test",
            serviceLocalId: "test",
            qualifiedServiceDigest: "qsd-hostref-test",
            connectedAccountId: `ca-${id}`,
            qualifiedIdentityDigest: `qid-${accountId}-${id}`,
            token: Buffer.from("sealed-token"),
            authenticationModeId: "oauth",
        },
    });
}

async function countSqliteModelRequests<T>(run: () => Promise<T>): Promise<{
    result: T;
    byModel: ReadonlyMap<string, number>;
}> {
    const byModel = new Map<string, number>();
    const stop = observeSqliteRequests({
        before: (request) => {
            if (!request.model) return;
            byModel.set(request.model, (byModel.get(request.model) ?? 0) + 1);
        },
    });
    try {
        const result = await run();
        return { result, byModel };
    } finally {
        stop();
    }
}

describe("resolvePluginCollectionHostReferencesForAuthenticationInTx real SQLite batching & custody contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-hostref-batch-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 600_000);

    afterEach(async () => {
        if (!harness) return;
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.pluginCollectionKeyEnvelope.deleteMany(),
            () => db.pluginCollectionIndexEntry.deleteMany(),
            () => db.pluginCollectionIndexState.deleteMany(),
            () => db.pluginCollectionProjection.deleteMany(),
            () => db.pluginCollectionRelation.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionAbsenceEpoch.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.accountPluginUiArtifact.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("batches artifact host references into 1 Artifact + 1 AccountChange SQLite query (0 AccountChange when all-live) while enforcing ownership, tombstones, and plugin-artifact exclusion", async () => {
        const ownerId = `acc-art-owner-${randomUUID().slice(0, 8)}`;
        const foreignId = `acc-art-foreign-${randomUUID().slice(0, 8)}`;
        await createPlainAccount(ownerId);
        await createPlainAccount(foreignId);

        const liveIds = Array.from({ length: 8 }, (_, i) => `art-live-${i + 1}`);
        for (const id of liveIds) {
            await createArtifactRow(ownerId, id);
        }

        const tombstoneIds = Array.from({ length: 4 }, (_, i) => `art-tomb-${i + 1}`);
        for (let i = 0; i < tombstoneIds.length; i += 1) {
            await db.accountChange.create({
                data: {
                    accountId: ownerId,
                    kind: "artifact",
                    entityId: tombstoneIds[i]!,
                    cursor: i + 1,
                    artifactId: null,
                },
            });
        }

        // Plugin-owned artifacts (package asset and UI slot) must never resolve as ordinary available artifacts.
        const pluginPkgArtifactId = "art-plugin-pkg";
        const pluginUiArtifactId = "art-plugin-ui";
        await createArtifactRow(ownerId, pluginPkgArtifactId);
        await createArtifactRow(ownerId, pluginUiArtifactId);
        const release = await db.accountPluginRelease.create({
            data: {
                accountId: ownerId,
                pluginId: "example.plugin-custody",
                version: "1.0.0",
                archiveDigestSha256: "0".repeat(64),
                normalizedManifest: {},
                collectionContracts: {},
                uiSlots: [],
                packageAssetArtifactId: pluginPkgArtifactId,
            },
        });
        await db.accountPluginUiArtifact.create({
            data: {
                releaseId: release.id,
                contributionId: "panel-main",
                tier: "web",
                platform: "web",
                artifactId: pluginUiArtifactId,
                artifactDigest: "1".repeat(64),
                compatibility: {},
            },
        });
        // Non-null artifactId on AccountChange must NOT be treated as a deletion tombstone.
        await db.accountChange.create({
            data: {
                accountId: ownerId,
                kind: "artifact",
                entityId: pluginPkgArtifactId,
                cursor: 100,
                artifactId: pluginPkgArtifactId,
            },
        });

        const foreignArtifactId = "art-foreign-1";
        await createArtifactRow(foreignId, foreignArtifactId);
        const missingArtifactId = "art-missing-1";

        const allTargetIds = [
            ...liveIds,
            ...tombstoneIds,
            pluginPkgArtifactId,
            pluginUiArtifactId,
            foreignArtifactId,
            missingArtifactId,
            liveIds[0]!,
            tombstoneIds[0]!,
        ];

        const mixed = await countSqliteModelRequests(() => inTx(async (tx) => (
            await resolvePluginCollectionHostReferencesForAuthenticationInTx({
                tx,
                accountId: ownerId,
                references: allTargetIds.map((targetId) => ({ hostKind: "artifact" as const, targetId })),
                authentication,
            })
        )));

        for (const id of liveIds) {
            expect(mixed.result.get(`artifact:${id}`)).toEqual({ status: "available" });
        }
        for (const id of tombstoneIds) {
            expect(mixed.result.get(`artifact:${id}`)).toEqual({ status: "tombstone" });
        }
        expect(mixed.result.get(`artifact:${pluginPkgArtifactId}`)).toEqual({ status: "unavailable" });
        expect(mixed.result.get(`artifact:${pluginUiArtifactId}`)).toEqual({ status: "unavailable" });
        expect(mixed.result.get(`artifact:${foreignArtifactId}`)).toEqual({ status: "unavailable" });
        expect(mixed.result.get(`artifact:${missingArtifactId}`)).toEqual({ status: "unavailable" });

        expect(mixed.byModel.get("Artifact")).toBe(1);
        expect(mixed.byModel.get("AccountChange")).toBe(1);

        // All-live batch must skip the AccountChange tombstone query completely.
        const allLive = await countSqliteModelRequests(() => inTx(async (tx) => (
            await resolvePluginCollectionHostReferencesForAuthenticationInTx({
                tx,
                accountId: ownerId,
                references: liveIds.map((targetId) => ({ hostKind: "artifact" as const, targetId })),
                authentication,
            })
        )));
        for (const id of liveIds) {
            expect(allLive.result.get(`artifact:${id}`)).toEqual({ status: "available" });
        }
        expect(allLive.byModel.get("Artifact")).toBe(1);
        expect(allLive.byModel.get("AccountChange") ?? 0).toBe(0);
    });

    it("batches machine host references into 1 SQLite query while enforcing ownership, revoked, and replaced custody states", async () => {
        const ownerId = `acc-mach-owner-${randomUUID().slice(0, 8)}`;
        const foreignId = `acc-mach-foreign-${randomUUID().slice(0, 8)}`;
        await createPlainAccount(ownerId);
        await createPlainAccount(foreignId);

        const liveIds = Array.from({ length: 6 }, (_, i) => `mach-live-${i + 1}`);
        const revokedIds = Array.from({ length: 3 }, (_, i) => `mach-revoked-${i + 1}`);
        const replacedIds = Array.from({ length: 2 }, (_, i) => `mach-replaced-${i + 1}`);
        const foreignIds = Array.from({ length: 2 }, (_, i) => `mach-foreign-${i + 1}`);
        const missingIds = ["mach-missing-1", "mach-missing-2"];

        for (const id of liveIds) {
            await db.machine.create({ data: { id, accountId: ownerId, metadata: "{}" } });
        }
        for (const id of revokedIds) {
            await db.machine.create({ data: { id, accountId: ownerId, metadata: "{}", revokedAt: new Date("2026-06-01T00:00:00.000Z") } });
        }
        for (const id of replacedIds) {
            await db.machine.create({ data: { id, accountId: ownerId, metadata: "{}", replacedByMachineId: liveIds[0]! } });
        }
        for (const id of foreignIds) {
            await db.machine.create({ data: { id, accountId: foreignId, metadata: "{}" } });
        }

        const targets = [...liveIds, ...revokedIds, ...replacedIds, ...foreignIds, ...missingIds, liveIds[0]!, revokedIds[0]!];
        const observed = await countSqliteModelRequests(() => inTx(async (tx) => (
            await resolvePluginCollectionHostReferencesForAuthenticationInTx({
                tx,
                accountId: ownerId,
                references: targets.map((targetId) => ({ hostKind: "machine" as const, targetId })),
                authentication,
            })
        )));

        for (const id of liveIds) expect(observed.result.get(`machine:${id}`)).toEqual({ status: "available" });
        for (const id of revokedIds) expect(observed.result.get(`machine:${id}`)).toEqual({ status: "tombstone" });
        for (const id of replacedIds) expect(observed.result.get(`machine:${id}`)).toEqual({ status: "tombstone" });
        for (const id of foreignIds) expect(observed.result.get(`machine:${id}`)).toEqual({ status: "unavailable" });
        for (const id of missingIds) expect(observed.result.get(`machine:${id}`)).toEqual({ status: "unavailable" });

        expect(observed.byModel.get("Machine")).toBe(1);
    });

    it("batches connectedAccount host references into 1 SQLite query while enforcing Account scope", async () => {
        const ownerId = `acc-ca-owner-${randomUUID().slice(0, 8)}`;
        const foreignId = `acc-ca-foreign-${randomUUID().slice(0, 8)}`;
        await createPlainAccount(ownerId);
        await createPlainAccount(foreignId);

        const ownedIds = Array.from({ length: 7 }, (_, i) => `ca-owned-${i + 1}`);
        const foreignIds = Array.from({ length: 3 }, (_, i) => `ca-foreign-${i + 1}`);
        const missingIds = ["ca-missing-1", "ca-missing-2"];

        for (const id of ownedIds) await createConnectedAccountRow(ownerId, id);
        for (const id of foreignIds) await createConnectedAccountRow(foreignId, id);

        const targets = [...ownedIds, ...foreignIds, ...missingIds, ownedIds[0]!];
        const observed = await countSqliteModelRequests(() => inTx(async (tx) => (
            await resolvePluginCollectionHostReferencesForAuthenticationInTx({
                tx,
                accountId: ownerId,
                references: targets.map((targetId) => ({ hostKind: "connectedAccount" as const, targetId })),
                authentication,
            })
        )));

        for (const id of ownedIds) expect(observed.result.get(`connectedAccount:${id}`)).toEqual({ status: "available" });
        for (const id of foreignIds) expect(observed.result.get(`connectedAccount:${id}`)).toEqual({ status: "unavailable" });
        for (const id of missingIds) expect(observed.result.get(`connectedAccount:${id}`)).toEqual({ status: "unavailable" });

        expect(observed.byModel.get("ServiceAccountToken")).toBe(1);
    });

    it("enforces auth, scope, and custody over real HTTP POST /v1/plugins/data/mutate while resolving 8 multi-host rows in 1 query per host kind", async () => {
        harness?.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" });

        const ownerId = `acc-http-owner-${randomUUID().slice(0, 8)}`;
        const foreignId = `acc-http-foreign-${randomUUID().slice(0, 8)}`;
        await createPlainAccount(ownerId);
        await createPlainAccount(foreignId);

        const refs = await inTx(async (tx) => (
            await materializePluginCollectionContractsFromManifestTx({
                tx,
                manifest: MULTI_HOST_RELATION_MANIFEST,
            })
        ));
        const contractRef = refs[0]!;
        await db.accountPluginIntent.create({
            data: {
                accountId: ownerId,
                pluginId: MULTI_HOST_RELATION_MANIFEST.id,
                desiredVersion: "1.0.0",
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: toPrismaJson([contractRef]),
                revision: BigInt(1),
            },
        });

        const N = 8;
        for (let i = 0; i < N; i += 1) {
            await createArtifactRow(ownerId, `http-art-${i}`);
            await db.machine.create({ data: { id: `http-mach-${i}`, accountId: ownerId, metadata: "{}" } });
            await createConnectedAccountRow(ownerId, `http-ca-${i}`);
        }

        const retiringArtifactId = "http-art-retiring";
        await createArtifactRow(ownerId, retiringArtifactId);
        await db.artifact.update({ where: { id: retiringArtifactId }, data: {
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        await db.artifactBlob.create({ data: {
            id: randomUUID(), artifactId: retiringArtifactId, storageKey: "retiring-fixture",
            encryptionMode: "plain", storedSizeBytes: 1n,
        } });
        const unavailableStorage = vi.spyOn(privateFiles, "deletePrivateFile").mockRejectedValueOnce(new Error("Storage unavailable"));
        try {
            expect(await deleteArtifact({ actorUserId: ownerId, artifactId: retiringArtifactId, authentication }))
                .toEqual({ ok: false, error: "internal", retired: true });
        } finally {
            unavailableStorage.mockRestore();
        }
        expect(await db.artifact.findUnique({ where: { id: retiringArtifactId } }))
            .toMatchObject({ deletedAt: expect.any(Date) });
        expect.soft(await inTx(tx => artifactPluginCollectionHostReferenceAdapter.resolveInTx({
            tx, accountId: ownerId, targetId: retiringArtifactId,
        }))).toEqual({ status: "unavailable" });

        // Seed unauthorized / revoked / foreign host targets for HTTP refusal assertions.
        await createArtifactRow(foreignId, "http-art-foreign");
        await createArtifactRow(ownerId, "http-art-plugin-asset");
        await db.accountPluginRelease.create({
            data: {
                accountId: ownerId,
                pluginId: "example.plugin-http-asset",
                version: "1.0.0",
                archiveDigestSha256: "2".repeat(64),
                normalizedManifest: {},
                collectionContracts: {},
                uiSlots: [],
                packageAssetArtifactId: "http-art-plugin-asset",
            },
        });
        await db.machine.create({
            data: { id: "http-mach-revoked", accountId: ownerId, metadata: "{}", revokedAt: new Date("2026-06-01T00:00:00.000Z") },
        });
        await db.machine.create({
            data: { id: "http-mach-replaced", accountId: ownerId, metadata: "{}", replacedByMachineId: "http-mach-0" },
        });
        await db.machine.create({ data: { id: "http-mach-foreign", accountId: foreignId, metadata: "{}" } });
        await createConnectedAccountRow(foreignId, "http-ca-foreign");

        const ownerHeaders = {
            "content-type": "application/json",
            "x-test-user-id": ownerId,
            ...V3_HEADERS,
        };
        const writerContext = {
            schemaVersion: contractRef.schemaVersion,
            contractDigest: contractRef.contractDigest,
        };

        await withAuthenticatedTestApp(pluginDataRoutes, async (app) => {
            // 1. Valid 8-row HTTP batch resolving 8 artifacts + 8 machines + 8 connectedAccounts in 1 SQLite query per kind.
            const validObserved = await countSqliteModelRequests(() => app.inject({
                method: "POST",
                url: "/v1/plugins/data/mutate",
                headers: ownerHeaders,
                payload: {
                    pluginId: MULTI_HOST_RELATION_MANIFEST.id,
                    collectionId: "items",
                    writerContext,
                    operations: Array.from({ length: N }, (_, i) => ({
                        kind: "put" as const,
                        rowId: `item-${i}`,
                        expectedRevision: "absent" as const,
                        expectedAbsenceEpoch: 0,
                        content: { t: "plain" as const, v: {} },
                        projection: {
                            id: `item-${i}`,
                            "artifact-id": `http-art-${i}`,
                            "machine-id": `http-mach-${i}`,
                            "connected-account-id": `http-ca-${i}`,
                        },
                    })),
                },
            }));

            expect(validObserved.result.statusCode, validObserved.result.body).toBe(200);
            expect(validObserved.byModel.get("Artifact")).toBe(1);
            expect(validObserved.byModel.get("Machine")).toBe(1);
            expect(validObserved.byModel.get("ServiceAccountToken")).toBe(1);

            expect(await db.pluginCollectionRow.count({
                where: { accountId: ownerId, pluginId: MULTI_HOST_RELATION_MANIFEST.id, collectionId: "items", deletedAt: null },
            })).toBe(N);
            expect(await db.pluginCollectionRelation.count({
                where: { accountId: ownerId, sourceCollectionId: "items", deletedAt: null },
            })).toBe(N * 3);

            // 2. Every unauthorized / foreign / revoked / replaced / plugin-owned / missing host reference fails closed with 409 and rolls back atomically.
            const denialCases: ReadonlyArray<Readonly<{
                name: string;
                artifactId: string;
                machineId: string;
                connectedAccountId: string;
            }>> = [
                { name: "retiring artifact", artifactId: retiringArtifactId, machineId: "http-mach-0", connectedAccountId: "http-ca-0" },
                { name: "foreign artifact", artifactId: "http-art-foreign", machineId: "http-mach-0", connectedAccountId: "http-ca-0" },
                { name: "plugin-owned artifact", artifactId: "http-art-plugin-asset", machineId: "http-mach-0", connectedAccountId: "http-ca-0" },
                { name: "revoked machine", artifactId: "http-art-0", machineId: "http-mach-revoked", connectedAccountId: "http-ca-0" },
                { name: "replaced machine", artifactId: "http-art-0", machineId: "http-mach-replaced", connectedAccountId: "http-ca-0" },
                { name: "foreign machine", artifactId: "http-art-0", machineId: "http-mach-foreign", connectedAccountId: "http-ca-0" },
                { name: "foreign connectedAccount", artifactId: "http-art-0", machineId: "http-mach-0", connectedAccountId: "http-ca-foreign" },
                { name: "missing target", artifactId: "http-art-0", machineId: "http-mach-0", connectedAccountId: "http-ca-missing" },
            ];

            for (const [index, denial] of denialCases.entries()) {
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/plugins/data/mutate",
                    headers: ownerHeaders,
                    payload: {
                        pluginId: MULTI_HOST_RELATION_MANIFEST.id,
                        collectionId: "items",
                        writerContext,
                        operations: [
                            {
                                kind: "put",
                                rowId: `denied-valid-${index}`,
                                expectedRevision: "absent",
                                expectedAbsenceEpoch: 0,
                                content: { t: "plain", v: {} },
                                projection: {
                                    id: `denied-valid-${index}`,
                                    "artifact-id": "http-art-0",
                                    "machine-id": "http-mach-0",
                                    "connected-account-id": "http-ca-0",
                                },
                            },
                            {
                                kind: "put",
                                rowId: `denied-bad-${index}`,
                                expectedRevision: "absent",
                                expectedAbsenceEpoch: 0,
                                content: { t: "plain", v: {} },
                                projection: {
                                    id: `denied-bad-${index}`,
                                    "artifact-id": denial.artifactId,
                                    "machine-id": denial.machineId,
                                    "connected-account-id": denial.connectedAccountId,
                                },
                            },
                        ],
                    },
                });
                expect(response.statusCode, `${denial.name}: ${response.body}`).toBe(409);
                expect(response.json(), denial.name).toEqual({ error: "collection_relation_unavailable" });
            }

            // Atomic rollback verified: none of the denied batches persisted any partial rows.
            expect(await db.pluginCollectionRow.count({
                where: { accountId: ownerId, pluginId: MULTI_HOST_RELATION_MANIFEST.id, collectionId: "items", deletedAt: null },
            })).toBe(N);

            // 3. Unauthenticated HTTP caller fails closed with 401.
            const unauth = await app.inject({
                method: "POST",
                url: "/v1/plugins/data/mutate",
                headers: { "content-type": "application/json", ...V3_HEADERS },
                payload: {
                    pluginId: MULTI_HOST_RELATION_MANIFEST.id,
                    collectionId: "items",
                    writerContext,
                    operations: [],
                },
            });
            expect(unauth.statusCode).toBe(401);
        });
    });
});

import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1 } from "@happier-dev/plugin-sdk/resources";
import {
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
    PluginAccountCollectionContributionV1Schema,
    PluginCollectionQueryRequestV1Schema,
    PluginCollectionQueryResultV1Schema,
    PluginManifestV2Schema,
    normalizePluginAccountCollectionContractV1,
    type NormalizedPluginAccountCollectionContractV1,
} from "@happier-dev/protocol";
import {
    compilePluginJsonSchema,
    isValidPluginJsonSchemaValue,
} from "@happier-dev/protocol/plugins/actions/json-schema-validation";
import {
    decodePluginCollectionLogicalRowV1,
    encodePluginCollectionLogicalValueV1,
    type PluginCollectionLogicalValueV1,
} from "@happier-dev/protocol/plugins/data/collectionLogicalCodecV1";

import { PLUGIN_MANIFEST as CHANNELS_MANIFEST } from "../../../../../../../../packages/plugins/channels/src/manifest";
import {
    CHANNEL_DELIVERIES_COLLECTION,
    CHANNEL_DELIVERIES_FIELD,
    CHANNEL_DELIVERIES_INDEX_ID,
    CHANNEL_DELIVERIES_RECORD_KIND,
} from "../../../../../../../../packages/plugins/channels/src/collections";
import { readConversationOutwardDeliveryTranscriptActivities } from "../../../../../../../../packages/plugins/channels/src/outwardDelivery";

import {
    materializePluginCollectionContractsFromManifestTx,
    preparePluginCollectionWritableContractsTx,
} from "@/app/plugins/data/collections/contracts";
import { mutatePluginCollection as mutatePluginCollectionWithAuthentication } from "@/app/plugins/data/collections/mutation";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { withAuthenticatedTestApp } from "../../../testkit/sqliteFastify";
import { pluginDataRoutes } from "./pluginDataRoutes";

const V3_HEADERS = {
    "x-happier-account-stored-content-protocol": String(
        ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
    ),
} as const;

const authentication = createPresentUserSessionAccessAuthentication();

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError("Fixture JSON must be serializable.");
    return JSON.parse(serialized) as Prisma.InputJsonValue;
}

function makeCustodyId(seed: number): string {
    const bytes = Buffer.alloc(32, 0);
    bytes.writeUInt32BE(seed, 0);
    bytes.writeUInt32BE(0xa7095002, 28);
    return bytes.toString("base64url");
}

function makeDeliveryLogicalRow(input: Readonly<{
    custodyId: string;
    connectionId: string;
    bindingId: string;
    state: "ready" | "retryDue" | "partial" | "outcomeUnknown" | "notDelivered" | "delivered";
    terminal?: boolean;
    attention?: boolean;
}>): PluginCollectionLogicalValueV1 {
    const isTerminal = input.terminal ?? (input.state !== "ready" && input.state !== "retryDue");
    const needsAttention = input.attention ?? (
        input.state === "partial" || input.state === "outcomeUnknown" || input.state === "notDelivered"
    );
    return {
        [CHANNEL_DELIVERIES_FIELD.id]: input.custodyId,
        [CHANNEL_DELIVERIES_FIELD.recordKind]: CHANNEL_DELIVERIES_RECORD_KIND.outwardDelivery,
        [CHANNEL_DELIVERIES_FIELD.version]: 1,
        [CHANNEL_DELIVERIES_FIELD.connectionId]: input.connectionId,
        [CHANNEL_DELIVERIES_FIELD.bindingId]: input.bindingId,
        [CHANNEL_DELIVERIES_FIELD.terminal]: isTerminal,
        [CHANNEL_DELIVERIES_FIELD.attention]: needsAttention,
        ...(input.state === "retryDue" ? { [CHANNEL_DELIVERIES_FIELD.retryNotBefore]: 200 } : {}),
        [CHANNEL_DELIVERIES_FIELD.createdAt]: 100,
        [CHANNEL_DELIVERIES_FIELD.updatedAt]: 100,
        payload: {
            source: {
                kind: "controlResponse",
                controlId: `ctrl-${input.bindingId}-${input.custodyId.slice(0, 8)}`,
                controlKind: "recovery",
            },
            routeAuthority: {
                connectionAuthorityEpoch: 4,
                bindingRevision: 1,
                bindingAuthorityEpoch: 7,
            },
            endpoint: {
                kind: "direct",
                audience: "direct",
                id: "chat-1",
            },
            content: input.state === "delivered" ? null : { text: `body-${input.bindingId}` },
            deliveryKey: `key-${input.custodyId}`,
            replyContext: null,
            linkPreviewPolicy: "suppress",
            state: input.state,
            attemptCount: input.state === "ready" ? 0 : 1,
            attemptId: null,
            providerMessageIds: [],
            failedChunk: input.state === "partial" ? 1 : null,
            archiveRecovery: null,
        },
    };
}

describe("W95A-7 Channels byOwnerAttention batching over real SQLite pluginData storage", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w95a7-channels-sqlite-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            sqliteConnectionLimit: 2,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.pluginCollectionIndexEntry.deleteMany(),
            () => db.pluginCollectionProjection.deleteMany(),
            () => db.pluginCollectionRelation.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionIndexState.deleteMany(),
            () => db.pluginCollectionAbsenceEpoch.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function setupChannelsDeliveriesSqliteAccount(accountId: string): Promise<Readonly<{
        pluginId: string;
        collectionId: string;
        contract: NormalizedPluginAccountCollectionContractV1;
        writerRef: Readonly<{
            pluginId: string;
            collectionId: string;
            schemaVersion: number;
            contractDigest: string;
        }>;
        putRows: (rows: readonly PluginCollectionLogicalValueV1[]) => Promise<void>;
    }>> {
        const deliveriesDeclaration = CHANNELS_MANIFEST.contributes?.accountCollections?.find(
            (candidate) => candidate.id === CHANNEL_DELIVERIES_COLLECTION.id,
        );
        if (!deliveriesDeclaration) {
            throw new Error("Missing channel-deliveries declaration in CHANNELS_MANIFEST.");
        }
        const manifest = PluginManifestV2Schema.parse({
            ...CHANNELS_MANIFEST,
            contributes: { accountCollections: [deliveriesDeclaration] },
        });
        const [writerRef] = await inTx((tx) =>
            materializePluginCollectionContractsFromManifestTx({ tx, manifest }),
        );
        if (!writerRef) {
            throw new Error("Failed to materialize channel-deliveries contract.");
        }
        const contract = normalizePluginAccountCollectionContractV1({
            pluginId: manifest.id,
            contribution: PluginAccountCollectionContributionV1Schema.parse(deliveriesDeclaration),
        });
        const compiledValidator = compilePluginJsonSchema(contract.schema);

        await db.account.create({
            data: {
                id: accountId,
                publicKey: null,
                encryptionMode: "plain",
                seq: 1,
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId,
                pluginId: manifest.id,
                version: manifest.version,
                archiveDigestSha256: `sha256:${"e".repeat(64)}`,
                normalizedManifest: toPrismaJson(manifest),
                collectionContracts: toPrismaJson([writerRef]),
                uiSlots: toPrismaJson([]),
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId,
                pluginId: manifest.id,
                desiredVersion: manifest.version,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: toPrismaJson([writerRef]),
                revision: BigInt(1),
            },
        });
        await inTx((tx) =>
            preparePluginCollectionWritableContractsTx({
                tx,
                accountId,
                pluginId: manifest.id,
                contracts: [writerRef],
            }),
        );

        const putRows = async (rows: readonly PluginCollectionLogicalValueV1[]) => {
            const operations = rows.map((value) => {
                const encoded = encodePluginCollectionLogicalValueV1({
                    contract,
                    value,
                    encryptionMode: "plain",
                    material: null,
                    writePolicy: null,
                    isValidLogicalValue: (candidate): candidate is PluginCollectionLogicalValueV1 =>
                        isValidPluginJsonSchemaValue(compiledValidator, candidate),
                    randomBytes,
                });
                if (encoded.status !== "encoded") {
                    throw new Error(`Channels delivery row rejected by schema: ${encoded.reason}`);
                }
                return {
                    kind: "put" as const,
                    rowId: encoded.rowId,
                    expectedRevision: "absent" as const,
                    expectedAbsenceEpoch: 0,
                    content: encoded.content,
                    projection: encoded.projection,
                };
            });
            await mutatePluginCollectionWithAuthentication({
                accountId,
                authentication,
                request: {
                    pluginId: manifest.id,
                    collectionId: contract.collectionId,
                    writerContext: {
                        schemaVersion: writerRef.schemaVersion,
                        contractDigest: writerRef.contractDigest,
                    },
                    operations,
                },
            });
        };

        return {
            pluginId: manifest.id,
            collectionId: contract.collectionId,
            contract,
            writerRef,
            putRows,
        };
    }

    function createRealHttpDeliveriesCollection(input: Readonly<{
        app: Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0];
        accountId: string;
        contract: NormalizedPluginAccountCollectionContractV1;
        readerContext: Readonly<{
            pluginId: string;
            collectionId: string;
            schemaVersion: number;
            contractDigest: string;
        }>;
    }>) {
        const httpQueries: Array<{ indexId: string; prefixCount: number; hasPrefixes: boolean }> = [];
        const collection = {
            async query(
                request: Readonly<{
                    index: string;
                    prefix?: readonly (string | number | boolean | null)[];
                    prefixes?: readonly (readonly (string | number | boolean | null)[])[];
                    order: "asc" | "desc";
                    cursor?: string;
                    limit?: number;
                }>,
                options?: Readonly<{ signal?: AbortSignal }>,
            ) {
                options?.signal?.throwIfAborted();
                const payload = PluginCollectionQueryRequestV1Schema.parse({
                    pluginId: input.contract.pluginId,
                    collectionId: input.contract.collectionId,
                    readerContext: input.readerContext,
                    indexId: request.index,
                    prefix: request.prefix ?? [],
                    ...(request.prefixes === undefined ? {} : { prefixes: request.prefixes }),
                    order: request.order,
                    ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
                    ...(request.limit === undefined ? {} : { limit: request.limit }),
                });
                httpQueries.push({
                    indexId: request.index,
                    prefixCount: request.prefixes ? request.prefixes.length : 1,
                    hasPrefixes: request.prefixes !== undefined,
                });
                const response = await input.app.inject({
                    method: "POST",
                    url: "/v1/plugins/data/query",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": input.accountId,
                        ...V3_HEADERS,
                    },
                    payload,
                });
                if (response.statusCode !== 200) {
                    throw new Error(`HTTP /v1/plugins/data/query failed (${response.statusCode}): ${response.body}`);
                }
                const parsed = PluginCollectionQueryResultV1Schema.parse(response.json());
                const rows = parsed.rows.map((wireRow) => {
                    const decoded = decodePluginCollectionLogicalRowV1({
                        contract: input.contract,
                        row: wireRow,
                        encryptionMode: "plain",
                        material: null,
                        // Let the Channels reader itself validate & project unreadable rows,
                        // matching persisted-row evolution semantics.
                        parseStoredLogicalValue: (logical) => logical,
                    });
                    if (decoded.status !== "decoded") {
                        throw new Error(`Unexpected wire decode failure (${decoded.reason}) for row ${wireRow.rowId}`);
                    }
                    return {
                        rowId: decoded.rowId,
                        revision: decoded.revision,
                        value: decoded.value,
                    };
                });
                return {
                    rows,
                    changeCursor: parsed.changeCursor,
                    ...(parsed.nextCursor === undefined ? {} : { nextCursor: parsed.nextCursor }),
                };
            },
        };
        return { collection, httpQueries };
    }

    it("batches K=25 byOwnerAttention reads into 1 real SQLite json_each query (-96%) with canonical ordering", async () => {
        const accountId = "w95a7-sqlite-k25-account";
        const setup = await setupChannelsDeliveriesSqliteAccount(accountId);

        const bindingTargets = Array.from({ length: 25 }, (_, i) => ({
            connectionId: i % 2 === 0 ? "connection-b" : "connection-A",
            bindingId: `binding-${String(24 - i).padStart(2, "0")}`,
        }));

        await setup.putRows([
            makeDeliveryLogicalRow({
                custodyId: makeCustodyId(1),
                connectionId: "connection-b",
                bindingId: "binding-20",
                state: "ready",
            }),
            makeDeliveryLogicalRow({
                custodyId: makeCustodyId(2),
                connectionId: "connection-A",
                bindingId: "binding-03",
                state: "partial",
            }),
            makeDeliveryLogicalRow({
                custodyId: makeCustodyId(3),
                connectionId: "connection-A",
                bindingId: "binding-17",
                state: "outcomeUnknown",
            }),
            makeDeliveryLogicalRow({
                custodyId: makeCustodyId(4),
                connectionId: "connection-b",
                bindingId: "binding-02",
                state: "notDelivered",
            }),
            makeDeliveryLogicalRow({
                custodyId: makeCustodyId(5),
                connectionId: "connection-other",
                bindingId: "binding-other",
                state: "outcomeUnknown",
            }),
            makeDeliveryLogicalRow({
                custodyId: makeCustodyId(6),
                connectionId: "connection-A",
                bindingId: "binding-03",
                state: "delivered",
            }),
        ]);

        await withAuthenticatedTestApp((app) => pluginDataRoutes(app), async (app) => {
            const { collection, httpQueries } = createRealHttpDeliveriesCollection({
                app,
                accountId,
                contract: setup.contract,
                readerContext: setup.writerRef,
            });

            const indexRawSqlQueries: string[] = [];
            const stopObserving = observeSqliteRequests({
                before: (request) => {
                    if (
                        request.action === "queryRaw"
                        && typeof request.rawSql === "string"
                        && request.rawSql.includes("PluginCollectionIndexEntry")
                    ) {
                        indexRawSqlQueries.push(request.rawSql);
                    }
                },
            });

            try {
                const snapshot = await readConversationOutwardDeliveryTranscriptActivities({
                    deliveriesCollection: collection as never,
                    signal: new AbortController().signal,
                    bindingTargets,
                });

                const byOwnerAttentionHttp = httpQueries.filter(
                    (q) => q.indexId === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention,
                );
                const byRetryDueHttp = httpQueries.filter(
                    (q) => q.indexId === CHANNEL_DELIVERIES_INDEX_ID.byRetryDue,
                );

                // Proves 25 -> 1 HTTP query (-96%) and 26 -> 2 real SQLite PluginCollectionIndexEntry queryRaw calls!
                expect(byRetryDueHttp).toHaveLength(1);
                expect(byOwnerAttentionHttp).toHaveLength(1);
                expect(byOwnerAttentionHttp[0]).toEqual({
                    indexId: CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention,
                    prefixCount: 25,
                    hasPrefixes: true,
                });
                expect(indexRawSqlQueries).toHaveLength(2);
                expect(indexRawSqlQueries[1]).toContain("json_each");

                expect(snapshot.kind).toBe("ready");
                if (snapshot.kind !== "ready") throw new Error("expected ready");
                expect(snapshot.activities.map((a) => ({ phase: a.phase, status: a.status }))).toEqual([
                    { phase: "running", status: "Waiting to deliver" },
                    { phase: "failed", status: "Delivery was only partly sent" },
                    { phase: "failed", status: "Delivery outcome is unknown" },
                    { phase: "failed", status: "Delivery was not sent" },
                ]);
            } finally {
                stopObserving();
            }
        });
    });

    it("preserves unreadable/corrupt, missing-bindingId, and mismatched-owner rows stored in real SQLite alongside readable rows", async () => {
        const accountId = "w95a7-sqlite-unreadable-account";
        const setup = await setupChannelsDeliveriesSqliteAccount(accountId);

        const corruptPayloadId = makeCustodyId(101);
        const missingBindingId = makeCustodyId(102);
        const mismatchedOwnerId = makeCustodyId(103);
        const readableRowId = makeCustodyId(104);

        await setup.putRows([
            makeDeliveryLogicalRow({
                custodyId: corruptPayloadId,
                connectionId: "connection-1",
                bindingId: "binding-01",
                state: "partial",
            }),
            makeDeliveryLogicalRow({
                custodyId: missingBindingId,
                connectionId: "connection-1",
                bindingId: "binding-02",
                state: "partial",
            }),
            makeDeliveryLogicalRow({
                custodyId: mismatchedOwnerId,
                connectionId: "connection-1",
                bindingId: "binding-03",
                state: "outcomeUnknown",
            }),
            makeDeliveryLogicalRow({
                custodyId: readableRowId,
                connectionId: "connection-1",
                bindingId: "binding-04",
                state: "partial",
            }),
        ]);

        // Directly mutate persisted SQLite rows while retaining their real by-owner-attention index entries:
        // 1. Corrupt payload JSON inside PluginCollectionRow.contentEnvelope.
        await db.pluginCollectionRow.updateMany({
            where: {
                accountId,
                pluginId: setup.pluginId,
                collectionId: setup.collectionId,
                rowId: corruptPayloadId,
            },
            data: {
                contentEnvelope: {
                    t: "plain",
                    v: { payload: { state: "not-a-custody-state" } },
                },
            },
        });
        // 2. Missing binding-id in persisted PluginCollectionProjection (binding-id is optional in schema).
        await db.pluginCollectionProjection.updateMany({
            where: {
                accountId,
                pluginId: setup.pluginId,
                collectionId: setup.collectionId,
                rowId: missingBindingId,
                fieldId: CHANNEL_DELIVERIES_FIELD.bindingId,
            },
            data: { typedEncodedValue: JSON.stringify(null) },
        });
        // 3. Mismatched connection-id/binding-id in persisted PluginCollectionProjection vs index key.
        await db.pluginCollectionProjection.updateMany({
            where: {
                accountId,
                pluginId: setup.pluginId,
                collectionId: setup.collectionId,
                rowId: mismatchedOwnerId,
                fieldId: CHANNEL_DELIVERIES_FIELD.connectionId,
            },
            data: { typedEncodedValue: JSON.stringify("connection-999") },
        });
        await db.pluginCollectionProjection.updateMany({
            where: {
                accountId,
                pluginId: setup.pluginId,
                collectionId: setup.collectionId,
                rowId: mismatchedOwnerId,
                fieldId: CHANNEL_DELIVERIES_FIELD.bindingId,
            },
            data: { typedEncodedValue: JSON.stringify("binding-999") },
        });

        const bindingTargets = Array.from({ length: 25 }, (_, i) => ({
            connectionId: "connection-1",
            bindingId: `binding-${String(i + 1).padStart(2, "0")}`,
        }));

        await withAuthenticatedTestApp((app) => pluginDataRoutes(app), async (app) => {
            const { collection, httpQueries } = createRealHttpDeliveriesCollection({
                app,
                accountId,
                contract: setup.contract,
                readerContext: setup.writerRef,
            });
            const indexRawSqlQueries: string[] = [];
            const stopObserving = observeSqliteRequests({
                before: (request) => {
                    if (
                        request.action === "queryRaw"
                        && typeof request.rawSql === "string"
                        && request.rawSql.includes("PluginCollectionIndexEntry")
                    ) {
                        indexRawSqlQueries.push(request.rawSql);
                    }
                },
            });

            try {
                const snapshot = await readConversationOutwardDeliveryTranscriptActivities({
                    deliveriesCollection: collection as never,
                    signal: new AbortController().signal,
                    bindingTargets,
                });

                const byOwnerAttentionHttp = httpQueries.filter(
                    (q) => q.indexId === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention,
                );
                expect(byOwnerAttentionHttp).toHaveLength(1);
                expect(indexRawSqlQueries).toHaveLength(2);

                expect(snapshot.kind).toBe("ready");
                if (snapshot.kind !== "ready") throw new Error("expected ready");
                expect(
                    snapshot.activities.map((a) => ({ phase: a.phase, status: a.status, dismissible: a.dismissible })),
                ).toEqual([
                    { phase: "failed", status: "Delivery details could not be read", dismissible: true },
                    { phase: "failed", status: "Delivery details could not be read", dismissible: true },
                    { phase: "failed", status: "Delivery details could not be read", dismissible: true },
                    { phase: "failed", status: "Delivery was only partly sent", dismissible: true },
                ]);
            } finally {
                stopObserving();
            }
        });
    });

    it("chunks K=1,005 bindings into 2 SQLite queries (1,000 + 5) and enforces MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1 early-stop", async () => {
        const accountId = "w95a7-sqlite-k1005-cap-account";
        const setup = await setupChannelsDeliveriesSqliteAccount(accountId);

        const bindingTargets = Array.from({ length: 1_005 }, (_, i) => ({
            connectionId: "connection-1",
            bindingId: `binding-${String(i).padStart(4, "0")}`,
        }));

        await withAuthenticatedTestApp((app) => pluginDataRoutes(app), async (app) => {
            // Part A: empty attention set across K=1,005 targets -> exactly 2 byOwnerAttention SQLite queries (1,000 + 5).
            {
                const { collection, httpQueries } = createRealHttpDeliveriesCollection({
                    app,
                    accountId,
                    contract: setup.contract,
                    readerContext: setup.writerRef,
                });
                const indexRawSqlQueries: string[] = [];
                const stopObserving = observeSqliteRequests({
                    before: (request) => {
                        if (
                            request.action === "queryRaw"
                            && typeof request.rawSql === "string"
                            && request.rawSql.includes("PluginCollectionIndexEntry")
                        ) {
                            indexRawSqlQueries.push(request.rawSql);
                        }
                    },
                });
                try {
                    const emptySnapshot = await readConversationOutwardDeliveryTranscriptActivities({
                        deliveriesCollection: collection as never,
                        signal: new AbortController().signal,
                        bindingTargets,
                    });
                    expect(emptySnapshot).toEqual({ kind: "ready", activities: [] });
                    const byOwnerAttentionHttp = httpQueries.filter(
                        (q) => q.indexId === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention,
                    );
                    expect(byOwnerAttentionHttp).toHaveLength(2);
                    expect(byOwnerAttentionHttp.map((q) => q.prefixCount)).toEqual([1_000, 5]);
                    expect(indexRawSqlQueries).toHaveLength(3); // 1 byRetryDue + 2 byOwnerAttention
                } finally {
                    stopObserving();
                }
            }

            // Part B: seed MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1 + 4 attention rows in chunk 1
            // plus 1 row in chunk 2 -> must cap at MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1 and stop after chunk 1!
            const rowsToSeed: PluginCollectionLogicalValueV1[] = [];
            for (let i = 0; i < MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1 + 4; i += 1) {
                rowsToSeed.push(makeDeliveryLogicalRow({
                    custodyId: makeCustodyId(200 + i),
                    connectionId: "connection-1",
                    bindingId: `binding-${String(i).padStart(4, "0")}`,
                    state: "partial",
                }));
            }
            rowsToSeed.push(makeDeliveryLogicalRow({
                custodyId: makeCustodyId(999),
                connectionId: "connection-1",
                bindingId: "binding-1002",
                state: "outcomeUnknown",
            }));
            await setup.putRows(rowsToSeed);

            {
                const { collection, httpQueries } = createRealHttpDeliveriesCollection({
                    app,
                    accountId,
                    contract: setup.contract,
                    readerContext: setup.writerRef,
                });
                const indexRawSqlQueries: string[] = [];
                const stopObserving = observeSqliteRequests({
                    before: (request) => {
                        if (
                            request.action === "queryRaw"
                            && typeof request.rawSql === "string"
                            && request.rawSql.includes("PluginCollectionIndexEntry")
                        ) {
                            indexRawSqlQueries.push(request.rawSql);
                        }
                    },
                });
                try {
                    const cappedSnapshot = await readConversationOutwardDeliveryTranscriptActivities({
                        deliveriesCollection: collection as never,
                        signal: new AbortController().signal,
                        bindingTargets,
                    });
                    expect(cappedSnapshot.kind).toBe("ready");
                    if (cappedSnapshot.kind !== "ready") throw new Error("expected ready");
                    expect(cappedSnapshot.activities).toHaveLength(MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1);
                    const byOwnerAttentionHttp = httpQueries.filter(
                        (q) => q.indexId === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention,
                    );
                    expect(byOwnerAttentionHttp).toHaveLength(1);
                    expect(indexRawSqlQueries).toHaveLength(2); // 1 byRetryDue + 1 byOwnerAttention (chunk 2 skipped)
                } finally {
                    stopObserving();
                }
            }
        });
    });
});

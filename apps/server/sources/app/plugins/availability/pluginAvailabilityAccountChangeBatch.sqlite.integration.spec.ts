import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PluginManifestV2Schema } from "@happier-dev/protocol";
import { buildPluginDomainAccountChangeEntityId } from "@happier-dev/protocol/changes/pluginDomain";

import { eventRouter } from "@/app/events/connectionEventRouter";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import { createPluginAvailabilityOperations } from "./operations";

const SERVER_IDENTITY_ID = "srv_pluginAvailBatchSqlite01";

type ObservedPrismaQuery = Readonly<{
    model?: string;
    action: string;
}>;

function isAccountSeqUpdateSql(sql: string): boolean {
    return /\bUPDATE\b[\s\S]*["`]?Account["`]?[\s\S]*\bSET\b[\s\S]*["`]?seq["`]?\s*=\s*[\s\S]*["`]?seq["`]?\s*\+/i.test(sql);
}

function isAccountChangeSql(sql: string): boolean {
    return /["`]?AccountChange["`]?/i.test(sql);
}

function isAvailabilityPublicationSql(sql: string): boolean {
    return isAccountSeqUpdateSql(sql) || isAccountChangeSql(sql);
}

function makeMaterialization(params: Readonly<{
    machineId: string;
    pluginId: string;
    enabled?: boolean;
}>) {
    return {
        serverIdentityId: SERVER_IDENTITY_ID,
        machineId: params.machineId,
        materializationId: `daemon-selected:${params.pluginId}`,
        pluginId: params.pluginId,
        version: "1.0.0",
        sourceClass: "localPath" as const,
        portableRelease: false,
        uiArtifacts: [],
        enabled: params.enabled ?? true,
        trustState: "trusted" as const,
        observedAt: 1_700_000_000_000,
    };
}

function makeCollection(id: string, schemaVersion: number) {
    return {
        id,
        schemaVersion,
        rowIdField: "id",
        schema: {
            type: "object",
            properties: {
                id: { type: "string", maxLength: 256 },
                status: { type: "string", enum: ["open", "closed"] },
            },
            required: ["id", "status"],
            additionalProperties: false,
        },
        serverReadable: ["status"],
        indexes: [],
        relations: [],
    };
}

function makeClaimManifest(pluginId: string) {
    return PluginManifestV2Schema.parse({
        schemaVersion: 2,
        id: pluginId,
        version: "1.0.0",
        displayName: "Availability Batch Claim",
        engines: { happier: "^1.0.0" },
        runtime: { apiVersion: 1 },
        contributes: { accountCollections: [makeCollection("items", 1)] },
    });
}

describe("W7-4 — Batched plugin availability AccountChange publication (SQLite integration)", () => {
    let harness: LightSqliteHarness | undefined;
    let captureSql = false;
    let observedSql: string[] = [];

    const ops = createPluginAvailabilityOperations({
        resolveServerIdentityId: async () => SERVER_IDENTITY_ID,
        resolveHostingCapability: () => ({ enabled: false }),
    });

    async function observeOperation<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedPrismaQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action }) => {
                queries.push({ model, action });
            },
        });
        captureSql = true;
        try {
            const result = await run();
            return { result, queries, sqlStatements: [...observedSql] };
        } finally {
            captureSql = false;
            stop();
        }
    }

    async function seedAccountAndMachine() {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
            select: { id: true, seq: true },
        });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                metadata: "{}",
            },
            select: { id: true },
        });
        return { accountId: account.id, initialSeq: account.seq, machineId: machine.id };
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-avail-batch-sqlite-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                if (captureSql) observedSql.push(sql);
            },
        });
    }, 600_000);

    afterEach(() => {
        eventRouter.clearIo();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("batches N=25 reportMaterializations AccountChange writes into <=3 SQLite statements with exact rows, cursor monotonicity, idempotent upsert, and 0-write rejoin", async () => {
        const { accountId, initialSeq, machineId } = await seedAccountAndMachine();
        const pluginIds = Array.from({ length: 25 }, (_, index) => `com.acme.avail-${String(index).padStart(2, "0")}`);
        // Submit plugins in reverse order to verify deterministic lexicographic ordering.
        const initialSnapshot = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId,
            materializations: [...pluginIds].reverse().map((pluginId) => makeMaterialization({ machineId, pluginId })),
        };

        const wakes = vi.spyOn(eventRouter, "emitUpdate");
        const accountWakes = () => wakes.mock.calls.filter(([update]) => update.userId === accountId);
        try {
            // 1. Initial replacement of N=25 plugins: <= 3 SQLite publication statements (1 Account seq UPDATE + 1 deleteMany + 1 createMany), 0 AccountChange.upsert.
            const initial = await observeOperation(() => ops.reportMaterializations({
                accountId,
                publisherMachineId: machineId,
                input: { expectedRevision: null, snapshot: initialSnapshot },
            }));
            expect(initial.result).toEqual({ revision: 1, outcome: "replaced" });

            const initialPubSql = initial.sqlStatements.filter(isAvailabilityPublicationSql);
            const initialAccountChangeSql = initial.sqlStatements.filter(isAccountChangeSql);
            const initialUpserts = initial.queries.filter((q) => q.model === "AccountChange" && q.action === "upsert");
            expect(initialPubSql.length).toBeLessThanOrEqual(3);
            expect(initialAccountChangeSql.length).toBeLessThanOrEqual(2);
            expect(initialUpserts).toHaveLength(0);

            const afterInitialAccount = await db.account.findUniqueOrThrow({
                where: { id: accountId },
                select: { seq: true },
            });
            expect(afterInitialAccount.seq).toBe(initialSeq + 25);

            const initialRows = await db.accountChange.findMany({
                where: { accountId },
                orderBy: { cursor: "asc" },
                select: {
                    kind: true,
                    entityId: true,
                    cursor: true,
                    hint: true,
                    sessionId: true,
                    machineId: true,
                    artifactId: true,
                    accountPetPackageId: true,
                },
            });
            expect(initialRows).toEqual(pluginIds.map((pluginId, index) => {
                const hint = { pluginDomain: "availability" as const, pluginId };
                return {
                    kind: "pluginDomain",
                    entityId: buildPluginDomainAccountChangeEntityId(hint),
                    cursor: initialSeq + index + 1,
                    hint,
                    sessionId: null,
                    machineId: null,
                    artifactId: null,
                    accountPetPackageId: null,
                };
            }));

            expect(accountWakes()).toHaveLength(1);
            expect(accountWakes()[0]?.[0]).toMatchObject({
                accountChangeFromCursor: initialSeq + 1,
                payload: {
                    body: {
                        t: "account-change",
                        changeKinds: ["pluginDomain"],
                        entityIds: initialRows.map((row) => row.entityId),
                    },
                },
                accountChangeRows: initialRows.map((row) => ({
                    cursor: row.cursor,
                    kind: "pluginDomain",
                    entityId: row.entityId,
                    hint: row.hint,
                })),
            });

            // 2. Empty-change rejoin: 0 AccountChange / Account.seq writes and 0 new wakes.
            const rejoin = await observeOperation(() => ops.reportMaterializations({
                accountId,
                publisherMachineId: machineId,
                input: { expectedRevision: 1, snapshot: initialSnapshot },
            }));
            expect(rejoin.result).toEqual({ revision: 1, outcome: "rejoined" });
            expect(rejoin.sqlStatements.filter(isAvailabilityPublicationSql)).toHaveLength(0);
            expect(accountWakes()).toHaveLength(1);
            await expect(db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } }))
                .resolves.toEqual({ seq: initialSeq + 25 });

            // 3. Repeated update of 10 existing plugins + 5 new plugins (15 changed, 15 unchanged):
            // idempotent upsert on PK without duplicates, monotonic cursors 26..40, <= 3 SQLite statements.
            const updatedPluginIds = pluginIds.slice(0, 10);
            const unchangedPluginIds = pluginIds.slice(10);
            const addedPluginIds = Array.from({ length: 5 }, (_, index) => `com.acme.avail-extra-${String(index).padStart(2, "0")}`);
            const expectedChanged = [...updatedPluginIds, ...addedPluginIds].sort();

            const nextSnapshot = {
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId,
                materializations: [
                    ...updatedPluginIds.map((pluginId) => makeMaterialization({ machineId, pluginId, enabled: false })),
                    ...unchangedPluginIds.map((pluginId) => makeMaterialization({ machineId, pluginId, enabled: true })),
                    ...addedPluginIds.map((pluginId) => makeMaterialization({ machineId, pluginId, enabled: true })),
                ],
            };
            const update = await observeOperation(() => ops.reportMaterializations({
                accountId,
                publisherMachineId: machineId,
                input: { expectedRevision: 1, snapshot: nextSnapshot },
            }));
            expect(update.result).toEqual({ revision: 2, outcome: "replaced" });

            const updatePubSql = update.sqlStatements.filter(isAvailabilityPublicationSql);
            const updateUpserts = update.queries.filter((q) => q.model === "AccountChange" && q.action === "upsert");
            expect(updatePubSql.length).toBeLessThanOrEqual(3);
            expect(updateUpserts).toHaveLength(0);

            const afterUpdateAccount = await db.account.findUniqueOrThrow({
                where: { id: accountId },
                select: { seq: true },
            });
            expect(afterUpdateAccount.seq).toBe(initialSeq + 40);

            const afterUpdateRows = await db.accountChange.findMany({
                where: { accountId },
                orderBy: { cursor: "asc" },
                select: { kind: true, entityId: true, cursor: true, hint: true },
            });
            expect(afterUpdateRows).toHaveLength(30);
            expect(afterUpdateRows.slice(0, 15)).toEqual(unchangedPluginIds.map((pluginId, index) => {
                const hint = { pluginDomain: "availability" as const, pluginId };
                return {
                    kind: "pluginDomain",
                    entityId: buildPluginDomainAccountChangeEntityId(hint),
                    cursor: initialSeq + 10 + index + 1,
                    hint,
                };
            }));
            expect(afterUpdateRows.slice(15)).toEqual(expectedChanged.map((pluginId, index) => {
                const hint = { pluginDomain: "availability" as const, pluginId };
                return {
                    kind: "pluginDomain",
                    entityId: buildPluginDomainAccountChangeEntityId(hint),
                    cursor: initialSeq + 25 + index + 1,
                    hint,
                };
            }));
            expect(accountWakes()).toHaveLength(2);
        } finally {
            wakes.mockRestore();
        }
    });

    it("batches claimCollectionWritersBatch AccountChange writes into <=3 SQLite statements with 0-write replay", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
            select: { id: true, seq: true },
        });
        const pluginIds = Array.from({ length: 10 }, (_, index) => `com.acme.claim-batch-${String(index).padStart(2, "0")}`);
        const claims = pluginIds.map((pluginId) => ({ manifest: makeClaimManifest(pluginId) }));

        const wakes = vi.spyOn(eventRouter, "emitUpdate");
        const accountWakes = () => wakes.mock.calls.filter(([update]) => update.userId === account.id);
        try {
            const fresh = await observeOperation(() => ops.claimCollectionWritersBatch({
                accountId: account.id,
                input: { claims },
            }));
            expect(fresh.result).toEqual({ results: pluginIds.map((pluginId) => ({ pluginId })) });
            expect(fresh.sqlStatements.filter(isAvailabilityPublicationSql).length).toBeLessThanOrEqual(3);
            expect(fresh.queries.filter((q) => q.model === "AccountChange" && q.action === "upsert")).toHaveLength(0);

            const rows = await db.accountChange.findMany({
                where: { accountId: account.id },
                orderBy: { cursor: "asc" },
                select: { kind: true, entityId: true, cursor: true, hint: true },
            });
            expect(rows).toEqual(pluginIds.map((pluginId, index) => {
                const hint = { pluginDomain: "availability" as const, pluginId };
                return {
                    kind: "pluginDomain",
                    entityId: buildPluginDomainAccountChangeEntityId(hint),
                    cursor: account.seq + index + 1,
                    hint,
                };
            }));
            expect(accountWakes()).toHaveLength(1);

            const replay = await observeOperation(() => ops.claimCollectionWritersBatch({
                accountId: account.id,
                input: { claims },
            }));
            expect(replay.result).toEqual({ results: pluginIds.map((pluginId) => ({ pluginId })) });
            expect(replay.sqlStatements.filter(isAvailabilityPublicationSql)).toHaveLength(0);
            expect(accountWakes()).toHaveLength(1);
        } finally {
            wakes.mockRestore();
        }
    });
});

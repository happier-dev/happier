import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildPluginDomainAccountChangeEntityId } from "@happier-dev/protocol/changes/pluginDomain";

import { applyPostgresMigrations } from "../../../../scripts/prismaMigrations";
import { openPgliteMigrationSession, type PgliteMigrationSession } from "../../../../scripts/pgliteMigrationSession";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";

import { createPluginAvailabilityOperations } from "./operations";

const SERVER_IDENTITY_ID = "srv_pluginAvailBatchPg00001";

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

describe("W7-4 — Batched plugin availability AccountChange publication (PostgreSQL / PGlite integration)", () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    let captureActive = false;
    const capturedStatements: string[] = [];

    const ops = createPluginAvailabilityOperations({
        resolveServerIdentityId: async () => SERVER_IDENTITY_ID,
        resolveHostingCapability: () => ({ enabled: false }),
    });

    async function observeStatements<T>(run: () => Promise<T>) {
        capturedStatements.length = 0;
        captureActive = true;
        try {
            const result = await run();
            return { result, sqlStatements: [...capturedStatements] };
        } finally {
            captureActive = false;
        }
    }

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "happier-plugin-avail-batch-pg-"));
        const databaseDir = join(root, "pglite");
        const database = new PGlite(databaseDir);
        const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../prisma/migrations");
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
        });
        session = await openPgliteMigrationSession(process.env, { purpose: "plugin-availability-batch-pglite-test" });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: "postgres",
            HAPPY_DB_PROVIDER: "postgres",
            DATABASE_URL: session.databaseUrl,
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) capturedStatements.push(stmt.query);
            },
        });
        await db.$connect();
    }, 600_000);

    afterEach(() => {
        eventRouter.clearIo();
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it("batches N=25 reportMaterializations AccountChange writes into 1 PostgreSQL CTE with exact rows, cursor monotonicity, idempotent upsert, and 0-write rejoin", async () => {
        const seededUpdatedAt = new Date(1_700_000_000_000);
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", updatedAt: seededUpdatedAt },
            select: { id: true, seq: true, updatedAt: true },
        });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                metadata: "{}",
            },
            select: { id: true },
        });

        const pluginIds = Array.from({ length: 25 }, (_, index) => `com.acme.pg-avail-${String(index).padStart(2, "0")}`);
        const initialSnapshot = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: machine.id,
            materializations: [...pluginIds].reverse().map((pluginId) => makeMaterialization({ machineId: machine.id, pluginId })),
        };

        const wakes = vi.spyOn(eventRouter, "emitUpdate");
        const accountWakes = () => wakes.mock.calls.filter(([update]) => update.userId === account.id);
        try {
            // 1. Initial replacement of N=25 plugins: 1 single jsonb_to_recordset CTE (down from 25 serial CTEs).
            const initial = await observeStatements(() => ops.reportMaterializations({
                accountId: account.id,
                publisherMachineId: machine.id,
                input: { expectedRevision: null, snapshot: initialSnapshot },
            }));
            expect(initial.result).toEqual({ revision: 1, outcome: "replaced" });

            const initialPubSql = initial.sqlStatements.filter(isAvailabilityPublicationSql);
            expect(initialPubSql).toHaveLength(1);
            expect(initialPubSql[0]).toContain("jsonb_to_recordset");

            const afterInitialAccount = await db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: { seq: true, updatedAt: true },
            });
            expect(afterInitialAccount.seq).toBe(account.seq + 25);
            expect(afterInitialAccount.updatedAt.getTime()).toBe(seededUpdatedAt.getTime());

            const initialRows = await db.accountChange.findMany({
                where: { accountId: account.id },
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
                    cursor: account.seq + index + 1,
                    hint,
                    sessionId: null,
                    machineId: null,
                    artifactId: null,
                    accountPetPackageId: null,
                };
            }));

            expect(accountWakes()).toHaveLength(1);
            expect(accountWakes()[0]?.[0]).toMatchObject({
                accountChangeFromCursor: account.seq + 1,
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
            const rejoin = await observeStatements(() => ops.reportMaterializations({
                accountId: account.id,
                publisherMachineId: machine.id,
                input: { expectedRevision: 1, snapshot: initialSnapshot },
            }));
            expect(rejoin.result).toEqual({ revision: 1, outcome: "rejoined" });
            expect(rejoin.sqlStatements.filter(isAvailabilityPublicationSql)).toHaveLength(0);
            expect(accountWakes()).toHaveLength(1);
            await expect(db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } }))
                .resolves.toEqual({ seq: account.seq + 25 });

            // 3. Repeated update of 10 existing plugins + 5 new plugins (15 changed, 15 unchanged):
            // 1 single Postgres CTE (down from 15), idempotent upsert without duplicates, monotonic cursors 26..40.
            const updatedPluginIds = pluginIds.slice(0, 10);
            const unchangedPluginIds = pluginIds.slice(10);
            const addedPluginIds = Array.from({ length: 5 }, (_, index) => `com.acme.pg-avail-extra-${String(index).padStart(2, "0")}`);
            const expectedChanged = [...updatedPluginIds, ...addedPluginIds].sort();

            const nextSnapshot = {
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: machine.id,
                materializations: [
                    ...updatedPluginIds.map((pluginId) => makeMaterialization({ machineId: machine.id, pluginId, enabled: false })),
                    ...unchangedPluginIds.map((pluginId) => makeMaterialization({ machineId: machine.id, pluginId, enabled: true })),
                    ...addedPluginIds.map((pluginId) => makeMaterialization({ machineId: machine.id, pluginId, enabled: true })),
                ],
            };
            const update = await observeStatements(() => ops.reportMaterializations({
                accountId: account.id,
                publisherMachineId: machine.id,
                input: { expectedRevision: 1, snapshot: nextSnapshot },
            }));
            expect(update.result).toEqual({ revision: 2, outcome: "replaced" });

            const updatePubSql = update.sqlStatements.filter(isAvailabilityPublicationSql);
            expect(updatePubSql).toHaveLength(1);
            expect(updatePubSql[0]).toContain("jsonb_to_recordset");

            const afterUpdateAccount = await db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: { seq: true, updatedAt: true },
            });
            expect(afterUpdateAccount.seq).toBe(account.seq + 40);
            expect(afterUpdateAccount.updatedAt.getTime()).toBe(seededUpdatedAt.getTime());

            const afterUpdateRows = await db.accountChange.findMany({
                where: { accountId: account.id },
                orderBy: { cursor: "asc" },
                select: { kind: true, entityId: true, cursor: true, hint: true },
            });
            expect(afterUpdateRows).toHaveLength(30);
            expect(afterUpdateRows.slice(0, 15)).toEqual(unchangedPluginIds.map((pluginId, index) => {
                const hint = { pluginDomain: "availability" as const, pluginId };
                return {
                    kind: "pluginDomain",
                    entityId: buildPluginDomainAccountChangeEntityId(hint),
                    cursor: account.seq + 10 + index + 1,
                    hint,
                };
            }));
            expect(afterUpdateRows.slice(15)).toEqual(expectedChanged.map((pluginId, index) => {
                const hint = { pluginDomain: "availability" as const, pluginId };
                return {
                    kind: "pluginDomain",
                    entityId: buildPluginDomainAccountChangeEntityId(hint),
                    cursor: account.seq + 25 + index + 1,
                    hint,
                };
            }));
            expect(accountWakes()).toHaveLength(2);
        } finally {
            wakes.mockRestore();
        }
    });
});

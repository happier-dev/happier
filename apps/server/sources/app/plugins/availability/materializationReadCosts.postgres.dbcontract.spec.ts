import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { logger } from "@/utils/logging/log";
import { withWebLatencyTrace } from "@/utils/webLatencyTrace";
import { createPluginAvailabilityOperations } from "./operations";

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== "postgres")("Availability materialization read costs", () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Run with a disposable PostgreSQL DB-contract database");
        }
        vi.stubEnv("HAPPIER_WEB_LATENCY_TRACE", "1");
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => {
        await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it("joins inventory statements, packed materialization and checkout to the request without exposing values", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = randomUUID();
        const installId = randomUUID();
        const requestId = randomUUID();
        const serverIdentityId = "srv_availability_read_trace";
        const records: Record<string, unknown>[] = [];
        const previousLevel = logger.level;
        logger.level = "trace";
        const spies = (["trace", "debug"] as const).map(level =>
            vi.spyOn(logger, level).mockImplementation((record: unknown) => {
                if (record && typeof record === "object") records.push(record as Record<string, unknown>);
            }));
        try {
            await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: "{}",
                installationId: machineId, pluginMaterializationRevision: 1n } });
            await db.pluginMachineMaterialization.create({ data: {
                accountId: account.id, machineId, serverIdentityId, materializationId: installId,
                pluginId: "com.acme.trace-fixture", version: "1.0.0", sourceClass: "bundledFirstParty",
                portableRelease: false, enabled: true, trustState: "trusted", observedAt: new Date(), uiArtifacts: [],
            } });
            const operations = createPluginAvailabilityOperations({ resolveServerIdentityId: async () => serverIdentityId });
            const result = await withWebLatencyTrace(requestId, () => operations.readMaterializations({ accountId: account.id, input: {} }));
            expect(result.snapshots[0]?.materializations[0]?.materializationId).toBe(installId);
            const spans = records.filter(record => record.requestId === requestId);
            const phase = (name: string) => spans.find(record => record.phase === name);
            const transactionClass = "plugin-availability.inventory";
            const attempt = spans.find(record => record.phase === "db.transaction.phases" && record.transactionClass === transactionClass);
            expect(attempt).toMatchObject({ transactionClass, settlement: "committed", attemptId: expect.any(Number) });
            expect(phase("db.driver.pool.checkout")).toMatchObject({ attemptId: attempt?.attemptId, elapsedMs: expect.any(Number),
                pool: { totalCount: expect.any(Number), idleCount: expect.any(Number), waitingCount: expect.any(Number),
                    max: expect.any(Number), pool_timeout: expect.any(Number) } });
            const packed = phase("db.plugin-availability.inventory.packed-installations");
            expect(packed).toMatchObject({ attemptId: attempt?.attemptId, spanId: expect.any(Number),
                rowCount: 1, elapsedMs: expect.any(Number) });
            const prisma = spans.find(record => record.phase === "db.raw.$queryRaw" && record.parentSpanId === packed?.spanId);
            expect(prisma).toMatchObject({ parentSpanId: packed?.spanId });
            expect(phase("db.driver.query")).toBeDefined();
            expect(spans).toContainEqual(expect.objectContaining({ phase: "db.driver.query",
                parentSpanId: prisma?.spanId, rowCount: 1, elapsedMs: expect.any(Number) }));
            for (const phaseName of ["account", "machines", "unpack", "admit"] as const) {
                expect(phase(`db.plugin-availability.inventory.${phaseName}`)).toMatchObject({
                    elapsedMs: expect.any(Number), rowCount: 1,
                });
            }
            const captured = JSON.stringify(spans);
            for (const value of [account.id, machineId, installId, "com.acme.trace-fixture", "SELECT"]) {
                expect(captured).not.toContain(value);
            }
        } finally {
            for (const spy of spies) spy.mockRestore();
            logger.level = previousLevel;
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it("binds the admitted Account once per fleet read and transfers only named plugin rows", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineIds = Array.from({ length: 328 }, () => randomUUID());
        const serverIdentityId = "srv_availability_read_costs";
        const observedAt = new Date();
        const pluginId = (row: number) => `com.acme.plugin-${String(row).padStart(3, "0")}`;
        const queryClient = await createDbMaintenanceClient("postgres", undefined, { log: [{ emit: "event", level: "query" }] });
        const statements: Prisma.QueryEvent[] = [];
        onDbClientQuery(queryClient, event => {
            if (/^\s*SELECT\b.*\bFROM\s+(?:"public"\.)?"PluginMachineMaterialization"/is.test(event.query)) statements.push(event);
        });
        const transaction = db.$transaction;
        try {
            await db.machine.createMany({ data: machineIds.map(id => ({
                id, accountId: account.id, metadata: "{}", installationId: id, pluginMaterializationRevision: 1n,
            })) });
            // Match the live fleet's large empty cohort and repeated sets of one to seven slots.
            const slots = (ordinal: number) => ordinal < 50 ? [] : Array.from({ length: ordinal % 7 + 1 }, (_, slot) => ({
                contributionId: `panel-${slot}`, artifactId: `panel-${slot}`, tier: "hostedWeb", platform: "web",
                artifactDigest: `sha256:${ordinal.toString(16).padStart(62, "0")}${slot.toString(16).padStart(2, "0")}`,
                hostUiApiRange: "^1.0.0",
            }));
            for (let first = 0; first < 28_741; first += 1_000) {
                await db.pluginMachineMaterialization.createMany({
                    data: Array.from({ length: Math.min(1_000, 28_741 - first) }, (_, index) => {
                        const ordinal = first + index;
                        const pluginOrdinal = Math.floor(ordinal / machineIds.length);
                        const plugin = pluginId(pluginOrdinal);
                        return {
                            accountId: account.id, machineId: machineIds[ordinal % machineIds.length]!,
                            serverIdentityId, materializationId: plugin, pluginId: plugin, version: "1.0.0",
                            sourceClass: "bundledFirstParty", portableRelease: false, enabled: true, trustState: "trusted",
                            observedAt, uiArtifacts: slots(pluginOrdinal),
                        };
                    }),
                });
            }
            await queryClient.$connect();
            db.$transaction = new Proxy(transaction, { apply(_target, _receiver, args: unknown[]) {
                return Reflect.apply(queryClient.$transaction, queryClient, args);
            } });
            const operations = createPluginAvailabilityOperations({ resolveServerIdentityId: async () => serverIdentityId });
            const accountBindings: number[] = [];
            const decodedSets: number[] = [];
            for (const [input, expected] of [
                [{}, 28_741],
                [{ pluginIds: [pluginId(0)] }, 328],
            ] as const) {
                statements.length = 0;
                const profile = process.env.P03_PROFILE_AVAILABILITY_SLOT_PACKING === "1";
                const delay = monitorEventLoopDelay({ resolution: 10 });
                if (profile) {
                    delay.enable();
                    await new Promise(resolve => setTimeout(resolve, 20));
                }
                const start = performance.now();
                const result = await operations.readMaterializations({ accountId: account.id, input });
                const elapsedMs = performance.now() - start;
                const rows = result.snapshots.flatMap(snapshot => snapshot.materializations);
                const distinct = new Set(rows.map(row => row.uiArtifacts)).size;
                decodedSets.push(distinct);
                expect(rows.every(row => row.observedAt === observedAt.getTime())).toBe(true);
                if (profile) {
                    await new Promise(resolve => setTimeout(resolve, 20));
                    delay.disable();
                    console.log("P03_SLOT_PACKING", JSON.stringify({ rows: expected, distinct, elapsedMs, maxDelayMs: delay.max / 1e6 }));
                }
                expect(result.inventoryComplete).toBe(true);
                expect(result.snapshots).toHaveLength(machineIds.length);
                expect(result.snapshots.reduce((count, row) => count + row.materializations.length, 0)).toBe(expected);
                expect(statements).toHaveLength(1);
                const event = statements[0]!;
                accountBindings.push(JSON.parse(event.params).filter((value: unknown) => value === account.id).length);
                if (profile) {
                    // This statement came from the fixture's SELECT on a private database.
                    // Keep the accepted generated SQL and its values out of the evidence.
                    const [plan] = await queryClient.$queryRawUnsafe<Array<{
                        "QUERY PLAN": Array<{
                            Plan: { "Node Type": string; "Actual Rows": number; "Temp Read Blocks": number; "Temp Written Blocks": number };
                            "Planning Time": number; "Execution Time": number;
                        }>;
                    }>>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON, TIMING OFF) ${event.query}`, ...JSON.parse(event.params));
                    const result = plan?.["QUERY PLAN"][0];
                    expect(result).toBeDefined();
                    console.log("P03_SLOT_EXECUTOR", JSON.stringify({ installations: expected,
                        outputRows: result?.Plan["Actual Rows"], node: result?.Plan["Node Type"],
                        tempReadBlocks: result?.Plan["Temp Read Blocks"], tempWrittenBlocks: result?.Plan["Temp Written Blocks"],
                        planningMs: result?.["Planning Time"], executionMs: result?.["Execution Time"] }));
                }
            }
            expect(accountBindings).toEqual([1, 1]);
            expect(decodedSets).toEqual([39, 328]);
        } finally {
            db.$transaction = transaction;
            await queryClient.$disconnect();
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    }, 120_000);
});

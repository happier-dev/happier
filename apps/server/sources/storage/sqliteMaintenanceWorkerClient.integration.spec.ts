import { statSync } from "node:fs";
import { performance } from "node:perf_hooks";

import { afterEach, describe, expect, it } from "vitest";

import { applySqliteRuntimePragmas, createDbSqliteMaintenanceClient, db } from "@/storage/db";
import { checkpointSqliteWal, maintainSqliteWal, reclaimSqliteFreePages } from "@/storage/sqliteWalCheckpoint";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

function walSizeBytes(dbPath: string): number {
    try {
        return statSync(`${dbPath}-wal`).size;
    } catch {
        return 0;
    }
}

describe("storage/sqliteMaintenanceWorkerClient (integration)", () => {
    let harness: LightSqliteHarness | null = null;

    afterEach(async () => {
        if (harness) {
            await harness.close();
            harness = null;
        }
    });

    it("keeps the request event loop responsive while checkpointing a multi-MiB WAL and reclaiming free pages", async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-sqlite-wal-worker-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });

        await db.$queryRawUnsafe("PRAGMA wal_autocheckpoint=0;");
        await db.$executeRawUnsafe("CREATE TABLE IF NOT EXISTS _wal_worker_probe (id INTEGER PRIMARY KEY, payload TEXT);");
        const payload = "x".repeat(4096);
        await db.$executeRawUnsafe("BEGIN IMMEDIATE;");
        for (let i = 0; i < 6000; i += 1) {
            await db.$executeRawUnsafe("INSERT INTO _wal_worker_probe (payload) VALUES (?);", payload);
        }
        await db.$executeRawUnsafe("COMMIT;");

        const walBefore = walSizeBytes(harness.dbPath);
        expect(walBefore).toBeGreaterThan(20 * 1024 * 1024);

        const maintenance = await createDbSqliteMaintenanceClient(5_000);
        try {
            await applySqliteRuntimePragmas(maintenance, process.env);

            let ticksDuringCheckpoint = 0;
            let lastTickAt = performance.now();
            let maxTickGapMs = 0;
            const heartbeat = setInterval(() => {
                const now = performance.now();
                maxTickGapMs = Math.max(maxTickGapMs, now - lastTickAt);
                lastTickAt = now;
                ticksDuringCheckpoint += 1;
            }, 2);

            const startedAt = performance.now();
            const result = await checkpointSqliteWal(maintenance);
            const checkpointWallMs = performance.now() - startedAt;
            clearInterval(heartbeat);

            expect(result.busy).toBe(0);
            expect(walSizeBytes(harness.dbPath)).toBe(0);
            // A synchronous main-thread checkpoint freezes the event loop for the full
            // checkpoint duration (0 timer ticks fired while it executes). Running on a
            // dedicated maintenance worker lets concurrent timers/requests make progress.
            expect(checkpointWallMs).toBeGreaterThan(15);
            expect(ticksDuringCheckpoint).toBeGreaterThanOrEqual(3);
            expect(maxTickGapMs).toBeLessThan(checkpointWallMs * 0.75);

            // Verify PASSIVE maintenance and incremental_vacuum also work cleanly on the worker.
            await db.$executeRawUnsafe("DELETE FROM _wal_worker_probe WHERE id <= 1000;");
            const passive = await maintainSqliteWal(maintenance);
            expect(passive.busy).toBe(0);
            await reclaimSqliteFreePages(maintenance, 100);
        } finally {
            await maintenance.$disconnect();
        }

        // Disconnected maintenance client rejects cleanly rather than hanging.
        await expect(maintenance.$queryRawUnsafe("SELECT 1;")).rejects.toThrow();
    }, 60_000);
});

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { applySqliteRuntimePragmas, createDbSqliteMaintenanceClient, db } from "@/storage/db";
import { createSqliteMaintenanceWorkerClient } from "@/storage/sqliteMaintenanceWorkerClient";
import { checkpointSqliteWal, maintainSqliteWal, reclaimSqliteFreePages } from "@/storage/sqliteWalCheckpoint";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const registerSourceRuntime = fileURLToPath(new URL("../../../../packages/cli-common/registerSourceRuntime.mjs", import.meta.url));

const workerClientModuleUrl = pathToFileURL(
    resolve(dirname(fileURLToPath(import.meta.url)), "./sqliteMaintenanceWorkerClient.ts"),
).href;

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

    it("keeps a cold Node process alive across chained worker calls and exits cleanly once idle without $disconnect", () => {
        const tempDir = mkdtempSync(join(tmpdir(), "happier-sqlite-worker-cold-"));
        const dbPath = join(tempDir, "cold.sqlite");
        const entryPath = join(tempDir, "cold-liveness.mjs");
        try {
            writeFileSync(
                entryPath,
                [
                    `import { createSqliteMaintenanceWorkerClient } from ${JSON.stringify(workerClientModuleUrl)};`,
                    "",
                    "async function main() {",
                    "    const client = await createSqliteMaintenanceWorkerClient({",
                    `        path: ${JSON.stringify(dbPath)},`,
                    "        busyTimeoutMs: 5_000,",
                    "    });",
                    "",
                    "    const userVersion = await client.$queryRawUnsafe(\"PRAGMA user_version;\");",
                    "    const foreignKeys = await client.$queryRawUnsafe(\"PRAGMA foreign_keys;\");",
                    "    await client.$executeRawUnsafe(\"CREATE TABLE IF NOT EXISTS _cold_liveness (id INTEGER PRIMARY KEY, val TEXT);\");",
                    "    const inserted = await client.$executeRawUnsafe(\"INSERT INTO _cold_liveness (val) VALUES ('ok');\");",
                    "    const rows = await client.$queryRawUnsafe(\"SELECT val FROM _cold_liveness;\");",
                    "    const [concurrentUserVersion, concurrentForeignKeys] = await Promise.all([",
                    "        client.$queryRawUnsafe(\"PRAGMA user_version;\"),",
                    "        client.$queryRawUnsafe(\"PRAGMA foreign_keys;\"),",
                    "    ]);",
                    "",
                    "    process.stdout.write(JSON.stringify({",
                    "        settled: true,",
                    "        userVersion,",
                    "        foreignKeys,",
                    "        inserted,",
                    "        rows,",
                    "        concurrentUserVersion,",
                    "        concurrentForeignKeys,",
                    "    }) + \"\\n\");",
                    "}",
                    "",
                    "main().catch((error) => {",
                    "    console.error(error);",
                    "    process.exitCode = 1;",
                    "});",
                    "",
                ].join("\n"),
                "utf8",
            );

            const result = spawnSync(process.execPath, [
                "--conditions=happier-source",
                "--import", registerSourceRuntime,
                entryPath,
            ], {
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"],
                timeout: 15_000,
            });

            expect(result.error).toBeUndefined();
            expect(result.signal).toBeNull();
            expect(result.status, result.stderr).toBe(0);

            const stdout = (result.stdout ?? "").trim();
            expect(
                stdout,
                `cold child exited with status=${result.status} before printing settled PRAGMA result (stderr=${JSON.stringify(result.stderr ?? "")})`,
            ).not.toBe("");

            const parsed = JSON.parse(stdout) as {
                settled: boolean;
                userVersion: readonly Record<string, unknown>[];
                foreignKeys: readonly Record<string, unknown>[];
                inserted: number;
                rows: readonly Record<string, unknown>[];
                concurrentUserVersion: readonly Record<string, unknown>[];
                concurrentForeignKeys: readonly Record<string, unknown>[];
            };
            expect(parsed.settled).toBe(true);
            expect(parsed.userVersion).toEqual([{ user_version: 0 }]);
            expect(parsed.foreignKeys).toEqual([{ foreign_keys: 1 }]);
            expect(parsed.inserted).toBe(1);
            expect(parsed.rows).toEqual([{ val: "ok" }]);
            expect(parsed.concurrentUserVersion).toEqual([{ user_version: 0 }]);
            expect(parsed.concurrentForeignKeys).toEqual([{ foreign_keys: 1 }]);
        } finally {
            rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it("waits the configured time for a reader before it reports a checkpoint as busy", async () => {
        const tempDir = mkdtempSync(join(tmpdir(), "happier-sqlite-worker-reader-"));
        const dbPath = join(tempDir, "reader.sqlite");
        const writer = new DatabaseSync(dbPath, { timeout: 1_000 });
        const reader = new DatabaseSync(dbPath);
        writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE probe (id INTEGER); INSERT INTO probe VALUES (1);");
        const pin = () => { reader.exec("BEGIN"); reader.prepare("SELECT count(*) FROM probe").get(); };
        pin();
        writer.exec("INSERT INTO probe VALUES (2);");
        const [impatient, patient] = await Promise.all([0, 10_000].map(busyTimeoutMs =>
            createSqliteMaintenanceWorkerClient({ path: dbPath, busyTimeoutMs })));
        try {
            expect((await checkpointSqliteWal(impatient!)).busy).toBe(1);
            const waiting = checkpointSqliteWal(patient!);
            await new Promise((resolve) => setTimeout(resolve, 150));
            // Waiting for the reader doesn't hold up a write.
            writer.exec("INSERT INTO probe VALUES (3);");
            reader.exec("COMMIT");
            expect((await waiting).busy).toBe(0);
            expect(walSizeBytes(dbPath)).toBe(0);
        } finally {
            await Promise.all([impatient!.$disconnect(), patient!.$disconnect()]);
            reader.close();
            writer.close();
            rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it("keeps the request event loop responsive while checkpointing a multi-MiB WAL and reclaiming free pages", async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-sqlite-wal-worker-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });

        // The shipped migrations create a database in this mode; VACUUM applies it to the test template.
        await db.$executeRawUnsafe("PRAGMA auto_vacuum=INCREMENTAL;");
        await db.$executeRawUnsafe("VACUUM;");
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
            const freePages = async () => Number((await maintenance.$queryRawUnsafe("PRAGMA freelist_count;"))[0]?.freelist_count);
            const freeBefore = await freePages();
            expect(freeBefore).toBeGreaterThan(100);
            await reclaimSqliteFreePages(maintenance, 100);
            expect(freeBefore - await freePages()).toBe(100);
        } finally {
            await maintenance.$disconnect();
        }

        // Disconnected maintenance client rejects cleanly rather than hanging.
        await expect(maintenance.$queryRawUnsafe("SELECT 1;")).rejects.toThrow();
    }, 60_000);
});

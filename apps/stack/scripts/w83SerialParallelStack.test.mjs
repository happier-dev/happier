// @happier-test-preparation source-condition
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import * as fsPromisesActual from "node:fs/promises";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

// Observe the genuine node:fs/promises boundary without changing filesystem semantics.
const tracker = {
    activeFilter: null,
    inFlight: 0,
    maxInFlight: 0,
    delayMs: 15,
};
globalThis.__W83_STACK_FS_TRACKER__ = tracker;

const passthroughKeys = Object.keys(fsPromisesActual).filter(
    (k) => !["default", "stat", "lstat", "readFile", "readdir", "rm"].includes(k),
);
const passthroughExports = passthroughKeys.map((k) => `export const ${k} = actual.${k};`).join("\n");

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (
            specifier === "node:fs/promises"
            && context.parentURL
            && context.parentURL !== "w83:fs-promises-proxy"
            && !context.parentURL.includes("w83SerialParallelStack.test.mjs")
        ) {
            return { url: "w83:fs-promises-proxy", shortCircuit: true };
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === "w83:fs-promises-proxy") {
            return {
                format: "module",
                shortCircuit: true,
                source: `
                    import * as actual from "node:fs/promises";
                    const wrap = (op, fn) => async (...args) => {
                        const t = globalThis.__W83_STACK_FS_TRACKER__;
                        const tracked = t && typeof t.activeFilter === "function" && t.activeFilter(op, args[0]);
                        if (tracked) {
                            t.inFlight += 1;
                            if (t.inFlight > t.maxInFlight) t.maxInFlight = t.inFlight;
                            await new Promise((r) => setTimeout(r, t.delayMs));
                        }
                        try {
                            return await fn(...args);
                        } finally {
                            if (tracked) t.inFlight -= 1;
                        }
                    };
                    export const stat = wrap("stat", actual.stat);
                    export const lstat = wrap("lstat", actual.lstat);
                    export const readFile = wrap("readFile", actual.readFile);
                    export const readdir = wrap("readdir", actual.readdir);
                    export const rm = wrap("rm", actual.rm);
                    ${passthroughExports}
                    export default { ...actual, stat, lstat, readFile, readdir, rm };
                `,
            };
        }
        return nextLoad(url, context);
    },
});

const { assertSharedDatabaseMigrationsApplied } = await import("./utils/server/shared_database_migration_gate.mjs");
const { reclaimQaIdentityPayloads } = await import("./utils/stack/cli_identity_retention.mjs");
const { reclaimAbandonedBuildStaging } = await import("./utils/fs/abandoned_build_staging.mjs");

test("T8: assertSharedDatabaseMigrationsApplied stats expected migration.sql files concurrently", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "happier-w83-mig-gate-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const serverDir = join(root, "apps", "server");
    const migrationsDir = join(serverDir, "prisma", "sqlite", "migrations");
    const names = Array.from({ length: 10 }, (_, i) => `202601010000${String(i).padStart(2, "0")}_mig_${i}`);
    for (const name of names) {
        await mkdir(join(migrationsDir, name), { recursive: true });
        await writeFile(join(migrationsDir, name, "migration.sql"), "SELECT 1;\n");
    }

    const { DatabaseSync } = await import("node:sqlite");
    const serverRuntime = await import("@happier-dev/cli-common/firstPartyRuntime/server");
    const dataDir = join(root, "data");
    const env = {
        HAPPIER_STACK_SHARED_DB_SOURCE_STACK: "main",
        HAPPIER_DB_PROVIDER: "sqlite",
        HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir,
        DATABASE_URL: `file:${join(dataDir, "happier-server-light.sqlite")}`,
    };
    const { databasePath } = serverRuntime.resolvePersonalHomeRuntimeLayout({ env });
    await mkdir(dirname(databasePath), { recursive: true });
    const db = new DatabaseSync(databasePath);
    db.exec("CREATE TABLE _prisma_migrations (id TEXT PRIMARY KEY, migration_name TEXT, checksum TEXT, finished_at TEXT, rolled_back_at TEXT);");
    for (const name of names) {
        db.prepare("INSERT INTO _prisma_migrations (id, migration_name, checksum, finished_at, rolled_back_at) VALUES (?, ?, 'abc', ?, NULL)")
            .run(name, name, "2026-01-01T00:00:00.000Z");
    }
    db.close();

    tracker.inFlight = 0;
    tracker.maxInFlight = 0;
    tracker.activeFilter = (op, p) => op === "stat" && String(p).endsWith("migration.sql");
    try {
        const res = await assertSharedDatabaseMigrationsApplied({ serverDir, env });
        assert.equal(res.expectedMigrations.length, 10);
        assert.ok(tracker.maxInFlight >= 8, `expected parallel migration.sql stat >= 8, got ${tracker.maxInFlight}`);
    } finally {
        tracker.activeFilter = null;
    }
});

test("T9: reclaimQaIdentityPayloads inspects and reclaims retired identities concurrently", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "happier-w83-cli-retention-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const stackDir = join(root, "agent-qa-w83");
    const old = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
    await mkdir(stackDir, { recursive: true });
    await writeFile(join(stackDir, "KEEP_IDENTITIES"), "# none\n");
    await writeFile(join(stackDir, "stack.runtime.json"), "{}");

    const ids = Array.from({ length: 6 }, (_, i) => `retired-${i}`);
    for (const id of ids) {
        const home = join(stackDir, "cli-identities", id);
        await mkdir(join(home, "tools"), { recursive: true });
        await writeFile(join(home, "tools", "bin"), "x");
        await utimes(join(home, "tools", "bin"), old, old);
        await utimes(join(home, "tools"), old, old);
        await utimes(join(home, ""), old, old);
    }

    tracker.inFlight = 0;
    tracker.maxInFlight = 0;
    tracker.activeFilter = (op, p) => op === "lstat" && String(p).endsWith("/tools");
    try {
        const res = await reclaimQaIdentityPayloads({ stackDir, apply: true });
        assert.equal(res.removed.length, 6);
        assert.ok(tracker.maxInFlight >= 6, `expected parallel identity lstat >= 6, got ${tracker.maxInFlight}`);
    } finally {
        tracker.activeFilter = null;
    }
});

test("T10: reclaimAbandonedBuildStaging inspects and removes abandoned staging entries concurrently", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "happier-w83-staging-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const host = { machineId: "w83-host", pidNamespaced: false, bootId: "boot-1", pidNamespace: null };
    for (let i = 0; i < 6; i += 1) {
        const name = `.tmp.${Date.now()}.99999999${i}.abcd${i}`;
        const dir = join(root, name);
        await mkdir(dir, { recursive: true });
        await writeFile(`${dir}.owner.json`, JSON.stringify({
            v: 1,
            pid: Number(`99999999${i}`),
            host: { ...host, bootId: "boot-old" },
            processInstanceFingerprint: "old-fp",
        }));
    }

    tracker.inFlight = 0;
    tracker.maxInFlight = 0;
    tracker.activeFilter = (op, p) => op === "readFile" && String(p).endsWith(".owner.json");
    try {
        await reclaimAbandonedBuildStaging(root, host);
        assert.ok(tracker.maxInFlight >= 6, `expected parallel owner.json readFile >= 6, got ${tracker.maxInFlight}`);
    } finally {
        tracker.activeFilter = null;
    }
});

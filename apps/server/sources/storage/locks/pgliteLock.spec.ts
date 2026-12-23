import { createDeferred } from '@/testkit/createDeferred';
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { acquirePgliteDirLock, getPgliteDirLockPath, PGLITE_LOCK_FILENAME } from "./pgliteLock";

const lockPublicationBoundary = vi.hoisted(() => ({
    afterPublish: undefined as ((path: string) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
    const fs = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...fs,
        async open(...args: Parameters<typeof fs.open>) {
            const handle = await fs.open(...args);
            if (args[1] === "wx") await lockPublicationBoundary.afterPublish?.(String(args[0]));
            return handle;
        },
        async link(...args: Parameters<typeof fs.link>) {
            await fs.link(...args);
            await lockPublicationBoundary.afterPublish?.(String(args[1]));
        },
    };
});

async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "happier-pglite-lock-"));
    return dir;
}

describe("storage/pgliteLock", () => {
    it("gives concurrent callers a single database owner", async () => {
        const dbDir = await makeTempDir();
        createdPaths.push(dbDir);
        const published = createDeferred<void>();
        const continueFirst = createDeferred<void>();
        lockPublicationBoundary.afterPublish = async (path) => {
            if (path !== getPgliteDirLockPath(dbDir)) return;
            lockPublicationBoundary.afterPublish = undefined;
            published.resolve();
            await continueFirst.promise;
        };
        const first = acquirePgliteDirLock(dbDir, { purpose: "first" });
        try {
            await published.promise;
            const second = acquirePgliteDirLock(dbDir, { purpose: "contender" });
            await expect(second.then(async (release) => {
                await release();
            })).rejects.toThrow(/already in use/i);
        } finally {
            lockPublicationBoundary.afterPublish = undefined;
            continueFirst.resolve();
            await (await first)();
        }
    });
    const createdPaths: string[] = [];

    afterEach(async () => {
        while (createdPaths.length) {
            const path = createdPaths.pop();
            if (!path) continue;
            await rm(path, { recursive: true, force: true });
        }
    });

    it("creates and releases the lock file", async () => {
        const dbDir = await makeTempDir();
        createdPaths.push(dbDir);
        await mkdir(dbDir, { recursive: true });

        const release = await acquirePgliteDirLock(dbDir, { purpose: "test" });
        const lockPath = getPgliteDirLockPath(dbDir);
        const raw = await readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw);

        expect(parsed.pid).toBe(process.pid);
        expect(parsed.purpose).toBe("test");
        expect(parsed.dbDir).toBe(dbDir);
        expect(typeof parsed.createdAt).toBe("string");

        await release();
        await expect(readFile(lockPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("uses the same lock path for relative and absolute dbDir values", async () => {
        const parentDir = await makeTempDir();
        createdPaths.push(parentDir);
        const previousCwd = process.cwd();
        process.chdir(parentDir);
        try {
            expect(getPgliteDirLockPath("db")).toBe(getPgliteDirLockPath(resolve("db")));
        } finally {
            process.chdir(previousCwd);
        }
    });

    it("does not remove a lock file owned by a different pid when releasing", async () => {
        const dbDir = await makeTempDir();
        createdPaths.push(dbDir);
        await mkdir(dbDir, { recursive: true });

        const release = await acquirePgliteDirLock(dbDir, { purpose: "test" });
        const lockPath = getPgliteDirLockPath(dbDir);

        // Simulate another process acquiring the lock between acquire() and release().
        const otherPid = process.pid + 1;
        await writeFile(
            lockPath,
            JSON.stringify({ pid: otherPid, createdAt: new Date().toISOString(), purpose: "someone-else", dbDir }) + "\n",
            "utf8",
        );

        await release();

        const raw = await readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw);
        expect(parsed.pid).toBe(otherPid);

        await rm(lockPath, { force: true });
    });

    it("fails when the lock is held by a live pid", async () => {
        const dbDir = await makeTempDir();
        createdPaths.push(dbDir);
        await mkdir(dbDir, { recursive: true });

        const lockPath = getPgliteDirLockPath(dbDir);
        await writeFile(
            lockPath,
            JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString(), purpose: "someone-else", dbDir }) + "\n",
            "utf8",
        );

        await expect(acquirePgliteDirLock(dbDir, { purpose: "test" })).rejects.toThrow(/already in use/i);
    });

    it("removes a stale lock file and acquires a new lock", async () => {
        const dbDir = await makeTempDir();
        createdPaths.push(dbDir);
        await mkdir(dbDir, { recursive: true });

        const lockPath = getPgliteDirLockPath(dbDir);
        await writeFile(
            lockPath,
            JSON.stringify({ pid: 999999, createdAt: new Date().toISOString(), purpose: "stale", dbDir }) + "\n",
            "utf8",
        );

        const release = await acquirePgliteDirLock(dbDir, { purpose: "test" });
        const raw = await readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw);
        expect(parsed.pid).toBe(process.pid);
        expect(parsed.purpose).toBe("test");
        await release();
    });

    it("treats an invalid lock file as stale and replaces it", async () => {
        const dbDir = await makeTempDir();
        createdPaths.push(dbDir);
        await mkdir(dbDir, { recursive: true });

        const lockPath = getPgliteDirLockPath(dbDir);
        await writeFile(lockPath, "not-json\n", "utf8");

        const release = await acquirePgliteDirLock(dbDir, { purpose: "test" });
        const raw = await readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw);
        expect(parsed.pid).toBe(process.pid);
        await release();
    });

    it("does not clobber a legacy lock file that points to a different dbDir", async () => {
        const parentDir = await makeTempDir();
        createdPaths.push(parentDir);
        const dbDir = join(parentDir, "db");
        await mkdir(dbDir, { recursive: true });

        const lockPath = getPgliteDirLockPath(dbDir);
        const legacyAdjacentLockPath = join(parentDir, PGLITE_LOCK_FILENAME);
        await writeFile(
            legacyAdjacentLockPath,
            JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString(), purpose: "other", dbDir: "/tmp/other" }) + "\n",
            "utf8",
        );

        const release = await acquirePgliteDirLock(dbDir, { purpose: "test" });
        const raw = await readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw);
        expect(parsed.dbDir).toBe(dbDir);
        await release();

        const legacyRaw = await readFile(legacyAdjacentLockPath, "utf8");
        const legacyParsed = JSON.parse(legacyRaw);
        expect(legacyParsed.dbDir).toBe("/tmp/other");
    });

    it("does not delete an unreadable legacy adjacent lock file", async () => {
        const parentDir = await makeTempDir();
        createdPaths.push(parentDir);
        const dbDir = join(parentDir, "db");
        await mkdir(dbDir, { recursive: true });

        const legacyAdjacentLockPath = join(parentDir, PGLITE_LOCK_FILENAME);
        await writeFile(legacyAdjacentLockPath, "not-json\n", "utf8");

        await expect(acquirePgliteDirLock(dbDir, { purpose: "test" })).rejects.toThrow(/legacy lock/i);

        const legacyRaw = await readFile(legacyAdjacentLockPath, "utf8");
        expect(legacyRaw).toBe("not-json\n");
    });

    it("removes legacy lock files that live inside dbDir", async () => {
        const dbDir = await makeTempDir();
        createdPaths.push(dbDir);
        await mkdir(dbDir, { recursive: true });

        // Legacy location: <dbDir>/.happier.pglite.lock
        const legacyLockPath = join(dbDir, PGLITE_LOCK_FILENAME);
        await writeFile(legacyLockPath, "legacy\n", "utf8");

        const release = await acquirePgliteDirLock(dbDir, { purpose: "test" });
        await expect(readFile(legacyLockPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
        await release();
    });
});

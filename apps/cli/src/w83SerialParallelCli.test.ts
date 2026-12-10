import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEnvKeyScope } from "@/testkit/env/envScope";

const {
    existsSyncMock,
    readFileAsyncMock,
    lstatAsyncMock,
    statAsyncMock,
    openAsyncMock,
} = vi.hoisted(() => ({
    existsSyncMock: vi.fn(),
    readFileAsyncMock: vi.fn(),
    lstatAsyncMock: vi.fn(),
    statAsyncMock: vi.fn(),
    openAsyncMock: vi.fn(),
}));

vi.mock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    existsSyncMock.mockImplementation((...args: Parameters<typeof actual.existsSync>) => actual.existsSync(...args));
    return { ...actual, existsSync: existsSyncMock };
});

vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    readFileAsyncMock.mockImplementation((...args: Parameters<typeof actual.readFile>) => actual.readFile(...args));
    lstatAsyncMock.mockImplementation((...args: Parameters<typeof actual.lstat>) => actual.lstat(...args));
    statAsyncMock.mockImplementation((...args: Parameters<typeof actual.stat>) => actual.stat(...args));
    openAsyncMock.mockImplementation((...args: Parameters<typeof actual.open>) => actual.open(...args));
    return {
        ...actual,
        readFile: readFileAsyncMock,
        lstat: lstatAsyncMock,
        stat: statAsyncMock,
        open: openAsyncMock,
    };
});

import { discoverLocalServiceRunTargets } from "./daemon/local/services/launch/runTargets";
import { prepareNativeSessionConfig } from "./agent/acp/runtime/definition/nativeSessionConfig";
import { isEmptyStorageFolder, recognizeStorageCandidate } from "./storage/suggestions/recognizers";

const envScope = createEnvKeyScope([
    "HAPPIER_HOME_DIR",
    "HAPPIER_RELEASE_RING",
    "HAPPIER_ACTIVE_SERVER_ID",
    "HAPPIER_SERVER_URL",
    "HAPPIER_WEBAPP_URL",
    "HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID",
]);

function yieldAsync(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 15));
}

describe("w83 serial->parallel & async-io CLI cost contracts", () => {
    const cleanups: string[] = [];

    afterEach(async () => {
        envScope.restore();
        const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
        const actualFsPromises = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        existsSyncMock.mockImplementation((...args: Parameters<typeof actualFs.existsSync>) => actualFs.existsSync(...args));
        readFileAsyncMock.mockImplementation((...args: Parameters<typeof actualFsPromises.readFile>) => actualFsPromises.readFile(...args));
        lstatAsyncMock.mockImplementation((...args: Parameters<typeof actualFsPromises.lstat>) => actualFsPromises.lstat(...args));
        statAsyncMock.mockImplementation((...args: Parameters<typeof actualFsPromises.stat>) => actualFsPromises.stat(...args));
        openAsyncMock.mockImplementation((...args: Parameters<typeof actualFsPromises.open>) => actualFsPromises.open(...args));
        existsSyncMock.mockClear();
        readFileAsyncMock.mockClear();
        lstatAsyncMock.mockClear();
        statAsyncMock.mockClear();
        openAsyncMock.mockClear();
        await Promise.all(cleanups.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    it("T4: multiDaemon performs zero blocking existsSync calls during server status and endpoint discovery", async () => {
        const home = await mkdtemp(join(tmpdir(), "happier-w83-multidaemon-"));
        cleanups.push(home);
        envScope.patch({
            HAPPIER_HOME_DIR: home,
            HAPPIER_RELEASE_RING: "dev",
            HAPPIER_ACTIVE_SERVER_ID: "cloud",
            HAPPIER_SERVER_URL: "https://api.happier.dev",
            HAPPIER_WEBAPP_URL: "https://app.happier.dev",
            HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: undefined,
        });
        const servers: Record<string, { id: string; name: string; serverUrl: string; webappUrl: string }> = {};
        for (let i = 0; i < 4; i += 1) {
            const id = i === 0 ? "cloud" : `srv-${i}`;
            servers[id] = { id, name: id, serverUrl: `https://${id}.example.test`, webappUrl: `https://${id}.app.test` };
            const sdir = join(home, "servers", id);
            await mkdir(sdir, { recursive: true });
            await writeFile(join(sdir, "daemon.dev.state.json"), JSON.stringify({
                pid: 999999999,
                httpPort: 41000 + i,
                startedAt: Date.now(),
                startedWithCliVersion: "0.3.0",
            }));
        }
        await writeFile(join(home, "settings.json"), JSON.stringify({ servers }));

        vi.resetModules();
        const { readDaemonStateForServerId, resolveLiveDaemonExternalActionEndpoint } = await import("./daemon/multiDaemon");

        existsSyncMock.mockClear();
        const state = await readDaemonStateForServerId("cloud");
        expect(state?.state.httpPort).toBe(41000);
        const endpoint = await resolveLiveDaemonExternalActionEndpoint("http://127.0.0.1:41000");
        expect(endpoint).toBeNull();
        expect(existsSyncMock).toHaveBeenCalledTimes(0);
    });

    it("T5: discoverLocalServiceRunTargets reads multi-package directories concurrently", async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), "happier-w83-runtargets-")));
        cleanups.push(root);
        const pkgDirs: string[] = [];
        for (let i = 0; i < 6; i += 1) {
            const dir = join(root, `pkg-${i}`);
            pkgDirs.push(dir);
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, "package.json"), JSON.stringify({
                name: `@w83/pkg-${i}`,
                scripts: { dev: `echo dev-${i}` },
            }));
        }

        const actualFsPromises = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        let inFlight = 0;
        let maxInFlight = 0;
        openAsyncMock.mockImplementation(async (...args: Parameters<typeof actualFsPromises.open>) => {
            const pathStr = String(args[0]);
            const tracked = pathStr.startsWith(root) && pathStr.endsWith("package.json");
            if (tracked) {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await yieldAsync();
            }
            try {
                return await actualFsPromises.open(...args);
            } finally {
                if (tracked) inFlight -= 1;
            }
        });

        const result = await discoverLocalServiceRunTargets({ roots: pkgDirs });
        expect(result.targets).toHaveLength(6);
        expect(result.targets.map((t) => t.packageName)).toEqual([
            "@w83/pkg-0", "@w83/pkg-1", "@w83/pkg-2", "@w83/pkg-3", "@w83/pkg-4", "@w83/pkg-5",
        ]);
        expect(maxInFlight).toBeGreaterThanOrEqual(6);
    });

    it("T6: prepareNativeSessionConfig reads project shadow configs across ancestor dirs and paths concurrently", async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), "happier-w83-nativecfg-")));
        cleanups.push(root);
        const home = join(root, "home");
        const repo = join(root, "repo");
        const nested = join(repo, "a", "b");
        await mkdir(home, { recursive: true });
        await mkdir(join(repo, ".git"), { recursive: true });
        await mkdir(nested, { recursive: true });

        const actualFsPromises = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        let inFlight = 0;
        let maxInFlight = 0;
        readFileAsyncMock.mockImplementation(async (...args: Parameters<typeof actualFsPromises.readFile>) => {
            const pathStr = String(args[0]);
            const tracked = pathStr.startsWith(repo);
            if (tracked) {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await yieldAsync();
            }
            try {
                return await actualFsPromises.readFile(...args);
            } finally {
                if (tracked) inFlight -= 1;
            }
        });

        const delivery = await prepareNativeSessionConfig({
            declaration: {
                configRootEnvKey: { posix: "XDG_CONFIG_HOME", win32: "APPDATA" },
                homeRelativeConfigRoot: { posix: [".config"], win32: ["AppData", "Roaming"] },
                directory: "devin",
                fileName: "mcp_config.json",
                serversKey: "mcpServers",
                projectShadowPaths: [".devin/a.json", ".devin/b.json", ".devin/c.json"],
            },
            cwd: nested,
            env: { HOME: home },
            mcpServers: { happier: { command: "/bin/echo", args: ["hi"] } },
            platform: "linux",
        });
        delivery.cleanup();

        expect(maxInFlight).toBeGreaterThanOrEqual(6);
    });

    it("T7: storage recognizers parallelize lstat probes in isEmptyStorageFolder and hasManifest", async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), "happier-w83-recognizers-")));
        cleanups.push(root);
        const emptyTarget = join(root, "empty-dir");
        await mkdir(emptyTarget, { recursive: true });
        const verifiedEmpty = new Set<string>();
        for (let i = 0; i < 6; i += 1) {
            const sub = join(emptyTarget, `sub-${i}`);
            await mkdir(sub);
            verifiedEmpty.add(sub);
        }

        const actualFsPromises = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        let inFlight = 0;
        let maxInFlight = 0;
        lstatAsyncMock.mockImplementation(async (...args: Parameters<typeof actualFsPromises.lstat>) => {
            const pathStr = String(args[0]);
            const tracked = pathStr.startsWith(emptyTarget) && pathStr !== emptyTarget;
            if (tracked) {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await yieldAsync();
            }
            try {
                return await actualFsPromises.lstat(...args);
            } finally {
                if (tracked) inFlight -= 1;
            }
        });

        expect(await isEmptyStorageFolder(emptyTarget, verifiedEmpty)).toBe(true);
        expect(maxInFlight).toBeGreaterThanOrEqual(6);

        const pyProject = join(root, "pyproj");
        const cacheDir = join(pyProject, "__pycache__");
        await mkdir(cacheDir, { recursive: true });
        await writeFile(join(pyProject, "Pipfile"), "");
        inFlight = 0;
        maxInFlight = 0;
        lstatAsyncMock.mockImplementation(async (...args: Parameters<typeof actualFsPromises.lstat>) => {
            const pathStr = String(args[0]);
            const tracked = pathStr.startsWith(pyProject) && pathStr !== cacheDir;
            if (tracked) {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await yieldAsync();
            }
            try {
                return await actualFsPromises.lstat(...args);
            } finally {
                if (tracked) inFlight -= 1;
            }
        });

        const rec = await recognizeStorageCandidate(
            { path: cacheDir, kind: "folder", repositoryRoot: pyProject, repositoryInUse: false, size: { allocatedBytes: 4096, freesBytes: 4096, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false } },
            { protection: { homeDir: root }, now: Date.now(), suggestUnusedAfterDays: 30 },
        );
        expect(rec?.recognizerId).toBe("python-project-cache");
        expect(maxInFlight).toBeGreaterThanOrEqual(5);
    });
});

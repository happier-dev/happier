import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
    jitiFactoryLoads: 0,
    createJitiCalls: 0,
}));

vi.mock("jiti", async (importOriginal) => {
    hoisted.jitiFactoryLoads += 1;
    const actual = await importOriginal<typeof import("jiti")>();
    return {
        ...actual,
        createJiti: ((...args: Parameters<typeof actual.createJiti>) => {
            hoisted.createJitiCalls += 1;
            return actual.createJiti(...args);
        }) satisfies typeof actual.createJiti,
    };
});

describe("W54-C CLI & Daemon heap & retention contracts", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("does not value-import the root @happier-dev/protocol barrel from refreshStoredCredentials.ts", async () => {
        const source = await readFile(
            resolve(process.cwd(), "src/auth/refreshStoredCredentials.ts"),
            "utf8",
        );
        const rootBarrelValueImport = /^import\s+(?!type\b).*from\s+["']@happier-dev\/protocol["']/m;
        expect(rootBarrelValueImport.test(source)).toBe(false);
        expect(source).toContain("@happier-dev/protocol/plugins/installations/manifests");
    });

    it("does not load or instantiate jiti when importing loadPluginModule or loading immutable JS plugins", async () => {
        vi.resetModules();
        hoisted.jitiFactoryLoads = 0;
        hoisted.createJitiCalls = 0;

        const mod = await import("./loadPluginModule");
        expect(hoisted.jitiFactoryLoads).toBe(0);
        expect(hoisted.createJitiCalls).toBe(0);

        const root = await mkdtemp(join(tmpdir(), "happier-w54c-plugin-"));
        try {
            const jsEntry = join(root, "daemon.mjs");
            await writeFile(jsEntry, "export const kind = 'immutable-js';\n");
            const scope = mod.createPluginTypeScriptGenerationScope();
            expect(hoisted.jitiFactoryLoads).toBe(0);
            expect(hoisted.createJitiCalls).toBe(0);

            const loadedJs = await mod.loadVerifiedPluginModule({
                entryPath: jsEntry,
                loadMode: "immutable-js",
                generationScope: scope,
                cacheKey: "gen-1",
            });
            expect(loadedJs.kind).toBe("immutable-js");
            expect(hoisted.jitiFactoryLoads).toBe(0);
            expect(hoisted.createJitiCalls).toBe(0);

            // Source-TS dev loads MUST still lazily load and evaluate via jiti.
            const tsEntry = join(root, "dev.ts");
            await writeFile(tsEntry, "export const kind: string = 'source-ts';\n");
            const loadedTs = await mod.loadVerifiedPluginModule({
                entryPath: tsEntry,
                loadMode: "source-ts",
                generationScope: scope,
                cacheKey: "gen-ts-1",
            });
            expect(loadedTs.kind).toBe("source-ts");
            expect(hoisted.createJitiCalls).toBeGreaterThanOrEqual(1);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it("prunes expired TranscriptRecoveryCoordinator backoff entries for abandoned sessions", async () => {
        let nowMs = Date.UTC(2026, 11, 9, 8, 0, 0);
        const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
        try {
            const { TranscriptRecoveryCoordinator } = await import("@/api/session/recovery/TranscriptRecoveryCoordinator");
            TranscriptRecoveryCoordinator.__resetForTesting();
            const coordinator = TranscriptRecoveryCoordinator.forServer("https://w54c-recovery.example.test", {
                delayMs: 0,
                maxConcurrent: 4,
                errorBackoffBaseMs: 1_000,
                errorBackoffMaxMs: 4_000,
            });
            const onlineSupervisor = {
                getState: () => ({ phase: "online" as const }),
                reportProbeResult: vi.fn(),
            } as any;

            // 25 abandoned sessions fail once at t=0.
            for (let i = 0; i < 25; i += 1) {
                const res = await coordinator.scheduleByLocalId({
                    sessionId: `abandoned-session-${i}`,
                    localId: `msg-${i}`,
                    supervisor: onlineSupervisor,
                    runRequest: async () => ({ type: "unhealthy", reason: "server_5xx", error: new Error("503") }),
                });
                expect(res.type).toBe("error");
            }

            const internalMap = (coordinator as unknown as { backoffByKey: Map<string, unknown> }).backoffByKey;
            expect(internalMap.size).toBe(25);

            // Advance well past the 4_000 ms max backoff window without ever revisiting the 25 abandoned sessions.
            nowMs += 10_000;

            // One new session fails: expired entries from abandoned sessions must be pruned!
            await coordinator.scheduleByLocalId({
                sessionId: "active-session-26",
                localId: "msg-26",
                supervisor: onlineSupervisor,
                runRequest: async () => ({ type: "unhealthy", reason: "server_5xx", error: new Error("503") }),
            });

            expect(internalMap.size).toBe(1);

            // Active unexpired entry must still defer within its backoff window.
            const deferred = await coordinator.scheduleByLocalId({
                sessionId: "active-session-26",
                localId: "msg-26",
                supervisor: onlineSupervisor,
                runRequest: async () => ({ type: "found", message: {} as any }),
            });
            expect(deferred).toEqual({ type: "deferred", reason: "backoff" });

            TranscriptRecoveryCoordinator.__resetForTesting();
        } finally {
            nowSpy.mockRestore();
        }
    });
});

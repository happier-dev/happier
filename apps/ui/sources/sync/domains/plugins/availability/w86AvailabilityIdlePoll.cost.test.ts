import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest";
import { createActivePluginAccountAvailabilityProjectionHydrator } from "@/sync/api/plugins/availability/pluginAvailabilityProjection";
import { ViewDemandSync } from "@/sync/engine/viewDemandSync";
import { shouldRetryError } from "@/sync/runtime/connectivity/transientConnectivityErrors";
import { createPluginAccountAvailabilityReaderStore, type PluginHostBundledUiDeclaration } from "./reader";

describe("W86 P0 — J7 idle plugin availability poll storm & non-executable reactNative artifact graphs", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("does not crash or trigger a retry storm when bundled declarations include non-executable reactNative UI surface graphs", async () => {
        vi.useFakeTimers();

        const surfaceManifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: "acme.w86.surface",
            version: "1.0.0",
            displayName: "W86 Surface",
            engines: { happier: ">=0.3.0" },
            runtime: { apiVersion: 1 },
            hostAccess: { required: [], optional: [] },
            contributes: {
                actions: [
                    {
                        id: "run-surface-action",
                        title: "Run Surface Action",
                        scopes: ["global"],
                        surfaces: ["agent"],
                        dangerLevel: "safe",
                        execution: {
                            target: "account",
                            account: { artifactId: "action-bundle", exportName: "runAction" },
                        },
                    },
                ],
            },
        });

        // Mirrors generatedBundledPluginUiArtifacts.js where 301/304 reactNative UI surface
        // artifact graphs have `tier: "reactNative"` and `entry: ...` WITHOUT `executable`.
        const nonExecutableSurfaceGraph = {
            artifactId: "connected-account-authentication",
            tier: "reactNative",
            entry: "react-native/connected-account-authentication/entry.cjs.bundle",
            digest: `sha256:${"a".repeat(64)}`,
            files: [
                {
                    relativePath: "react-native/connected-account-authentication/entry.cjs.bundle",
                    digest: `sha256:${"a".repeat(64)}`,
                    byteSize: 1024,
                },
            ],
        };
        const executableActionGraph = {
            artifactId: "action-bundle",
            tier: "reactNative",
            format: "commonJs",
            digest: `sha256:${"b".repeat(64)}`,
            hostApiVersion: 1,
            requiredHostMethods: [],
            files: [
                {
                    relativePath: "entry.js",
                    digest: `sha256:${"b".repeat(64)}`,
                    byteSize: 64,
                },
            ],
            executable: {
                entryRelativePath: "entry.js",
                exports: ["runAction"],
            },
        };

        const bundled: PluginHostBundledUiDeclaration = {
            pluginId: surfaceManifest.id,
            pluginVersion: surfaceManifest.version,
            packageName: "@acme/w86-surface",
            displayName: "W86 Surface",
            normalizedManifest: surfaceManifest,
            entriesById: {},
            artifactGraphs: [
                nonExecutableSurfaceGraph,
                executableActionGraph,
            ] as unknown as PluginHostBundledUiDeclaration["artifactGraphs"],
        };

        const readerStore = createPluginAccountAvailabilityReaderStore({
            hostBundledUi: [bundled],
        });
        const scope = { serverId: "srv-1", accountId: "acct-1" };
        let materializationReads = 0;

        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({
                scope,
                isCurrent: () => true,
                onRetire: () => ({ dispose: () => {} }),
            }),
            getServerSnapshot: () => ({ serverId: "srv-1", generation: 1 }),
            captureRequestAuthority: async () => ({
                request: async (path: string) => {
                    if (path.includes("/materializations/read")) {
                        materializationReads += 1;
                        return Response.json({
                            availabilityCursor: materializationReads,
                            inventoryComplete: true,
                            releases: [],
                            snapshots: [],
                            intentCensus: {
                                availabilityCursor: materializationReads,
                                pluginIds: [],
                                intentReads: [],
                                failedPluginIds: [],
                            },
                        });
                    }
                    throw new Error(`Unexpected path: ${path}`);
                },
            }),
        });

        const canMerge = (s: { serverId: string; accountId: string }) => {
            const current = readerStore.getSnapshot();
            return current !== null
                && current.scope.serverId === s.serverId
                && current.scope.accountId === s.accountId
                && current.snapshot.inventoryComplete !== false
                && current.intentCensusIncomplete !== true;
        };

        const queue = new ViewDemandSync(async () => {
            const projection = await hydrator.refresh({
                onlyPending: true,
                canMergePlugins: canMerge,
            });
            if (projection) {
                readerStore.replace(projection);
            }
        }, {
            backoff: { minDelayMs: 500, maxDelayMs: 10_000, maxFailureCount: "infinite" },
            shouldRetry: shouldRetryError,
        });

        const release = queue.acquire();
        // Advance through 60s of settled idle time (exact J7 60s idle window).
        await vi.advanceTimersByTimeAsync(60_000);

        // BEFORE: indexReactNativeArtifactGraphsByArtifactAndExport throws TypeError on
        // nonExecutableSurfaceGraph.executable.exports -> ViewDemandSync retries every ~1-10s (6+ reads in 60s!).
        // AFTER: 1 initial cold read, 0 idle retries, projection populated cleanly!
        expect(materializationReads).toBe(1);
        expect(canMerge(scope)).toBe(true);
        const uiInputs = readerStore.bind(scope).readUiProjectionInputs();
        expect(uiInputs?.accountUiProjection?.actionsById["acme.w86.surface/run-surface-action"]).toBeDefined();

        // Real-change negative control: invalidation + real availability change still refreshes once.
        hydrator.requestPlugins([surfaceManifest.id]);
        // Also allow named intents read for the real-change control.
        hydrator.requireFullRefresh();
        queue.invalidate();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(materializationReads).toBe(2);

        // And stays silent (0 extra reads) for another 60s idle.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(materializationReads).toBe(2);

        release();
        queue.stop();
    });
});

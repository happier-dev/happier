import { afterEach, describe, expect, it, vi } from "vitest";
import {
    PluginAvailabilityActionHttpPathsV1,
    encodePluginAccountAvailabilityMaterializationsReadV1,
} from "@happier-dev/protocol/plugins/availability";
import { createActivePluginAccountAvailabilityProjectionHydrator } from "@/sync/api/plugins/availability/pluginAvailabilityProjection";
import { ViewDemandSync } from "@/sync/engine/viewDemandSync";
import { shouldRetryError } from "@/sync/runtime/connectivity/transientConnectivityErrors";
import {
    resetLoadedBundledPluginUiArtifactsForTests,
} from "./bundledPluginUiArtifactsLoader";
import {
    clearPluginAccountAvailabilityProjection,
    canMergePluginAccountAvailabilityRows,
} from "./projection";
import { refreshPluginAccountAvailabilityProjection } from "./refreshProjection";

type GeneratedModuleState =
    | { kind: "missing-declarations" }
    | { kind: "ready" };

const generatedModuleControl: {
    state: GeneratedModuleState;
    getterCalls: number;
    throwOnRead: (() => Error) | null;
} = {
    state: { kind: "ready" },
    getterCalls: 0,
    throwOnRead: null,
};

vi.mock("./generatedBundledPluginUiArtifacts", () => {
    const mod = {};
    Object.defineProperty(mod, "BUNDLED_PLUGIN_UI_APP_DECLARATIONS", {
        enumerable: true,
        configurable: true,
        get() {
            generatedModuleControl.getterCalls += 1;
            if (generatedModuleControl.throwOnRead) {
                throw generatedModuleControl.throwOnRead();
            }
            if (generatedModuleControl.state.kind === "missing-declarations") {
                return undefined;
            }
            return [];
        },
    });
    return mod;
});

function createCompact227ByteHydrator(scope: { serverId: string; accountId: string }) {
    let materializationReads = 0;
    const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
        captureLifetime: () => ({
            scope,
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        }),
        getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
        captureRequestAuthority: async () => ({
            request: async (path: string) => {
                const parsed = new URL(path, "https://home.test");
                if (parsed.pathname === PluginAvailabilityActionHttpPathsV1["account.plugins.availability.materializations.read"]) {
                    materializationReads += 1;
                    // Exact live 225-227 B compact wire payload observed in W87-WEB-A21 J7.
                    const compact = encodePluginAccountAvailabilityMaterializationsReadV1({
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
                    return Response.json(compact);
                }
                throw new Error(`Unexpected path: ${path}`);
            },
        }),
    });
    return {
        hydrator,
        getMaterializationReads: () => materializationReads,
    };
}

describe("W87 P0 — J7 idle plugin availability poll storm elimination", () => {
    afterEach(() => {
        vi.useRealTimers();
        generatedModuleControl.state = { kind: "ready" };
        generatedModuleControl.getterCalls = 0;
        generatedModuleControl.throwOnRead = null;
        resetLoadedBundledPluginUiArtifactsForTests();
        clearPluginAccountAvailabilityProjection();
    });

    it("stops retrying at idle when bundled plugin UI declarations are missing (0 retries across 60s idle, 0 wasted reads on later invalidations)", async () => {
        vi.useFakeTimers();
        generatedModuleControl.state = { kind: "missing-declarations" };

        const scope = { serverId: "srv-w87-missing", accountId: "acct-w87-missing" };
        const { hydrator, getMaterializationReads } = createCompact227ByteHydrator(scope);
        let attempts = 0;

        const queue = new ViewDemandSync(async () => {
            attempts += 1;
            await refreshPluginAccountAvailabilityProjection(hydrator, { onlyPending: true });
        }, {
            backoff: { minDelayMs: 500, maxDelayMs: 10_000, maxFailureCount: "infinite" },
            shouldRetry: shouldRetryError,
        });

        const release = queue.acquire();
        // Advance through the exact J7 60s idle window.
        await vi.advanceTimersByTimeAsync(60_000);

        // BEFORE: "Bundled Plugin UI declarations are not prepared" has no retryable: false ->
        // ViewDemandSync retries every 0.5s..10s (30 attempts and 30 POST /materializations/read in 60s!).
        // AFTER: fails non-retryably on attempt 1 -> 0 retries across 60s idle!
        expect(attempts).toBe(1);
        expect(getMaterializationReads()).toBeLessThanOrEqual(1);

        // Subsequent invalidation after deterministic failure must not fire another wasted HTTP read.
        const readsAfterFirst = getMaterializationReads();
        queue.invalidate();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(getMaterializationReads()).toBe(readsAfterFirst);

        release();
        queue.stop();
    });

    it("stops retrying at idle on deterministic non-transient runtime TypeError in bundled declarations load", async () => {
        vi.useFakeTimers();
        generatedModuleControl.throwOnRead = () => new TypeError("Cannot read properties of undefined (reading declarations)");

        const scope = { serverId: "srv-w87-typeerror", accountId: "acct-w87-typeerror" };
        const { hydrator, getMaterializationReads } = createCompact227ByteHydrator(scope);
        let attempts = 0;

        const queue = new ViewDemandSync(async () => {
            attempts += 1;
            await refreshPluginAccountAvailabilityProjection(hydrator, { onlyPending: true });
        }, {
            backoff: { minDelayMs: 500, maxDelayMs: 10_000, maxFailureCount: "infinite" },
            shouldRetry: shouldRetryError,
        });

        const release = queue.acquire();
        await vi.advanceTimersByTimeAsync(60_000);

        expect(attempts).toBe(1);
        expect(getMaterializationReads()).toBeLessThanOrEqual(1);

        release();
        queue.stop();
    });

    it("preserves retry & recovery on transient chunk-fetch AsyncRequireError and settles to 0 idle reads", async () => {
        vi.useFakeTimers();
        generatedModuleControl.throwOnRead = () => {
            generatedModuleControl.throwOnRead = null;
            const err = new Error("Loading chunk inventory failed");
            err.name = "AsyncRequireError";
            return err;
        };

        const scope = { serverId: "srv-w87-transient", accountId: "acct-w87-transient" };
        const { hydrator, getMaterializationReads } = createCompact227ByteHydrator(scope);
        let attempts = 0;

        const queue = new ViewDemandSync(async () => {
            attempts += 1;
            await refreshPluginAccountAvailabilityProjection(hydrator, { onlyPending: true });
        }, {
            backoff: { minDelayMs: 500, maxDelayMs: 10_000, maxFailureCount: "infinite" },
            shouldRetry: shouldRetryError,
        });

        const release = queue.acquire();
        await vi.advanceTimersByTimeAsync(60_000);

        expect(attempts).toBe(2);
        expect(getMaterializationReads()).toBe(2);
        expect(canMergePluginAccountAvailabilityRows(scope)).toBe(true);

        release();
        queue.stop();
    });
});

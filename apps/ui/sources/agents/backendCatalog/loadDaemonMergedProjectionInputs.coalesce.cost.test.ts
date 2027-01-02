import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/dev/testkit";
import { installSessionOpsNetworkBoundary } from "@/dev/testkit/harness/sessionOpsNetworkBoundary";
import { loadSyncSingletonForTests } from "@/dev/testkit/harness/syncSingletonLoader";
import { RPC_METHODS } from "@happier-dev/protocol/rpc";
import type { ActiveServerAccountScopeLifetime } from "@/sync/domains/scope/activeServerAccountScope";

const textBoundary = vi.hoisted(() => ({ locale: "en" }));
vi.mock("@/text", async () => {
    const { createTextModuleMock } = await import("@/dev/testkit/mocks/text");
    return createTextModuleMock({ getPreferredLanguage: () => textBoundary.locale });
});

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const {
    clearDaemonMergedProjectionCacheForTests,
    loadDaemonMergedProjectionCacheEntry,
    loadDaemonMergedProjectionInputs,
} = await import("./loadDaemonMergedProjectionInputs");
const { subscribeDaemonMergedProjectionPublications } = await import("./daemonMergedProjectionCache");
const {
    publishMachineContributionRegistryProjectionInvalidation,
} = await import("@/sync/ops/machineContributionRegistryProjectionRevision");
const {
    machineContributionRegistryProjectionDescribe,
} = await import("@/sync/ops/machineContributionRegistryProjection");
const { adoptHomeProfile, setActiveServerId } = await import("@/sync/domains/server/serverProfiles");
const { getActiveServerSnapshot } = await import("@/sync/domains/server/serverRuntime");
const { publishAppliedActiveServerSnapshot } = await import("@/sync/runtime/orchestration/appliedActiveServerRuntime");
const serverScopedMachineRpc = await import("@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc");

afterAll(() => network.dispose());

function daemonProjection(generation: number) {
    return {
        v: 2 as const,
        generation,
        installedPackagesById: {},
        agentsById: {},
        actionsById: {},
        resourcesById: {},
        settingsById: {},
        familiesById: {},
        diagnostics: [],
    };
}

function makeLifetime(serverId: string, accountId = "acct-coalesce"): ActiveServerAccountScopeLifetime {
    return Object.freeze({
        scope: Object.freeze({ serverId, accountId }),
        isCurrent: () => true,
        isReleased: () => false,
        onRetire: () => Object.freeze({ dispose: () => {} }),
    });
}

describe("contributionRegistryProjection.describe coalescing cost contract (P03 Pattern 1)", () => {
    let profileId: string;
    const serverIdentityId = "srv_proj_coalesce_cost";
    const describeRequests = () => network.requests.filter(request =>
        request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);

    beforeEach(async () => {
        network.resetRequests();
        clearDaemonMergedProjectionCacheForTests();
        const url = "https://proj-coalesce.example.test";
        await network.addHome(url, "acct-coalesce");
        const home = await adoptHomeProfile({
            descriptor: {
                v: 1,
                homeServerIdentityId: serverIdentityId,
                canonicalServerUrl: url,
                revision: 1,
                endpoints: [{ kind: "https", url }],
            },
            source: "manual",
        });
        profileId = home.id;
        await setActiveServerId(profileId);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    });

    afterEach(() => {
        clearDaemonMergedProjectionCacheForTests();
        vi.restoreAllMocks();
    });

    it("collapses N concurrent/repeated loadDaemonMergedProjectionInputs calls (including profileId vs serverIdentityId aliases) to 1 describe RPC", async () => {
        const deferred = createDeferred<unknown>();
        network.setRpcAckResponder(async request => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                throw new Error(`unexpected RPC ${request.method}`);
            }
            return { ok: true, result: await deferred.promise };
        });

        const lifetimeProfile = makeLifetime(profileId);
        const lifetimeIdentity = makeLifetime(serverIdentityId);

        const p1 = loadDaemonMergedProjectionInputs({
            machineId: "machine-1",
            serverId: profileId,
            accountLifetime: lifetimeProfile,
            sections: "complete",
        });
        const p2 = loadDaemonMergedProjectionInputs({
            machineId: "machine-1",
            serverId: serverIdentityId,
            accountLifetime: lifetimeIdentity,
            sections: "complete",
        });
        const p3 = loadDaemonMergedProjectionInputs({
            machineId: "machine-1",
            serverId: profileId,
            accountLifetime: lifetimeProfile,
            sections: ["familiesById.pluginUi"],
        });

        await network.waitForRpcRequest(request => describeRequests().includes(request));
        deferred.resolve({
            protocolVersion: 1,
            projectionDigest: "a".repeat(64),
            projection: daemonProjection(1),
        });

        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1).not.toBeNull();
        expect(r2).not.toBeNull();
        expect(r3).not.toBeNull();
        expect(describeRequests()).toHaveLength(1);

        // Immediate repeated calls for the same machine + revision hit cache with 0 extra RPCs.
        const r4 = await loadDaemonMergedProjectionInputs({
            machineId: "machine-1",
            serverId: serverIdentityId,
            accountLifetime: lifetimeIdentity,
            sections: "complete",
        });
        expect(r4).toBe(r1);
        expect(describeRequests()).toHaveLength(1);
    });

    it("publishes 0 redundant notifications when a re-describe after revision bump returns an unchanged projection", async () => {
        const digest = "b".repeat(64);
        const body = daemonProjection(2);
        let calls = 0;
        vi.spyOn(serverScopedMachineRpc, "machineRpcWithServerScope").mockImplementation(async (params) => {
            if (params.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                throw new Error(`unexpected rpc ${params.method}`);
            }
            calls += 1;
            if (calls === 1) {
                return { protocolVersion: 1, projectionDigest: digest, projection: body };
            }
            return { protocolVersion: 1, unchanged: true, projectionDigest: digest };
        });

        const lifetime = makeLifetime(profileId);
        const first = await loadDaemonMergedProjectionCacheEntry({
            machineId: "machine-equal-republish",
            serverId: profileId,
            accountLifetime: lifetime,
            sections: "complete",
        });
        expect(first?.kind).toBe("ready");

        const notifications = vi.fn();
        const unsubscribe = subscribeDaemonMergedProjectionPublications(notifications);
        try {
            // Advance projection revision and re-describe with an equal unchanged answer.
            publishMachineContributionRegistryProjectionInvalidation({
                machineId: "machine-equal-republish",
                serverId: profileId,
            }, "refresh");
            const second = await loadDaemonMergedProjectionCacheEntry({
                machineId: "machine-equal-republish",
                serverId: profileId,
                accountLifetime: lifetime,
                sections: "complete",
            });
            expect(second?.kind).toBe("ready");
            expect(calls).toBe(2);
            expect(notifications).toHaveBeenCalledTimes(0);
        } finally {
            unsubscribe();
        }
    });

    it("collapses concurrent direct machineContributionRegistryProjectionDescribe calls for the same machine + revision to 1 RPC", async () => {
        const deferred = createDeferred<unknown>();
        network.setRpcAckResponder(async request => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                throw new Error(`unexpected RPC ${request.method}`);
            }
            return { ok: true, result: await deferred.promise };
        });

        const lifetime = makeLifetime(profileId);
        const a = machineContributionRegistryProjectionDescribe("machine-1", {
            serverId: profileId,
            accountLifetime: lifetime,
            sections: ["familiesById.pluginUi"],
        });
        const b = machineContributionRegistryProjectionDescribe("machine-1", {
            serverId: serverIdentityId,
            accountLifetime: lifetime,
            sections: ["familiesById.pluginUi"],
        });

        await network.waitForRpcRequest(request => describeRequests().includes(request));
        deferred.resolve({
            protocolVersion: 1,
            projectionDigest: "c".repeat(64),
            projection: daemonProjection(3),
        });

        const [ra, rb] = await Promise.all([a, b]);
        expect(ra.supported).toBe(true);
        expect(rb.supported).toBe(true);
        expect(describeRequests()).toHaveLength(1);
    });

    it("coalesces same-tick cold Session-open section demands into 1 manifest with union sectionDemand, 1 hydration, and 0 RPCs on 2nd open", async () => {
        const { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectionV2Schema } =
            await import("@happier-dev/protocol/daemon/contributionRegistryProjection");
        const { SESSION_PLUGIN_UI_SECTIONS, LIST_EXTENSION_PROJECTION_SECTIONS, TRANSCRIPT_ACTIVITY_PROJECTION_SECTIONS } =
            await import("@/sync/domains/plugins/ui/projectionSections");

        const snapshot = buildDeferredDaemonProjectionSections(
            DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1,
                projectionDigest: "d".repeat(64),
                projection: {
                    ...daemonProjection(4),
                    agentsById: {
                        codex: { id: "codex", title: "Codex", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                        claude: { id: "claude", title: "Claude", identity: { pluginId: "happier.agent.claude", localId: "claude" } },
                    },
                },
            }),
            { bindingOverlay: true },
        );

        const manifestDemands: Array<readonly string[] | undefined> = [];
        let bodyReadCount = 0;
        network.setRpcAckResponder(async request => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                throw new Error(`unexpected RPC ${request.method}`);
            }
            const payload = request.payload as Readonly<{
                sectionDemand?: readonly string[];
                sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] };
            }>;
            if (payload.sectionRead) {
                bodyReadCount += 1;
                return { ok: true, result: snapshot.read(payload.sectionRead.digest, payload.sectionRead.offset, payload.sectionRead.includeDigests) };
            }
            manifestDemands.push(payload.sectionDemand);
            return { ok: true, result: snapshot.describe(payload.sectionDemand) };
        });

        const parseSpy = vi.spyOn(PluginProjectionV2Schema, "safeParse");
        try {
            const lifetime = makeLifetime(profileId);
            const results = await Promise.all([
                loadDaemonMergedProjectionCacheEntry({ machineId: "machine-1", serverId: profileId, accountLifetime: lifetime, sections: ["agentsById#happier.agent.codex"], coalesceSameTick: true }),
                loadDaemonMergedProjectionCacheEntry({ machineId: "machine-1", serverId: profileId, accountLifetime: lifetime, sections: LIST_EXTENSION_PROJECTION_SECTIONS, coalesceSameTick: true }),
                loadDaemonMergedProjectionCacheEntry({ machineId: "machine-1", serverId: profileId, accountLifetime: lifetime, sections: TRANSCRIPT_ACTIVITY_PROJECTION_SECTIONS, coalesceSameTick: true }),
                loadDaemonMergedProjectionCacheEntry({ machineId: "machine-1", serverId: profileId, accountLifetime: lifetime, sections: SESSION_PLUGIN_UI_SECTIONS, coalesceSameTick: true }),
            ]);
            expect(results.every(r => r?.kind === "ready")).toBe(true);
            expect(manifestDemands).toHaveLength(1);
            // Union demand includes sections from ALL same-tick cold callers (not just the first narrow caller!).
            expect(manifestDemands[0]).toEqual(expect.arrayContaining([
                "agentsById#happier.agent.codex",
                ...LIST_EXTENSION_PROJECTION_SECTIONS,
                ...SESSION_PLUGIN_UI_SECTIONS,
            ]));
            // Single coalesced hydration + single boundary parse (not 4 staggered beside passes).
            expect(parseSpy).toHaveBeenCalledTimes(1);
            const totalAfterFirstOpen = describeRequests().length;
            expect(bodyReadCount).toBeLessThanOrEqual(3);

            // Second open of the same Session: 0 additional describe RPCs!
            const second = await loadDaemonMergedProjectionCacheEntry({
                machineId: "machine-1", serverId: profileId, accountLifetime: lifetime,
                sections: SESSION_PLUGIN_UI_SECTIONS, reuseFreshReady: true,
            });
            expect(second?.kind).toBe("ready");
            expect(describeRequests()).toHaveLength(totalAfterFirstOpen);
        } finally {
            parseSpy.mockRestore();
        }
    });

    it("issues imperative projection reads synchronously without microtask deferral when coalesceSameTick is omitted", async () => {
        const describeModule = await import("@/sync/ops/machineContributionRegistryProjection");
        const describeSpy = vi.spyOn(describeModule, "machineContributionRegistryProjectionDescribe");
        network.setRpcAckResponder(async (request) => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: true, result: { protocolVersion: 1, projection: daemonProjection(1) } };
            }
            throw new Error(`unexpected RPC ${request.method}`);
        });

        try {
            const lifetime = makeLifetime(profileId);
            const pending = loadDaemonMergedProjectionCacheEntry({
                machineId: "machine-imperative-sync",
                serverId: profileId,
                accountLifetime: lifetime,
                sections: ["actionsById#happier.inspector"],
                reuseFreshReady: true,
            });
            // Imperative callers (such as plugin surface Action acquisition) must dispatch describe immediately
            // before any microtask tick, never waiting behind the React-mount batching queue.
            expect(describeSpy).toHaveBeenCalledTimes(1);
            const entry = await pending;
            expect(entry?.kind).toBe("ready");
        } finally {
            describeSpy.mockRestore();
        }
    });

    it("omits sectionDemand on warm reload when IndexedDB section store already holds bodies so the daemon sends manifest-only (0 duplicate inlined bodies)", async () => {
        const hadIndexedDb = typeof globalThis.indexedDB !== "undefined";
        if (!hadIndexedDb) {
            const { IDBFactory } = await import("fake-indexeddb");
            vi.stubGlobal("indexedDB", new IDBFactory());
        }
        try {
            const { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema } =
                await import("@happier-dev/protocol/daemon/contributionRegistryProjection");
            const { forgetDaemonProjectionSectionStore } = await import("@/sync/ops/machineProjectionSectionStore");
            const snapshot = buildDeferredDaemonProjectionSections(
                DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                    protocolVersion: 1,
                    projectionDigest: "e".repeat(64),
                    projection: {
                        ...daemonProjection(5),
                        agentsById: {
                            codex: { id: "codex", title: "Codex", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                        },
                    },
                }),
                { bindingOverlay: true },
            );
            const manifestReplies: Array<{ sectionDemand?: readonly string[]; inlinedBodies: number }> = [];
            let bodyReads = 0;
            network.setRpcAckResponder(async request => {
                if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                    throw new Error(`unexpected RPC ${request.method}`);
                }
                const payload = request.payload as Readonly<{
                    sectionDemand?: readonly string[];
                    sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] };
                }>;
                if (payload.sectionRead) {
                    bodyReads += 1;
                    return { ok: true, result: snapshot.read(payload.sectionRead.digest, payload.sectionRead.offset, payload.sectionRead.includeDigests) };
                }
                const reply = snapshot.describe(payload.sectionDemand);
                manifestReplies.push({ sectionDemand: payload.sectionDemand, inlinedBodies: reply.bodies?.length ?? 0 });
                return { ok: true, result: reply };
            });

            const lifetime = makeLifetime(profileId);
            await forgetDaemonProjectionSectionStore(lifetime.scope);
            // 1) Cold load populates IndexedDB (and sends sectionDemand to inline bodies on cold start).
            const cold = await loadDaemonMergedProjectionCacheEntry({
                machineId: "machine-warm-reload", serverId: profileId, accountLifetime: lifetime,
                sections: ["agentsById#happier.agent.codex"],
            });
            expect(cold?.kind).toBe("ready");
            expect(manifestReplies[0]?.sectionDemand).toEqual(["agentsById#happier.agent.codex"]);
            expect(manifestReplies[0]?.inlinedBodies).toBeGreaterThan(0);

            // Allow async IndexedDB retain() to flush, then simulate a full page reload (clear in-memory cache).
            await new Promise(resolve => setTimeout(resolve, 50));
            clearDaemonMergedProjectionCacheForTests();
            bodyReads = 0;

            // 2) Warm reload: IndexedDB already has the bodies -> omit sectionDemand so manifest reply has 0 duplicate inlined bodies and 0 body reads!
            const warm = await loadDaemonMergedProjectionCacheEntry({
                machineId: "machine-warm-reload", serverId: profileId, accountLifetime: lifetime,
                sections: ["agentsById#happier.agent.codex"],
            });
            expect(warm?.kind).toBe("ready");
            expect(manifestReplies).toHaveLength(2);
            expect(manifestReplies[1]?.sectionDemand).toBeUndefined();
            expect(manifestReplies[1]?.inlinedBodies).toBe(0);
            expect(bodyReads).toBe(0);
            await forgetDaemonProjectionSectionStore(lifetime.scope);
        } finally {
            if (!hadIndexedDb) vi.unstubAllGlobals();
        }
    });

    it("answers hasStoredBodies synchronously with zero IndexedDB reads before RPC dispatch", async () => {
        const hadIndexedDb = typeof globalThis.indexedDB !== "undefined";
        if (!hadIndexedDb) {
            const { IDBFactory } = await import("fake-indexeddb");
            vi.stubGlobal("indexedDB", new IDBFactory());
        }
        try {
            const browserStorage = await import("@/sync/domains/state/browserRecordStorage");
            const { openDaemonProjectionSectionStore, forgetDaemonProjectionSectionStore } = await import("@/sync/ops/machineProjectionSectionStore");
            const scope = { serverId: "srv-sync-hint", accountId: "acct-sync-hint" } as const;
            await forgetDaemonProjectionSectionStore(scope);
            const readSpy = vi.spyOn(browserStorage, "readBrowserRecord");
            try {
                const storeA = openDaemonProjectionSectionStore(scope, "machine-a")!;
                const storeB = openDaemonProjectionSectionStore(scope, "machine-b")!;
                expect(storeA.hasStoredBodies()).toBe(false);
                expect(storeB.hasStoredBodies()).toBe(false);
                expect(readSpy).toHaveBeenCalledTimes(0);
            } finally {
                readSpy.mockRestore();
            }
        } finally {
            if (!hadIndexedDb) vi.unstubAllGlobals();
        }
    });

    it("persists bodies recovered from in-memory retainVerifiedOnAbort to IndexedDB so a subsequent warm reload makes 0 body RPCs", async () => {
        const hadIndexedDb = typeof globalThis.indexedDB !== "undefined";
        if (!hadIndexedDb) {
            const { IDBFactory } = await import("fake-indexeddb");
            vi.stubGlobal("indexedDB", new IDBFactory());
        }
        try {
            const { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema } =
                await import("@happier-dev/protocol/daemon/contributionRegistryProjection");
            const { forgetDaemonProjectionSectionStore } = await import("@/sync/ops/machineProjectionSectionStore");
            const snapshot = buildDeferredDaemonProjectionSections(
                DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                    protocolVersion: 1,
                    projectionDigest: "f".repeat(64),
                    projection: {
                        ...daemonProjection(6),
                        agentsById: {
                            codex: { id: "codex", title: "Codex", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                        },
                    },
                }),
                { bindingOverlay: true },
            );
            let bodyReads = 0;
            let abortOnFirstBodyRead: AbortController | null = new AbortController();
            network.setRpcAckResponder(async request => {
                if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                    throw new Error(`unexpected RPC ${request.method}`);
                }
                const payload = request.payload as Readonly<{
                    sectionDemand?: readonly string[];
                    sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] };
                }>;
                if (payload.sectionRead) {
                    bodyReads += 1;
                    if (abortOnFirstBodyRead) {
                        const ac = abortOnFirstBodyRead;
                        abortOnFirstBodyRead = null;
                        ac.abort();
                    }
                    return { ok: true, result: snapshot.read(payload.sectionRead.digest, payload.sectionRead.offset, payload.sectionRead.includeDigests) };
                }
                // On attempt 1, inline only agentsById so those verified bodies enter retainVerifiedOnAbort
                // while settingsById forces a sectionRead that aborts before store.retain() runs.
                const reply = snapshot.describe(abortOnFirstBodyRead ? ["agentsById#happier.agent.codex"] : undefined);
                return { ok: true, result: reply };
            });

            const lifetime = makeLifetime(profileId);
            await forgetDaemonProjectionSectionStore(lifetime.scope);

            // 1) Cold load 1 gets manifest (with inlined bodies verified & cached in shared memory on abort),
            //    then aborts while reading remaining section body -> store.retain() does NOT run!
            const aborted = await loadDaemonMergedProjectionCacheEntry({
                machineId: "machine-abort-persist", serverId: profileId, accountLifetime: lifetime,
                sections: ["agentsById#happier.agent.codex", "settingsById"],
                signal: abortOnFirstBodyRead!.signal,
            });
            expect(aborted).toBeNull();

            // 2) Cold load 2 completes: reuses inlined bodies from shared memory (retainVerifiedOnAbort)
            //    and fetches remaining body. Must persist ALL verified bodies to IndexedDB, not just the 1 new body!
            const completed = await loadDaemonMergedProjectionCacheEntry({
                machineId: "machine-abort-persist", serverId: profileId, accountLifetime: lifetime,
                sections: ["agentsById#happier.agent.codex", "settingsById"],
            });
            expect(completed?.kind).toBe("ready");

            await new Promise(resolve => setTimeout(resolve, 50));
            clearDaemonMergedProjectionCacheForTests();
            bodyReads = 0;

            // 3) Warm reload: IndexedDB must hold EVERY body (including those recovered via retainVerifiedOnAbort),
            //    so warm reload does 0 section body RPCs!
            const warm = await loadDaemonMergedProjectionCacheEntry({
                machineId: "machine-abort-persist", serverId: profileId, accountLifetime: lifetime,
                sections: ["agentsById#happier.agent.codex", "settingsById"],
            });
            expect(warm?.kind).toBe("ready");
            expect(bodyReads).toBe(0);
            await forgetDaemonProjectionSectionStore(lifetime.scope);
        } finally {
            if (!hadIndexedDb) vi.unstubAllGlobals();
        }
    });
});

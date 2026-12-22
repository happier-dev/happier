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
});

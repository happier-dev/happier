import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/dev/testkit/hooks/createDeferred";
import { resetRuntimeFetch, setRuntimeFetch } from "@/utils/system/runtimeFetch";
import { probeAuthenticatedServerAuthPingEndpoint } from "@/sync/api/capabilities/probeAuthenticatedServerAuthPingEndpoint";
import { readMachineCensus, resetMachineRowReadsForTests } from "@/sync/api/machines/machineRowsApi";
import { loadSyncSingletonForTests } from "@/dev/testkit/harness/syncSingletonLoader";
import { installDisconnectedServerSocketBoundary } from "@/dev/testkit/harness/serverAccountConnectionHarness";

vi.mock("@/modal", async () => (await import("@/dev/testkit/mocks/modal")).createModalModuleMock({ confirmResult: true }).module);

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

afterEach(() => {
    resetRuntimeFetch();
    resetMachineRowReadsForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe("Cold-boot duplicate GET coalescing cost contract (P03 Pattern 2)", () => {
    it("coalesces concurrent GET /v1/auth/ping probes for the same endpoint + token to 1 GET", async () => {
        const deferred = createDeferred<Response>();
        const fetchMock = vi.fn(async () => await deferred.promise);
        setRuntimeFetch(fetchMock);

        const p1 = probeAuthenticatedServerAuthPingEndpoint({ endpoint: "https://boot.example.test", token: "tok-1" });
        const p2 = probeAuthenticatedServerAuthPingEndpoint({ endpoint: "https://boot.example.test/", token: "tok-1" });
        const p3 = probeAuthenticatedServerAuthPingEndpoint({ endpoint: "https://boot.example.test", token: "tok-1" });

        await Promise.resolve();
        deferred.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }));

        const results = await Promise.all([p1, p2, p3]);
        expect(results.every((r: { status: string }) => r.status === "ready")).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("coalesces concurrent GET /v1/machines census calls across prepared vs profile transports and ambient requests to 1 GET", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `boot-machines-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const home = await upsertAndActivateServer({ serverUrl: "https://machines-boot.example.test", name: "Machines Boot" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LTEifQ.sig" };

        const deferred = createDeferred<Response>();
        const requestCount = { n: 0 };
        setRuntimeFetch(async () => {
            requestCount.n += 1;
            const res = await deferred.promise;
            return res.clone();
        });

        const prepared = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            prepared: {
                endpointUrl: home.serverUrl,
                generation: 1,
                scope: {},
                request: (async (_path: string, _init: RequestInit | undefined, _opts: unknown, consume?: (response: Response) => Promise<unknown>) => {
                    requestCount.n += 1;
                    const res = (await deferred.promise).clone();
                    return consume ? await consume(res) : res;
                }) as any,
            },
        });
        const profile = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });

        const r1 = readMachineCensus({
            readTransport: prepared,
            request: async () => { throw new Error("unused"); },
            headers: {},
            compactRevoked: true,
            daemonStateScope: "active",
        });
        const r2 = readMachineCensus({
            readTransport: profile,
            request: async () => { throw new Error("unused"); },
            headers: {},
            compactRevoked: true,
            daemonStateScope: "active",
        });

        await Promise.resolve();
        await Promise.resolve();
        deferred.resolve(new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } }));

        const [a, b] = await Promise.all([r1, r2]);
        expect(a.rows).toEqual([]);
        expect(b.rows).toEqual([]);
        expect(requestCount.n).toBe(1);
    });

    it("coalesces concurrent session-follow-rules, session-follow-preferences, and session-delivery-mutes boot reads to 1 GET each", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `boot-follow-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { switchConnectionToActiveServer } = await import("@/sync/runtime/orchestration/connectionManager");
        const { storage } = await import("@/sync/domains/state/storageStore");
        const { TokenStorage } = await import("@/auth/storage/tokenStorage");
        const { createRootLayoutFeaturesResponse } = await import("@/dev/testkit/fixtures/featureFixtures");
        const { primeServerFeaturesSnapshot } = await import("@/sync/api/capabilities/serverFeaturesClient");
        const { readSessionFollowRules, readSessionFollowRuleInputs } = await import("@/sync/api/session/sessionFollowRulesApi");
        const { readAccountSessionDeliveryMutedScopes } = await import("@/sync/api/session/sessionFollowApi");

        const active = await upsertAndActivateServer({ serverUrl: "https://follow-boot.example.test", name: "Follow Boot" });
        await switchConnectionToActiveServer();
        const accountId = "acct-follow-boot";
        storage.getState().activateProfileScope({ serverId: active.id, accountId });
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString("base64url")}.sig`;
        vi.spyOn(TokenStorage, "getCredentialsForServerUrl").mockResolvedValue({ token });
        primeServerFeaturesSnapshot({
            serverId: active.id,
            snapshot: {
                status: "ready",
                features: createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true } } } }),
            },
        });

        const counts = new Map<string, number>();
        const rulesGate = createDeferred<void>();
        const prefsGate = createDeferred<void>();
        const mutesGate = createDeferred<void>();
        setRuntimeFetch(async (url) => {
            const path = new URL(String(url)).pathname;
            counts.set(path, (counts.get(path) ?? 0) + 1);
            if (path === "/v1/auth/ping") return new Response("{}", { status: 200 });
            if (path === "/v2/account/settings") return Response.json({ version: 1, content: { t: "plain", v: {} } });
            if (path === "/v1/account/encryption/currentness") {
                return Response.json({ mode: "plain", version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
            }
            if (path === "/v2/account/session-follow-rules") {
                await rulesGate.promise;
                return Response.json({ rules: [] });
            }
            if (path === "/v2/account/session-follow-preferences") {
                await prefsGate.promise;
                return Response.json({ assigned: true, direct: false, team: false, group: false });
            }
            if (path === "/v2/account/session-delivery-mutes") {
                await mutesGate.promise;
                return Response.json({ scopes: [] });
            }
            return Response.json({});
        });

        const f1 = readSessionFollowRules(active.id, undefined, { expectedAccountId: accountId });
        const f2 = readSessionFollowRules(active.id, undefined, { expectedAccountId: accountId });
        const f3 = readSessionFollowRuleInputs(active.id, undefined, { expectedAccountId: accountId });
        const m1 = readAccountSessionDeliveryMutedScopes({ serverId: active.id, accountId });
        const m2 = readAccountSessionDeliveryMutedScopes({ serverId: active.id, accountId });

        await new Promise((resolve) => setTimeout(resolve, 20));
        rulesGate.resolve();
        prefsGate.resolve();
        mutesGate.resolve();

        const [rf1, rf2, rf3, rm1, rm2] = await Promise.all([f1, f2, f3, m1, m2]);
        expect(rf1.status).toBe("ready");
        expect(rf2.status).toBe("ready");
        expect(rf3.status).toBe("ready");
        expect(rm1).toEqual([]);
        expect(rm2).toEqual([]);
        expect(counts.get("/v2/account/session-follow-rules")).toBe(1);
        expect(counts.get("/v2/account/session-follow-preferences")).toBe(1);
        expect(counts.get("/v2/account/session-delivery-mutes")).toBe(1);
    });

    it("coalesces concurrent refreshMachinePools calls for the same Home to 1 POST /v1/machines/pools/list", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `boot-pools-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { switchConnectionToActiveServer } = await import("@/sync/runtime/orchestration/connectionManager");
        const { storage } = await import("@/sync/domains/state/storageStore");
        const { TokenStorage } = await import("@/auth/storage/tokenStorage");
        const { createRootLayoutFeaturesResponse } = await import("@/dev/testkit/fixtures/featureFixtures");
        const { primeServerFeaturesSnapshot } = await import("@/sync/api/capabilities/serverFeaturesClient");
        const { refreshMachinePools } = await import("@/sync/ops/machinePools");

        const active = await upsertAndActivateServer({ serverUrl: "https://pools-boot.example.test", name: "Pools Boot" });
        await switchConnectionToActiveServer();
        const accountId = "acct-pools-boot";
        storage.getState().activateProfileScope({ serverId: active.id, accountId });
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString("base64url")}.sig`;
        vi.spyOn(TokenStorage, "getCredentialsForServerUrl").mockResolvedValue({ token });
        primeServerFeaturesSnapshot({
            serverId: active.id,
            snapshot: {
                status: "ready",
                features: createRootLayoutFeaturesResponse({ features: { machines: { pools: { enabled: true } } } }),
            },
        });

        let poolListCalls = 0;
        const gate = createDeferred<void>();
        setRuntimeFetch(async (url) => {
            const path = new URL(String(url)).pathname;
            if (path === "/v1/auth/ping") return new Response("{}", { status: 200 });
            if (path === "/v2/account/settings") return Response.json({ version: 1, content: { t: "plain", v: {} } });
            if (path === "/v1/account/encryption/currentness") {
                return Response.json({ mode: "plain", version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
            }
            if (path === "/v1/machines/pools/list") {
                poolListCalls += 1;
                await gate.promise;
                return Response.json({ pools: [] });
            }
            return Response.json({});
        });

        const p1 = refreshMachinePools(active.id);
        const p2 = refreshMachinePools(active.id);
        const p3 = refreshMachinePools(active.id);
        await new Promise((resolve) => setTimeout(resolve, 25));
        gate.resolve();

        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1).toEqual([]);
        expect(r2).toEqual([]);
        expect(r3).toEqual([]);
        expect(poolListCalls).toBe(1);
    });
});

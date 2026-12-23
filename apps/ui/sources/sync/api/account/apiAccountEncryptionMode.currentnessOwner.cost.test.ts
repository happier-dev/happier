import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/dev/testkit/hooks/createDeferred";
import { resetRuntimeFetch, setRuntimeFetch } from "@/utils/system/runtimeFetch";
import { loadSyncSingletonForTests } from "@/dev/testkit/harness/syncSingletonLoader";
import { installDisconnectedServerSocketBoundary } from "@/dev/testkit/harness/serverAccountConnectionHarness";
import { bindAccountEncryptionObservation } from "@/sync/http/accountEncryptionObservationBinding";
import { createServerFetchAtEndpoint } from "@/sync/http/client";

vi.mock("@/modal", async () => (await import("@/dev/testkit/mocks/modal")).createModalModuleMock({ confirmResult: true }).module);

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

afterEach(() => {
    resetRuntimeFetch();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe("apiAccountEncryptionMode canonical currentness owner cost contract", () => {
    it("coalesces concurrent ambient, { request, readTransport }, and socket observation reads to 1 GET", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-coal-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const {
            createSocketAccountEncryptionObservation,
            fetchAccountEncryptionIdentity,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-coal.example.test", name: "Curr Owner Coal" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LWNvYWwifQ.sig" };

        const gate = createDeferred<void>();
        let currentnessCalls = 0;
        const makePayload = () => Response.json({
            mode: "plain",
            version: 1,
            settingsVersion: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
        });
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                currentnessCalls += 1;
                await gate.promise;
                return makePayload();
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const prepared = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            prepared: {
                endpointUrl: home.serverUrl,
                generation: 1,
                scope: {},
                request: (async (_path: string, _init: RequestInit | undefined, _opts: unknown, consume?: (response: Response) => Promise<unknown>) => {
                    currentnessCalls += 1;
                    await gate.promise;
                    const res = makePayload();
                    return consume ? await consume(res) : res;
                }) as any,
            },
        });
        const profile = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        const observation = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
        });
        try {
            observation.connected();
            const p1 = fetchAccountEncryptionIdentity(credentials, { usage: "identity" });
            const p2 = fetchAccountEncryptionIdentity(credentials, { usage: "identity", request: rawRequest, readTransport: prepared });
            const p3 = fetchAccountEncryptionIdentity(credentials, { usage: "identity", request: rawRequest, readTransport: profile });
            const p4 = observation.binding.read();

            await new Promise((resolve) => setTimeout(resolve, 20));
            gate.resolve();

            const [r1, r2, r3, r4] = await Promise.all([p1, p2, p3, p4]);
            expect(r1.mode).toBe("plain");
            expect(r2.mode).toBe("plain");
            expect(r3.mode).toBe("plain");
            expect(r4.mode).toBe("plain");
            expect(currentnessCalls, "ambient + {request, readTransport} + socket observation must share 1 GET").toBe(1);
        } finally {
            observation.dispose();
            invalidateAccountEncryptionModeCache();
        }
    });

    it("reuses the initial pre-connect boot currentness across sequential boot waves and initial socket connect (1 GET), while disconnect and invalidation still fetch fresh", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-boot-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const {
            createSocketAccountEncryptionObservation,
            fetchAccountEncryptionIdentity,
            fetchOperationAccountEncryptionIdentity,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-boot.example.test", name: "Curr Owner Boot" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LWJvb3QifQ.sig" };

        let currentnessCalls = 0;
        let version = 1;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                currentnessCalls += 1;
                return Response.json({
                    mode: "plain",
                    version,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: version,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const observation = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
        });
        const boundRequest = bindAccountEncryptionObservation(
            (path: string, init?: RequestInit, opts?: any) => rawRequest(path, init, opts),
            observation.binding,
        );
        const profile = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        try {
            // 1. Pre-connect boot wave #1: socket not connected yet -> 1 GET.
            const w1 = await fetchOperationAccountEncryptionIdentity(credentials, { request: boundRequest, readTransport: profile });
            expect(w1.mode).toBe("plain");
            expect(currentnessCalls).toBe(1);

            // 2. Sequential pre-connect boot wave #2 (after wave #1 settled): must reuse boot witness -> still 1 GET.
            const w2 = await fetchOperationAccountEncryptionIdentity(credentials, { request: boundRequest, readTransport: profile });
            expect(w2.mode).toBe("plain");
            expect(currentnessCalls, "sequential pre-connect boot wave must reuse boot witness").toBe(1);

            // 3. Initial socket connect -> post-connect read settles observation from boot witness -> still 1 GET.
            observation.connected();
            const w3 = await fetchOperationAccountEncryptionIdentity(credentials, { request: boundRequest, readTransport: profile });
            expect(w3.mode).toBe("plain");
            expect(currentnessCalls, "initial socket connect must not re-fetch boot witness").toBe(1);

            // 4. Real disconnect + reconnect MUST fetch fresh from server.
            version = 2;
            observation.disconnected();
            observation.connected();
            const w4 = await fetchOperationAccountEncryptionIdentity(credentials, { request: boundRequest, readTransport: profile });
            expect(w4.updatedAt).toBe(2);
            expect(currentnessCalls, "disconnect + reconnect must fetch fresh").toBe(2);

            // 5. Explicit invalidation MUST fetch fresh from server.
            version = 3;
            invalidateAccountEncryptionModeCache({ serverId: home.id });
            const w5 = await fetchOperationAccountEncryptionIdentity(credentials, { request: boundRequest, readTransport: profile });
            expect(w5.updatedAt).toBe(3);
            expect(currentnessCalls, "invalidation must fetch fresh").toBe(3);
        } finally {
            observation.dispose();
            invalidateAccountEncryptionModeCache();
        }
    });

    it("adopts a pre-socket boot currentness read when the socket observation initializes (1 GET across pre-socket, pre-connect, and initial connect)", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-presock-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const {
            createSocketAccountEncryptionObservation,
            fetchAccountEncryptionIdentity,
            fetchOperationAccountEncryptionIdentity,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-presock.example.test", name: "Curr Owner PreSock" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LXByZXNvY2sifQ.sig" };

        let currentnessCalls = 0;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                currentnessCalls += 1;
                return Response.json({
                    mode: "plain",
                    version: 1,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const profile = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        // 1. Pre-socket boot read (opted into socket boot handoff) -> 1 GET.
        const w1 = await fetchAccountEncryptionIdentity(credentials, {
            request: rawRequest,
            readTransport: profile,
            usage: "identity",
            seedSocketBootWitness: true,
        });
        expect(w1.mode).toBe("plain");
        expect(currentnessCalls).toBe(1);

        // Transport-withdrawal during initial socket setup must not discard the pre-socket boot witness.
        invalidateAccountEncryptionModeCache({ serverId: home.id, reason: "transport-withdrawal" });

        // 2. Socket observation initializes and adopts the pre-socket boot witness.
        const observation = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
        });
        const boundRequest = bindAccountEncryptionObservation(
            (path: string, init?: RequestInit, opts?: any) => rawRequest(path, init, opts),
            observation.binding,
        );
        try {
            const w2 = await fetchOperationAccountEncryptionIdentity(credentials, { request: boundRequest, readTransport: profile });
            expect(w2.mode).toBe("plain");
            expect(currentnessCalls, "pre-connect read after socket init must reuse adopted boot witness").toBe(1);

            observation.connected();
            const w3 = await fetchOperationAccountEncryptionIdentity(credentials, { request: boundRequest, readTransport: profile });
            expect(w3.mode).toBe("plain");
            expect(currentnessCalls, "post-connect read must reuse adopted boot witness").toBe(1);
        } finally {
            observation.dispose();
            invalidateAccountEncryptionModeCache();
        }
    });

    it("reuses the pre-socket boot witness across sequential pre-socket readTransport reads and staged socket connect (1 GET), while real invalidation still fetches fresh", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-presock-seq-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const {
            createSocketAccountEncryptionObservation,
            fetchOperationAccountEncryptionIdentity,
            fetchAccountEncryptionIdentity,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-presock-seq.example.test", name: "Curr Owner PreSock Seq" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LXByZXNvY2stc2VxIn0.sig" };

        let currentnessCalls = 0;
        let version = 1;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                currentnessCalls += 1;
                return Response.json({
                    mode: "plain",
                    version,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: version,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const profile = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        const prepared = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            prepared: {
                endpointUrl: home.serverUrl,
                generation: 1,
                scope: {},
                request: (async (_path: string, _init: RequestInit | undefined, _opts: unknown, consume?: (response: Response) => Promise<unknown>) => {
                    currentnessCalls += 1;
                    const res = Response.json({
                        mode: "plain",
                        version,
                        settingsVersion: 1,
                        signingKeyFingerprint: null,
                        contentKeyFingerprint: null,
                        updatedAt: version,
                    });
                    return consume ? await consume(res) : res;
                }) as any,
            },
        });
        // 1. First pre-socket boot read (opted into socket boot handoff) -> 1 GET.
        const w1 = await fetchAccountEncryptionIdentity(credentials, {
            request: rawRequest,
            readTransport: profile,
            usage: "identity",
            seedSocketBootWitness: true,
        });
        expect(w1.mode).toBe("plain");
        expect(currentnessCalls).toBe(1);

        // 2. Staged socket observation initializes, adopts witness, and connects before publish();
        //    ambient and unbound prepared readTransport callers must reuse the socket-owned witness -> still 1 GET.
        const observation = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
            staged: true,
        });
        try {
            const w2 = await fetchAccountEncryptionIdentity(credentials, { usage: "identity" });
            expect(w2.mode).toBe("plain");
            expect(currentnessCalls, "ambient read while socket is connecting must reuse adopted boot witness").toBe(1);

            observation.connected();
            const w3 = await fetchOperationAccountEncryptionIdentity(credentials, { request: rawRequest, readTransport: prepared });
            expect(w3.mode).toBe("plain");
            expect(currentnessCalls, "unbound prepared readTransport after staged socket connect must reuse boot witness").toBe(1);

            // 3. Real invalidation MUST discard boot witness and fetch fresh.
            version = 2;
            invalidateAccountEncryptionModeCache({ serverId: home.id });
            const w4 = await fetchOperationAccountEncryptionIdentity(credentials, { request: rawRequest, readTransport: profile });
            expect(w4.updatedAt).toBe(2);
            expect(currentnessCalls, "real invalidation must discard boot witness and fetch fresh").toBe(2);
        } finally {
            observation.dispose();
            invalidateAccountEncryptionModeCache();
        }
    });

    it("shares 1 currentness GET across resolveScopedAccountEncryption, socket init, and pre-connect readTransport (Warm Reopen contract)", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-warm-reopen-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const { resolveScopedAccountEncryption } = await import("@/sync/encryption/scopedAccountEncryption");
        const {
            createSocketAccountEncryptionObservation,
            fetchAccountEncryptionIdentity,
            fetchOperationAccountEncryptionIdentity,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-warm-reopen.example.test", name: "Curr Owner Warm Reopen" });
        const credentials = {
            token: "e30.eyJzdWIiOiJhY2N0LXdhcm0tcmVvcGVuIn0.sig",
            secret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            custody: "historical" as const,
        };

        let currentnessCalls = 0;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                currentnessCalls += 1;
                return Response.json({
                    mode: "plain",
                    version: 1,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const profile = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        // 1. Warm Reopen caller #1: resolveScopedAccountEncryption (with syncInit/switchServer seedSocketBootWitness: true) before socket init -> 1 GET.
        const encryption = await resolveScopedAccountEncryption({
            serverId: home.id,
            serverUrl: home.serverUrl,
            credentials,
            seedSocketBootWitness: true,
        });
        expect(encryption).toBeNull();
        expect(currentnessCalls).toBe(1);

        // 2. Socket observation initializes and adopts the pre-socket boot witness recorded by resolveScopedAccountEncryption.
        const observation = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
        });
        try {
            // 3. Warm Reopen caller #2: pre-connect readTransport caller must reuse adopted boot witness -> still 1 GET.
            const w2 = await fetchOperationAccountEncryptionIdentity(credentials, { request: rawRequest, readTransport: profile });
            expect(w2.mode).toBe("plain");
            expect(currentnessCalls, "Warm Reopen resolveScopedAccountEncryption + socket init + readTransport must share 1 GET").toBe(1);
        } finally {
            observation.dispose();
            invalidateAccountEncryptionModeCache();
        }
    });

    it("carries typed Home admission refusals (credential_scope_retired and update_required) once per attempt whether admission joins or initiates the shared flight", async () => {
        const cases = [
            {
                name: "credential_scope_retired",
                status: 401,
                body: { error: "credential_scope_retired" },
                expectedVerdict: { kind: "auth_failed", status: 401, code: "credential_scope_retired", retryable: false },
            },
            {
                name: "operation_update_required",
                status: 426,
                body: {
                    kind: "update_required",
                    operation: "account.encryption.currentness",
                    component: "client",
                    reason: "client_upgrade_required",
                },
                expectedVerdict: {
                    kind: "update_required",
                    status: 426,
                    retryable: false,
                    requirement: {
                        kind: "update_required",
                        operation: "account.encryption.currentness",
                        component: "client",
                        reason: "client_upgrade_required",
                    },
                },
            },
        ] as const;

        for (const position of ["joining", "initiating"] as const) {
            for (const testCase of cases) {
                vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-refusal-${position}-${testCase.name}-${crypto.randomUUID()}`);
                const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
                const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
                const { resolveScopedAccountEncryption } = await import("@/sync/encryption/scopedAccountEncryption");
                const {
                    fetchOperationAccountEncryptionIdentity,
                    invalidateAccountEncryptionModeCache,
                } = await import("./apiAccountEncryptionMode");

                const home = await upsertAndActivateServer({
                    serverUrl: `https://curr-owner-${position}-${testCase.name}.example.test`,
                    name: `Curr Owner ${position} ${testCase.name}`,
                });
                const credentials = {
                    token: `e30.${Buffer.from(JSON.stringify({ sub: `acct-${position}-${testCase.name}` })).toString("base64url")}.sig`,
                    secret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
                    custody: "historical" as const,
                };

                const entered = createDeferred<void>();
                const gate = createDeferred<void>();
                let currentnessCalls = 0;
                setRuntimeFetch(async (url) => {
                    if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                        currentnessCalls += 1;
                        entered.resolve();
                        await gate.promise;
                        return Response.json(testCase.body, { status: testCase.status });
                    }
                    return new Response("{}", { status: 200 });
                });

                const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
                const profile = createCapturedServerReadTransport({
                    serverId: home.id,
                    credentials,
                    profile: { serverUrl: home.serverUrl },
                });

                const published: Array<{ kind: string }> = [];
                const startNonAdmission = () => fetchOperationAccountEncryptionIdentity(credentials, {
                    request: rawRequest,
                    readTransport: profile,
                });
                const startAdmission = () => resolveScopedAccountEncryption({
                    serverId: home.id,
                    serverUrl: home.serverUrl,
                    credentials,
                    onAdmission: {
                        isCurrent: () => true,
                        publish: (verdict) => { published.push(verdict as { kind: string }); },
                    },
                });

                const firstPromise = position === "joining" ? startNonAdmission() : startAdmission();
                await entered.promise;
                const secondPromise = position === "joining" ? startAdmission() : startNonAdmission();

                await new Promise((resolve) => setTimeout(resolve, 20));
                gate.resolve();

                await expect(firstPromise).rejects.toThrow();
                await expect(secondPromise).rejects.toThrow();
                const terminalPublished = published.filter((v) => v.kind !== "selected" && v.kind !== "connecting");
                expect(currentnessCalls, `${position}/${testCase.name}: shared flight must issue 1 physical GET`).toBe(1);
                expect(terminalPublished, `${position}/${testCase.name}: must publish exactly one typed terminal refusal`).toEqual([testCase.expectedVerdict]);

                invalidateAccountEncryptionModeCache();
            }
        }
    });

    it("retains attached socket typed 426 refusal with zero HTTP retry even when a subsequent request would return 200", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-426-noretry-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const { readHomeAdmissionRequestRejection } = await import("@/sync/runtime/connectivity/homeAdmissionReadiness");
        const {
            createSocketAccountEncryptionObservation,
            fetchOperationAccountEncryptionIdentity,
            fetchBorrowedAccountEncryptionCurrentness,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-426-noretry.example.test", name: "Curr Owner 426" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LTQyNi1ub3JldHJ5In0.sig" };

        let currentnessCalls = 0;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                currentnessCalls += 1;
                if (currentnessCalls === 1) {
                    return Response.json({
                        kind: "update_required",
                        operation: "account.encryption.currentness",
                        component: "client",
                        reason: "client_upgrade_required",
                    }, { status: 426 });
                }
                return Response.json({
                    mode: "plain",
                    version: 1,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const observation = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
        });
        const boundRequest = bindAccountEncryptionObservation(
            (path: string, init?: RequestInit, opts?: any) => rawRequest(path, init, opts),
            observation.binding,
        );
        const profile = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        try {
            observation.connected();
            const opError = await fetchOperationAccountEncryptionIdentity(credentials, {
                request: boundRequest,
                readTransport: profile,
            }).catch((e) => e);
            expect(currentnessCalls, "operation read must not retry after attached socket typed 426").toBe(1);
            expect(readHomeAdmissionRequestRejection(opError)).toMatchObject({ kind: "update_required", status: 426 });

            // Verify fetchBorrowedAccountEncryptionCurrentness on a fresh connected socket also retains typed 426 with zero retry.
            observation.dispose();
            currentnessCalls = 0;
            const observation2 = createSocketAccountEncryptionObservation({
                credentials,
                serverId: home.id,
                endpointUrl: home.serverUrl,
                runtimeOrigin: home.serverUrl,
                homeCarrierEndpointId: null,
                request: rawRequest,
                isCurrent: () => true,
            });
            const boundRequest2 = bindAccountEncryptionObservation(
                (path: string, init?: RequestInit, opts?: any) => rawRequest(path, init, opts),
                observation2.binding,
            );
            try {
                observation2.connected();
                const borrowedError = await fetchBorrowedAccountEncryptionCurrentness(credentials, {
                    request: boundRequest2,
                    readTransport: profile,
                }).catch((e) => e);
                expect(currentnessCalls, "borrowed read must not retry after attached socket typed 426").toBe(1);
                expect(readHomeAdmissionRequestRejection(borrowedError)).toMatchObject({ kind: "update_required", status: 426 });
            } finally {
                observation2.dispose();
            }
        } finally {
            observation.dispose();
            invalidateAccountEncryptionModeCache();
        }
    });

    it("keeps a prepareRequest transport isolated from an ordinary transport for the same endpoint so prepareRequest always runs", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-prepare-iso-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const {
            fetchAccountEncryptionIdentity,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-prepare-iso.example.test", name: "Curr Owner Prepare Iso" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LXByZXBhcmUtaXNvIn0.sig" };

        const gate = createDeferred<void>();
        const entered = createDeferred<void>();
        let currentnessCalls = 0;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                currentnessCalls += 1;
                entered.resolve();
                await gate.promise;
                return Response.json({
                    mode: "plain",
                    version: 1,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const ordinary = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        let prepareCalls = 0;
        const withPrepare = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
            prepareRequest: async (_path, init) => {
                prepareCalls += 1;
                return init;
            },
        });
        try {
            const p1 = fetchAccountEncryptionIdentity(credentials, { usage: "identity", request: rawRequest, readTransport: ordinary });
            await entered.promise;
            const p2 = fetchAccountEncryptionIdentity(credentials, { usage: "identity", request: rawRequest, readTransport: withPrepare });
            await new Promise((resolve) => setTimeout(resolve, 20));
            gate.resolve();
            const [r1, r2] = await Promise.all([p1, p2]);
            expect(r1.mode).toBe("plain");
            expect(r2.mode).toBe("plain");
            expect(prepareCalls, "prepareRequest transport must still run prepareRequest alongside an ordinary transport").toBe(1);
            expect(currentnessCalls, "prepareRequest transport must not coalesce onto an ordinary transport").toBe(2);
        } finally {
            invalidateAccountEncryptionModeCache();
        }
    });

    it("observes v2 on a new same-Home connection after a finite v1 read and an abandoned connection attempt", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-abandoned-v2-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const {
            createSocketAccountEncryptionObservation,
            fetchAccountEncryptionIdentity,
            fetchOperationAccountEncryptionIdentity,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-abandoned-v2.example.test", name: "Curr Owner Abandoned V2" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LWFiYW5kb25lZC12MiJ9.sig" };

        let version = 1;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                return Response.json({
                    mode: "plain",
                    version,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: version,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const profile = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        // 1. Finite pre-socket read sees v1.
        const w1 = await fetchOperationAccountEncryptionIdentity(credentials, { request: rawRequest, readTransport: profile });
        expect(w1.updatedAt).toBe(1);

        // 2. First connection attempt adopts v1 and is abandoned before connecting.
        const abandoned = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
        });
        abandoned.dispose("transport-withdrawal");

        // 3. Server moves to v2; a new same-Home connection must observe v2, not stale v1.
        version = 2;
        const fresh = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
        });
        try {
            fresh.connected();
            const w2 = await fresh.binding.read();
            expect(w2.updatedAt, "new same-Home connection after abandoned attempt must observe v2").toBe(2);
        } finally {
            fresh.dispose();
            invalidateAccountEncryptionModeCache();
        }
    });

    it("does not coalesce across URL-prefix endpoints or distinct carrier IDs", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-exact-scope-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const {
            fetchAccountEncryptionIdentity,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://home.example.test", name: "Home Prefix" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LXByZWZpeCJ9.sig" };

        const gate = createDeferred<void>();
        const entered = createDeferred<void>();
        let directCalls = 0;
        let prefixCalls = 0;
        let carrierCalls = 0;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                directCalls += 1;
                entered.resolve();
                await gate.promise;
                return Response.json({
                    mode: "plain",
                    version: 1,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        const direct = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            profile: { serverUrl: home.serverUrl },
        });
        const prefixTarget = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            prepared: {
                endpointUrl: "https://home.example.test.evil",
                generation: 1,
                scope: {},
                request: (async (_path: string, _init: RequestInit | undefined, _opts: unknown, consume?: (response: Response) => Promise<unknown>) => {
                    prefixCalls += 1;
                    await gate.promise;
                    const res = Response.json({
                        mode: "plain",
                        version: 2,
                        settingsVersion: 1,
                        signingKeyFingerprint: null,
                        contentKeyFingerprint: null,
                        updatedAt: 2,
                    });
                    return consume ? await consume(res) : res;
                }) as any,
            },
        });
        const carrierTarget = createCapturedServerReadTransport({
            serverId: home.id,
            credentials,
            prepared: {
                endpointUrl: home.serverUrl,
                homeCarrier: { endpointId: "carrier-1" } as any,
                generation: 1,
                scope: {},
                request: (async (_path: string, _init: RequestInit | undefined, _opts: unknown, consume?: (response: Response) => Promise<unknown>) => {
                    carrierCalls += 1;
                    await gate.promise;
                    const res = Response.json({
                        mode: "plain",
                        version: 3,
                        settingsVersion: 1,
                        signingKeyFingerprint: null,
                        contentKeyFingerprint: null,
                        updatedAt: 3,
                    });
                    return consume ? await consume(res) : res;
                }) as any,
            },
        });
        try {
            const pDirect = fetchAccountEncryptionIdentity(credentials, { usage: "identity", request: rawRequest, readTransport: direct });
            await entered.promise;
            const pPrefix = fetchAccountEncryptionIdentity(credentials, { usage: "identity", request: rawRequest, readTransport: prefixTarget });
            const pCarrier = fetchAccountEncryptionIdentity(credentials, { usage: "identity", request: rawRequest, readTransport: carrierTarget });
            await new Promise((resolve) => setTimeout(resolve, 20));
            gate.resolve();
            const [rDirect, rPrefix, rCarrier] = await Promise.all([pDirect, pPrefix, pCarrier]);
            expect(rDirect.updatedAt).toBe(1);
            expect(rPrefix.updatedAt).toBe(2);
            expect(rCarrier.updatedAt).toBe(3);
            expect(directCalls).toBe(1);
            expect(prefixCalls, "URL-prefix endpoint must not coalesce onto canonical Home").toBe(1);
            expect(carrierCalls, "distinct carrier endpointId must not coalesce onto direct Home").toBe(1);
        } finally {
            invalidateAccountEncryptionModeCache();
        }
    });

    it("never lets a cold finite resolveScopedAccountEncryption v1 read mask v2 on a later first-ever socket connection", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `curr-owner-cold-finite-v2-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { resolveScopedAccountEncryption } = await import("@/sync/encryption/scopedAccountEncryption");
        const {
            createSocketAccountEncryptionObservation,
            invalidateAccountEncryptionModeCache,
        } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-owner-cold-finite-v2.example.test", name: "Curr Owner Cold Finite V2" });
        const credentials = {
            token: "e30.eyJzdWIiOiJhY2N0LWNvbGQtZmluaXRlLXYyIn0.sig",
            secret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            custody: "historical" as const,
        };

        let version = 1;
        setRuntimeFetch(async (url) => {
            if (new URL(String(url)).pathname === "/v1/account/encryption/currentness") {
                return Response.json({
                    mode: "plain",
                    version,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: version,
                });
            }
            return new Response("{}", { status: 200 });
        });

        const rawRequest = createServerFetchAtEndpoint({ endpointUrl: home.serverUrl, serverId: home.id, credentials });
        // 1. Cold finite scoped reader (like resolveServerAccountRequestContext, without seedSocketBootWitness) observes v1.
        const encryption = await resolveScopedAccountEncryption({
            serverId: home.id,
            serverUrl: home.serverUrl,
            credentials,
        });
        expect(encryption).toBeNull();

        // 2. Server moves to v2 before any socket has ever been constructed.
        version = 2;

        // 3. First-ever socket connection starts and connects -> must observe v2, never stale v1.
        const firstSocket = createSocketAccountEncryptionObservation({
            credentials,
            serverId: home.id,
            endpointUrl: home.serverUrl,
            runtimeOrigin: home.serverUrl,
            homeCarrierEndpointId: null,
            request: rawRequest,
            isCurrent: () => true,
        });
        try {
            firstSocket.connected();
            const w2 = await firstSocket.binding.read();
            expect(w2.updatedAt, "first-ever socket connection must observe v2, not stale v1 from prior cold finite scoped read").toBe(2);
        } finally {
            firstSocket.dispose();
            invalidateAccountEncryptionModeCache();
        }
    });
});

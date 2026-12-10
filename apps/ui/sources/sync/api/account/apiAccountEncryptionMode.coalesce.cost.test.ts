import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/dev/testkit/hooks/createDeferred";
import { resetRuntimeFetch, setRuntimeFetch } from "@/utils/system/runtimeFetch";
import { loadSyncSingletonForTests } from "@/dev/testkit/harness/syncSingletonLoader";
import { installDisconnectedServerSocketBoundary } from "@/dev/testkit/harness/serverAccountConnectionHarness";

vi.mock("@/modal", async () => (await import("@/dev/testkit/mocks/modal")).createModalModuleMock({ confirmResult: true }).module);

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

afterEach(() => {
    resetRuntimeFetch();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe("apiAccountEncryptionMode currentness coalescing cost contract (P03 Pattern 2 - held-dirty)", () => {
    it("coalesces concurrent ambient and readTransport identity currentness reads for the same Home/Account to 1 GET", async () => {
        vi.stubEnv("EXPO_PUBLIC_HAPPY_STORAGE_SCOPE", `boot-curr-${crypto.randomUUID()}`);
        const { upsertAndActivateServer } = await import("@/sync/domains/server/serverRuntime");
        const { createCapturedServerReadTransport } = await import("@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport");
        const { fetchAccountEncryptionIdentity } = await import("./apiAccountEncryptionMode");

        const home = await upsertAndActivateServer({ serverUrl: "https://curr-boot.example.test", name: "Curr Boot" });
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LWN1cnIifQ.sig" };

        const gate = createDeferred<void>();
        let currentnessCalls = 0;
        const makePayload = () => Response.json({
            mode: "plain",
            version: 1,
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

        const p1 = fetchAccountEncryptionIdentity(credentials, { usage: "identity" });
        const p2 = fetchAccountEncryptionIdentity(credentials, { usage: "identity", readTransport: prepared });
        const p3 = fetchAccountEncryptionIdentity(credentials, { usage: "identity", readTransport: profile });

        await new Promise((resolve) => setTimeout(resolve, 20));
        gate.resolve();

        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1.mode).toBe("plain");
        expect(r2.mode).toBe("plain");
        expect(r3.mode).toBe("plain");
        expect(currentnessCalls).toBe(1);
    });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/dev/testkit/hooks/createDeferred";

const mocks = vi.hoisted(() => ({
    serverFetch: vi.fn(),
    runtimeFetchWithServerReachability: vi.fn(),
}));

vi.mock("@/sync/http/client", () => ({
    serverFetch: mocks.serverFetch,
}));

vi.mock("@/sync/runtime/connectivity/serverReachabilityRuntimeFetch", () => ({
    runtimeFetchWithServerReachability: mocks.runtimeFetchWithServerReachability,
}));

afterEach(() => {
    mocks.serverFetch.mockReset();
    mocks.runtimeFetchWithServerReachability.mockReset();
});

describe("sessionOrganizationApi cold-boot coalescing cost contract (P03 Pattern 2 - held-dirty)", () => {
    it("coalesces concurrent identical GET /v2/session-organization snapshot reads to 1 HTTP GET and notifies every caller", async () => {
        const { fetchSessionOrganizationSnapshot } = await import("./sessionOrganizationApi");
        const credentials = { token: "e30.eyJzdWIiOiJhY2N0LW9yZyJ9.sig" };
        const serverUrl = "https://org-boot.example.test";
        const gate = createDeferred<void>();
        let getCount = 0;

        mocks.runtimeFetchWithServerReachability.mockImplementation(async () => {
            getCount += 1;
            await gate.promise;
            return new Response(JSON.stringify({
                snapshot: {
                    schemaVersion: 1,
                    version: 9,
                    pins: [],
                    folders: [],
                    folderAssignments: [],
                    tags: [],
                    tagAssignments: [],
                    orderEntries: [],
                    labels: [],
                },
            }), { status: 200, headers: { "Content-Type": "application/json" } });
        });

        const observed1 = vi.fn();
        const observed2 = vi.fn();
        const observed3 = vi.fn();

        const p1 = fetchSessionOrganizationSnapshot({
            credentials,
            serverUrl,
            request: { includeFolders: true, includeTags: true },
            onSnapshotReceived: observed1,
        });
        const p2 = fetchSessionOrganizationSnapshot({
            credentials,
            serverUrl: `${serverUrl}/`,
            request: { includeFolders: true, includeTags: true },
            onSnapshotReceived: observed2,
        });
        const p3 = fetchSessionOrganizationSnapshot({
            credentials,
            serverUrl,
            request: { includeFolders: true, includeTags: true },
            onSnapshotReceived: observed3,
        });

        await Promise.resolve();
        gate.resolve();

        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1.snapshot.version).toBe(9);
        expect(r2.snapshot.version).toBe(9);
        expect(r3.snapshot.version).toBe(9);
        expect(observed1).toHaveBeenCalledTimes(1);
        expect(observed2).toHaveBeenCalledTimes(1);
        expect(observed3).toHaveBeenCalledTimes(1);
        expect(getCount).toBe(1);
    });
});

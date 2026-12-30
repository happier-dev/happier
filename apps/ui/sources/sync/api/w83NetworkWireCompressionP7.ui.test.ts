import { describe, expect, it, vi } from "vitest";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/storage/artifactStoredContent";
import { fetchArtifact, fetchArtifactListPage, updateArtifact } from "./artifacts/apiArtifacts";
import { createApiAuthoringMemoryTransport } from "./account/apiAuthoringMemory";
import { createDiscussionActionAdapter } from "./discussions/discussionActions";
import type { AuthCredentials } from "@/auth/storage/tokenStorage";
import type { ServerFetch } from "@/sync/http/client";

vi.mock("react-native", async () => (await import("@/dev/testkit/mocks/reactNative")).createReactNativeWebMock());

const TEST_CREDS: AuthCredentials = { token: "w83-token-alpha", secret: "w83-secret-alpha" };
const OTHER_CREDS: AuthCredentials = { token: "w83-token-beta", secret: "w83-secret-beta" };

function makeArtifactPayload(id: string, body = "Ym9keQ==") {
    return {
        id,
        kind: null,
        header: "aGVhZGVy",
        headerVersion: 1,
        body,
        bodyVersion: 1,
        provenance: null,
        provenanceDataEncryptionKey: null,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        seq: 1,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        ownerAccountId: "acct_1",
        ownerDisplayName: "Owner",
        access: "owner",
        publicAudience: "none",
        encryptionMode: "plain",
    };
}

describe("W83 Network Wire Compression & Conditional 304 P7 (UI)", () => {
    it("F2a: fetchArtifactListPage sends If-None-Match on repeat reads, reuses validated page on 304 (0 B), honors fresh:true, isolates credentials, and invalidates on write", async () => {
        const etag = "\"w83-artifacts-list-v1\"";
        const body = JSON.stringify({
            items: Array.from({ length: 24 }, (_, i) => makeArtifactPayload(`art-${i}`, "eA==".repeat(10))),
            hasUnclassified: false,
            coverage: { status: "complete", unclassifiedCount: 0 },
        });
        const seenInm: Array<string | null> = [];
        const wireBytes: number[] = [];

        const request: ServerFetch = async (_path, init) => {
            if (init?.method === "POST") {
                return Response.json({ success: true, headerVersion: 2, bodyVersion: 1 });
            }
            const inm = new Headers(init?.headers).get("if-none-match");
            seenInm.push(inm);
            if (inm === etag) {
                wireBytes.push(0);
                return new Response(null, { status: 304, headers: { etag } });
            }
            wireBytes.push(Buffer.byteLength(body, "utf8"));
            return new Response(body, { status: 200, headers: { "content-type": "application/json", etag } });
        };

        const first = await fetchArtifactListPage(TEST_CREDS, { limit: 500, unclassified: "approval", request, retry: "none" });
        expect(first.items).toHaveLength(24);
        const second = await fetchArtifactListPage(TEST_CREDS, { limit: 500, unclassified: "approval", request, retry: "none" });
        expect(second.items).toHaveLength(24);
        expect(seenInm).toEqual([null, etag]);
        expect(wireBytes[0]).toBeGreaterThan(5_000);
        expect(wireBytes[1]).toBe(0);

        // fresh: true bypasses conditional ETag
        await fetchArtifactListPage(TEST_CREDS, { limit: 500, unclassified: "approval", request, retry: "none", fresh: true });
        expect(seenInm[2]).toBeNull();

        // Different credentials never borrow ETag
        await fetchArtifactListPage(OTHER_CREDS, { limit: 500, unclassified: "approval", request, retry: "none" });
        expect(seenInm[3]).toBeNull();

        // Mutation invalidates conditional cache for TEST_CREDS
        await updateArtifact(TEST_CREDS, "art-0", { header: "bmV3", expectedHeaderVersion: 1 }, { request, retry: "none" });
        await fetchArtifactListPage(TEST_CREDS, { limit: 500, unclassified: "approval", request, retry: "none" });
        expect(seenInm[4]).toBeNull();
    });

    it("F2b: fetchArtifact sends If-None-Match on repeat reads and reuses validated artifact on 304 (0 B)", async () => {
        const etag = "\"w83-artifact-detail-v1\"";
        const body = JSON.stringify(makeArtifactPayload("art-heavy", "YQ==".repeat(4000)));
        const seenInm: Array<string | null> = [];
        const wireBytes: number[] = [];

        const request: ServerFetch = async (_path, init) => {
            const inm = new Headers(init?.headers).get("if-none-match");
            seenInm.push(inm);
            if (inm === etag) {
                wireBytes.push(0);
                return new Response(null, { status: 304, headers: { etag } });
            }
            wireBytes.push(Buffer.byteLength(body, "utf8"));
            return new Response(body, { status: 200, headers: { "content-type": "application/json", etag } });
        };

        const first = await fetchArtifact(TEST_CREDS, "art-heavy", { request, retry: "none" });
        const second = await fetchArtifact(TEST_CREDS, "art-heavy", { request, retry: "none" });
        expect(second.id).toBe(first.id);
        expect(second.body).toBe(first.body);
        expect(seenInm).toEqual([null, etag]);
        expect(wireBytes[0]).toBeGreaterThan(15_000);
        expect(wireBytes[1]).toBe(0);
    });

    it("F3-UI: createDiscussionActionAdapter sends If-None-Match on repeat GET reads, reuses validated payload on 304 (0 B), and invalidates on write", async () => {
        const etag = "\"w83-discussions-list-v1\"";
        const listBody = JSON.stringify({ discussions: [], nextCursor: null });
        const seenInm: Array<string | null> = [];
        const wireBytes: number[] = [];

        const request = async (_path: string, init?: RequestInit): Promise<Response> => {
            if (init?.method && init.method !== "GET") {
                return Response.json({ lastReadSeq: 1 });
            }
            const inm = new Headers(init?.headers).get("if-none-match");
            seenInm.push(inm);
            if (inm === etag) {
                wireBytes.push(0);
                return new Response(null, { status: 304, headers: { etag } });
            }
            wireBytes.push(Buffer.byteLength(listBody, "utf8"));
            return new Response(listBody, { status: 200, headers: { "content-type": "application/json", etag } });
        };

        const adapter = createDiscussionActionAdapter({
            accountE2eeCustody: 'absent',
            scope: { serverId: "home-a", accountId: "acct-a" },
            request,
            accountMode: "plain",
            encryption: null,
            availability: "available",
        });
        const first = await adapter({ actionId: "discussion.list", input: { state: "active" }, context: {} });
        const second = await adapter({ actionId: "discussion.list", input: { state: "active" }, context: {} });
        expect(first).toMatchObject({ discussions: [], nextCursor: null });
        expect(second).toMatchObject({ discussions: [], nextCursor: null });
        expect(seenInm).toEqual([null, etag]);
        expect(wireBytes[1]).toBe(0);

        await adapter({ actionId: "discussion.read_state.set", input: { discussionId: "d1", lastReadSeq: 1 }, context: {} });
        await adapter({ actionId: "discussion.list", input: { state: "active" }, context: {} });
        expect(seenInm[2]).toBeNull();
    });

    it("F4-UI: createApiAuthoringMemoryTransport coalesces concurrent list() reads to 1 HTTP request, sends If-None-Match on repeat reads (0 B on 304), and invalidates on mutate", async () => {
        const etag = "\"w83-authoring-memory-v1\"";
        const listBody = JSON.stringify({
            rows: [{ key: "lastUsedProfile", revision: 1, content: { t: "plain", v: "prof-1" } }],
        });
        let httpCalls = 0;
        const seenInm: Array<string | null> = [];
        const wireBytes: number[] = [];
        let releaseFirst!: () => void;
        const gate = new Promise<void>(resolve => { releaseFirst = resolve; });

        const request = vi.fn(async (_path: string, init?: RequestInit) => {
            if (init?.method === "POST") {
                return Response.json({ status: "updated", revision: 2, cursor: 10 });
            }
            httpCalls += 1;
            const inm = new Headers(init?.headers).get("if-none-match");
            seenInm.push(inm);
            if (httpCalls === 1) await gate;
            if (inm === etag) {
                wireBytes.push(0);
                return new Response(null, { status: 304, headers: { etag } });
            }
            wireBytes.push(Buffer.byteLength(listBody, "utf8"));
            return new Response(listBody, { status: 200, headers: { "content-type": "application/json", etag } });
        });

        const transport = createApiAuthoringMemoryTransport({ request });
        const p1 = transport.list();
        const p2 = transport.list();
        releaseFirst();
        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1.rows).toHaveLength(1);
        expect(r2.rows).toHaveLength(1);
        expect(httpCalls).toBe(1);

        // Sequential repeat uses If-None-Match -> 304 (0 B)
        const r3 = await transport.list();
        expect(r3.rows).toHaveLength(1);
        expect(httpCalls).toBe(2);
        expect(seenInm).toEqual([null, etag]);
        expect(wireBytes).toEqual([Buffer.byteLength(listBody, "utf8"), 0]);

        // Mutation invalidates cached ETag
        await transport.mutate("lastUsedProfile", 1, { t: "plain", v: "prof-2" });
        await transport.list();
        expect(seenInm[2]).toBeNull();
    });
});

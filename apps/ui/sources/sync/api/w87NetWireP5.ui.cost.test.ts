import { afterEach, describe, expect, it, vi } from "vitest";
import "@/sync/domains/state/storage";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/storage/artifactStoredContent";
import {
    fetchArtifact,
    fetchArtifactBodyRevision,
    fetchArtifactListPage,
    fetchArtifactRevisions,
    trimArtifactRevisions,
    updateArtifact,
} from "./artifacts/apiArtifacts";
import { createDiscussionActionAdapter, readDiscussionAttentionPage } from "./discussions/discussionActions";
import { createApiAuthoringMemoryTransport } from "./account/apiAuthoringMemory";
import { readAccountResourceSealRecipient } from "./account/readAccountResourceSealRecipient";
import { readMachineCensus, resetMachineRowReadsForTests } from "./machines/machineRowsApi";
import {
    bindHttpConditionalTransportScope,
    readHttpConditionalTransportScope,
    resetHttpConditionalCacheForTests,
} from "./httpConditionalCache";
import {
    createCapturedServerReadTransport,
    createServerRequestForExplicitServerScope,
} from "@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope";
import { upsertAndActivateServer } from "@/sync/domains/server/serverRuntime";
import type { AuthCredentials } from "@/auth/storage/tokenStorage";
import type { ServerFetch } from "@/sync/http/client";

vi.mock("react-native", async () => (await import("@/dev/testkit/mocks/reactNative")).createReactNativeWebMock());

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
        ownerAccountId: "acct-1",
        ownerDisplayName: "Owner",
        access: "owner",
        publicAudience: "none",
        encryptionMode: "plain",
    };
}

describe("W87 Network Wire Pass #5 (single-owner httpConditionalCache across Artifacts, Discussions, Authoring Memory, Currentness, Machines)", () => {
    afterEach(() => {
        resetHttpConditionalCacheForTests();
        resetMachineRowReadsForTests();
        vi.restoreAllMocks();
    });

    it("1. fetchArtifactListPage coalesces 4-way fresh-wrapper burst (4->1), hits 304 on calls 2..5 (-80% wire), preserves per-caller abort, invalidates via fresh wrapper, and isolates Account/Home", async () => {
        const etag = "\"w87-art-list-v1\"";
        const body = JSON.stringify({
            items: Array.from({ length: 24 }, (_, i) => makeArtifactPayload(`art-${i}`, "eA==".repeat(12))),
            hasUnclassified: false,
            coverage: { status: "complete", unclassifiedCount: 0 },
        });
        const sentInm: Array<string | null> = [];
        const wireBytes: number[] = [];
        let calls = 0;

        const backing: ServerFetch = async (_path, init) => {
            if (init?.method === "POST") {
                return Response.json({ success: true, headerVersion: 2, bodyVersion: 1 });
            }
            calls += 1;
            const inm = new Headers(init?.headers).get("if-none-match");
            sentInm.push(inm);
            if (inm === etag) {
                wireBytes.push(0);
                return new Response(null, { status: 304, headers: { etag } });
            }
            await new Promise((r) => setTimeout(r, 15));
            wireBytes.push(Buffer.byteLength(body, "utf8"));
            return new Response(body, { status: 200, headers: { "content-type": "application/json", etag } });
        };

        const credsA: AuthCredentials = { token: "w87-tok-art-a", secret: "sec-a" };
        const credsB: AuthCredentials = { token: "w87-tok-art-b", secret: "sec-b" };

        // 4 concurrent calls each passing a brand-new request wrapper (live syncArtifacts/actionAccountContext shape)
        const ac1 = new AbortController();
        const burst = [
            fetchArtifactListPage(credsA, { limit: 500, unclassified: "approval", retry: "none", signal: ac1.signal, request: (p, i, o) => backing(p, i, o) }),
            fetchArtifactListPage(credsA, { limit: 500, unclassified: "approval", retry: "none", request: (p, i, o) => backing(p, i, o) }),
            fetchArtifactListPage(credsA, { limit: 500, unclassified: "approval", retry: "none", request: (p, i, o) => backing(p, i, o) }),
            fetchArtifactListPage(credsA, { limit: 500, unclassified: "approval", retry: "none", request: (p, i, o) => backing(p, i, o) }),
        ];
        ac1.abort(new Error("caller-1-cancelled"));
        await expect(burst[0]).rejects.toThrow("caller-1-cancelled");
        const settled = await Promise.all(burst.slice(1));
        for (const page of settled) expect(page.items).toHaveLength(24);
        expect(calls).toBe(1);

        // 4 sequential reads each with a fresh wrapper -> all 4 hit 304 (0 B!)
        for (let i = 0; i < 4; i += 1) {
            const page = await fetchArtifactListPage(credsA, {
                limit: 500,
                unclassified: "approval",
                retry: "none",
                request: (p, init, o) => backing(p, init, o),
            });
            expect(page.items).toHaveLength(24);
        }
        expect(calls).toBe(5);
        expect(sentInm).toEqual([null, etag, etag, etag, etag]);
        expect(wireBytes.slice(1)).toEqual([0, 0, 0, 0]);
        const fullPayloadBytes = wireBytes[0]!;
        const totalBytes = wireBytes.reduce((a, b) => a + b, 0);
        expect(totalBytes).toBe(fullPayloadBytes); // -80% across 5 reads

        // Different Account token never borrows credsA validator
        await fetchArtifactListPage(credsB, {
            limit: 500,
            unclassified: "approval",
            retry: "none",
            request: (p, init, o) => backing(p, init, o),
        });
        expect(sentInm[5]).toBeNull();

        // Mutation via a fresh wrapper invalidates credsA cache (without touching credsB)
        await updateArtifact(credsA, "art-0", { header: "bmV3", expectedHeaderVersion: 1 }, {
            retry: "none",
            request: (p, init, o) => backing(p, init, o),
        });
        await fetchArtifactListPage(credsA, {
            limit: 500,
            unclassified: "approval",
            retry: "none",
            request: (p, init, o) => backing(p, init, o),
        });
        expect(sentInm[6]).toBeNull();

        // credsB validator remained intact!
        await fetchArtifactListPage(credsB, {
            limit: 500,
            unclassified: "approval",
            retry: "none",
            request: (p, init, o) => backing(p, init, o),
        });
        expect(sentInm[7]).toBe(etag);
    });

    it("2. fetchArtifact, fetchArtifactRevisions, and fetchArtifactBodyRevision reuse ETags across fresh wrappers, coalesce concurrent calls, and invalidate on trim", async () => {
        const detailEtag = "\"w87-art-detail-v1\"";
        const revEtag = "\"w87-art-revs-v1\"";
        const bodyRevEtag = "\"w87-art-bodyrev-v1\"";
        const detailBody = JSON.stringify(makeArtifactPayload("art-rev", "YQ==".repeat(500)));
        const revsBody = JSON.stringify({
            retentionCount: 10,
            revisions: [{ bodyVersion: 1, body: "YQ==", createdAt: 1_700_000_000_000, sizeBytes: 2 }],
        });
        const bodyRevBody = JSON.stringify({ bodyVersion: 1, body: "YQ==", createdAt: 1_700_000_000_000, sizeBytes: 2 });
        const inmByPath = new Map<string, Array<string | null>>();
        let revCalls = 0;

        const backing: ServerFetch = async (path, init) => {
            if (init?.method === "DELETE") {
                return Response.json({
                    artifactId: "art-rev",
                    freedBytes: 2,
                    storageUsage: { usedBytes: 0, limitBytes: null, documentLimitBytes: null, revisionRetentionCount: 10 },
                });
            }
            const inm = new Headers(init?.headers).get("if-none-match");
            inmByPath.set(path, [...(inmByPath.get(path) ?? []), inm]);
            if (path.endsWith("/revisions/1")) {
                if (inm === bodyRevEtag) return new Response(null, { status: 304, headers: { etag: bodyRevEtag } });
                return new Response(bodyRevBody, { status: 200, headers: { "content-type": "application/json", etag: bodyRevEtag } });
            }
            if (path.endsWith("/revisions")) {
                revCalls += 1;
                if (inm === revEtag) return new Response(null, { status: 304, headers: { etag: revEtag } });
                await new Promise((r) => setTimeout(r, 15));
                return new Response(revsBody, { status: 200, headers: { "content-type": "application/json", etag: revEtag } });
            }
            if (inm === detailEtag) return new Response(null, { status: 304, headers: { etag: detailEtag } });
            return new Response(detailBody, { status: 200, headers: { "content-type": "application/json", etag: detailEtag } });
        };

        const creds: AuthCredentials = { token: "w87-tok-art-rev", secret: "sec" };
        await fetchArtifact(creds, "art-rev", { retry: "none", request: (p, i, o) => backing(p, i, o) });
        await fetchArtifact(creds, "art-rev", { retry: "none", request: (p, i, o) => backing(p, i, o) });
        expect(inmByPath.get("/v1/artifacts/art-rev")).toEqual([null, detailEtag]);

        // Coalesce 3 concurrent revision reads + 304 on repeat
        const [r1, r2, r3] = await Promise.all([
            fetchArtifactRevisions(creds, "art-rev", { request: (p, i, o) => backing(p, i, o) }),
            fetchArtifactRevisions(creds, "art-rev", { request: (p, i, o) => backing(p, i, o) }),
            fetchArtifactRevisions(creds, "art-rev", { request: (p, i, o) => backing(p, i, o) }),
        ]);
        expect(r1.revisions).toHaveLength(1);
        expect(r2.revisions).toHaveLength(1);
        expect(r3.revisions).toHaveLength(1);
        expect(revCalls).toBe(1);
        await fetchArtifactRevisions(creds, "art-rev", { request: (p, i, o) => backing(p, i, o) });
        expect(inmByPath.get("/v1/artifacts/art-rev/revisions")).toEqual([null, revEtag]);

        // Body revision 304 across fresh wrappers
        await fetchArtifactBodyRevision(creds, "art-rev", 1, { request: (p, i, o) => backing(p, i, o) });
        await fetchArtifactBodyRevision(creds, "art-rev", 1, { request: (p, i, o) => backing(p, i, o) });
        expect(inmByPath.get("/v1/artifacts/art-rev/revisions/1")).toEqual([null, bodyRevEtag]);

        // trimArtifactRevisions invalidates revisions cache
        await trimArtifactRevisions(creds, "art-rev", { request: (p, i, o) => backing(p, i, o) });
        await fetchArtifactRevisions(creds, "art-rev", { request: (p, i, o) => backing(p, i, o) });
        expect(inmByPath.get("/v1/artifacts/art-rev/revisions")).toEqual([null, revEtag, null]);
    });

    it("3. Discussions GETs coalesce 4-way fresh-adapter bursts (4->1), hit 304 across fresh adapters (-80% wire), invalidate on write, and isolate Account/Home", async () => {
        const etag = "\"w87-disc-list-v1\"";
        const body = JSON.stringify({ discussions: [], nextCursor: null });
        const sentInm: Array<string | null> = [];
        const wireBytes: number[] = [];
        let getCalls = 0;

        const backing = async (_path: string, init?: RequestInit): Promise<Response> => {
            if (init?.method && init.method !== "GET") {
                return Response.json({ lastReadSeq: 1 });
            }
            getCalls += 1;
            const inm = new Headers(init?.headers).get("if-none-match");
            sentInm.push(inm);
            if (inm === etag) {
                wireBytes.push(0);
                return new Response(null, { status: 304, headers: { etag } });
            }
            await new Promise((r) => setTimeout(r, 15));
            wireBytes.push(Buffer.byteLength(body, "utf8"));
            return new Response(body, { status: 200, headers: { "content-type": "application/json", etag } });
        };

        const makeFreshAdapter = (serverId: string, accountId: string) =>
            createDiscussionActionAdapter({
                accountE2eeCustody: 'absent',
                scope: { serverId, accountId },
                request: (path, init) => backing(path, init), // brand-new closure every call!
                accountMode: "plain",
                encryption: null,
                availability: "available",
            });

        // 4 concurrent calls across 4 brand-new adapters -> 1 HTTP call
        const burst = await Promise.all(
            Array.from({ length: 4 }, () =>
                makeFreshAdapter("home-d1", "acct-d1")({
                    actionId: "discussion.list",
                    input: { state: "active" },
                    context: {},
                }),
            ),
        );
        for (const r of burst) expect(r).toMatchObject({ discussions: [], nextCursor: null });
        expect(getCalls).toBe(1);

        // 4 sequential reads with fresh adapters -> all 4 hit 304 (0 B!)
        for (let i = 0; i < 4; i += 1) {
            await makeFreshAdapter("home-d1", "acct-d1")({
                actionId: "discussion.list",
                input: { state: "active" },
                context: {},
            });
        }
        expect(getCalls).toBe(5);
        expect(sentInm).toEqual([null, etag, etag, etag, etag]);
        expect(wireBytes.slice(1)).toEqual([0, 0, 0, 0]);

        // Different Account on same Home never borrows validator
        await makeFreshAdapter("home-d1", "acct-d2")({
            actionId: "discussion.list",
            input: { state: "active" },
            context: {},
        });
        expect(sentInm[5]).toBeNull();

        // Different Home never borrows validator
        await makeFreshAdapter("home-d2", "acct-d1")({
            actionId: "discussion.list",
            input: { state: "active" },
            context: {},
        });
        expect(sentInm[6]).toBeNull();

        // Mutation via a fresh adapter invalidates home-d1/acct-d1 only
        await makeFreshAdapter("home-d1", "acct-d1")({
            actionId: "discussion.read_state.set",
            input: { discussionId: "disc-1", lastReadSeq: 1 },
            context: {},
        });
        await makeFreshAdapter("home-d1", "acct-d1")({
            actionId: "discussion.list",
            input: { state: "active" },
            context: {},
        });
        expect(sentInm[7]).toBeNull();
        // acct-d2 stayed cached!
        await makeFreshAdapter("home-d1", "acct-d2")({
            actionId: "discussion.list",
            input: { state: "active" },
            context: {},
        });
        expect(sentInm[8]).toBe(etag);

        // Attention GET across fresh wrappers hits 304 too
        const attnEtag = "\"w87-disc-attn-v1\"";
        const attnInm: Array<string | null> = [];
        const attnBacking = async (_path: string, init?: RequestInit) => {
            const inm = new Headers(init?.headers).get("if-none-match");
            attnInm.push(inm);
            if (inm === attnEtag) return new Response(null, { status: 304, headers: { etag: attnEtag } });
            return new Response(JSON.stringify({ discussions: [], nextCursor: null, incomplete: false }), {
                status: 200,
                headers: { "content-type": "application/json", etag: attnEtag },
            });
        };
        await readDiscussionAttentionPage({
            scope: { serverId: "home-attn", accountId: "acct-attn" },
            request: (p, i) => attnBacking(p, i),
            accountMode: "plain",
            encryption: null,
            availability: "available",
        });
        await readDiscussionAttentionPage({
            scope: { serverId: "home-attn", accountId: "acct-attn" },
            request: (p, i) => attnBacking(p, i),
            accountMode: "plain",
            encryption: null,
            availability: "available",
        });
        expect(attnInm).toEqual([null, attnEtag]);
    });

    it("4. createApiAuthoringMemoryTransport shares validators and coalesces across fresh transport instances, invalidates on mutate, and isolates Account/Home", async () => {
        const etag = "\"w87-authmem-v1\"";
        const body = JSON.stringify({
            rows: [{ key: "lastUsedProfile", revision: 1, content: { t: "plain", v: "prof-1" } }],
        });
        const sentInm: Array<string | null> = [];
        let getCalls = 0;

        const backing = async (_path: string, init?: RequestInit) => {
            if (init?.method === "POST") {
                return Response.json({ status: "updated", revision: 2, cursor: 10 });
            }
            getCalls += 1;
            const inm = new Headers(init?.headers).get("if-none-match");
            sentInm.push(inm);
            if (inm === etag) return new Response(null, { status: 304, headers: { etag } });
            await new Promise((r) => setTimeout(r, 15));
            return new Response(body, { status: 200, headers: { "content-type": "application/json", etag } });
        };

        const makeFreshTransport = (serverId: string, accountId: string) =>
            createApiAuthoringMemoryTransport({
                serverId,
                accountId,
                request: (p, i) => backing(p, i),
            });

        // 3 concurrent calls across 3 brand-new transport instances -> 1 GET
        const [a, b, c] = await Promise.all([
            makeFreshTransport("home-m1", "acct-m1").list(),
            makeFreshTransport("home-m1", "acct-m1").list(),
            makeFreshTransport("home-m1", "acct-m1").list(),
        ]);
        expect(a.rows).toHaveLength(1);
        expect(b.rows).toHaveLength(1);
        expect(c.rows).toHaveLength(1);
        expect(getCalls).toBe(1);

        // Repeat call on fresh instance hits 304
        await makeFreshTransport("home-m1", "acct-m1").list();
        expect(sentInm).toEqual([null, etag]);

        // Different Account never borrows validator
        await makeFreshTransport("home-m1", "acct-m2").list();
        expect(sentInm[2]).toBeNull();

        // Mutation on fresh instance invalidates home-m1/acct-m1
        await makeFreshTransport("home-m1", "acct-m1").mutate("lastUsedProfile", 1, { t: "plain", v: "prof-2" });
        await makeFreshTransport("home-m1", "acct-m1").list();
        expect(sentInm[3]).toBeNull();
    });

    it("5. readAccountResourceSealRecipient coalesces concurrent GET /v1/account/encryption/currentness (3->1) and hits 304 on repeat calls", async () => {
        const etag = "\"w87-curr-v1\"";
        const sentInm: Array<string | null> = [];
        let calls = 0;

        // Provide a valid-schema plain response so schema parse succeeds and we inspect HTTP coalescing + 304
        const backing = async (_path: string, init?: RequestInit) => {
            calls += 1;
            const inm = new Headers(init?.headers).get("if-none-match");
            sentInm.push(inm);
            if (inm === etag) return new Response(null, { status: 304, headers: { etag } });
            await new Promise((r) => setTimeout(r, 15));
            return new Response(JSON.stringify({
                mode: "plain",
                version: 1,
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
                updatedAt: 1,
            }), { status: 200, headers: { "content-type": "application/json", etag } });
        };

        const runOnce = () =>
            readAccountResourceSealRecipient({
                request: (p, i) => backing(p, i),
                homeId: "home-curr-1",
                accountId: "acct-curr-1",
                readLocalXWingPublicKey: async () => null,
            }).catch((err: unknown) => err);

        // 3 concurrent calls -> 1 GET
        const burst = await Promise.all([runOnce(), runOnce(), runOnce()]);
        expect(burst).toHaveLength(3);
        expect(calls).toBe(1);

        // Sequential repeat sends If-None-Match and hits 304
        await runOnce();
        expect(calls).toBe(2);
        expect(sentInm).toEqual([null, etag]);
    });

    it("6. readMachineCensus sends If-None-Match and reuses validated rows on 304 when caller omits validator, while preserving explicit validator contract", async () => {
        const etag = "W/\"machine-census-v1-abc\"";
        const payload = JSON.stringify([
            {
                id: "m-1",
                seq: 1,
                createdAt: 1000,
                updatedAt: 2000,
                active: true,
                activeAt: 2000,
                metadata: "bWV0YQ==",
                metadataVersion: 1,
                daemonState: null,
                daemonStateVersion: 0,
                dataEncryptionKey: null,
                revokedAt: null,
            },
        ]);
        const sentInm: Array<string | null> = [];
        const wireBytes: number[] = [];

        const backing = async (_path: string, init: RequestInit) => {
            const inm = new Headers(init.headers).get("if-none-match");
            sentInm.push(inm);
            if (inm === etag) {
                wireBytes.push(0);
                return new Response(null, { status: 304, headers: { etag } });
            }
            wireBytes.push(Buffer.byteLength(payload, "utf8"));
            return new Response(payload, { status: 200, headers: { "content-type": "application/json", etag } });
        };

        // Call 1 (no explicit validator) -> 200
        const first = await readMachineCensus({
            request: (p, i) => backing(p, i),
            headers: { Authorization: "Bearer tok-mach-1" },
            compactRevoked: true,
            daemonStateScope: "active",
        });
        expect(first.rows).toHaveLength(1);
        expect(first.validator).toBe(etag);

        // Call 2 (still no explicit validator, fresh wrapper!) -> sends If-None-Match, hits 304 (0 B), returns full rows!
        const second = await readMachineCensus({
            request: (p, i) => backing(p, i),
            headers: { Authorization: "Bearer tok-mach-1" },
            compactRevoked: true,
            daemonStateScope: "active",
        });
        expect(second.rows).toHaveLength(1);
        expect(second.rows?.[0]?.id).toBe("m-1");
        expect(second.validator).toBe(etag);
        expect(sentInm).toEqual([null, etag]);
        expect(wireBytes[1]).toBe(0);

        // Explicit validator contract preserved: 304 returns { rows: null, validator }
        const third = await readMachineCensus({
            request: (p, i) => backing(p, i),
            headers: { Authorization: "Bearer tok-mach-1" },
            validator: etag,
            compactRevoked: true,
            daemonStateScope: "active",
        });
        expect(third).toEqual({ rows: null, validator: etag });

        // fresh: true bypasses conditional cache
        await readMachineCensus({
            request: (p, i) => backing(p, i),
            headers: { Authorization: "Bearer tok-mach-1" },
            fresh: true,
            compactRevoked: true,
            daemonStateScope: "active",
        });
        expect(sentInm[3]).toBeNull();
    });

    it("7. Transport scope metadata survives createServerRequestForExplicitServerScope & createCapturedServerReadTransport and isolates explicit non-active Home from active Home", async () => {
        const homeA = await upsertAndActivateServer({ serverUrl: "https://w87-home-a.example.test", name: "Home A" });
        const explicitReq = createServerRequestForExplicitServerScope({
            serverId: "explicit-home-b",
            serverUrl: "https://w87-home-b.example.test",
            runtimeOrigin: "https://w87-home-b.example.test",
            token: "tok-explicit-1",
        });
        expect(readHttpConditionalTransportScope(explicitReq)).toMatchObject({
            serverId: "explicit-home-b",
            endpointUrl: "https://w87-home-b.example.test",
        });

        const readTransport = createCapturedServerReadTransport({
            serverId: "explicit-home-c",
            credentials: { token: "tok-explicit-2" },
            profile: { serverUrl: "https://w87-home-c.example.test" },
        });
        expect(readHttpConditionalTransportScope(readTransport)).toMatchObject({
            serverId: "explicit-home-c",
            endpointUrl: "https://w87-home-c.example.test",
        });

        // Verify Home A vs explicit Home B never cross-share artifact validators even with identical bearer token
        const creds: AuthCredentials = { token: "tok-shared-between-homes", secret: "sec" };
        const seenA: Array<string | null> = [];
        const seenB: Array<string | null> = [];
        const reqA: ServerFetch = bindHttpConditionalTransportScope(async (_p, init) => {
            const inm = new Headers(init?.headers).get("if-none-match");
            seenA.push(inm);
            if (inm === "\"etag-a\"") return new Response(null, { status: 304, headers: { etag: "\"etag-a\"" } });
            return new Response(JSON.stringify([makeArtifactPayload("a1")]), {
                status: 200,
                headers: { "content-type": "application/json", etag: "\"etag-a\"" },
            });
        }, { serverId: homeA.id, endpointUrl: homeA.serverUrl, generation: 1 });
        const reqB: ServerFetch = bindHttpConditionalTransportScope(async (_p, init) => {
            const inm = new Headers(init?.headers).get("if-none-match");
            seenB.push(inm);
            return new Response(JSON.stringify([makeArtifactPayload("b1")]), {
                status: 200,
                headers: { "content-type": "application/json", etag: "\"etag-b\"" },
            });
        }, { serverId: "explicit-home-b", endpointUrl: "https://w87-home-b.example.test", generation: 1 });

        await fetchArtifactListPage(creds, { retry: "none", request: reqA });
        await fetchArtifactListPage(creds, { retry: "none", request: reqB });
        expect(seenA).toEqual([null]);
        expect(seenB).toEqual([null]);
    });

    it("8. Home/generation switches isolate validators and aborting every coalesced borrower aborts the underlying transport", async () => {
        const home1 = await upsertAndActivateServer({ serverUrl: "https://w87-gen-home-1.example.test", name: "Gen Home 1" });
        const creds: AuthCredentials = { token: "w87-tok-gen-1", secret: "sec" };
        const sentInm: Array<string | null> = [];
        const backing: ServerFetch = async (_path, init) => {
            const inm = new Headers(init?.headers).get("if-none-match");
            sentInm.push(inm);
            if (inm === "\"gen-etag-1\"") {
                return new Response(null, { status: 304, headers: { etag: "\"gen-etag-1\"" } });
            }
            return new Response(JSON.stringify([makeArtifactPayload("g1")]), {
                status: 200,
                headers: { "content-type": "application/json", etag: "\"gen-etag-1\"" },
            });
        };

        await fetchArtifactListPage(creds, { retry: "none", request: (p, i, o) => backing(p, i, o) });
        await fetchArtifactListPage(creds, { retry: "none", request: (p, i, o) => backing(p, i, o) });
        expect(sentInm).toEqual([null, "\"gen-etag-1\""]);

        // Switching to a second Home isolates immediately
        await upsertAndActivateServer({ serverUrl: "https://w87-gen-home-2.example.test", name: "Gen Home 2" });
        await fetchArtifactListPage(creds, { retry: "none", request: (p, i, o) => backing(p, i, o) });
        expect(sentInm[2]).toBeNull();

        // Returning to Home 1 increments generation -> must NOT reuse prior generation validator
        await upsertAndActivateServer({ serverUrl: home1.serverUrl, name: "Gen Home 1" });
        await fetchArtifactListPage(creds, { retry: "none", request: (p, i, o) => backing(p, i, o) });
        expect(sentInm[3]).toBeNull();

        // Aborting ALL coalesced borrowers aborts the underlying shared signal
        let sharedAborted = false;
        const slowBacking: ServerFetch = async (_path, init) =>
            await new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => {
                    sharedAborted = true;
                    reject(init.signal?.reason ?? new Error("aborted"));
                }, { once: true });
            });
        const c1 = new AbortController();
        const c2 = new AbortController();
        const p1 = fetchArtifactListPage(creds, { limit: 77, retry: "none", signal: c1.signal, request: (p, i, o) => slowBacking(p, i, o) });
        const p2 = fetchArtifactListPage(creds, { limit: 77, retry: "none", signal: c2.signal, request: (p, i, o) => slowBacking(p, i, o) });
        c1.abort(new Error("abort-1"));
        await expect(p1).rejects.toThrow("abort-1");
        expect(sharedAborted).toBe(false);
        c2.abort(new Error("abort-2"));
        await expect(p2).rejects.toThrow("abort-2");
        expect(sharedAborted).toBe(true);
    });
});

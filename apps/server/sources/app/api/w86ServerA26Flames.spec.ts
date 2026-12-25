import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/mini";
import { Counter, Histogram } from "prom-client";

import {
    makeHttpEntityTag,
    matchesHttpIfNoneMatch,
    sendJsonWithHttpEntityTag,
} from "@/app/api/utils/httpEntityTag";
import {
    admitImmutableResponse,
    enableSchemaValidation,
    orderAsDeclared,
    stringifyAsDeclared,
} from "@/app/api/utils/enableSchemaValidation";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import {
    bindFastCounterLabels,
    bindFastHistogramLabels,
    optimizeZeroLabelHistogram,
    register,
} from "@/app/monitoring/metrics/registry";
import { createManagedPostgresClientForTest } from "@/storage/prismaDriverAdapters";
import { SessionMessageAccountActorV1Schema } from "@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1";
import { MessageActionReferenceV1Schema } from "@happier-dev/protocol/sessions/messages/messageActionReferenceV1";
import { SessionTranscriptMessagePageResponseSchema } from "@/app/api/routes/session/sessionMessagePageProjection";

const SERVER_SRC_ROOT = resolve(__dirname, "../..");

describe("W86-SERVER-A26-FLAMES TDD RED->GREEN contracts", () => {
    it("T1: sendJsonWithHttpEntityTag serializes at most once on 200, zero times on precomputed-etag 304, and preserves schema validation", async () => {
        const schema = z.strictObject({
            id: z.string(),
            count: z.number(),
            items: z.array(z.strictObject({ k: z.string(), v: z.number() })),
        });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);

        let payload: unknown = {
            items: [{ v: 1, k: "a" }, { v: 2, k: "b" }],
            count: 2,
            id: "doc-1",
        };
        app.get("/auto-etag", {
            schema: { response: { 200: schema, 304: z.undefined() } },
        }, async (request, reply) => {
            return sendJsonWithHttpEntityTag(request, reply, payload);
        });

        app.get("/precomputed-etag", {
            schema: { response: { 200: schema, 304: z.undefined() } },
        }, async (request, reply) => {
            return sendJsonWithHttpEntityTag(request, reply, payload, "\"fixed-etag-v1\"");
        });

        app.get("/public-cache-control", {
            schema: { response: { 200: schema, 304: z.undefined() } },
        }, async (request, reply) => {
            reply.header("Cache-Control", "public, max-age=3600, stale-while-revalidate=3600");
            return sendJsonWithHttpEntityTag(request, reply, payload);
        });

        try {
            await app.ready();

            const warm = await app.inject("/auto-etag");
            expect(warm.statusCode).toBe(200);
            expect(warm.headers["content-type"]).toContain("application/json");
            expect(warm.headers["cache-control"]).toBe("private, no-cache");
            const etag = warm.headers.etag as string;
            expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
            expect(warm.body).toBe(JSON.stringify({ id: "doc-1", count: 2, items: [{ k: "a", v: 1 }, { k: "b", v: 2 }] }));

            const stringifySpy = vi.spyOn(JSON, "stringify");
            try {
                const res200 = await app.inject("/auto-etag");
                expect(res200.statusCode).toBe(200);
                expect(res200.headers.etag).toBe(etag);
                expect(res200.body).toBe(warm.body);
                expect(stringifySpy).toHaveBeenCalledTimes(0);
            } finally {
                stringifySpy.mockRestore();
            }

            for (const header of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
                const res304 = await app.inject({
                    method: "GET",
                    url: "/auto-etag",
                    headers: { "if-none-match": header },
                });
                expect(res304.statusCode, header).toBe(304);
                expect(res304.body).toBe("");
                expect(res304.headers.etag).toBe(etag);
                expect(res304.headers["cache-control"]).toBe("private, no-cache");
            }

            const pre304Spy = vi.spyOn(JSON, "stringify");
            try {
                const res304 = await app.inject({
                    method: "GET",
                    url: "/precomputed-etag",
                    headers: { "if-none-match": "\"fixed-etag-v1\"" },
                });
                expect(res304.statusCode).toBe(304);
                expect(res304.body).toBe("");
                expect(res304.headers["cache-control"]).toBe("private, no-cache");
                expect(pre304Spy).toHaveBeenCalledTimes(0);
            } finally {
                pre304Spy.mockRestore();
            }

            const pub200 = await app.inject("/public-cache-control");
            expect(pub200.statusCode).toBe(200);
            expect(pub200.headers["cache-control"]).toBe("public, max-age=3600, stale-while-revalidate=3600");
            const pub304 = await app.inject({
                method: "GET",
                url: "/public-cache-control",
                headers: { "if-none-match": String(pub200.headers.etag) },
            });
            expect(pub304.statusCode).toBe(304);
            expect(pub304.headers["cache-control"]).toBe("public, max-age=3600, stale-while-revalidate=3600");

            payload = { id: "doc-1", count: "not-a-number", items: [] };
            const badRes = await app.inject("/auto-etag");
            expect(badRes.statusCode).toBe(500);

            const headers: Record<string, unknown> = {};
            let sentStatus = 200;
            let sentBody: unknown;
            const mockReply = {
                header(k: string, v: unknown) { headers[k] = v; return this; },
                code(c: number) { sentStatus = c; return this; },
                send(b: unknown) { sentBody = b; return this; },
            };
            const immutable = admitImmutableResponse(z.strictObject({ ok: z.literal(true) }), { ok: true });
            sendJsonWithHttpEntityTag({ headers: {} }, mockReply as any, immutable);
            expect(sentStatus).toBe(200);
            expect(sentBody).toBe(immutable);
            expect(headers.etag).toBe(makeHttpEntityTag("{\"ok\":true}"));
            expect(matchesHttpIfNoneMatch(undefined, "\"abc\"")).toBe(false);
            expect(matchesHttpIfNoneMatch("\"abc\"", "\"abc\"")).toBe(true);
            expect(matchesHttpIfNoneMatch("W/\"abc\"", "\"abc\"")).toBe(true);
        } finally {
            await app.close();
        }
    });

    it("T2: registerSessionMessageRoutes structural ETag avoids full-body JSON.stringify and invalidates on every message/reaction/actor mutation", { timeout: 60_000 }, async () => {
        const mod = await import("@/app/api/routes/session/registerSessionMessageRoutes") as Record<string, unknown>;
        const computeEtag = mod.computeSessionMessagePageStructuralEtag as
            | ((sessionId: string, body: Record<string, unknown>) => string | null)
            | undefined;
        expect(typeof computeEtag).toBe("function");

        const makeActor = (overrides: Record<string, unknown> = {}) => SessionMessageAccountActorV1Schema.parse({
            v: 1,
            accountId: "acc-1",
            accessibility: "current",
            profile: {
                name: "Alice Smith",
                firstName: "Alice",
                lastName: "Smith",
                username: "alice",
                avatarUrl: "https://cdn.example.test/alice-v1.png",
            },
            ...overrides,
        });

        const makeActionRef = (messageId: string, observedRevision: string, sessionId = "sess-1") =>
            MessageActionReferenceV1Schema.parse({
                v: 1,
                sessionId,
                messageId,
                observedRevision,
            });

        const makeBasePage = () => SessionTranscriptMessagePageResponseSchema.parse({
            messages: [
                {
                    id: "m-2",
                    seq: 2,
                    content: { t: "encrypted", c: "A".repeat(24) + "M".repeat(600) + "Z".repeat(24) },
                    localId: "loc-2",
                    messageRole: "agent",
                    createdAt: 1_700_000_002_000,
                    updatedAt: 1_700_000_002_000,
                    accountActor: null,
                    messageActionReference: makeActionRef("m-2", "message-updated-at:1700000002000"),
                },
                {
                    id: "m-1",
                    seq: 1,
                    content: { t: "plain", v: { role: "user", text: "hello world" } },
                    localId: "loc-1",
                    messageRole: "user",
                    createdAt: 1_700_000_001_000,
                    updatedAt: 1_700_000_001_000,
                    accountActor: makeActor(),
                    messageActionReference: makeActionRef("m-1", "message-updated-at:1700000001000"),
                },
            ],
            hasMore: true,
            nextBeforeSeq: 1,
            nextAfterSeq: null,
        });

        const base = makeBasePage();
        const baseEtag = computeEtag!("sess-1", base);
        expect(baseEtag).toMatch(/^"[0-9a-f]{64}"$/);
        expect(computeEtag!("sess-1", makeBasePage())).toBe(baseEtag);

        // Encrypted-only page with real MessageActionReferenceV1 & null accountActor must do ZERO JSON.stringify calls
        const encOnlyPage = SessionTranscriptMessagePageResponseSchema.parse({
            messages: [makeBasePage().messages[0]],
            hasMore: true,
            nextBeforeSeq: 2,
            nextAfterSeq: null,
        });
        const stringifySpy = vi.spyOn(JSON, "stringify");
        try {
            const encEtag = computeEtag!("sess-1", encOnlyPage);
            expect(encEtag).toMatch(/^"[0-9a-f]{64}"$/);
            expect(stringifySpy).toHaveBeenCalledTimes(0);
        } finally {
            stringifySpy.mockRestore();
        }

        const mutations: Array<[string, (p: any) => void]> = [
            ["new message appended", (p) => { p.messages.unshift({ ...p.messages[0], id: "m-3", seq: 3 }); }],
            ["message deleted", (p) => { p.messages.pop(); }],
            ["encrypted ciphertext nonce/prefix changed (same ms, same len)", (p) => { p.messages[0].content.c = "B" + p.messages[0].content.c.slice(1); }],
            ["encrypted ciphertext tag/suffix changed (same ms, same len)", (p) => { p.messages[0].content.c = p.messages[0].content.c.slice(0, -1) + "Y"; }],
            ["encrypted ciphertext middle changed (same ms, same len)", (p) => { const c = p.messages[0].content.c; const mid = c.length >>> 1; p.messages[0].content.c = c.slice(0, mid) + "Q" + c.slice(mid + 1); }],
            ["plain content mutated (same ms)", (p) => { p.messages[1].content.v.text = "hello world!"; }],
            ["updatedAt changed", (p) => { p.messages[0].updatedAt += 1; }],
            ["sourceCreatedAt set", (p) => { p.messages[0].sourceCreatedAt = 1_700_000_000_000; }],
            ["sourceUpdatedAt set", (p) => { p.messages[0].sourceUpdatedAt = 1_700_000_000_500; }],
            ["localId changed to null", (p) => { p.messages[0].localId = null; }],
            ["sidechainId set", (p) => { p.messages[0].sidechainId = "side-1"; }],
            ["messageRole changed", (p) => { p.messages[0].messageRole = "event"; }],
            ["reaction added (same ms)", (p) => { p.messages[0].reactions = [{ emoji: "👍", count: 1, viewerReacted: true }]; }],
            ["actor profile.username renamed (same ms)", (p) => { p.messages[1].accountActor.profile.username = "alice-renamed"; }],
            ["actor profile.firstName renamed (same ms)", (p) => { p.messages[1].accountActor.profile.firstName = "Alicia"; }],
            ["actor profile.lastName renamed (same ms)", (p) => { p.messages[1].accountActor.profile.lastName = "Cooper"; }],
            ["actor profile.name renamed (same ms)", (p) => { p.messages[1].accountActor.profile.name = "Alice Cooper"; }],
            ["actor profile.avatarUrl changed (same ms)", (p) => { p.messages[1].accountActor.profile.avatarUrl = "https://cdn.example.test/alice-v2.png"; }],
            ["actor moved to former with profile (same ms)", (p) => { p.messages[1].accountActor.accessibility = "former"; }],
            ["actor moved to former with profile erased (same ms)", (p) => { p.messages[1].accountActor = makeActor({ accessibility: "former", profile: null }); }],
            ["actor account deleted / profile null (same ms)", (p) => { p.messages[1].accountActor = makeActor({ profile: null }); }],
            ["actor accountId changed (same ms)", (p) => { p.messages[1].accountActor = makeActor({ accountId: "acc-2" }); }],
            ["actor removed to null (same ms)", (p) => { p.messages[1].accountActor = null; }],
            ["actor omitted vs null (same ms)", (p) => { delete p.messages[0].accountActor; }],
            ["messageActionReference observedRevision changed (same ms)", (p) => { p.messages[0].messageActionReference = makeActionRef("m-2", "session-message-row-revision:v1:9"); }],
            ["messageActionReference sessionId changed (same ms)", (p) => { p.messages[0].messageActionReference = makeActionRef("m-2", "message-updated-at:1700000002000", "sess-other"); }],
            ["messageActionReference messageId changed (same ms)", (p) => { p.messages[0].messageActionReference = makeActionRef("m-99", "message-updated-at:1700000002000"); }],
            ["toolOutputAvailability changed", (p) => { p.messages[0].toolOutputAvailability = { status: "available" }; }],
            ["toolOutputAvailability expired", (p) => { p.messages[0].toolOutputAvailability = { status: "expired", days: 7 }; }],
            ["hasMore changed", (p) => { p.hasMore = false; }],
            ["nextBeforeSeq changed", (p) => { p.nextBeforeSeq = null; }],
            ["nextAfterSeq changed", (p) => { p.nextAfterSeq = 2; }],
            ["publicationBlocked set false vs undefined", (p) => { p.publicationBlocked = false; }],
            ["publicationBlocked set true", (p) => { p.publicationBlocked = true; }],
            ["pendingOwnsTranscript changed", (p) => { p.messages[1].pendingOwnsTranscript = true; }],
            ["surfaceItemReference set null", (p) => { p.messages[0].surfaceItemReference = null; }],
            ["externalShareableActor set", (p) => { p.messages[1].externalShareableActor = "owner"; }],
        ];
        for (const [label, mutate] of mutations) {
            const mutated = makeBasePage();
            mutate(mutated);
            const nextEtag = computeEtag!("sess-1", mutated);
            expect(nextEtag, `mutation must invalidate ETag: ${label}`).not.toBe(baseEtag);
        }

        // localId null vs empty string must NOT collide
        const withNullLocalId = makeBasePage();
        withNullLocalId.messages[0].localId = null;
        const withEmptyLocalId = makeBasePage();
        withEmptyLocalId.messages[0].localId = "";
        expect(computeEtag!("sess-1", withNullLocalId)).not.toBe(computeEtag!("sess-1", withEmptyLocalId));

        // Schema-completeness contract: every key in SessionTranscriptMessagePageResponseSchema must be audited
        const topKeys = Object.keys(SessionTranscriptMessagePageResponseSchema.shape).sort();
        expect(topKeys).toEqual([
            "activity",
            "externalShareableSnapshot",
            "hasMore",
            "messages",
            "nextAfterSeq",
            "nextBeforeSeq",
            "publicationBlocked",
            // Such a page is excluded from the structural ETag.
            "selectedMessageSeq",
        ]);
        const messageKeys = Object.keys((SessionTranscriptMessagePageResponseSchema.shape.messages as any)._zod.def.element.shape).sort();
        expect(messageKeys).toEqual([
            "accountActor",
            "content",
            "createdAt",
            "deliveryResolution",
            "externalShareableActor",
            "followDeliveryProjection",
            "id",
            "inputAdmissionReceipt",
            "localId",
            "messageActionReference",
            "messageRole",
            "notDelivered",
            "pendingOwnsTranscript",
            "reactionWithdrawn",
            "reactions",
            "seq",
            "sidechainId",
            "sourceCreatedAt",
            "sourceUpdatedAt",
            "surfaceItemReference",
            "toolOutputAvailability",
            "toolOutputPart",
            "transcriptObservationProvenance",
            "updatedAt",
        ]);

        // End-to-end conditional GET 200 -> 304 -> actor erasure/rename -> 200 (never stale 304)
        let currentPage = makeBasePage();
        const etagApp = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(etagApp);
        etagApp.get("/v1/sessions/:sessionId/messages", {
            schema: {
                response: {
                    200: SessionTranscriptMessagePageResponseSchema,
                    304: z.undefined(),
                },
            },
        }, async (request, reply) => {
            const etag = computeEtag!((request.params as { sessionId: string }).sessionId, currentPage);
            return sendJsonWithHttpEntityTag(request, reply, currentPage, etag ?? undefined);
        });
        try {
            await etagApp.ready();
            const first = await etagApp.inject("/v1/sessions/sess-1/messages");
            expect(first.statusCode).toBe(200);
            const initialEtag = first.headers.etag as string;
            expect(initialEtag).toBe(baseEtag);

            // Unchanged encrypted-only page returns 304 with 0 JSON.stringify
            currentPage = encOnlyPage;
            const encWarm = await etagApp.inject("/v1/sessions/sess-1/messages");
            expect(encWarm.statusCode).toBe(200);
            const encEtag = encWarm.headers.etag as string;
            const enc304Spy = vi.spyOn(JSON, "stringify");
            try {
                const enc304 = await etagApp.inject({
                    method: "GET",
                    url: "/v1/sessions/sess-1/messages",
                    headers: { "if-none-match": encEtag },
                });
                expect(enc304.statusCode).toBe(304);
                expect(enc304.body).toBe("");
                expect(enc304Spy).toHaveBeenCalledTimes(0);
            } finally {
                enc304Spy.mockRestore();
            }

            // Unchanged actor page returns 304
            currentPage = makeBasePage();
            const hit304 = await etagApp.inject({
                method: "GET",
                url: "/v1/sessions/sess-1/messages",
                headers: { "if-none-match": initialEtag },
            });
            expect(hit304.statusCode).toBe(304);

            // Profile rename MUST invalidate ETag and return 200 (never stale 304)
            currentPage = makeBasePage();
            currentPage.messages[1].accountActor = makeActor({
                profile: { name: "Renamed", firstName: "Renamed", lastName: null, username: "renamed", avatarUrl: null },
            });
            const afterRename = await etagApp.inject({
                method: "GET",
                url: "/v1/sessions/sess-1/messages",
                headers: { "if-none-match": initialEtag },
            });
            expect(afterRename.statusCode).toBe(200);
            expect(afterRename.headers.etag).not.toBe(initialEtag);
            const renameEtag = afterRename.headers.etag as string;

            // Move to former + profile erasure MUST invalidate ETag and return 200 (never stale 304)
            currentPage = makeBasePage();
            currentPage.messages[1].accountActor = makeActor({ accessibility: "former", profile: null });
            const afterFormer = await etagApp.inject({
                method: "GET",
                url: "/v1/sessions/sess-1/messages",
                headers: { "if-none-match": renameEtag },
            });
            expect(afterFormer.statusCode).toBe(200);
            expect(afterFormer.headers.etag).not.toBe(renameEtag);
            const formerEtag = afterFormer.headers.etag as string;

            // Account actor removal to null MUST invalidate ETag and return 200
            currentPage = makeBasePage();
            currentPage.messages[1].accountActor = null;
            const afterRemoval = await etagApp.inject({
                method: "GET",
                url: "/v1/sessions/sess-1/messages",
                headers: { "if-none-match": formerEtag },
            });
            expect(afterRemoval.statusCode).toBe(200);
            expect(afterRemoval.headers.etag).not.toBe(formerEtag);
        } finally {
            await etagApp.close();
        }

        expect(computeEtag!("sess-1", { ...makeBasePage(), externalShareableSnapshot: { turns: [] } })).toBeNull();
        expect(computeEtag!("sess-1", { ...makeBasePage(), activity: { thinking: true } })).toBeNull();
        const withToolPart = makeBasePage();
        (withToolPart.messages[0] as any).toolOutputPart = { t: "plain", v: "ok" };
        expect(computeEtag!("sess-1", withToolPart)).toBeNull();
    });

    it("T3: artifactsRoutes ETag avoids per-artifact JSON.stringify and invalidates on every artifact mutation", { timeout: 60_000 }, async () => {
        const mod = await import("@/app/api/routes/artifacts/artifactsRoutes") as Record<string, unknown>;
        const computeListEtag = mod.computeArtifactListPageEtagForTest as
            | ((page: any, wrapped: boolean, includeCoverage: boolean) => string)
            | undefined;
        expect(typeof computeListEtag).toBe("function");

        const makeItem = (i: number) => ({
            id: `art-${i}`,
            kind: "note",
            kindHint: null,
            ownerAccountId: "acc-1",
            ownerDisplayName: "Alice",
            owner: { kind: "account", accountId: "acc-1" },
            canManageGrants: true,
            access: "owner",
            publicAudience: "none",
            sharedTeamIds: undefined,
            sharedWithTeamScope: undefined,
            encryptionMode: "e2ee",
            headerVersion: 1,
            bodyVersion: 2,
            seq: 10 + i,
            createdAt: new Date(1_700_000_000_000),
            updatedAt: new Date(1_700_000_001_000),
            storedSizeBytes: 512,
            header: new Uint8Array([1, 2, 3, 4, i]),
            body: undefined,
            provenance: null,
            provenanceDataEncryptionKey: null,
            dataEncryptionKey: new Uint8Array([9, 8, 7, i]),
        });

        const page = { items: [makeItem(1), makeItem(2)], hasUnclassified: false };
        const stringifySpy = vi.spyOn(JSON, "stringify");
        let baseEtag: string;
        try {
            baseEtag = computeListEtag!(page, false, false);
            expect(baseEtag).toMatch(/^"[0-9a-f]{64}"$/);
            expect(stringifySpy).toHaveBeenCalledTimes(0);
        } finally {
            stringifySpy.mockRestore();
        }

        const muts: Array<[string, (p: any) => void]> = [
            ["headerVersion bumped", (p) => { p.items[0].headerVersion += 1; }],
            ["bodyVersion bumped", (p) => { p.items[0].bodyVersion += 1; }],
            ["seq bumped", (p) => { p.items[0].seq += 1; }],
            ["updatedAt bumped", (p) => { p.items[0].updatedAt = new Date(1_700_000_002_000); }],
            ["header bytes swapped (same ms/version)", (p) => { p.items[0].header = new Uint8Array([99, 2, 3, 4, 1]); }],
            ["DEK bytes rotated (same ms/version)", (p) => { p.items[0].dataEncryptionKey = new Uint8Array([9, 8, 7, 99]); }],
            ["storedSizeBytes changed", (p) => { p.items[0].storedSizeBytes = 1024; }],
            ["kind changed", (p) => { p.items[0].kind = "doc"; }],
            ["item added", (p) => { p.items.push(makeItem(3)); }],
        ];
        for (const [label, fn] of muts) {
            const copy = { items: [makeItem(1), makeItem(2)], hasUnclassified: false };
            fn(copy);
            expect(computeListEtag!(copy, false, false), label).not.toBe(baseEtag);
        }
    });

    it("T4: worker role startup & growth/deployment/monitor workers defer heavy job-only imports", () => {
        const growthSrc = readFileSync(resolve(SERVER_SRC_ROOT, "app/workers/growthWorker.ts"), "utf8");
        const deploySrc = readFileSync(resolve(SERVER_SRC_ROOT, "app/workers/deploymentWorker.ts"), "utf8");
        const monitorSrc = readFileSync(resolve(SERVER_SRC_ROOT, "app/workers/homeMonitorWorker.ts"), "utf8");
        const startSrc = readFileSync(resolve(SERVER_SRC_ROOT, "startServer.ts"), "utf8");

        const hasRuntimeStaticImport = (src: string, specifier: string): boolean => {
            const lines = src.split("\n");
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith("import ")) continue;
                if (trimmed.startsWith("import type ")) continue;
                if (trimmed.includes(`'${specifier}'`) || trimmed.includes(`"${specifier}"`)) {
                    return true;
                }
            }
            return false;
        };

        for (const forbidden of [
            "./hostedScheduledSocialExecution",
            "@/app/dataViews/hostedDatabaseViewSource",
            "@/app/dataViews/hostedAnalyticsViewSource",
            "@/app/deployments/hostedAnalyticsService",
            "./hostedWorkerExecution",
            "@/app/growth/hostedGrowthMediaDelivery",
        ]) {
            expect(hasRuntimeStaticImport(growthSrc, forbidden), `growthWorker runtime static import ${forbidden}`).toBe(false);
        }
        expect(hasRuntimeStaticImport(deploySrc, "./hostedWorkerExecution")).toBe(false);
        expect(hasRuntimeStaticImport(deploySrc, "@/app/deployments/hostedAnalyticsService")).toBe(false);
        expect(hasRuntimeStaticImport(monitorSrc, "./hostedWorkerExecution")).toBe(false);
        expect(startSrc).not.toContain("import('@/app/events/eventRouter')");
        expect(startSrc).toContain("needsHumanPresencePublisher");
    });

    it("T5: enableMonitoring & registry preserve exact Prometheus counts/buckets under mixed hot & non-hot routes and resetMetrics()", async () => {
        register.resetMetrics();
        const buckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
        const c = new Counter({ name: "w86_test_counter", help: "t", labelNames: ["route"] as const, registers: [register] });
        const h0 = optimizeZeroLabelHistogram(new Histogram({ name: "w86_test_h0", help: "t", buckets, registers: [register] }));
        const h1 = new Histogram({ name: "w86_test_h1", help: "t", labelNames: ["route"] as const, registers: [register], buckets });
        const bc = bindFastCounterLabels(c, { route: "/a" });
        const bh = bindFastHistogramLabels(h1, { route: "/a" });

        const samples = [-0.1, 0, 0.001, 0.005, 0.009, 0.01, 0.02, 0.025, 0.04, 0.05, 0.08, 0.1, 0.5, 2.5, 10, 15];
        for (const s of samples) {
            bc.inc();
            h0.observe(s);
            bh.observe(s);
        }
        expect(() => h0.observe(Number.NaN)).toThrow(TypeError);
        expect(() => bh.observe(Number.POSITIVE_INFINITY)).toThrow(TypeError);

        const json = await register.getMetricsAsJSON();
        const m0 = json.find((m) => m.name === "w86_test_h0")!;
        const m1 = json.find((m) => m.name === "w86_test_h1")!;
        for (const le of buckets) {
            const expected = samples.filter((v) => v <= le).length;
            const v0 = m0.values.find((x) => "metricName" in x && x.metricName === "w86_test_h0_bucket" && x.labels.le === le)?.value;
            const v1 = m1.values.find((x) => "metricName" in x && x.metricName === "w86_test_h1_bucket" && x.labels.le === le)?.value;
            expect(v0, `h0 le=${le}`).toBe(expected);
            expect(v1, `h1 le=${le}`).toBe(expected);
        }

        register.resetMetrics();
        bc.inc(3);
        h0.observe(0.02);
        bh.observe(0.02);
        const afterReset = await register.getMetricsAsJSON();
        const mcAfter = afterReset.find((m) => m.name === "w86_test_counter")!;
        expect(mcAfter.values[0]?.value).toBe(3);

        const app = fastify();
        enableMonitoring(app);
        app.get("/v1/sessions/:sessionId/messages", async () => ({ ok: true }));
        app.get("/w86-non-hot", async () => ({ ok: true }));
        try {
            await app.ready();
            expect((await app.inject("/v1/sessions/s1/messages")).statusCode).toBe(200);
            expect((await app.inject("/w86-non-hot")).statusCode).toBe(200);
        } finally {
            await app.close();
        }
    });

    it("T6: orderAsDeclared + stringifyAsDeclared + ManagedPostgresClient.query preserve exact semantics", async () => {
        const childSchema = z.object({ a: z.number(), b: z.number() });
        const parentSchema = z.object({ id: z.string(), child: childSchema, tail: z.string() });
        const src = { id: "p1", child: { b: 2, a: 1 }, tail: "end" };
        const ordered = orderAsDeclared(parentSchema, src);
        expect(ordered).not.toBe(src);
        expect(Object.keys(ordered)).toEqual(["id", "child", "tail"]);
        expect(Object.keys(ordered.child)).toEqual(["a", "b"]);
        expect(stringifyAsDeclared(parentSchema, src)).toBe(JSON.stringify(ordered));

        const looseSchema = z.looseObject({ b: z.number(), a: z.number() });
        const withIdx = { b: 2, "0": "zero", a: 1 };
        expect(stringifyAsDeclared(looseSchema, withIdx)).toBe(JSON.stringify(orderAsDeclared(looseSchema, withIdx)));

        const defaultTypes = { getTypeParser: () => (v: string) => v };
        class FakeResult {
            _types: unknown;
            fields: unknown[] = [];
            _parsers: unknown[] | undefined;
            addFields(f: unknown[]) { this.fields = f; }
            _parseRowAsArray(r: unknown[]) { return r; }
        }
        class FakeQuery {
            text: string;
            _result = new FakeResult();
            callback?: (err: unknown, res?: unknown) => void;
            constructor(cfg: { text: string }) { this.text = cfg.text; }
            submit() {}
        }
        class FakeClient {
            _types = defaultTypes;
            lastQuery: any;
            query(q: any) {
                this.lastQuery = q;
                if (q.text === "FAIL") {
                    q.callback?.(new Error("boom"));
                } else {
                    q.callback?.(null, { rows: [[1]], rowCount: 1 });
                }
            }
        }
        const Managed = createManagedPostgresClientForTest(FakeClient as any, FakeQuery as any, undefined, false, defaultTypes);
        const client = new Managed() as any;
        const okRes = await client.query({ text: "SELECT 1", rowMode: "array" });
        expect(okRes).toEqual({ rows: [[1]], rowCount: 1 });
        expect(client.lastQuery._result._types).toBe(defaultTypes);
        await expect(client.query({ text: "FAIL", rowMode: "array" })).rejects.toThrow("boom");
    });
});

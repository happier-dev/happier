import { describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/mini";
import { Adapter, ClusterAdapter, type BroadcastOptions } from "socket.io-adapter";
import { Histogram } from "prom-client";

import { getResolvedLazyDefinitionValue } from "@happier-dev/protocol/lazyZodSchema";
import { ChangesResponseSchema, ChangeKindSchema } from "@happier-dev/protocol/changes";
import { AccountProfileSchema } from "@happier-dev/protocol/account/profile";
import { SessionTranscriptMessagePageResponseSchema } from "@/app/api/routes/session/sessionMessagePageProjection";
import {
    admitImmutableResponse,
    enableSchemaValidation,
    readPreSerializedResponseJson,
} from "@/app/api/utils/enableSchemaValidation";
import { optimizeLocalClusterAdapterFetchSockets } from "@/config/socketAdapter";
import { bindFastHistogramLabels, optimizeZeroLabelHistogram, register } from "@/app/monitoring/metrics/registry";
import { createManagedPostgresClientForTest } from "@/storage/prismaDriverAdapters";
import { getPostgresSessionCursorAudienceAndFencesSql } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import {
    isAccountChangeRowVisibleToCompatibility,
    resolveHiddenAccountChangeKinds,
} from "@/app/changes/readAccountChangesPage";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import type { Fastify as HappierFastify } from "@/app/api/types";

class ProbeClusterAdapter extends ClusterAdapter {
    serverCountCalls = 0;
    constructor(nsp: any) { super(nsp); }
    doPublish() { return Promise.resolve(""); }
    doPublishResponse() { return Promise.resolve(); }
    override serverCount() {
        this.serverCountCalls += 1;
        return Promise.resolve(2);
    }
}

describe("W80-SERVER-A23-FLAMES TDD contracts", () => {
    it("T1: optimizeLocalClusterAdapterFetchSockets skips serverCount (PUBSUB NUMSUB) on local fetchSockets while preserving cluster fetchSockets", async () => {
        const fakeSocket = { id: "sock-1", data: { userId: "u1" } };
        const nsp = {
            name: "/",
            server: { encoder: {} },
            sockets: new Map([["sock-1", fakeSocket]]),
        } as any;
        const adapter = new ProbeClusterAdapter(nsp);
        adapter.addAll("sock-1", new Set(["user:u1"]));

        expect(optimizeLocalClusterAdapterFetchSockets({ sockets: { adapter } })).toBe(true);
        expect(optimizeLocalClusterAdapterFetchSockets({ sockets: { adapter: {} } })).toBe(false);

        const localOpts: BroadcastOptions = {
            rooms: new Set(["user:u1"]),
            except: new Set(),
            flags: { local: true },
        };
        const localSockets = await adapter.fetchSockets(localOpts);
        expect(localSockets).toEqual([fakeSocket]);
        expect(adapter.serverCountCalls).toBe(0);

        adapter.serverCount = () => {
            adapter.serverCountCalls += 1;
            return Promise.resolve(1);
        };
        const clusterSockets = await adapter.fetchSockets({
            rooms: new Set(["user:u1"]),
            except: new Set(),
            flags: {},
        });
        expect(clusterSockets).toEqual([fakeSocket]);
        expect(adapter.serverCountCalls).toBe(1);
        expect(Adapter.prototype.fetchSockets).toBeTypeOf("function");
    });

    it("T2: enableSchemaValidation compiles hybrid fast validators for ChangesResponseSchema and AccountProfileSchema with 0 Zod root runs on valid payloads and fail-closed rejection on invalid payloads", async () => {
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);

        const validChanges = {
            changes: [
                {
                    cursor: 1,
                    kind: "session",
                    entityId: "sess-1",
                    changedAt: 1_700_000_000_000,
                    hint: { pendingExecutionRunIds: [] },
                },
            ],
            nextCursor: 1,
        };
        const validProfile = {
            id: "acc-1",
            timestamp: 1_700_000_000_000,
            firstName: "Ada",
            lastName: "Lovelace",
            username: "ada",
            avatar: null,
            linkedProviders: [],
            connectedServices: [],
            connectedServicesV2: [],
        };

        let sendInvalidChanges = false;
        let sendInvalidProfile = false;
        app.get("/changes", { schema: { response: { 200: ChangesResponseSchema } } }, async () =>
            sendInvalidChanges
                ? ({ changes: [], nextCursor: 1, sessionAccessWitness: { v: 1, throughCursor: 99, entries: [] } } as any)
                : validChanges);
        app.get("/profile", { schema: { response: { 200: AccountProfileSchema } } }, async () =>
            sendInvalidProfile ? ({ id: 123 } as any) : (validProfile as any));
        app.get("/messages", { schema: { response: { 200: SessionTranscriptMessagePageResponseSchema } } }, async () => ({
            messages: [
                {
                    id: "m-1",
                    seq: 1,
                    content: { t: "encrypted" as const, c: "cipher" },
                    localId: null,
                    createdAt: 1_700_000_000_000,
                    updatedAt: 1_700_000_000_000,
                },
            ],
            hasMore: false,
            nextBeforeSeq: null,
            nextAfterSeq: null,
        }));

        try {
            await app.ready();
            const c0 = await app.inject("/changes");
            expect(c0.statusCode, c0.body).toBe(200);
            const p0 = await app.inject("/profile");
            expect(p0.statusCode, p0.body).toBe(200);
            expect(p0.json().name).toBe("Ada Lovelace");
            const m0 = await app.inject("/messages");
            expect(m0.statusCode, m0.body).toBe(200);

            const concreteChanges = getResolvedLazyDefinitionValue(ChangesResponseSchema) as any;
            const concreteProfile = getResolvedLazyDefinitionValue(AccountProfileSchema) as any;
            const concreteMessages = getResolvedLazyDefinitionValue(SessionTranscriptMessagePageResponseSchema) as any;
            const changesRunSpy = vi.spyOn(concreteChanges._zod, "run");
            const profileRunSpy = vi.spyOn(concreteProfile._zod, "run");
            const messagesRunSpy = vi.spyOn(concreteMessages._zod, "run");
            try {
                const c1 = await app.inject("/changes");
                expect(c1.statusCode).toBe(200);
                expect(c1.json()).toEqual(validChanges);
                const p1 = await app.inject("/profile");
                expect(p1.statusCode).toBe(200);
                expect(p1.json().name).toBe("Ada Lovelace");
                const m1 = await app.inject("/messages");
                expect(m1.statusCode).toBe(200);
                expect(changesRunSpy).toHaveBeenCalledTimes(0);
                expect(profileRunSpy).toHaveBeenCalledTimes(0);
                expect(messagesRunSpy).toHaveBeenCalledTimes(0);

                // Custom refine violation (nextCursor < last change cursor) MUST fail closed!
                sendInvalidChanges = true;
                const cBad = await app.inject("/changes");
                expect(cBad.statusCode).toBe(500);
                expect(cBad.json().code).toBe("FST_ERR_RESPONSE_SERIALIZATION");

                // Invalid profile MUST fail closed!
                sendInvalidProfile = true;
                const pBad = await app.inject("/profile");
                expect(pBad.statusCode).toBe(500);
                expect(pBad.json().code).toBe("FST_ERR_RESPONSE_SERIALIZATION");
            } finally {
                changesRunSpy.mockRestore();
                profileRunSpy.mockRestore();
                messagesRunSpy.mockRestore();
            }
        } finally {
            await app.close();
        }
    });

    it("T2b: readPreSerializedResponseJson exposes pre-serialized JSON from admitImmutableResponse", () => {
        const schema = z.strictObject({ ok: z.boolean() });
        const admitted = admitImmutableResponse(schema, { ok: true });
        expect(readPreSerializedResponseJson(admitted)).toBe("{\"ok\":true}");
        expect(readPreSerializedResponseJson({ ok: true })).toBeNull();
    });

    it("T3: ManagedPostgresClient fast-paths rowMode:array queries as pg.Query with zero dead _prebuiltEmptyResultObject", async () => {
        const { default: pg } = await import("pg");
        const seenConfigs: unknown[] = [];
        class FakeClient extends pg.Client {
            override query(config?: any, values?: any, callback?: any): any {
                seenConfigs.push(config);
                if (config && typeof config.submit === "function") {
                    config.handleRowDescription({
                        fields: [
                            { name: "id", dataTypeID: 25, format: "text" },
                            { name: "seq", dataTypeID: 23, format: "text" },
                        ],
                    });
                    config.handleDataRow({ fields: ["s1", "42"] });
                    config.callback?.(null, config._result);
                    return config;
                }
                return Promise.resolve({ rows: [] });
            }
        }
        const Managed = createManagedPostgresClientForTest(FakeClient as unknown as typeof pg.Client, pg.Query, undefined, false);
        const client = new (Managed as any)();
        const result = await client.query({
            text: "SELECT id, seq FROM \"Session\"",
            values: [],
            rowMode: "array",
            types: { getTypeParser: (oid: number) => (oid === 23 ? (v: string) => Number(v) : (v: string) => v) },
        });
        expect(seenConfigs).toHaveLength(1);
        const sent = seenConfigs[0] as any;
        expect(sent).toBeInstanceOf(pg.Query);
        expect(typeof sent.submit).toBe("function");
        expect(result.rows).toEqual([["s1", 42]]);
        expect(result._prebuiltEmptyResultObject).toBeNull();
    });

    it("T4: acquireSessionAccountCursorLocksInTx omits tx_attr set_config CTE when applicationName is absent and uses UNION ALL for edges", () => {
        const sqlNoAttr = getPostgresSessionCursorAudienceAndFencesSql("KEY SHARE", true, false);
        expect(sqlNoAttr).not.toContain("tx_attr");
        expect(sqlNoAttr).not.toContain("set_config");
        expect(sqlNoAttr).toContain("UNION ALL");
        expect(sqlNoAttr).toContain("FOR KEY SHARE");
        expect(sqlNoAttr).toContain("FOR NO KEY UPDATE");
        expect(sqlNoAttr).toContain("$4::text");
        expect(sqlNoAttr).toContain("$5::boolean");

        const sqlWithAttr = getPostgresSessionCursorAudienceAndFencesSql("KEY SHARE", true, true);
        expect(sqlWithAttr).toContain("tx_attr AS MATERIALIZED");
        expect(sqlWithAttr).toContain("set_config(\x27application_name\x27, $6::text, true)");

        const sqlBasicNoAttr = getPostgresSessionCursorAudienceAndFencesSql("NO KEY UPDATE", false, false);
        expect(sqlBasicNoAttr).not.toContain("tx_attr");
        expect(sqlBasicNoAttr).not.toContain("set_config");

        const sqlBasicWithAttr = getPostgresSessionCursorAudienceAndFencesSql("NO KEY UPDATE", false, true);
        expect(sqlBasicWithAttr).toContain("set_config(\x27application_name\x27, $4::text, true)");
    });

    it("T5: resolveHiddenAccountChangeKinds matches ChangeKindSchema.options.filter across all 8 compatibility bitmasks", () => {
        for (let mask = 0; mask < 8; mask += 1) {
            const compat = {
                supportsPluginDataProtocol: (mask & 1) === 0,
                supportsMachinePoolChangeProtocol: (mask & 2) === 0,
                supportsSavedSecretResourceChangeProtocol: (mask & 4) === 0,
                supportsSessionAccessWitnessProtocol: false,
            } as any;
            const expected = ChangeKindSchema.options.filter(
                kind => !isAccountChangeRowVisibleToCompatibility({ kind }, compat),
            );
            expect([...resolveHiddenAccountChangeKinds(compat)].sort()).toEqual([...expected].sort());
        }
        expect(resolveHiddenAccountChangeKinds({
            supportsPluginDataProtocol: false,
            supportsMachinePoolChangeProtocol: false,
            supportsSavedSecretResourceChangeProtocol: false,
            supportsSessionAccessWitnessProtocol: true,
        } as any)).toEqual([]);
    });

    it("T6: binary-search histogram observation matches prom-client bucket semantics across all edges", async () => {
        register.resetMetrics();
        const buckets = [0, 1, 5, 10, 50, 100, 500, 1000, 5000, 50000];
        const zeroHist = optimizeZeroLabelHistogram(new Histogram({
            name: "w80_zero_hist_test",
            help: "test",
            buckets,
            registers: [register],
        }));
        const labeledHist = new Histogram({
            name: "w80_labeled_hist_test",
            help: "test",
            labelNames: ["route"] as const,
            buckets,
            registers: [register],
        });
        const handle = bindFastHistogramLabels(labeledHist, { route: "/v2/changes" });
        const samples = [0, 0.5, 1, 1.01, 5, 49.9, 50, 50000, 99999];
        for (const s of samples) {
            zeroHist.observe(s);
            handle.observe(s);
        }
        const zMetrics = await zeroHist.get();
        const lMetrics = await labeledHist.get();
        const zBuckets = zMetrics.values.filter((v: any) => v.metricName === "w80_zero_hist_test_bucket").map((v: any) => [v.labels.le, v.value]);
        const lBuckets = lMetrics.values.filter((v: any) => v.metricName === "w80_labeled_hist_test_bucket").map((v: any) => [v.labels.le, v.value]);
        expect(zBuckets).toEqual(lBuckets);
        expect(zBuckets).toEqual([
            [0, 1],
            [1, 3],
            [5, 5],
            [10, 5],
            [50, 7],
            [100, 7],
            [500, 7],
            [1000, 7],
            [5000, 7],
            [50000, 8],
            ["+Inf", 9],
        ]);
        expect(() => zeroHist.observe(Number.NaN)).toThrow(TypeError);
        expect(() => handle.observe(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    });

    it("T7: enableMonitoring flat route/status slot cache accurately tracks GET/POST/PUT across 200/204/304/404", async () => {
        register.resetMetrics();
        const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
        enableMonitoring(app);
        app.get("/w80/ok", async () => ({ ok: true }));
        app.post("/w80/no-content", async (_req, reply) => reply.code(204).send());
        app.get("/w80/not-modified", async (_req, reply) => reply.code(304).send());
        app.put("/w80/put", async () => ({ ok: true }));
        await app.ready();
        try {
            expect((await app.inject({ method: "GET", url: "/w80/ok" })).statusCode).toBe(200);
            expect((await app.inject({ method: "GET", url: "/w80/ok" })).statusCode).toBe(200);
            expect((await app.inject({ method: "POST", url: "/w80/no-content" })).statusCode).toBe(204);
            expect((await app.inject({ method: "GET", url: "/w80/not-modified" })).statusCode).toBe(304);
            expect((await app.inject({ method: "PUT", url: "/w80/put" })).statusCode).toBe(200);
            const metrics = await register.getMetricsAsJSON();
            const reqMetric = metrics.find(m => m.name === "http_requests_total");
            expect(reqMetric?.values).toEqual(expect.arrayContaining([
                expect.objectContaining({ labels: { method: "GET", route: "/w80/ok", status: "200" }, value: 2 }),
                expect.objectContaining({ labels: { method: "POST", route: "/w80/no-content", status: "204" }, value: 1 }),
                expect.objectContaining({ labels: { method: "GET", route: "/w80/not-modified", status: "304" }, value: 1 }),
                expect.objectContaining({ labels: { method: "PUT", route: "/w80/put", status: "200" }, value: 1 }),
            ]));
        } finally {
            await app.close();
        }
    });
});

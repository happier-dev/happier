import Fastify from "fastify";
import { type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/mini";

import type { Fastify as HappierFastify } from "@/app/api/types";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import { enableSchemaValidation, orderAsDeclared } from "@/app/api/utils/enableSchemaValidation";
import {
    dropLoginEligibilityPositiveCacheEntry,
    enforceLoginEligibility,
    invalidateLoginEligibilityPositiveCache,
} from "@/app/auth/enforceLoginEligibility";
import {
    authLoginEligibilityCacheCounter,
    authLoginEligibilityStageDurationHistogram,
} from "@/app/monitoring/metrics/authMetrics";
import { databaseQueryDurationHistogram } from "@/app/monitoring/metrics/databaseDriverMetrics";
import {
    eventFanoutEmitsCounter,
    eventFanoutPayloadBytesHistogram,
    eventFanoutTargetCountHistogram,
    recordEventFanoutDrop,
    recordEventFanoutEmit,
} from "@/app/monitoring/metrics/fanoutMetrics";
import {
    httpHotEndpointRequestDurationHistogram,
    httpHotEndpointRequestsCounter,
    httpRequestDurationHistogram,
    httpRequestsCounter,
} from "@/app/monitoring/metrics/httpMetrics";
import { instrumentRedisClient } from "@/app/monitoring/metrics/instrumentRedisClient";
import {
    redisCommandDurationHistogram,
    redisCommandsCounter,
} from "@/app/monitoring/metrics/redisMetrics";
import { register } from "@/app/monitoring/metrics/registry";
import {
    createSessionMessageDurationHistogram,
    observeCreateSessionMessageStage,
} from "@/app/monitoring/metrics/sessionWriteMetrics";
import {
    projectSessionDisplayForRecipient,
    projectSessionMetadataForRecipient,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import {
    decodeStoredSessionMessage,
    encodeSessionMessageContentForStorage,
} from "@/storage/sessionMessageContent";
import { LRUSet, LRUTtlMap } from "@/utils/collections/lru";

async function readPromValue(name: string, labels: Record<string, string>, metricName?: string): Promise<number> {
    const metrics = await register.getMetricsAsJSON();
    const metric = metrics.find((m) => m.name === name);
    if (!metric) return 0;
    const sample = metric.values.find((entry) =>
        (metricName ? ("metricName" in entry && entry.metricName === metricName) : true)
        && Object.entries(labels).every(([k, v]) => String(entry.labels?.[k] ?? "") === v),
    );
    return sample ? Number(sample.value) : 0;
}

describe("W76-SERVER-A22-FLAMES cost contracts & parity", () => {
    beforeEach(() => {
        register.resetMetrics();
        invalidateLoginEligibilityPositiveCache();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it("Flame #1a: enableSchemaValidation compiles union, unknown, record, and lazy response schemas with 0 Zod ._zod.run calls while failing closed on invalid payloads", async () => {
        const LazyIdSchema = z.lazy(() => z.string().check(z.minLength(1)));
        const ContentUnionSchema = z.union([
            z.strictObject({ t: z.literal("encrypted"), c: z.string().check(z.minLength(1)) }),
            z.strictObject({ t: z.literal("plain"), v: z.unknown() }),
        ]);
        const ResponseSchema = z.strictObject({
            changes: z.array(z.strictObject({
                cursor: z.number().check(z.int(), z.minimum(0)),
                entityId: LazyIdSchema,
                content: ContentUnionSchema,
                hint: z.optional(z.unknown()),
                meta: z.optional(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
            })),
            nextCursor: z.number().check(z.int(), z.minimum(0)),
        });

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        let nextBody: unknown = null;
        app.get("/w76-union-response", { schema: { response: { 200: ResponseSchema } } }, async () => nextBody as never);

        try {
            await app.ready();
            const validPayload = {
                changes: [
                    {
                        cursor: 10,
                        entityId: "sess_1",
                        content: { t: "encrypted", c: "YWJjZA==" },
                        hint: { lastMessageSeq: 5 },
                        meta: { ok: true, count: 2, tag: "a", empty: null },
                    },
                    {
                        cursor: 11,
                        entityId: "sess_2",
                        content: { t: "plain", v: { nested: [1, 2, 3] } },
                    },
                ],
                nextCursor: 11,
            };
            nextBody = validPayload;
            const warmup = await app.inject({ method: "GET", url: "/w76-union-response" });
            expect(warmup.statusCode).toBe(200);
            expect(warmup.body).toBe(JSON.stringify(validPayload));

            const runSpy = vi.spyOn(ResponseSchema._zod, "run");
            for (let i = 0; i < 15; i += 1) {
                const res = await app.inject({ method: "GET", url: "/w76-union-response" });
                expect(res.statusCode).toBe(200);
                expect(res.body).toBe(JSON.stringify(validPayload));
            }
            expect(runSpy).toHaveBeenCalledTimes(0);

            // Fail-closed: invalid union arm or invalid record value must still reject 500.
            nextBody = {
                changes: [{ cursor: 1, entityId: "sess_1", content: { t: "encrypted", c: "" } }],
                nextCursor: 1,
            };
            expect((await app.inject({ method: "GET", url: "/w76-union-response" })).statusCode).toBe(500);

            nextBody = {
                changes: [{ cursor: 1, entityId: "sess_1", content: { t: "plain", v: 1 }, meta: { bad: { deep: 1 } } }],
                nextCursor: 1,
            };
            expect((await app.inject({ method: "GET", url: "/w76-union-response" })).statusCode).toBe(500);
        } finally {
            await app.close();
        }
    });

    it("Flame #7a: enableMonitoring avoids prom-client per-request labelNames.includes validation on warm HTTP requests while preserving exact Prometheus wire output and resetMetrics", async () => {
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
        enableMonitoring(app);
        app.get("/v2/changes", async () => ({ ok: true }));
        app.get("/w76-mon-probe", async () => ({ ok: true }));

        try {
            await app.ready();
            expect((await app.inject({ method: "GET", url: "/v2/changes" })).statusCode).toBe(200);
            expect((await app.inject({ method: "GET", url: "/w76-mon-probe" })).statusCode).toBe(200);

            const baseCounterValidateSpy = vi.spyOn((httpRequestsCounter as unknown as { labelNames: string[] }).labelNames, "includes");
            const baseHistValidateSpy = vi.spyOn((httpRequestDurationHistogram as unknown as { labelNames: string[] }).labelNames, "includes");
            const hotCounterValidateSpy = vi.spyOn((httpHotEndpointRequestsCounter as unknown as { labelNames: string[] }).labelNames, "includes");
            const hotHistValidateSpy = vi.spyOn((httpHotEndpointRequestDurationHistogram as unknown as { labelNames: string[] }).labelNames, "includes");

            for (let i = 0; i < 10; i += 1) {
                expect((await app.inject({ method: "GET", url: "/v2/changes" })).statusCode).toBe(200);
                expect((await app.inject({ method: "GET", url: "/w76-mon-probe" })).statusCode).toBe(200);
            }

            expect(baseCounterValidateSpy).toHaveBeenCalledTimes(0);
            expect(baseHistValidateSpy).toHaveBeenCalledTimes(0);
            expect(hotCounterValidateSpy).toHaveBeenCalledTimes(0);
            expect(hotHistValidateSpy).toHaveBeenCalledTimes(0);

            expect(await readPromValue("http_requests_total", { method: "GET", route: "/v2/changes", status: "200" })).toBe(11);
            expect(await readPromValue("http_request_duration_seconds", { method: "GET", route: "/v2/changes", status: "200" }, "http_request_duration_seconds_count")).toBe(11);
            expect(await readPromValue("http_hot_endpoint_requests_total", { family: "changes", method: "GET", route: "/v2/changes", status: "200" })).toBe(11);
            expect(await readPromValue("http_hot_endpoint_request_duration_seconds", { family: "changes", method: "GET", route: "/v2/changes", status: "200" }, "http_hot_endpoint_request_duration_seconds_count")).toBe(11);

            const wireText = await register.metrics();
            expect(wireText).toContain("http_request_duration_seconds_bucket{le=\"+Inf\",method=\"GET\",route=\"/v2/changes\",status=\"200\"} 11");

            register.resetMetrics();
            expect((await app.inject({ method: "GET", url: "/v2/changes" })).statusCode).toBe(200);
            expect(await readPromValue("http_requests_total", { method: "GET", route: "/v2/changes", status: "200" })).toBe(1);
            expect(await readPromValue("http_request_duration_seconds", { method: "GET", route: "/v2/changes", status: "200" }, "http_request_duration_seconds_count")).toBe(1);
        } finally {
            await app.close();
        }
    });

    it("Flame #7b: fanoutMetrics and sessionWriteMetrics bypass prom-client per-emit label validation on warm observations and survive resetMetrics", async () => {
        recordEventFanoutEmit({
            eventName: "update",
            filterType: "user-scoped-only",
            dispatchMode: "room",
            targetKind: "room",
            targetCount: 2,
            payloadType: "new-message",
            payloadBytes: 512,
        });
        recordEventFanoutDrop({ eventName: "update", reason: "no_connections" });
        observeCreateSessionMessageStage({ stage: "persist", durationMs: 12, result: "ok" });

        const emitValidateSpy = vi.spyOn((eventFanoutEmitsCounter as unknown as { labelNames: string[] }).labelNames, "includes");
        const targetValidateSpy = vi.spyOn((eventFanoutTargetCountHistogram as unknown as { labelNames: string[] }).labelNames, "includes");
        const bytesValidateSpy = vi.spyOn((eventFanoutPayloadBytesHistogram as unknown as { labelNames: string[] }).labelNames, "includes");
        const writeStageValidateSpy = vi.spyOn((createSessionMessageDurationHistogram as unknown as { labelNames: string[] }).labelNames, "includes");

        for (let i = 0; i < 40; i += 1) {
            recordEventFanoutEmit({
                eventName: "update",
                filterType: "user-scoped-only",
                dispatchMode: "room",
                targetKind: "room",
                targetCount: 3,
                payloadType: "new-message",
                payloadBytes: 1200,
            });
            observeCreateSessionMessageStage({ stage: "persist", durationMs: 12, result: "ok" });
        }
        recordEventFanoutDrop({ eventName: "update", reason: "no_connections" });

        expect(emitValidateSpy).toHaveBeenCalledTimes(0);
        expect(targetValidateSpy).toHaveBeenCalledTimes(0);
        expect(bytesValidateSpy).toHaveBeenCalledTimes(0);
        expect(writeStageValidateSpy).toHaveBeenCalledTimes(0);

        expect(await readPromValue("event_fanout_emits_total", {
            event_name: "update", filter_type: "user-scoped-only", dispatch_mode: "room",
        })).toBe(41);
        expect(await readPromValue("event_fanout_target_count", {
            event_name: "update", filter_type: "user-scoped-only", dispatch_mode: "room", target_kind: "room",
        }, "event_fanout_target_count_count")).toBe(41);
        expect(await readPromValue("event_fanout_payload_bytes", {
            event_name: "update", filter_type: "user-scoped-only", dispatch_mode: "room", payload_type: "new-message",
        }, "event_fanout_payload_bytes_count")).toBe(41);
        expect(await readPromValue("session_write_create_message_duration_seconds", {
            stage: "persist", result: "ok",
        }, "session_write_create_message_duration_seconds_count")).toBe(41);

        register.resetMetrics();
        recordEventFanoutEmit({
            eventName: "update",
            filterType: "user-scoped-only",
            dispatchMode: "room",
            targetKind: "room",
            targetCount: 1,
            payloadType: "new-message",
            payloadBytes: 256,
        });
        observeCreateSessionMessageStage({ stage: "persist", durationMs: 4, result: "ok" });
        expect(await readPromValue("event_fanout_emits_total", {
            event_name: "update", filter_type: "user-scoped-only", dispatch_mode: "room",
        })).toBe(1);
        expect(await readPromValue("session_write_create_message_duration_seconds", {
            stage: "persist", result: "ok",
        }, "session_write_create_message_duration_seconds_count")).toBe(1);
    });

    it("Flame #3: databaseQueryDurationHistogram.observe bypasses prom-client observeWithoutExemplar closure & hasOwnProperty churn while remaining spyable", async () => {
        const observeSpy = vi.spyOn(databaseQueryDurationHistogram, "observe");
        const origHasOwn = Object.prototype.hasOwnProperty;
        let hasOwnCalls = 0;
        Object.prototype.hasOwnProperty = function (this: unknown, prop: PropertyKey) {
            hasOwnCalls += 1;
            return origHasOwn.call(this, prop);
        };
        try {
            for (let i = 0; i < 50; i += 1) {
                databaseQueryDurationHistogram.observe(i % 2 === 0 ? 0.5 : 12.5);
            }
        } finally {
            Object.prototype.hasOwnProperty = origHasOwn;
        }

        expect(observeSpy).toHaveBeenCalledTimes(50);
        expect(hasOwnCalls).toBe(0);

        const metric = await databaseQueryDurationHistogram.get();
        const countSample = metric.values.find((v) => v.metricName === "prisma_datasource_queries_duration_histogram_ms_count");
        const sumSample = metric.values.find((v) => v.metricName === "prisma_datasource_queries_duration_histogram_ms_sum");
        const le1Sample = metric.values.find((v) => v.metricName === "prisma_datasource_queries_duration_histogram_ms_bucket" && v.labels.le === 1);
        const le50Sample = metric.values.find((v) => v.metricName === "prisma_datasource_queries_duration_histogram_ms_bucket" && v.labels.le === 50);
        expect(countSample?.value).toBe(50);
        expect(sumSample?.value).toBeCloseTo(25 * 0.5 + 25 * 12.5, 5);
        expect(le1Sample?.value).toBe(25);
        expect(le50Sample?.value).toBe(50);

        register.resetMetrics();
        databaseQueryDurationHistogram.observe(3);
        const afterReset = await databaseQueryDurationHistogram.get();
        expect(afterReset.values.find((v) => v.metricName === "prisma_datasource_queries_duration_histogram_ms_count")?.value).toBe(1);
    });

    it("Flame #5: enforceLoginEligibility hot cache hits avoid top-level prom-client inc/observe and labelNames.includes churn while preserving exact metrics and invalidation", async () => {
        const verifiedCredential = { userId: "acc_w76_1", legacy: false } as never;
        const readEnv = async () => process.env;

        expect(await enforceLoginEligibility({ accountId: "acc_w76_1", readEnv, verifiedCredential })).toEqual({ ok: true });

        const incSpy = vi.spyOn(authLoginEligibilityCacheCounter, "inc");
        const obsSpy = vi.spyOn(authLoginEligibilityStageDurationHistogram, "observe");
        const cacheValidateSpy = vi.spyOn((authLoginEligibilityCacheCounter as unknown as { labelNames: string[] }).labelNames, "includes");
        const stageValidateSpy = vi.spyOn((authLoginEligibilityStageDurationHistogram as unknown as { labelNames: string[] }).labelNames, "includes");

        for (let i = 0; i < 25; i += 1) {
            const res = await enforceLoginEligibility({ accountId: "acc_w76_1", readEnv, verifiedCredential });
            expect(res.ok).toBe(true);
        }

        expect(incSpy).toHaveBeenCalledTimes(0);
        expect(obsSpy).toHaveBeenCalledTimes(0);
        expect(cacheValidateSpy).toHaveBeenCalledTimes(0);
        expect(stageValidateSpy).toHaveBeenCalledTimes(0);

        expect(await readPromValue("auth_login_eligibility_cache_total", { cache: "positive_result", result: "hit" })).toBe(25);
        expect(await readPromValue("auth_login_eligibility_stage_duration_seconds", { stage: "total", result: "ok" }, "auth_login_eligibility_stage_duration_seconds_count")).toBe(26);

        dropLoginEligibilityPositiveCacheEntry("acc_w76_1");
        let envReads = 0;
        expect(await enforceLoginEligibility({
            accountId: "acc_w76_1",
            readEnv: async () => { envReads += 1; return process.env; },
            verifiedCredential,
        })).toEqual({ ok: true });
        expect(envReads).toBe(1);
    });

    it("Flame #8: instrumentRedisClient dispatches 7-arg XADD without Function.apply or prom-client labelNames.includes churn while preserving metrics and errors", async () => {
        const xaddFn = function xadd(stream: string, _m: string, _t: string, _len: string, _id: string, _f: string, payload: string) {
            return Promise.resolve(`${stream}:${payload.length}`);
        };
        const rawClient = {
            xadd: xaddFn,
            failCmd() {
                return Promise.reject(new Error("connection timeout"));
            },
        };
        const client = instrumentRedisClient(rawClient);

        expect(await client.xadd("s:1", "MAXLEN", "~", "1000", "*", "data", "hello")).toBe("s:1:5");

        const applySpy = vi.spyOn(xaddFn as Function, "apply");
        const cmdValidateSpy = vi.spyOn((redisCommandsCounter as unknown as { labelNames: string[] }).labelNames, "includes");
        const durValidateSpy = vi.spyOn((redisCommandDurationHistogram as unknown as { labelNames: string[] }).labelNames, "includes");

        for (let i = 0; i < 30; i += 1) {
            expect(await client.xadd("s:1", "MAXLEN", "~", "1000", "*", "data", "payload")).toBe("s:1:7");
        }

        expect(applySpy).toHaveBeenCalledTimes(0);
        expect(cmdValidateSpy).toHaveBeenCalledTimes(0);
        expect(durValidateSpy).toHaveBeenCalledTimes(0);

        await expect(client.failCmd()).rejects.toThrow("connection timeout");
        expect(await readPromValue("redis_commands_total", { command: "xadd", result: "ok" })).toBe(31);
        expect(await readPromValue("redis_command_duration_seconds", { command: "xadd", result: "ok" }, "redis_command_duration_seconds_count")).toBe(31);
        expect(await readPromValue("redis_command_failures_total", { command: "failCmd", reason: "connection" })).toBe(1);
    });

    it("Flame #9: decodeStoredSessionMessage and projectSessionMetadataForRecipient preserve exact output without mutating inputs", () => {
        const encoded = encodeSessionMessageContentForStorage({ t: "encrypted", c: "YWJjZA==" });
        const decoded = decodeStoredSessionMessage({
            id: "m1",
            seq: 1,
            content: encoded.content,
            contentBytes: encoded.contentBytes,
        });
        expect(decoded).toEqual({ id: "m1", seq: 1, content: { t: "encrypted", c: "YWJjZA==" } });
        expect("contentBytes" in decoded).toBe(false);

        const projected = projectSessionMetadataForRecipient({
            session: {
                accountId: "acc1",
                metadata: "{\"a\":1}",
                metadataVersion: 2,
                metadataLayoutVersion: 0,
                ownerMetadata: null,
                agentState: "{\"s\":1}",
                agentStateVersion: 3,
            },
            recipient: { type: "owner", accountId: "acc1", accountMode: "e2ee" },
        });
        expect(projected).toEqual({
            metadata: "{\"a\":1}",
            metadataVersion: 2,
            metadataLayoutVersion: 0,
            agentState: "{\"s\":1}",
            agentStateVersion: 3,
        });

        const displayInput = {
            v: 1,
            metadataVersion: 2,
            shared: { title: "hello" },
            owner: { t: "plain", v: { path: "/tmp" } },
        };
        const displayResult = projectSessionDisplayForRecipient({
            session: {
                accountId: "acc1",
                encryptionMode: "plain",
                metadataVersion: 2,
                metadataLayoutVersion: 1,
                displayProjectionV1: displayInput as never,
            },
            recipient: { type: "shared", accountId: "acc2", ownerAccountMode: "plain" },
        });
        expect(displayInput.owner).toBeDefined();
        expect(displayResult === undefined || !("owner" in displayResult)).toBe(true);
    });

    it("Flame #10 & #1b: LRUTtlMap, LRUSet, and orderAsDeclared preserve exact ordering, TTL, and key-order contracts", () => {
        const lru = new LRUTtlMap<string, number>({ maxSize: 3, ttlMs: 60_000 });
        lru.set("a", 1);
        lru.set("b", 2);
        lru.set("c", 3);
        expect(lru.get("c")).toBe(3);
        expect(lru.get("a")).toBe(1);
        lru.set("d", 4);
        expect(lru.get("b")).toBeUndefined();
        expect(Array.from(lru.entries())).toEqual([["c", 3], ["a", 1], ["d", 4]]);

        const set = new LRUSet<string>(2);
        set.add("x");
        set.add("y");
        expect(set.has("y")).toBe(true);
        set.add("z");
        expect(set.has("x")).toBe(false);
        expect(set.toArray()).toEqual(["z", "y"]);

        const schema = z.looseObject({
            a: z.string(),
            b: z.optional(z.number()),
            c: z.string(),
            d: z.optional(z.boolean()),
            e: z.number(),
        });
        const inOrder = { a: "1", c: "2", e: 3 };
        expect(orderAsDeclared(schema, inOrder)).toBe(inOrder);
        const outOfOrder = { e: 3, extra: "tail", c: "2", a: "1", b: undefined };
        const ordered = orderAsDeclared(schema, outOfOrder);
        expect(Object.keys(ordered)).toEqual(["a", "b", "c", "e", "extra"]);
        expect(ordered.b).toBeUndefined();
        expect("b" in ordered).toBe(true);
    });
});

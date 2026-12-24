import Fastify from "fastify";
import { type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/mini";

import { register } from "@/app/monitoring/metrics/registry";
import {
    httpHotEndpointRequestDurationHistogram,
    httpHotEndpointRequestsCounter,
    httpRequestDurationHistogram,
    httpRequestsCounter,
} from "@/app/monitoring/metrics/httpMetrics";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import { enableSchemaValidation, orderAsDeclared } from "@/app/api/utils/enableSchemaValidation";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { AsyncLock } from "@/utils/runtime/lock";
import {
    sessionChangeHint,
    sessionCoalescedHintSql,
    sessionPointCoalescedHintSql,
} from "@/app/changes/sessionProjectionChangeHint";
import { projectAccountChangesPage } from "@/app/changes/readAccountChangesPage";
import { projectEffectiveSessionAccess, type SessionAccessProjectionRow } from "@/app/session/access/sessionAccess";
import { instrumentRedisClient } from "@/app/monitoring/metrics/instrumentRedisClient";
import { formatPostgresBeginStatement } from "@/storage/prismaDriverAdapters";
import type { Fastify as HappierFastify } from "../types";

describe("W74-SERVER-A21-FLAMES cost contracts", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it("Flame #1: enableSchemaValidation compiles a zero-Zod fast path for eligible response schemas and fails closed on invalid output or refined schemas", async () => {
        const kvResponseSchema = z.strictObject({
            items: z.array(z.strictObject({
                key: z.string(),
                value: z.string(),
                version: z.number().check(z.int(), z.nonnegative()),
            })),
            cursor: z.optional(z.nullable(z.number().check(z.int()))),
            status: z.enum(["ok", "empty"]),
            ok: z.literal(true),
        });
        const refinedSchema = z.strictObject({
            value: z.string(),
        }).check(z.refine((v) => v.value.length > 0));

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        app.get("/kv", { schema: { response: { 200: kvResponseSchema } } }, async () => ({
            items: [
                { key: "alpha", value: "v1", version: 1 },
                { key: "beta", value: "v2", version: 2 },
            ],
            cursor: null,
            status: "ok" as const,
            ok: true as const,
        }));
        app.get("/kv-bad", { schema: { response: { 200: kvResponseSchema } } }, async () => ({
            items: [{ key: "alpha", value: "v1", version: -1 }],
            status: "ok" as const,
            ok: true as const,
        }) as never);
        app.get("/kv-extra", { schema: { response: { 200: kvResponseSchema } } }, async () => ({
            items: [],
            status: "empty" as const,
            ok: true as const,
            leaked: "secret",
        }) as never);
        app.get("/refined", { schema: { response: { 200: refinedSchema } } }, async () => ({ value: "ok" }));
        app.get("/refined-bad", { schema: { response: { 200: refinedSchema } } }, async () => ({ value: "" }));

        try {
            await app.ready();
            const kvRunSpy = vi.spyOn(kvResponseSchema._zod, "run");

            for (let i = 0; i < 5; i += 1) {
                const res = await app.inject({ method: "GET", url: "/kv" });
                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual({
                    items: [
                        { key: "alpha", value: "v1", version: 1 },
                        { key: "beta", value: "v2", version: 2 },
                    ],
                    cursor: null,
                    status: "ok",
                    ok: true,
                });
            }
            // Cost contract: valid responses on eligible schemas execute 0 Zod parses.
            expect(kvRunSpy).toHaveBeenCalledTimes(0);

            // Fail-closed contract: invalid value or extra strict key falls back to Zod and throws 500 FST_ERR_RESPONSE_SERIALIZATION.
            const bad = await app.inject({ method: "GET", url: "/kv-bad" });
            expect(bad.statusCode).toBe(500);
            expect(bad.json().code).toBe("FST_ERR_RESPONSE_SERIALIZATION");
            expect(kvRunSpy).toHaveBeenCalledTimes(1);

            const extra = await app.inject({ method: "GET", url: "/kv-extra" });
            expect(extra.statusCode).toBe(500);
            expect(extra.json().code).toBe("FST_ERR_RESPONSE_SERIALIZATION");
            expect(kvRunSpy).toHaveBeenCalledTimes(2);

            // The fast path runs refinements itself and still refuses a failing value.
            const refinedRes = await app.inject({ method: "GET", url: "/refined" });
            expect(refinedRes.statusCode).toBe(200);
            const refinedBad = await app.inject({ method: "GET", url: "/refined-bad" });
            expect(refinedBad.statusCode).toBe(500);
            expect(refinedBad.json().code).toBe("FST_ERR_RESPONSE_SERIALIZATION");
        } finally {
            await app.close();
        }
    });

    it("Flame #1b: enableSchemaValidation strips unknown keys in non-strict object schemas and preserves exact orderAsDeclared semantics", async () => {
        const stripSchema = z.object({ a: z.string(), b: z.number() });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        app.get("/strip", { schema: { response: { 200: stripSchema } } }, async () => ({
            b: 2,
            extra: "dropped",
            a: "hello",
        }) as never);
        try {
            await app.ready();
            const res = await app.inject({ method: "GET", url: "/strip" });
            expect(res.statusCode).toBe(200);
            expect(res.payload).toBe("{\"a\":\"hello\",\"b\":2}");

            const ordered = orderAsDeclared(stripSchema, { b: 2, extra: "kept", a: "hello" });
            expect(Object.keys(ordered)).toEqual(["a", "b", "extra"]);
            const already = { a: "hello", b: 2 };
            expect(orderAsDeclared(stripSchema, already)).toBe(already);
        } finally {
            await app.close();
        }
    });

    it("Flame #3: formatPostgresBeginStatement uses static pre-formatted strings for hot isolation/timeout combinations without array join", () => {
        const joinSpy = vi.spyOn(Array.prototype, "join");
        expect(formatPostgresBeginStatement("REPEATABLE READ", true, 15_000))
            .toBe("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY; SET LOCAL statement_timeout = 15000");
        expect(formatPostgresBeginStatement("READ COMMITTED", false, 15_000))
            .toBe("BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL statement_timeout = 15000");
        expect(formatPostgresBeginStatement("READ COMMITTED", true, 15_000))
            .toBe("BEGIN ISOLATION LEVEL READ COMMITTED, READ ONLY; SET LOCAL statement_timeout = 15000");
        expect(formatPostgresBeginStatement("REPEATABLE READ", false, 15_000))
            .toBe("BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL statement_timeout = 15000");
        expect(joinSpy).toHaveBeenCalledTimes(0);
        // Fail-closed contract preserved.
        expect(formatPostgresBeginStatement("REPEATABLE READ; DROP TABLE x", true, 15_000)).toBeNull();
    });

    it("Flame #4a: enableMonitoring pre-binds prom-client child handles once per (method, route, status) instead of invoking top-level observe/inc per request", async () => {
        register.resetMetrics();
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
        enableMonitoring(app);
        app.get("/v2/changes", async () => ({ ok: true }));
        app.get("/w74-probe-route", async () => ({ ok: true }));

        try {
            await app.ready();
            expect((await app.inject({ method: "GET", url: "/v2/changes" })).statusCode).toBe(200);
            expect((await app.inject({ method: "GET", url: "/w74-probe-route" })).statusCode).toBe(200);

            const baseIncSpy = vi.spyOn(httpRequestsCounter, "inc");
            const baseObserveSpy = vi.spyOn(httpRequestDurationHistogram, "observe");
            const hotIncSpy = vi.spyOn(httpHotEndpointRequestsCounter, "inc");
            const hotObserveSpy = vi.spyOn(httpHotEndpointRequestDurationHistogram, "observe");

            for (let i = 0; i < 10; i += 1) {
                expect((await app.inject({ method: "GET", url: "/v2/changes" })).statusCode).toBe(200);
                expect((await app.inject({ method: "GET", url: "/w74-probe-route" })).statusCode).toBe(200);
            }

            expect(baseObserveSpy).toHaveBeenCalledTimes(0);
            expect(hotObserveSpy).toHaveBeenCalledTimes(0);
            expect(baseIncSpy).toHaveBeenCalledTimes(0);
            expect(hotIncSpy).toHaveBeenCalledTimes(0);

            const metrics = await register.getMetricsAsJSON();
            const reqMetric = metrics.find((m) => m.name === "http_requests_total");
            const changesSample = reqMetric?.values.find((v) => v.labels.route === "/v2/changes" && v.labels.status === "200");
            const probeSample = reqMetric?.values.find((v) => v.labels.route === "/w74-probe-route" && v.labels.status === "200");
            expect(changesSample?.value).toBe(11);
            expect(probeSample?.value).toBe(11);

            register.resetMetrics();
            expect((await app.inject({ method: "GET", url: "/v2/changes" })).statusCode).toBe(200);
            const afterReset = await register.getMetricsAsJSON();
            const afterSample = afterReset
                .find((m) => m.name === "http_requests_total")
                ?.values.find((v) => v.labels.route === "/v2/changes" && v.labels.status === "200");
            expect(afterSample?.value).toBe(1);
        } finally {
            await app.close();
        }
    });

    it("Flame #4c: AsyncLock wakes queued waiters in O(1) without Array.prototype.shift compaction while preserving strict FIFO order", async () => {
        const lock = new AsyncLock(1);
        const order: number[] = [];
        let releaseFirst!: () => void;
        const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });

        const origShift = Array.prototype.shift;
        let shiftCalls = 0;
        Array.prototype.shift = function (...args: unknown[]) {
            shiftCalls += 1;
            return origShift.apply(this, args as []);
        };
        try {
            const first = lock.inLock(async () => {
                order.push(0);
                await firstHeld;
            });
            const waiters: Promise<void>[] = [];
            for (let i = 1; i <= 50; i += 1) {
                waiters.push(lock.inLock(() => {
                    order.push(i);
                }));
            }
            releaseFirst();
            await Promise.all([first, ...waiters]);
        } finally {
            Array.prototype.shift = origShift;
        }

        expect(order).toEqual(Array.from({ length: 51 }, (_, i) => i));
        expect(shiftCalls).toBe(0);
    });

    it("Flame #5a: enableAuthentication registers a synchronous callback-style onRequest hook for zero-Promise non-CORS requests", async () => {
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
        const onRequestHooks: Function[] = [];
        const origAddHook = app.addHook.bind(app);
        app.addHook = ((name: string, fn: Function) => {
            if (name === "onRequest") onRequestHooks.push(fn);
            return origAddHook(name as never, fn as never);
        }) as unknown as typeof app.addHook;
        enableAuthentication(app);
        try {
            expect(onRequestHooks.length).toBeGreaterThan(0);
            const originHook = onRequestHooks[onRequestHooks.length - 1]!;
            expect(originHook.constructor.name).not.toBe("AsyncFunction");
            expect(originHook.length).toBe(3);
            let calledDoneSync = false;
            const ret = originHook({ headers: {} }, {}, () => { calledDoneSync = true; });
            expect(ret).toBeUndefined();
            expect(calledDoneSync).toBe(true);
        } finally {
            await app.close();
        }
    });

    it("Flame #6a: sessionPointCoalescedHintSql and sessionCoalescedHintSql reuse precomputed static SQL fragments for canonical column tuples", () => {
        const firstPoint = sessionPointCoalescedHintSql("NULL::jsonb", "$5::jsonb", "next.\"seq\"");
        const firstConflict = sessionPointCoalescedHintSql("\"AccountChange\".\"hint\"", "$5::jsonb", "EXCLUDED.\"cursor\"", "\"AccountChange\".\"cursor\"");
        const firstCoalesced = sessionCoalescedHintSql("\"AccountChange\".\"hint\"", "EXCLUDED.\"hint\"", "EXCLUDED.\"cursor\"", "\"AccountChange\".\"cursor\"");

        const mapSpy = vi.spyOn(Array.prototype, "map");
        const secondPoint = sessionPointCoalescedHintSql("NULL::jsonb", "$5::jsonb", "next.\"seq\"");
        const secondConflict = sessionPointCoalescedHintSql("\"AccountChange\".\"hint\"", "$5::jsonb", "EXCLUDED.\"cursor\"", "\"AccountChange\".\"cursor\"");
        const secondCoalesced = sessionCoalescedHintSql("\"AccountChange\".\"hint\"", "EXCLUDED.\"hint\"", "EXCLUDED.\"cursor\"", "\"AccountChange\".\"cursor\"");

        expect(secondPoint).toBe(firstPoint);
        expect(secondConflict).toBe(firstConflict);
        expect(secondCoalesced).toBe(firstCoalesced);
        expect(mapSpy).toHaveBeenCalledTimes(0);

        const stripped = sessionChangeHint({
            lastMessageSeq: 42,
            transcriptRevisedAtCursor: 99,
            followReceiverAvailabilityChanged: true,
        });
        expect(stripped).toEqual({
            lastMessageSeq: 42,
            followReceiverAvailabilityChanged: true,
        });
        expect("transcriptRevisedAtCursor" in stripped).toBe(false);
    });

    it("Flame #6b: projectAccountChangesPage avoids flatMap when all session access entries are available", () => {
        const flatMapSpy = vi.spyOn(Array.prototype, "flatMap");
        const now = new Date(1_700_000_000_000);
        const result = projectAccountChangesPage({
            visibleRows: [
                { cursor: 10, kind: "session", entityId: "s-1", changedAt: now, hint: { lastMessageSeq: 3 } },
                { cursor: 11, kind: "machine", entityId: "m-1", changedAt: now, hint: null },
            ],
            after: 9,
            nextCursor: 11,
            full: false,
            pendingRunIdsBySessionId: new Map([["s-1", ["run-1"]]]),
            sessionAccessResolutions: [
                { sessionId: "s-1", cursor: 10, resolution: { status: "available" } },
            ],
        });
        expect(result.status).toBe("ok");
        if (result.status === "ok") {
            expect(result.page.changes).toEqual([
                {
                    cursor: 10,
                    kind: "session",
                    entityId: "s-1",
                    changedAt: 1_700_000_000_000,
                    hint: { lastMessageSeq: 3, pendingExecutionRunIds: ["run-1"] },
                },
                {
                    cursor: 11,
                    kind: "machine",
                    entityId: "m-1",
                    changedAt: 1_700_000_000_000,
                    hint: null,
                },
            ]);
        }
        expect(flatMapSpy).toHaveBeenCalledTimes(0);
    });

    it("Flame #7b: projectEffectiveSessionAccess reuses owner singleton sources/capabilities for active owner with 0 grants", () => {
        const row: SessionAccessProjectionRow = {
            id: "sess-1",
            primaryTeamId: null,
            accountId: "acc-1",
            seq: 1,
            currentStorageState: "hosted",
            acceptedThroughServerSeq: null,
            materializationPublicationId: null,
            materializedThroughSourceAt: null,
            publishedThroughServerSeq: null,
            account: { status: "active" },
            grants: [],
        };
        const first = projectEffectiveSessionAccess(row, "acc-1");
        const second = projectEffectiveSessionAccess(row, "acc-1");
        expect(first).not.toBeNull();
        expect(second).not.toBeNull();
        expect(first!.sources).toBe(second!.sources);
        expect(first!.relationshipKinds).toBe(second!.relationshipKinds);
        expect(first!.capabilities).toBe(second!.capabilities);
    });

    it("Flame #4b: instrumentRedisClient preserves arity, this-binding, async/sync results, and errors", async () => {
        const fakeClient = {
            prefix: "p:",
            ping() { return `${this.prefix}PONG`; },
            async get(k: string) { return `${this.prefix}${k}`; },
            async set(k: string, v: string, mode: string, ttl: number) { return `${this.prefix}${k}=${v}:${mode}:${ttl}`; },
            async fail() { throw new Error("connection closed"); },
        };
        const instrumented = instrumentRedisClient(fakeClient);
        expect(instrumented.ping()).toBe("p:PONG");
        expect(await instrumented.get("a")).toBe("p:a");
        expect(await instrumented.set("a", "b", "EX", 10)).toBe("p:a=b:EX:10");
        await expect(instrumented.fail()).rejects.toThrow("connection closed");
    });
});

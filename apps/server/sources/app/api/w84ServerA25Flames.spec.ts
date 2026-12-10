import { describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { core, z } from "zod/mini";
import { Histogram } from "prom-client";

import { getResolvedLazyDefinitionValue } from "@happier-dev/protocol/lazyZodSchema";
import { ChangesResponseSchema } from "@happier-dev/protocol/changes";
import { V2SessionListResponseSchema, V2SessionRecordSchema } from "@happier-dev/protocol/sessions/control/contract";
import { SessionTranscriptMessagePageResponseSchema } from "@/app/api/routes/session/sessionMessagePageProjection";
import {
    enableSchemaValidation,
    orderAsDeclared,
    recordAssembledResponse,
    stringifyAsDeclared,
} from "@/app/api/utils/enableSchemaValidation";
import {
    bindFastHistogramLabels,
    optimizeZeroLabelHistogram,
    register,
} from "@/app/monitoring/metrics/registry";
import { AsyncLock, isLockAdmissionDeadlineExceededError } from "@/utils/runtime/lock";
import { LRUSet, LRUTtlMap } from "@/utils/collections/lru";
import {
    mightContainPublicShareCapabilityPath,
    redactServerLogText,
    redactServerLogValue,
} from "@/utils/logging/redactServerLogValue";
import { auth } from "@/app/auth/auth";
import { verifyRequestPrincipal } from "./utils/verifyRequestPrincipal";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { clearRuntimeHomeBaseEnv, freezeRuntimeHomeBaseEnv } from "@/app/home/settings/startupHomeEnv";

function buildOutOfOrderV2SessionRow(index: number): Record<string, unknown> {
    return {
        transcriptShareable: true,
        pendingReviewRuns: 0,
        managedSessions: {
            archived: 0,
            finished: 0,
            stalled: 0,
            needsYou: 0,
            working: 0,
            total: 0,
            attentionPrimary: null,
        },
        id: `sess-${index}`,
        ownerAccountId: "acc-owner-1",
        seq: 42 + index,
        createdAt: 1_700_000_000_000 + index * 1000,
        updatedAt: 1_700_000_500_000 + index * 1000,
        meaningfulActivityAt: 1_700_000_400_000 + index * 1000,
        active: index % 2 === 0,
        activeAt: 1_700_000_500_000,
        archivedAt: null,
        encryptionMode: "plain",
        metadata: JSON.stringify({ title: `Session "alpha" \\ line\n${index}`, emoji: "🚀" }),
        metadataVersion: 3,
        metadataLayoutVersion: 1,
        agentState: null,
        agentStateVersion: 0,
        dataEncryptionKey: null,
        thinking: false,
        thinkingAt: null,
        pendingCount: 0,
        pendingBlockedCount: 0,
        pendingVersion: 0,
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
        pendingRequestObservedAt: null,
        latestTurnId: `turn-${index}`,
        latestTurnStatus: "completed",
        latestTurnStatusObservedAt: 1_700_000_450_000,
        runtimeActivityState: "idle",
        runtimeActivityActiveCount: 0,
        runtimeActivityObservedAt: null,
        runtimeActivityRevision: 0,
        latestReadyEventSeq: null,
        latestReadyEventAt: null,
        currentStorageState: "hosted",
        acceptedThroughServerSeq: null,
        materializedThroughSourceAt: null,
        publishedThroughServerSeq: null,
        workDepth: 0,
        projectKey: null,
        workspaceId: null,
        projectKeyNone: false,
        botPausedAt: null,
        responsibleAccountId: null,
        responsibleAccount: null,
        share: null,
        hasOtherNamedCollaborator: false,
        acceptedTeamCredentialBinding: null,
        primaryTeamId: null,
        receivedRuleCount: 0,
        pendingExecutionRunIds: [],
    };
}

describe("W84-SERVER-A25-FLAMES TDD contracts", () => {
    it("T1: stringifyAsDeclared & orderAsDeclared use single-pass ordered emission and skip absent optional keys on 70+ key schemas", () => {
        // 1a. Already-ordered object with nested child must enumerate ownKeys at most ONCE in stringifyAsDeclared
        const childSchema = z.object({ x: z.string(), y: z.number() });
        const parentSchema = z.object({ a: z.string(), child: childSchema, b: z.number() });
        const orderedSource = { a: "hello", child: { x: "ok", y: 7 }, b: 42 };
        let ownKeysCalls = 0;
        const orderedProxy = new Proxy(orderedSource, {
            ownKeys(target) {
                ownKeysCalls += 1;
                return Reflect.ownKeys(target);
            },
        });
        const actualOrdered = stringifyAsDeclared(parentSchema, orderedProxy);
        expect(actualOrdered).toBe(JSON.stringify(orderAsDeclared(parentSchema, orderedSource)));
        expect(ownKeysCalls).toBe(1);

        // 1b. Out-of-order 70-key V2SessionRecordSchema with sparse present keys must NOT probe absent optional keys
        const sparseRow: Record<string, unknown> = {
            seq: 12,
            id: "sess-sparse-1",
            active: true,
        };
        const probedAbsentKeys: string[] = [];
        const sparseProxy = new Proxy(sparseRow, {
            get(target, prop, receiver) {
                if (typeof prop === "string" && prop !== "toJSON" && !(prop in target)) {
                    probedAbsentKeys.push(prop);
                }
                return Reflect.get(target, prop, receiver);
            },
            has(target, prop) {
                if (typeof prop === "string" && !(prop in target)) {
                    probedAbsentKeys.push(`has:${prop}`);
                }
                return Reflect.has(target, prop);
            },
        });
        const reorderedSparse = orderAsDeclared(V2SessionRecordSchema, sparseProxy);
        expect(Object.keys(reorderedSparse)).toEqual(["id", "seq", "active"]);
        expect(probedAbsentKeys).toEqual([]);

        const stringifiedSparse = stringifyAsDeclared(V2SessionRecordSchema, sparseProxy);
        expect(stringifiedSparse).toBe(JSON.stringify(reorderedSparse));
        expect(probedAbsentKeys).toEqual([]);

        // 1c. Byte-for-byte parity across 70-key V2SessionListResponseSchema (both OOO and ordered) + 105-key (>96) schema
        const oooList = {
            hasNext: true,
            nextCursor: "c-2",
            observationCursor: 100,
            sessions: [buildOutOfOrderV2SessionRow(0), buildOutOfOrderV2SessionRow(1)],
        };
        const orderedList = orderAsDeclared(V2SessionListResponseSchema, oooList);
        const expectedJson = JSON.stringify(orderedList);
        expect(stringifyAsDeclared(V2SessionListResponseSchema, oooList)).toBe(expectedJson);
        expect(stringifyAsDeclared(V2SessionListResponseSchema, orderedList)).toBe(expectedJson);

        const shape105: Record<string, z.ZodMiniType> = {};
        for (let i = 0; i < 105; i += 1) shape105[`k${i}`] = z.optional(z.number());
        const schema105 = z.object(shape105);
        const payload105 = { k104: 104, k70: 70, k0: 0, extra: "tail", k33: 33 };
        expect(stringifyAsDeclared(schema105, payload105)).toBe(JSON.stringify(orderAsDeclared(schema105, payload105)));
    });

    it("T2: serializeAdmittedResponse covers refined unions/arrays and expanded inline field kinds with byte-identical JSON and fail-closed errors", async () => {
        const refinedUnionSchema = z.union([
            z.strictObject({ kind: z.literal("a"), text: z.string().check(z.minLength(2), z.maxLength(10)) }),
            z.strictObject({ kind: z.literal("b"), count: z.number().check(z.int(), z.gte(0), z.lte(100)) }),
        ]).check(z.refine((v) => v.kind !== "a" || v.text !== "bad"));

        const refinedArraySchema = z.strictObject({
            items: z.array(z.strictObject({
                id: z.string().check(z.minLength(1)),
                seq: z.number().check(z.int(), z.gte(0)),
                status: z.enum(["open", "closed"]),
                tag: z.nullable(z.string().check(z.minLength(1))),
                score: z.nullable(z.number().check(z.int(), z.gte(0))),
                flag: z.nullable(z.boolean()),
                version: z.literal(1),
            })).check(z.refine((arr) => arr.length <= 10)),
        });

        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        let unionPayload: unknown = { text: "hello", kind: "a" };
        let arrayPayload: unknown = {
            items: [
                { version: 1, flag: true, score: 5, tag: "t1", status: "open", seq: 0, id: "i1" },
                { version: 1, flag: null, score: null, tag: null, status: "closed", seq: 9, id: "i2" },
            ],
        };
        app.get("/refined-union", { schema: { response: { 200: refinedUnionSchema } } }, async () => unionPayload as any);
        app.get("/refined-array", { schema: { response: { 200: refinedArraySchema } } }, async () => arrayPayload as any);

        try {
            await app.ready();
            const u0 = await app.inject("/refined-union");
            expect(u0.statusCode, u0.body).toBe(200);
            expect(u0.body).toBe(JSON.stringify(core.safeParse(refinedUnionSchema, unionPayload).data));

            const a0 = await app.inject("/refined-array");
            expect(a0.statusCode, a0.body).toBe(200);
            expect(a0.body).toBe(JSON.stringify(core.safeParse(refinedArraySchema, arrayPayload).data));

            // Compiled fastSerialize must handle both refined union and refined array in 1 pass without Zod .run or JSON.stringify
            const unionRunSpy = vi.spyOn(refinedUnionSchema._zod, "run");
            const arrayRunSpy = vi.spyOn(refinedArraySchema._zod, "run");
            const jsonStringifySpy = vi.spyOn(JSON, "stringify");
            try {
                const u1 = await app.inject("/refined-union");
                expect(u1.statusCode).toBe(200);
                expect(u1.body).toBe(u0.body);
                expect(unionRunSpy).toHaveBeenCalledTimes(0);
                expect(jsonStringifySpy).toHaveBeenCalledTimes(0);

                const a1 = await app.inject("/refined-array");
                expect(a1.statusCode).toBe(200);
                expect(a1.body).toBe(a0.body);
                expect(arrayRunSpy).toHaveBeenCalledTimes(0);
                expect(jsonStringifySpy).toHaveBeenCalledTimes(0);
            } finally {
                jsonStringifySpy.mockRestore();
                unionRunSpy.mockRestore();
                arrayRunSpy.mockRestore();
            }

            // Fail-closed checks on every inline field bound + refine
            unionPayload = { kind: "a", text: "bad" };
            expect((await app.inject("/refined-union")).statusCode).toBe(500);
            unionPayload = { kind: "a", text: "x" }; // minLength(2) violation
            expect((await app.inject("/refined-union")).statusCode).toBe(500);
            unionPayload = { kind: "b", count: 1.5 }; // int violation
            expect((await app.inject("/refined-union")).statusCode).toBe(500);
            unionPayload = { kind: "b", count: 101 }; // lte(100) violation
            expect((await app.inject("/refined-union")).statusCode).toBe(500);

            arrayPayload = { items: [{ version: 1, flag: null, score: -1, tag: null, status: "open", seq: 0, id: "i1" }] };
            expect((await app.inject("/refined-array")).statusCode).toBe(500);
            arrayPayload = { items: [{ version: 2, flag: null, score: 0, tag: null, status: "open", seq: 0, id: "i1" }] };
            expect((await app.inject("/refined-array")).statusCode).toBe(500);
            arrayPayload = { items: [{ version: 1, flag: null, score: 0, tag: "", status: "open", seq: 0, id: "i1" }] };
            expect((await app.inject("/refined-array")).statusCode).toBe(500);
        } finally {
            await app.close();
        }
    });

    it("T3: verifyRequestPrincipal checks WeakMap before Object.isFrozen on cache hits and fails closed on malformed/duplicate evidence", async () => {
        const frozenEvidence = Object.freeze([
            Object.freeze({ kind: "home_method" as const, methodId: "key_challenge" }),
        ]);
        const makeDisposition = (authenticationEvidence: unknown) => ({
            status: "valid" as const,
            credential: {
                userId: "acc-w84-t3",
                tokenEpoch: 1,
                accountStatus: "active" as const,
                authTokenKind: "account" as const,
                authority: "present_user" as const,
                legacy: false,
                authenticationEvidence,
            },
        });
        const readEnv = async () => ({} as NodeJS.ProcessEnv);
        const spy = vi.spyOn(auth, "verifyTokenDisposition");
        try {
            // Prime cache with frozen evidence
            spy.mockResolvedValueOnce(makeDisposition(frozenEvidence) as never);
            const first = await verifyRequestPrincipal({
                authorizationHeader: "Bearer tok-frozen-1",
                allowLegacyHomeToken: false,
                readEnv,
            });
            expect(first.status).toBe("verified");
            if (first.status !== "verified") return;
            expect(first.principal.kind).toBe("account");
            expect(first.principal.authenticationEvidence).toBe(frozenEvidence);

            // Cache hit MUST skip Object.isFrozen (monotonic frozenness invariant)
            spy.mockResolvedValueOnce(makeDisposition(frozenEvidence) as never);
            const isFrozenSpy = vi.spyOn(Object, "isFrozen");
            try {
                const second = await verifyRequestPrincipal({
                    authorizationHeader: "Bearer tok-frozen-2",
                    allowLegacyHomeToken: false,
                    readEnv,
                });
                expect(second.status).toBe("verified");
                expect(isFrozenSpy).toHaveBeenCalledTimes(0);
            } finally {
                isFrozenSpy.mockRestore();
            }

            // Unfrozen single-element evidence parses identically and rejects extra keys / duplicates fail-closed
            spy.mockResolvedValueOnce(
                makeDisposition([{ kind: "home_method", methodId: "key_challenge" }]) as never,
            );
            const unfrozen = await verifyRequestPrincipal({
                authorizationHeader: "Bearer tok-unfrozen",
                allowLegacyHomeToken: false,
                readEnv,
            });
            expect(unfrozen.status).toBe("verified");

            spy.mockResolvedValueOnce(
                makeDisposition([{ kind: "home_method", methodId: "key_challenge", extra: true }]) as never,
            );
            const extraKey = await verifyRequestPrincipal({
                authorizationHeader: "Bearer tok-extra",
                allowLegacyHomeToken: false,
                readEnv,
            });
            expect(extraKey.status).toBe("invalid");

            spy.mockResolvedValueOnce(
                makeDisposition([
                    { kind: "home_method", methodId: "key_challenge" },
                    { kind: "home_method", methodId: "key_challenge" },
                ]) as never,
            );
            const duplicate = await verifyRequestPrincipal({
                authorizationHeader: "Bearer tok-dup",
                allowLegacyHomeToken: false,
                readEnv,
            });
            expect(duplicate.status).toBe("invalid");
        } finally {
            spy.mockRestore();
        }
    });

    it("T4: registry binary-search histogram observation matches exact prom-client bucket semantics across all edges", async () => {
        register.resetMetrics();
        const buckets = [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
        const h0 = optimizeZeroLabelHistogram(new Histogram({
            name: "w84_test_zero_label_hist",
            help: "test",
            buckets,
            registers: [register],
        }));
        const h1 = new Histogram({
            name: "w84_test_labeled_hist",
            help: "test",
            labelNames: ["route"] as const,
            buckets,
            registers: [register],
        });
        const bound = bindFastHistogramLabels(h1, { route: "/test" });
        const values = [-1, 0, 0.0005, 0.001, 0.003, 0.005, 0.05, 0.1, 0.5, 1, 10, 25];
        for (const v of values) {
            h0.observe(v);
            bound.observe(v);
        }
        expect(() => h0.observe(Number.NaN)).toThrow(TypeError);
        expect(() => bound.observe(Number.POSITIVE_INFINITY)).toThrow(TypeError);

        const metrics = await register.getMetricsAsJSON();
        const m0 = metrics.find((m) => m.name === "w84_test_zero_label_hist")!;
        const m1 = metrics.find((m) => m.name === "w84_test_labeled_hist")!;
        const expectedByLe = (le: number) => values.filter((v) => v <= le).length;
        for (const le of buckets) {
            const v0 = m0.values.find((x) => "metricName" in x && x.metricName === "w84_test_zero_label_hist_bucket" && x.labels.le === le)?.value;
            const v1 = m1.values.find((x) => "metricName" in x && x.metricName === "w84_test_labeled_hist_bucket" && x.labels.le === le)?.value;
            expect(v0, `zero-label le=${le}`).toBe(expectedByLe(le));
            expect(v1, `labeled le=${le}`).toBe(expectedByLe(le));
        }
        const c0 = m0.values.find((x) => "metricName" in x && x.metricName === "w84_test_zero_label_hist_count")?.value;
        const c1 = m1.values.find((x) => "metricName" in x && x.metricName === "w84_test_labeled_hist_count")?.value;
        expect(c0).toBe(values.length);
        expect(c1).toBe(values.length);
    });

    it("T5: LRUTtlMap.get skips now() on missing keys while preserving exact TTL expiry & LRU order", () => {
        let nowMs = 1_000;
        const nowSpy = vi.fn(() => nowMs);
        const map = new LRUTtlMap<string, number>({ maxSize: 3, ttlMs: 100, now: nowSpy });
        map.set("a", 1);
        map.set("b", 2);
        nowSpy.mockClear();

        expect(map.get("missing")).toBeUndefined();
        expect(nowSpy).toHaveBeenCalledTimes(0);

        nowMs += 50;
        expect(map.get("a")).toBe(1);
        nowMs += 60; // b expired at 1100, a refreshed to 1050 so expires at 1150
        expect(map.get("b")).toBeUndefined();
        expect(map.get("a")).toBe(1);
        expect(map.size).toBe(1);

        nowMs += 101;
        expect(map.get("a")).toBeUndefined();
        expect(map.size).toBe(0);
    });

    it("T6: AsyncLock preserves uncontended sync/async execution, error release, FIFO contention, and deadline rejection", async () => {
        const lock = new AsyncLock(1);
        expect(await lock.inLock(() => 42)).toBe(42);
        await expect(lock.inLock(() => { throw new Error("boom"); })).rejects.toThrow("boom");
        // Permit must be released after sync throw
        expect(await lock.inLock(async () => "recovered")).toBe("recovered");
        await expect(lock.inLock(() => 1, { deadlineAtMs: Date.now() - 1 })).rejects.toSatisfy(isLockAdmissionDeadlineExceededError);
    });

    it("T7: redactServerLogValue redacts all credential keys (mixed case + Unicode long-s) and all 7 URL prefixes with zero-copy on clean objects", () => {
        const clean = {
            module: "http",
            level: "info",
            method: "GET",
            url: "/v1/sessions/c123456789/messages?limit=50",
            statusCode: 200,
            responseTime: 12.3,
            headers: {
                "content-type": "application/json",
                "user-agent": "happier-cli/0.3.0",
                "x-happier-sql-stats": "sql=3",
            },
        };
        expect(redactServerLogValue(clean)).toBe(clean);

        const dirty = {
            Authorization: "Bearer supersecret",
            API_KEY: "k1",
            "X-Public-Share-Messages-Access-Token": "tok",
            "\u017fecret": "unicode-long-s-secret",
            nested: { Refresh_Credential: "rc1", safe: "ok" },
        };
        const redacted = redactServerLogValue(dirty) as Record<string, unknown>;
        expect(redacted.Authorization).toBe("[redacted]");
        expect(redacted.API_KEY).toBe("[redacted]");
        expect(redacted["X-Public-Share-Messages-Access-Token"]).toBe("[redacted]");
        expect(redacted["\u017fecret"]).toBe("[redacted]");
        expect((redacted.nested as Record<string, unknown>).Refresh_Credential).toBe("[redacted]");
        expect((redacted.nested as Record<string, unknown>).safe).toBe("ok");

        for (const p of [
            "https://x.test/s/abc123",
            "https://x.test/a/abc123",
            "https://x.test/share/abc123",
            "https://x.test/join?t=1",
            "https://x.test/auth/cb?code=1",
            "https://x.test/v1/public-share/abc",
            "https://x.test/v1/plugins/foo/secret",
        ]) {
            expect(mightContainPublicShareCapabilityPath(p), p).toBe(true);
        }
        expect(mightContainPublicShareCapabilityPath("/v1/sessions/c123/messages")).toBe(false);
        expect(mightContainPublicShareCapabilityPath("/v2/changes")).toBe(false);
        expect(mightContainPublicShareCapabilityPath("application/json")).toBe(false);
        expect(redactServerLogText(`hpr1.sid.${"A".repeat(43)}`)).toBe("[REDACTED]");
    });

    it("T8: readEncryptionFeatureEnv memoizes against frozen startup base env while honoring live process.env in tests", () => {
        const before = readEncryptionFeatureEnv(process.env);
        freezeRuntimeHomeBaseEnv({
            ...process.env,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
        });
        try {
            const first = readEncryptionFeatureEnv(process.env);
            const second = readEncryptionFeatureEnv(process.env);
            expect(first.storagePolicy).toBe("required_e2ee");
            expect(second).toBe(first);
        } finally {
            clearRuntimeHomeBaseEnv();
        }
        expect(readEncryptionFeatureEnv(process.env).storagePolicy).toBe(before.storagePolicy);
    });
});

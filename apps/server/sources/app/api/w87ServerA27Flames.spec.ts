import { afterEach, describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/mini";
import { core } from "zod/mini";
import { Counter, Histogram } from "prom-client";
import { randomBytes } from "node:crypto";
import tweetnacl from "tweetnacl";

import {
    enableSchemaValidation,
    orderAsDeclared,
    recordAssembledResponse,
    stringifyAsDeclared,
} from "@/app/api/utils/enableSchemaValidation";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import {
    bindFastCounterLabels,
    bindFastHistogramLabels,
    optimizeZeroLabelHistogram,
    register,
} from "@/app/monitoring/metrics/registry";
import { readDatabaseTransactionTimeoutsFromEnv } from "@/config/databaseTransactions";
import {
    clearRuntimeHomeBaseEnv,
    freezeRuntimeHomeBaseEnv,
} from "@/app/home/settings/startupHomeEnv";
import {
    dropLoginEligibilityPositiveCacheEntry,
    enforceLoginEligibility,
    invalidateLoginEligibilityPositiveCache,
} from "@/app/auth/enforceLoginEligibility";
import { verifyRequestPrincipal } from "@/app/api/utils/verifyRequestPrincipal";
import { auth } from "@/app/auth/auth";
import { captureAccountStoredContentCompatibilityForHttpRequest } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { resolveJoinedMachineDriveReach } from "@/app/machines/machineDriveReach";
import { verifyAccountContentKeyBindingForAccountPublicKey } from "@/app/encryption/accountContentKeyAdmission";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import {
    formatPostgresTransactionApplicationName,
    resolvePostgresServerApplicationName,
} from "@/storage/postgresApplicationName";
import { V2SessionListResponseSchema, V2SessionRecordSchema } from "@happier-dev/protocol/sessions/control/contract";
import { SessionTranscriptMessagePageResponseSchema } from "@/app/api/routes/session/sessionMessagePageProjection";
import { ChangesResponseSchema } from "@happier-dev/protocol/changes";

afterEach(() => {
    clearRuntimeHomeBaseEnv();
    vi.restoreAllMocks();
});

describe("W87-SERVER-A27-FLAMES TDD RED->GREEN contracts", () => {
    it("T1: enableSchemaValidation direct-property fastSerialize avoids JSON.stringify on 400-char clean ASCII strings and stays byte-identical & fail-closed", async () => {
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);

        const msgsPayload = {
            messages: Array.from({ length: 10 }, (_, i) => ({
                id: `msg_${i}`,
                seq: i + 1,
                content: { t: "encrypted" as const, c: "A".repeat(400) },
                localId: `loc_${i}`,
                messageRole: i % 2 === 0 ? ("user" as const) : ("agent" as const),
                createdAt: 1_700_000_000_000 + i,
                updatedAt: 1_700_000_000_000 + i,
                accountActor: null,
            })),
            hasMore: true,
            nextBeforeSeq: 1,
            nextAfterSeq: null,
        };
        const changesPayload = {
            changes: [
                {
                    cursor: 101,
                    kind: "session",
                    entityId: "sess_1",
                    changedAt: 1_700_000_000_001,
                    hint: { lastMessageSeq: 4, followReceiverAvailabilityChanged: false },
                },
            ],
            nextCursor: 101,
        };
        const escapedSchema = z.strictObject({
            id: z.string().check(z.minLength(1)),
            note: z.string(),
            count: z.number().check(z.int(), z.gte(0)),
            flag: z.boolean(),
            tag: z.nullable(z.string()),
            kind: z.literal("v1"),
            state: z.enum(["open", "closed"]),
            opt: z.optional(z.string()),
        });
        let escapedPayload: unknown = {
            id: "e1",
            note: "quote\"slash\\ctrl\n\t\u0001emoji😀",
            count: 7,
            flag: true,
            tag: null,
            kind: "v1",
            state: "open",
        };

        app.get("/msgs", { schema: { response: { 200: SessionTranscriptMessagePageResponseSchema } } }, async () => msgsPayload as any);
        app.get("/changes", { schema: { response: { 200: ChangesResponseSchema } } }, async () => changesPayload as any);
        app.get("/escaped", { schema: { response: { 200: escapedSchema } } }, async () => escapedPayload as any);

        try {
            await app.ready();

            const warmMsgs = await app.inject("/msgs");
            expect(warmMsgs.statusCode, warmMsgs.body).toBe(200);
            expect(warmMsgs.body).toBe(JSON.stringify(core.safeParse(SessionTranscriptMessagePageResponseSchema, msgsPayload).data));

            // Cost contract: 400-char clean ASCII base64 strings must NOT fall back to JSON.stringify
            const stringifySpy = vi.spyOn(JSON, "stringify");
            try {
                const res = await app.inject("/msgs");
                expect(res.statusCode).toBe(200);
                expect(res.body).toBe(warmMsgs.body);
                expect(stringifySpy).toHaveBeenCalledTimes(0);
            } finally {
                stringifySpy.mockRestore();
            }

            const changesRes = await app.inject("/changes");
            expect(changesRes.statusCode).toBe(200);
            expect(changesRes.body).toBe(JSON.stringify(core.safeParse(ChangesResponseSchema, changesPayload).data));

            const escRes = await app.inject("/escaped");
            expect(escRes.statusCode).toBe(200);
            expect(escRes.body).toBe(JSON.stringify(core.safeParse(escapedSchema, escapedPayload).data));

            // Fail-closed checks: unknown key in strictObject, wrong type, empty minLength(1), negative int, bad enum
            for (const bad of [
                { ...(escapedPayload as object), extra: 1 },
                { ...(escapedPayload as object), id: "" },
                { ...(escapedPayload as object), count: -1 },
                { ...(escapedPayload as object), count: 1.5 },
                { ...(escapedPayload as object), kind: "v2" },
                { ...(escapedPayload as object), state: "unknown" },
                { ...(escapedPayload as object), flag: "yes" },
            ]) {
                escapedPayload = bad;
                const badRes = await app.inject("/escaped");
                expect(badRes.statusCode).toBe(500);
            }

            // orderAsDeclared & stringifyAsDeclared parity on in-order and OOO V2SessionListResponseSchema
            const oooList = {
                nextCursor: null,
                hasNext: false,
                sessions: [{
                    seq: 5,
                    id: "s1",
                    createdAt: 1,
                    updatedAt: 2,
                    active: true,
                    activeAt: 2,
                    metadata: "{}",
                    metadataVersion: 1,
                    agentState: null,
                    agentStateVersion: 0,
                    dataEncryptionKey: null,
                    encryptionMode: "plain",
                    archivedAt: null,
                }],
            };
            const ordered = orderAsDeclared(V2SessionListResponseSchema, oooList);
            expect(orderAsDeclared(V2SessionListResponseSchema, ordered)).toBe(ordered);
            expect(stringifyAsDeclared(V2SessionListResponseSchema, oooList)).toBe(JSON.stringify(ordered));
            expect(stringifyAsDeclared(V2SessionListResponseSchema, ordered)).toBe(JSON.stringify(ordered));

            // Sparse proxy must still never probe absent optional keys on 70-key schema
            const probed: string[] = [];
            const sparseProxy = new Proxy({ seq: 3, id: "s2", active: true } as Record<string, unknown>, {
                get(t, p, r) {
                    if (typeof p === "string" && p !== "toJSON" && !(p in t)) probed.push(p);
                    return Reflect.get(t, p, r);
                },
            });
            const orderedSparse = orderAsDeclared(V2SessionRecordSchema, sparseProxy);
            expect(Object.keys(orderedSparse)).toEqual(["id", "seq", "active"]);
            expect(probed).toEqual([]);
        } finally {
            await app.close();
        }
    });

    it("T2: enableMonitoring caches route metric slots on request.routeOptions and compiled histogram buckets stay exact across resetMetrics", async () => {
        register.resetMetrics();
        const buckets = [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10];
        const h1 = new Histogram({ name: "w87_t2_h1", help: "t", labelNames: ["route"] as const, buckets, registers: [register] });
        const h0 = optimizeZeroLabelHistogram(new Histogram({ name: "w87_t2_h0", help: "t", buckets, registers: [register] }));
        const c1 = new Counter({ name: "w87_t2_c1", help: "t", labelNames: ["route"] as const, registers: [register] });
        const bh = bindFastHistogramLabels(h1, { route: "/v2/changes" });
        const bc = bindFastCounterLabels(c1, { route: "/v2/changes" });

        const samples = [-0.5, 0, 0.001, 0.004, 0.005, 0.01, 0.049, 0.05, 0.1, 0.499, 0.5, 0.99, 1, 4.9, 5, 10, 25];
        for (const s of samples) {
            bc.inc();
            bh.observe(s);
            h0.observe(s);
        }
        expect(() => bh.observe(Number.NaN)).toThrow(TypeError);
        expect(() => h0.observe(Number.POSITIVE_INFINITY)).toThrow(TypeError);

        const json = await register.getMetricsAsJSON();
        const m0 = json.find((m) => m.name === "w87_t2_h0")!;
        const m1 = json.find((m) => m.name === "w87_t2_h1")!;
        for (const le of buckets) {
            const expected = samples.filter((v) => v <= le).length;
            expect(m0.values.find((x) => "metricName" in x && x.metricName === "w87_t2_h0_bucket" && x.labels.le === le)?.value, `h0 le=${le}`).toBe(expected);
            expect(m1.values.find((x) => "metricName" in x && x.metricName === "w87_t2_h1_bucket" && x.labels.le === le)?.value, `h1 le=${le}`).toBe(expected);
        }

        // Route slot caching contract on request.routeOptions (0 repeated symbol-free map churn)
        const hooks: Record<string, any[]> = {};
        const mockApp: any = { addHook(name: string, fn: any) { (hooks[name] ??= []).push(fn); }, get() {} };
        enableMonitoring(mockApp);
        const onRes = hooks.onResponse[0];
        const routeOptions: Record<string | symbol, unknown> = { url: "/v2/changes" };
        const req: any = { id: "req-1", method: "GET", routeOptions, startTime: Date.now() - 10 };
        const reply: any = { statusCode: 200, raw: { on() {}, removeListener() {} } };
        onRes(req, reply, () => {});
        // Cost contract: enableMonitoring must attach a route-slot cache symbol to request.routeOptions
        expect(Object.getOwnPropertySymbols(routeOptions).length).toBeGreaterThanOrEqual(1);

        register.resetMetrics();
        onRes(req, reply, () => {});
        const afterReset = await register.getMetricsAsJSON();
        const reqsMetric = afterReset.find((m) => m.name === "http_requests_total")!;
        const hotMetric = afterReset.find((m) => m.name === "http_hot_endpoint_requests_total")!;
        expect(reqsMetric.values.find((v) => v.labels.route === "/v2/changes" && v.labels.status === "200")?.value).toBe(1);
        expect(hotMetric.values.find((v) => v.labels.route === "/v2/changes" && v.labels.family === "changes")?.value).toBe(1);
    });

    it("T3: readDatabaseTransactionTimeoutsFromEnv and resolvePostgresServerApplicationName cache under frozen runtime env and stay live when unfrozen", () => {
        const prevTimeout = process.env.HAPPIER_DB_TX_TIMEOUT_MS;
        const prevStack = process.env.HAPPIER_STACK_STACK;
        try {
            process.env.HAPPIER_DB_TX_TIMEOUT_MS = "22000";
            process.env.HAPPIER_STACK_STACK = "stack-alpha";
            freezeRuntimeHomeBaseEnv({ ...process.env });

            const first = readDatabaseTransactionTimeoutsFromEnv(process.env, "postgres");
            const second = readDatabaseTransactionTimeoutsFromEnv(process.env, "postgres");
            expect(first.timeoutMs).toBe(22_000);
            // Cost contract: frozen runtime env returns exact cached object identity (0 C++ process.env reads)
            expect(second).toBe(first);

            const appName1 = resolvePostgresServerApplicationName();
            expect(appName1).toBe(`stack-alpha:${process.pid}`);
            process.env.HAPPIER_STACK_STACK = "stack-mutated";
            // Frozen runtime base stays pinned until cleared
            expect(resolvePostgresServerApplicationName()).toBe(appName1);
            expect(formatPostgresTransactionApplicationName("session.write", "req-1")).toContain("stack-alpha");

            // When unfrozen (tests), live process.env mutations take effect immediately
            clearRuntimeHomeBaseEnv();
            process.env.HAPPIER_DB_TX_TIMEOUT_MS = "33000";
            expect(readDatabaseTransactionTimeoutsFromEnv(process.env, "postgres").timeoutMs).toBe(33_000);
            expect(resolvePostgresServerApplicationName()).toBe(`stack-mutated:${process.pid}`);
        } finally {
            clearRuntimeHomeBaseEnv();
            if (prevTimeout === undefined) delete process.env.HAPPIER_DB_TX_TIMEOUT_MS;
            else process.env.HAPPIER_DB_TX_TIMEOUT_MS = prevTimeout;
            if (prevStack === undefined) delete process.env.HAPPIER_STACK_STACK;
            else process.env.HAPPIER_STACK_STACK = prevStack;
        }
    });

    it("T4: verifyRequestPrincipal uses sync login-eligibility cache hit without redundant Date.now calls while preserving instant revocation", async () => {
        invalidateLoginEligibilityPositiveCache();
        const mockCred = {
            userId: "acc_w87_t4",
            tokenEpoch: 1,
            signIn: { id: "si_t4", label: "mac", lastSeenAt: new Date(), machineId: "m_1" },
            authTokenKind: "account" as const,
            authority: "present_user" as const,
            authTokenMintedAuthority: "present_user" as const,
            legacy: false,
        };
        const dispSpy = vi.spyOn(auth, "verifyTokenDisposition").mockResolvedValue({ status: "verified", credential: mockCred });
        const readEnv = vi.fn(async () => ({}));

        // Cold request populates positive login-eligibility cache
        const cold = await verifyRequestPrincipal({
            authorizationHeader: "Bearer tok-t4",
            allowLegacyHomeToken: true,
            readEnv,
            request: {},
        });
        expect(cold.status).toBe("verified");
        expect(readEnv).toHaveBeenCalledTimes(1);

        // Warm request: must call readEnv 0 times and Date.now at most 1 time (inside LRUTtlMap.get only)
        readEnv.mockClear();
        const dateNowSpy = vi.spyOn(Date, "now");
        const warm = await verifyRequestPrincipal({
            authorizationHeader: "Bearer tok-t4",
            allowLegacyHomeToken: true,
            readEnv,
            request: {},
        });
        expect(warm.status).toBe("verified");
        expect(readEnv).toHaveBeenCalledTimes(0);
        // Cost contract: previously called Date.now() 3x (enforceLoginEligibility start + LRUTtlMap.get + end); must be <= 1
        expect(dateNowSpy.mock.calls.length).toBeLessThanOrEqual(1);
        dateNowSpy.mockRestore();

        // Instant revocation contract: auth.verifyTokenDisposition is ALWAYS consulted on every new request (ZERO auth TTL!)
        dispSpy.mockResolvedValueOnce({ status: "invalid" });
        const revoked = await verifyRequestPrincipal({
            authorizationHeader: "Bearer tok-t4",
            allowLegacyHomeToken: true,
            readEnv,
            request: {},
        });
        expect(revoked.status).toBe("invalid");

        // Dropping eligibility cache forces re-read of env on next verified request
        dropLoginEligibilityPositiveCacheEntry("acc_w87_t4");
        const afterDrop = await verifyRequestPrincipal({
            authorizationHeader: "Bearer tok-t4",
            allowLegacyHomeToken: true,
            readEnv,
            request: {},
        });
        expect(afterDrop.status).toBe("verified");
        expect(readEnv).toHaveBeenCalledTimes(1);
    });

    it("T5: stored-content compatibility, machine drive reach, and content-key binding reuse frozen singletons and stay fail-closed", () => {
        const reqV4A: any = { headers: { "x-happier-account-stored-content-protocol": "4" } };
        const reqV4B: any = { headers: { "x-happier-account-stored-content-protocol": "4" } };
        const evalV4A = captureAccountStoredContentCompatibilityForHttpRequest(reqV4A);
        const evalV4B = captureAccountStoredContentCompatibilityForHttpRequest(reqV4B);
        expect(evalV4A.supportsCurrentProtocol).toBe(true);
        expect(evalV4A.supportsSavedSecretResourceChangeProtocol).toBe(true);
        // Cost contract: zero-alloc frozen singleton identity for common v4 / missing headers
        expect(evalV4A).toBe(evalV4B);

        const evalMissA = captureAccountStoredContentCompatibilityForHttpRequest({ headers: {} } as any);
        const evalMissB = captureAccountStoredContentCompatibilityForHttpRequest({ headers: {} } as any);
        expect(evalMissA.outcome).toBe("legacy-missing");
        expect(evalMissA).toBe(evalMissB);

        const evalBad = captureAccountStoredContentCompatibilityForHttpRequest({ headers: { "x-happier-account-stored-content-protocol": "bogus" } } as any);
        expect(evalBad.outcome).toBe("legacy-malformed");
        expect(evalBad.supportsCurrentProtocol).toBe(false);

        const driveA = resolveJoinedMachineDriveReach({
            machineId: "m1",
            machineRevokedAt: null,
            machineReplacedByMachineId: null,
            machineDriveReach: null,
            machineAccessClass: "full",
            accountMachineDriveReach: null,
        });
        const driveB = resolveJoinedMachineDriveReach({
            machineId: "m2",
            machineRevokedAt: null,
            machineReplacedByMachineId: null,
            machineDriveReach: null,
            machineAccessClass: "full",
            accountMachineDriveReach: null,
        });
        expect(driveA).toEqual({ rule: { kind: "any" }, restricted: false });
        // Cost contract: zero-alloc frozen singleton for standard unrestricted machine
        expect(driveA).toBe(driveB);

        const revokedDrive = resolveJoinedMachineDriveReach({
            machineId: "m3",
            machineRevokedAt: new Date(),
            machineReplacedByMachineId: null,
            machineDriveReach: null,
            machineAccessClass: "full",
            accountMachineDriveReach: null,
        });
        expect(revokedDrive).toEqual({ rule: { kind: "machines", machineIds: [] }, restricted: true });

        // Content key binding defensive-copy + tamper fail-closed contract
        const kp = tweetnacl.sign.keyPair();
        const pubHex = Buffer.from(kp.publicKey).toString("hex");
        const cpk = new Uint8Array(randomBytes(32));
        const sig = signAccountContentKeyBindingV1({ accountSigningSecretKey: kp.secretKey, contentPublicKey: cpk });
        const first = verifyAccountContentKeyBindingForAccountPublicKey({ accountPublicKeyHex: pubHex, contentPublicKey: cpk, contentPublicKeySignature: sig });
        expect(first).not.toBeNull();
        first!.contentPublicKeySignature.fill(0);
        const second = verifyAccountContentKeyBindingForAccountPublicKey({ accountPublicKeyHex: pubHex, contentPublicKey: cpk, contentPublicKeySignature: sig });
        expect(second).not.toBeNull();
        expect(second!.contentPublicKeySignature).toEqual(sig);
        const tampered = new Uint8Array(sig);
        tampered[0] ^= 0xff;
        expect(verifyAccountContentKeyBindingForAccountPublicKey({ accountPublicKeyHex: pubHex, contentPublicKey: cpk, contentPublicKeySignature: tampered })).toBeNull();
    });
});

import fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod/mini";
import { lazyZodSchema, getResolvedLazyDefinitionValue } from "@happier-dev/protocol/lazyZodSchema";
import { redactPublicShareCapabilityUrl } from "@happier-dev/protocol/crypto/publicShareCapabilityUrl";
import { SessionStoredMessageContentSchema } from "@happier-dev/protocol/sessions/messages/sessionStoredMessageContent";
import { SessionMessageRoleSchema } from "@happier-dev/protocol/sessions/messages/sessionMessageRole";
import { SessionInputAdmissionReceiptV1Schema } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";
import { PendingRequestedActionV1StoredSchema } from "@happier-dev/protocol/sessions/pending/pendingRequestedActionV1";

import { enableSchemaValidation, orderAsDeclared } from "@/app/api/utils/enableSchemaValidation";
import { redactHttpRequestUrlForLog } from "@/utils/logging/redactHttpRequestUrlForLog";
import { redactServerLogText, redactServerLogValue } from "@/utils/logging/redactServerLogValue";
import { LRUTtlMap } from "@/utils/collections/lru";
import {
    resolveSessionAccessCapabilitiesForRowsInTx,
    resolveSessionAccessForOperation,
    type SessionAccessProjectionRow,
} from "@/app/session/access/sessionAccess";
import { projectSessionMessagePage } from "@/app/api/routes/session/sessionMessagePageProjection";
import { projectSessionMessageAccountActors } from "@/app/session/messages/projectSessionMessageAccountActors";
import { armPendingActivationAuthorizationInTx } from "@/app/session/pending/pendingActivationAuthorization";

function unwrapSchema<T extends object>(schema: T): T {
    void (schema as { _zod?: unknown })._zod;
    return getResolvedLazyDefinitionValue(schema);
}

describe("W51-A Server V8 Flame Cost Contracts", () => {
    it("Target 1A: orderAsDeclared skips absent optional nested properties and primitive arrays", () => {
        const schema = z.object({
            id: z.string(),
            seq: z.number(),
            tags: z.array(z.string()),
            nestedA: z.optional(z.object({ x: z.number(), y: z.number() })),
            nestedB: z.optional(z.object({ a: z.string(), b: z.string() })),
            nestedC: z.optional(z.object({ k: z.boolean() })),
        });
        const base = { id: "s1", seq: 1, tags: ["t1", "t2"] };
        const probedAbsentKeys: string[] = [];
        const proxy = new Proxy(base, {
            get(target, prop, receiver) {
                if (typeof prop === "string" && !(prop in target)) {
                    probedAbsentKeys.push(prop);
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const result = orderAsDeclared(schema, proxy);
        expect(result).toBe(proxy);
        expect(probedAbsentKeys).toEqual([]);

        // Exact reordering + own undefined + passthrough parity
        const messy = { extra: 9, nestedA: { y: 2, x: 1 }, seq: 3, id: "s2", tags: ["z"], nestedB: undefined };
        const ordered = orderAsDeclared(schema, messy);
        expect(Object.keys(ordered)).toEqual(["id", "seq", "tags", "nestedA", "nestedB", "extra"]);
        expect(Object.keys(ordered.nestedA!)).toEqual(["x", "y"]);
        expect("nestedB" in ordered).toBe(true);
        expect(ordered.nestedB).toBeUndefined();
    });

    it("Target 1B: enableSchemaValidation fast-paths flat params/query/headers without invoking Zod run", async () => {
        const paramsSchema = z.strictObject({ sessionId: z.string().check(z.minLength(1)) });
        const querySchema = z.optional(z.object({
            includeDiscarded: z.optional(z.union([z.literal("true"), z.literal("false")])),
        }));
        const headersSchema = z.looseObject({
            "x-happier-changes-after": z.optional(z.coerce.number().check(z.int(), z.minimum(0))),
        });

        const paramsRunSpy = vi.spyOn(paramsSchema._zod, "run");
        const queryRunSpy = vi.spyOn(querySchema._zod, "run");
        const headersRunSpy = vi.spyOn(headersSchema._zod, "run");

        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        app.get("/sessions/:sessionId/items", {
            schema: { params: paramsSchema, querystring: querySchema, headers: headersSchema },
        }, async (req) => ({
            sessionId: req.params.sessionId,
            includeDiscarded: req.query?.includeDiscarded ?? null,
            after: req.headers["x-happier-changes-after"] ?? null,
        }));

        try {
            await app.ready();
            const r1 = await app.inject({ method: "GET", url: "/sessions/sess_123/items" });
            expect(r1.statusCode).toBe(200);
            expect(r1.json()).toEqual({ sessionId: "sess_123", includeDiscarded: null, after: null });
            expect(paramsRunSpy).toHaveBeenCalledTimes(0);
            expect(queryRunSpy).toHaveBeenCalledTimes(0);
            expect(headersRunSpy).toHaveBeenCalledTimes(0);

            // Fail-closed fallback to Zod when optional complex header/query is present or invalid
            const r2 = await app.inject({
                method: "GET",
                url: "/sessions/sess_123/items?includeDiscarded=true",
                headers: { "x-happier-changes-after": "42" },
            });
            expect(r2.statusCode).toBe(200);
            expect(r2.json()).toEqual({ sessionId: "sess_123", includeDiscarded: "true", after: 42 });

            const rBad = await app.inject({
                method: "GET",
                url: "/sessions/sess_123/items?includeDiscarded=bogus",
            });
            expect(rBad.statusCode).toBe(400);

            const rBadHdr = await app.inject({
                method: "GET",
                url: "/sessions/sess_123/items",
                headers: { "x-happier-changes-after": "-5" },
            });
            expect(rBadHdr.statusCode).toBe(400);
        } finally {
            paramsRunSpy.mockRestore();
            queryRunSpy.mockRestore();
            headersRunSpy.mockRestore();
            await app.close();
        }
    });

    it("Target 2: redactHttpRequestUrlForLog and redactServerLogValue avoid RegExp and Object.keys on ordinary paths", () => {
        const replaceSpy = vi.spyOn(RegExp.prototype, Symbol.replace);
        const searchSpy = vi.spyOn(RegExp.prototype, Symbol.search);
        const objectKeysSpy = vi.spyOn(Object, "keys");

        try {
            expect(redactHttpRequestUrlForLog("/v2/sessions/cmm123/messages?limit=50#frag"))
                .toBe("/v2/sessions/cmm123/messages");
            expect(redactHttpRequestUrlForLog("/v2/changes?after=120&limit=100"))
                .toBe("/v2/changes");
            expect(redactServerLogText("GET /v2/sessions/cmm123/pending completed")).toBe(
                "GET /v2/sessions/cmm123/pending completed",
            );
            const record = { module: "http", method: "GET", url: "/v2/sessions/cmm123/messages", status: 200 };
            expect(redactServerLogValue(record)).toBe(record);

            expect(replaceSpy).toHaveBeenCalledTimes(0);
            expect(searchSpy).toHaveBeenCalledTimes(0);
            expect(objectKeysSpy).toHaveBeenCalledTimes(0);
        } finally {
            replaceSpy.mockRestore();
            searchSpy.mockRestore();
            objectKeysSpy.mockRestore();
        }

        // Security parity across ALL 8 capability URL patterns
        const sensitiveUrls = [
            "https://app.example/share/artifact/secretLookup123?foo=bar",
            "https://app.example/s/secretShort123#hash",
            "https://app.example/a/secretArtifact123?x=1",
            "/v1/public-shares/secretLookup123/content?limit=10",
            "/v1/artifact-signed-in-links/secretLink123/join?next=1",
            "/v1/public-share/secretToken123/messages",
            "/v1/plugins/webhooks/secretHook123",
            "/share/secretToken123",
            "/join/secretInvite123",
            "/auth/email/verify/secretVerify123",
            "/auth/password/reset/secretReset123",
            "/v1/plugins/availability/ui-artifacts/browser/secretBrowser123/index.html?v=1",
        ];
        for (const url of sensitiveUrls) {
            expect(redactServerLogText(url)).toBe(redactPublicShareCapabilityUrl(url));
            const stripped = url.split(/[?#]/)[0]!;
            expect(redactHttpRequestUrlForLog(url)).toBe(redactPublicShareCapabilityUrl(stripped));
        }
        // Refresh token redaction preserved
        expect(redactServerLogText(`token hpr1.sign-in-a.${"A".repeat(43)}`)).not.toContain("A".repeat(43));
        // Credential key redaction preserved
        expect(redactServerLogValue({ authorization: "Bearer secret", ok: true })).toEqual({
            authorization: "[redacted]",
            ok: true,
        });
    });

    it("Target 3: LRUTtlMap.get avoids Map.delete/Map.set churn on hits and skips now() when ttlMs is null", () => {
        const nowSpy = vi.fn(() => 10_000);
        const noTtl = new LRUTtlMap<string, number>({ maxSize: 10, now: nowSpy });
        noTtl.set("a", 1);
        noTtl.set("b", 2);
        noTtl.set("c", 3);
        nowSpy.mockClear();

        const deleteSpy = vi.spyOn(Map.prototype, "delete");
        const setSpy = vi.spyOn(Map.prototype, "set");
        const valuesSpy = vi.spyOn(Map.prototype, "values");
        try {
            for (let i = 0; i < 50; i += 1) {
                expect(noTtl.get("a")).toBe(1);
                expect(noTtl.get("b")).toBe(2);
                expect(noTtl.get("c")).toBe(3);
            }
            expect(deleteSpy).toHaveBeenCalledTimes(0);
            expect(setSpy).toHaveBeenCalledTimes(0);
            expect(valuesSpy).toHaveBeenCalledTimes(0);
            expect(nowSpy).toHaveBeenCalledTimes(0);
        } finally {
            deleteSpy.mockRestore();
            setSpy.mockRestore();
            valuesSpy.mockRestore();
        }

        // TTL map also avoids Map.delete/Map.set on non-expired hits
        let t = 1_000;
        const withTtl = new LRUTtlMap<string, number>({ maxSize: 4, ttlMs: 10_000, now: () => t });
        withTtl.set("x", 10);
        withTtl.set("y", 20);
        withTtl.set("z", 30);
        const dSpy2 = vi.spyOn(Map.prototype, "delete");
        const sSpy2 = vi.spyOn(Map.prototype, "set");
        try {
            t = 2_000;
            expect(withTtl.get("x")).toBe(10);
            t = 3_000;
            expect(withTtl.get("y")).toBe(20);
            expect(withTtl.peekOldestAccessedAt()).toBe(1_000);
            expect([...withTtl.entries()]).toEqual([["z", 30], ["x", 10], ["y", 20]]);
            expect(dSpy2).toHaveBeenCalledTimes(0);
            expect(sSpy2).toHaveBeenCalledTimes(0);
        } finally {
            dSpy2.mockRestore();
            sSpy2.mockRestore();
        }

        // Expiry & eviction semantics exact
        t = 11_000;
        expect(withTtl.get("z")).toBeUndefined();
        expect(withTtl.get("x")).toBe(10);
        expect(withTtl.size).toBe(2);
    });

    it("Target 4: sessionAccess owner fast path avoids filter/map allocations across single and batch rows", async () => {
        const makeOwnerRow = (id: string): SessionAccessProjectionRow => ({
            id,
            primaryTeamId: null,
            accountId: "acc_owner",
            seq: 5,
            currentStorageState: "hosted",
            acceptedThroughServerSeq: null,
            materializationPublicationId: null,
            materializedThroughSourceAt: null,
            publishedThroughServerSeq: null,
            account: { status: "active" },
            grants: [],
        });
        const authentication = {
            env: {},
            authority: "present_user" as const,
            authenticationEvidence: undefined,
        };
        const rows = Array.from({ length: 20 }, (_, i) => makeOwnerRow(`sess_${i}`));
        const filterSpy = vi.spyOn(Array.prototype, "filter");
        try {
            const single = await resolveSessionAccessForOperation({} as never, {
                accountId: "acc_owner",
                sessionId: "sess_0",
                authentication,
                capability: "readTranscript",
                row: rows[0],
            });
            expect(single.status).toBe("allowed");
            if (single.status === "allowed") {
                expect(single.access.level).toBe("owner");
                expect(single.access.capabilities.readTranscript).toBe(true);
            }

            const [batch] = await resolveSessionAccessCapabilitiesForRowsInTx(
                {} as never,
                { accountId: "acc_owner", authentication },
                rows,
                [{ capability: "readTranscript" }],
            );
            expect(batch!.size).toBe(20);
            for (const row of rows) {
                const dec = batch!.get(row.id);
                expect(dec?.status).toBe("allowed");
            }
            expect(filterSpy).toHaveBeenCalledTimes(0);
        } finally {
            filterSpy.mockRestore();
        }

        // Inactive owner still fails closed
        const inactive = await resolveSessionAccessForOperation({} as never, {
            accountId: "acc_owner",
            sessionId: "sess_dead",
            authentication,
            capability: "readTranscript",
            row: { ...makeOwnerRow("sess_dead"), account: { status: "deleted" as never } },
        });
        expect(inactive.status).toBe("unavailable");
    });

    it("Target 5: sessionMessagePageProjection fast-paths canonical stored message content without Zod run", () => {
        const concreteContent = unwrapSchema(SessionStoredMessageContentSchema);
        const runSpy = vi.spyOn(concreteContent._zod, "run");
        try {
            const now = new Date();
            const resultMessages = Array.from({ length: 30 }, (_, i) => ({
                id: `m_${i}`,
                sessionId: "s1",
                seq: i + 1,
                localId: `l_${i}`,
                sidechainId: null,
                messageRole: i % 2 === 0 ? "user" : "agent",
                content: i % 2 === 0
                    ? ({ t: "encrypted", c: `cipher_${i}` } as const)
                    : ({ t: "plain", v: { text: `msg_${i}` } } as const),
                toolOutputExpiredAfterDays: null,
                deliveryResolution: null,
                acceptedTurnKind: null,
                acceptedTurnId: null,
                turnStartWitnessId: null,
                createdAt: now,
                updatedAt: now,
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                surfaceItemReference: null,
                inputAdmissionReceipt: null,
                authorAccountId: null,
            }));
            const res = projectSessionMessagePage({
                sessionId: "s1",
                resultMessages,
                hasMore: false,
                turnProjectionNextBeforeSeq: null,
                pageAccountActors: resultMessages.map(() => null),
                sessionListPreviewProjection: false,
                externalShareableProjection: false,
                turnProjection: false,
            });
            expect(res.status).toBe(200);
            if (res.status === 200) {
                expect(res.body.messages.length).toBe(30);
            }
            expect(runSpy).toHaveBeenCalledTimes(0);

            // Fail-closed on invalid stored content
            const badRes = projectSessionMessagePage({
                sessionId: "s1",
                resultMessages: [{ ...resultMessages[0]!, content: { t: "encrypted", c: "" } as never }],
                hasMore: false,
                turnProjectionNextBeforeSeq: null,
                pageAccountActors: [null],
                sessionListPreviewProjection: false,
                externalShareableProjection: false,
                turnProjection: false,
            });
            expect(badRes.status).toBe(503);
        } finally {
            runSpy.mockRestore();
        }
    });

    it("Target 6: projectSessionMessageAccountActors & armPendingActivationAuthorizationInTx avoid redundant Zod runs", async () => {
        const concreteRole = unwrapSchema(SessionMessageRoleSchema);
        const concreteReceipt = unwrapSchema(SessionInputAdmissionReceiptV1Schema);
        const concreteAction = unwrapSchema(PendingRequestedActionV1StoredSchema);
        const roleRunSpy = vi.spyOn(concreteRole._zod, "run");
        const receiptRunSpy = vi.spyOn(concreteReceipt._zod, "run");
        const actionRunSpy = vi.spyOn(concreteAction._zod, "run");
        try {
            const rows = Array.from({ length: 40 }, (_, i) => ({
                messageRole: i % 2 === 0 ? "user" : "agent",
                authorAccountId: i % 2 === 0 ? "acc_1" : null,
                inputAdmissionReceipt: i % 2 === 0
                    ? { v: 1, issuer: "authenticatedAccount", actorAccountId: "acc_1", sessionRelationship: "owner" }
                    : null,
            }));
            const actors = await projectSessionMessageAccountActors({
                readSupporterEnabled: async () => false,
                account: {
                    findMany: async () => [{
                        id: "acc_1", name: "Alice", firstName: "Alice", lastName: null, username: "alice", avatar: null, supporterRing: false,
                    }],
                },
            }, rows);
            expect(actors[0]?.accountId).toBe("acc_1");
            expect(actors[1]).toBeNull();
            expect(roleRunSpy).toHaveBeenCalledTimes(0);
            expect(receiptRunSpy).toHaveBeenCalledTimes(0);

            // armPendingActivationAuthorizationInTx: non-user or enqueue without resumeWhenAvailable skips Zod
            const armed = await armPendingActivationAuthorizationInTx({
                tx: {} as never,
                sessionId: "s1",
                requestId: "req1",
                currentAccess: { accountId: "acc_1", sessionId: "s1", level: "owner" },
                admittedInTransaction: {
                    pending: {
                        messageRole: "user",
                        status: "queued",
                        deliveryState: null,
                        providerAction: null,
                        requestedAction: { v: 1, kind: "enqueue" },
                        authorAccountId: "acc_1",
                        inputAdmissionReceipt: { v: 1, issuer: "authenticatedAccount", actorAccountId: "acc_1", sessionRelationship: "owner" },
                    },
                    session: {
                        accountId: "acc_1",
                        active: true,
                        lastActiveAt: new Date(),
                        pendingActivationRequestId: null,
                        pendingActivationRequestedAt: null,
                        pendingActivationManagedTarget: null,
                        pendingActivationStatus: null,
                        runtimeActivityState: "unknown",
                        runtimeActivityObservedAt: null,
                    },
                },
            });
            expect(armed).toBeUndefined();
            expect(actionRunSpy).toHaveBeenCalledTimes(0);
            expect(receiptRunSpy).toHaveBeenCalledTimes(0);
        } finally {
            roleRunSpy.mockRestore();
            receiptRunSpy.mockRestore();
            actionRunSpy.mockRestore();
        }
    });
});

import { describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { core, z } from "zod/mini";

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
import { createManagedPostgresClientForTest } from "@/storage/prismaDriverAdapters";

function buildRealisticOutOfOrderSessionRow(index: number): Record<string, unknown> {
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

describe("W82-SERVER-A24-FLAMES TDD contracts", () => {
    it("T1: stringifyAsDeclared is 100% byte-identical to JSON.stringify(orderAsDeclared(...)) across all JS/JSON edge cases", () => {
        const childSchema = z.object({
            a: z.string(),
            b: z.optional(z.number()),
            c: z.nullable(z.boolean()),
            d: z.optional(z.unknown()),
        });
        const rootSchema = z.object({
            first: z.string(),
            nested: z.optional(z.nullable(childSchema)),
            items: z.array(childSchema),
            matrix: z.optional(z.array(z.array(childSchema))),
            meta: z.optional(z.unknown()),
            emptyObj: z.optional(z.object({})),
            emptyArr: z.optional(z.array(z.unknown())),
        });

        const customToJson = {
            toJSON(key: string) {
                return { seenKey: key, ok: true };
            },
        };
        const toJsonUndefined = {
            toJSON() {
                return undefined;
            },
        };
        const dateVal = new Date("2026-12-10T21:00:00.123Z");
        const longText = "x".repeat(300) + "\"quoted\"\n\\end";

        const edgePayloads: Record<string, unknown>[] = [
            // Out-of-order with escapes, unicode, surrogates, control chars, long strings, Date, toJSON, undefined, NaN, -0
            {
                extraPassthrough: "keep-last",
                emptyArr: [],
                emptyObj: {},
                items: [
                    { c: true, a: "quote\"slash\\ctrl\x00\b\f\n\r\t\x1f", b: -0, extraItem: 99 },
                    { c: null, a: "unicode é € 中文 \u2028 \u2029 🚀 👨‍👩‍👧‍👦", b: Number.NaN, d: Number.POSITIVE_INFINITY },
                    { c: false, a: "lone-surrogates \uD800 \uDFFF end", b: undefined, d: dateVal },
                    { c: true, a: longText, d: customToJson },
                    { c: false, a: "omit-tojson", d: toJsonUndefined },
                    { c: true, a: "fn-sym", d: () => 1, sym: Symbol("s") },
                ],
                matrix: [[{ c: null, a: "m1" }, { c: true, a: "m2", b: 2 }]],
                nested: { d: [undefined, null, () => {}, Symbol("x"), customToJson, dateVal, -0, Number.NEGATIVE_INFINITY], c: false, b: 7, a: "nested-val" },
                meta: { z: 1, a: 2, arr: [1, undefined, "two"] },
                first: "top",
                ownUndef: undefined,
                fnDrop: () => {},
            },
            // Null-prototype object
            Object.assign(Object.create(null), {
                items: [],
                nested: null,
                first: "null-proto",
            }),
            // Array-index passthrough keys
            {
                "10": "ten",
                "2": "two",
                "0": "zero",
                items: [],
                first: "with-indices",
            },
            // Already-in-order leaf + empty items
            {
                first: "ordered",
                nested: { a: "ok", b: 1, c: true },
                items: [],
            },
        ];

        for (const payload of edgePayloads) {
            const expected = JSON.stringify(orderAsDeclared(rootSchema, payload));
            const actual = stringifyAsDeclared(rootSchema, payload);
            expect(actual).toBe(expected);
        }

        // BigInt must throw TypeError identically to JSON.stringify
        expect(() => stringifyAsDeclared(rootSchema, { first: "bi", items: [], meta: 123n })).toThrow(TypeError);

        // Object.prototype key names in schema
        const protoKeySchema = z.object({ toString: z.optional(z.string()), id: z.string() });
        expect(stringifyAsDeclared(protoKeySchema, { id: "1" })).toBe(JSON.stringify(orderAsDeclared(protoKeySchema, { id: "1" })));

        // Realistic V2SessionListResponseSchema with 20 out-of-order rows
        const listPayload = {
            hasNext: true,
            nextCursor: "cursor-20",
            observationCursor: 999,
            sessions: Array.from({ length: 20 }, (_, i) => buildRealisticOutOfOrderSessionRow(i)),
        };
        expect(stringifyAsDeclared(V2SessionListResponseSchema, listPayload)).toBe(
            JSON.stringify(orderAsDeclared(V2SessionListResponseSchema, listPayload)),
        );
        expect(stringifyAsDeclared(V2SessionRecordSchema, buildRealisticOutOfOrderSessionRow(0))).toBe(
            JSON.stringify(orderAsDeclared(V2SessionRecordSchema, buildRealisticOutOfOrderSessionRow(0))),
        );
    });

    it("T2: recordAssembledResponse(..., { order: \"declared\" }) avoids cloning and emits byte-identical ordered JSON with fail-closed hook safety", async () => {
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);

        const rowSchema = z.object({ id: z.string(), title: z.string(), active: z.boolean() });
        const respSchema = z.object({ items: z.array(rowSchema), nextCursor: z.nullable(z.string()) });

        const rawPayload = {
            nextCursor: "c1",
            items: [
                { active: true, title: "hello \"world\"", id: "s1" },
                { active: false, title: "second", id: "s2" },
            ],
        };

        let rewriteInvalidInHook = false;
        app.get("/ordered", {
            schema: { response: { 200: respSchema } },
            preSerialization: async (_req, _reply, payload) => {
                if (rewriteInvalidInHook) {
                    return { items: [{ id: 123 }], nextCursor: null };
                }
                return payload;
            },
        }, async () => {
            const registered = recordAssembledResponse(respSchema, rawPayload, { order: "declared" });
            // Must NOT clone rawPayload!
            expect(registered).toBe(rawPayload);
            return registered;
        });

        try {
            await app.ready();
            const res = await app.inject("/ordered");
            expect(res.statusCode, res.body).toBe(200);
            expect(res.body).toBe(JSON.stringify(orderAsDeclared(respSchema, rawPayload)));

            // Hook replacement must miss WeakMap and fail closed via schema validation
            rewriteInvalidInHook = true;
            const bad = await app.inject("/ordered");
            expect(bad.statusCode).toBe(500);
            expect(bad.json().code).toBe("FST_ERR_RESPONSE_SERIALIZATION");
        } finally {
            await app.close();
        }
    });

    it("T3: serializeAdmittedResponse single-pass emitter matches core.safeParse + JSON.stringify byte-for-byte across strip/strict/loose/defaults/unions and fails closed", async () => {
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);

        const stripSchema = z.object({
            a: z.string(),
            b: z.optional(z.number()),
            c: z._default(z.boolean(), true),
            nested: z.object({ x: z.string(), y: z.number() }),
            list: z.array(z.union([
                z.strictObject({ kind: z.literal("a"), val: z.string() }),
                z.strictObject({ kind: z.literal("b"), num: z.number() }),
            ])),
        });
        const looseSchema = z.looseObject({ id: z.string(), count: z.number() });

        let sendBadStrip = false;
        let sendBadChanges = false;
        const stripInput = {
            extraDropped: "must-not-appear",
            list: [
                { val: "hi\n\"there\"", kind: "a" as const },
                { num: 7, kind: "b" as const },
            ],
            nested: { y: 42, x: "ok", strippedChild: true },
            a: "first",
        };
        const looseInput = { zExtra: "kept", count: 3, id: "l1" };
        const changesInput = {
            nextCursor: 5,
            changes: [
                {
                    changedAt: 1_700_000_000_000,
                    entityId: "s1",
                    kind: "session" as const,
                    cursor: 5,
                    hint: { pendingExecutionRunIds: ["r1"] },
                },
            ],
        };
        const messagesInput = {
            nextAfterSeq: null,
            nextBeforeSeq: null,
            hasMore: false,
            messages: [
                {
                    updatedAt: 1_700_000_000_000,
                    createdAt: 1_700_000_000_000,
                    localId: null,
                    content: { c: "cipher", t: "encrypted" as const },
                    seq: 1,
                    id: "m1",
                },
            ],
        };

        app.get("/strip", { schema: { response: { 200: stripSchema } } }, async () =>
            sendBadStrip ? ({ a: 123 } as any) : (stripInput as any));
        app.get("/loose", { schema: { response: { 200: looseSchema } } }, async () => looseInput as any);
        app.get("/changes", { schema: { response: { 200: ChangesResponseSchema } } }, async () =>
            sendBadChanges ? ({ changes: [], nextCursor: 1, sessionAccessWitness: { v: 1, throughCursor: 99, entries: [] } } as any) : changesInput);
        app.get("/messages", { schema: { response: { 200: SessionTranscriptMessagePageResponseSchema } } }, async () => messagesInput);

        try {
            await app.ready();
            // Warmup to compile schemas
            const s0 = await app.inject("/strip");
            expect(s0.statusCode, s0.body).toBe(200);
            expect(s0.body).toBe(JSON.stringify(core.safeParse(stripSchema, stripInput).data));

            const l0 = await app.inject("/loose");
            expect(l0.statusCode, l0.body).toBe(200);
            expect(l0.body).toBe(JSON.stringify(core.safeParse(looseSchema, looseInput).data));

            const concreteChanges = getResolvedLazyDefinitionValue(ChangesResponseSchema) as any;
            const concreteMessages = getResolvedLazyDefinitionValue(SessionTranscriptMessagePageResponseSchema) as any;
            const c0 = await app.inject("/changes");
            expect(c0.statusCode, c0.body).toBe(200);
            expect(c0.body).toBe(JSON.stringify(core.safeParse(concreteChanges, changesInput).data));

            const m0 = await app.inject("/messages");
            expect(m0.statusCode, m0.body).toBe(200);
            expect(m0.body).toBe(JSON.stringify(core.safeParse(concreteMessages, messagesInput).data));

            const expectedChangesBody = JSON.stringify(core.safeParse(concreteChanges, changesInput).data);
            const expectedMessagesBody = JSON.stringify(core.safeParse(concreteMessages, messagesInput).data);
            const changesRunSpy = vi.spyOn(concreteChanges._zod, "run");
            const messagesRunSpy = vi.spyOn(concreteMessages._zod, "run");
            try {
                const c1 = await app.inject("/changes");
                expect(c1.body).toBe(expectedChangesBody);
                const m1 = await app.inject("/messages");
                expect(m1.body).toBe(expectedMessagesBody);
                expect(changesRunSpy).toHaveBeenCalledTimes(0);
                expect(messagesRunSpy).toHaveBeenCalledTimes(0);

                sendBadStrip = true;
                expect((await app.inject("/strip")).statusCode).toBe(500);
                sendBadChanges = true;
                expect((await app.inject("/changes")).statusCode).toBe(500);
            } finally {
                changesRunSpy.mockRestore();
                messagesRunSpy.mockRestore();
            }
        } finally {
            await app.close();
        }
    });

    it("T4: ManagedPostgresClient fast-paths callback overloads (pg-pool pool.query) with FastArrayPgQuery, zero _events alloc, and default-types addFields", async () => {
        const { default: pg } = await import("pg");
        const seenConfigs: unknown[] = [];
        class FakeClient extends pg.Client {
            override query(config?: any, _values?: any, _callback?: any): any {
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
                const cb = typeof _values === "function" ? _values : _callback;
                if (typeof cb === "function") {
                    cb(null, { rows: [] });
                    return undefined;
                }
                return Promise.resolve({ rows: [] });
            }
        }
        const Managed = createManagedPostgresClientForTest(FakeClient as unknown as typeof pg.Client, pg.Query, undefined, false);
        const client = new (Managed as any)();

        // 1. Exact pg-pool call shape: client.query(config, undefined, callback)
        const poolCbResult = await new Promise<any>((resolve, reject) => {
            client.query(
                {
                    text: "SELECT id, seq FROM \"Session\"",
                    values: [],
                    rowMode: "array",
                    types: { getTypeParser: (oid: number) => (oid === 23 ? (v: string) => Number(v) : (v: string) => v) },
                },
                undefined,
                (err: unknown, res: unknown) => (err ? reject(err) : resolve(res)),
            );
        });
        expect(seenConfigs).toHaveLength(1);
        const sent1 = seenConfigs[0] as any;
        expect(sent1).toBeInstanceOf(pg.Query);
        expect(typeof sent1.submit).toBe("function");
        expect(sent1._events).toBeUndefined();
        expect(poolCbResult.rows).toEqual([["s1", 42]]);
        expect(poolCbResult._prebuiltEmptyResultObject).toBeNull();

        // 2. 2-arg callback overload: client.query(config, callback) without custom types
        const twoArgResult = await new Promise<any>((resolve, reject) => {
            client.query(
                {
                    text: "SELECT id, seq FROM \"Session\"",
                    values: [],
                    rowMode: "array",
                },
                (err: unknown, res: unknown) => (err ? reject(err) : resolve(res)),
            );
        });
        expect(seenConfigs).toHaveLength(2);
        const sent2 = seenConfigs[1] as any;
        expect(sent2).toBeInstanceOf(pg.Query);
        expect(sent2._events).toBeUndefined();
        expect(twoArgResult.rows).toEqual([["s1", 42]]);
        expect(twoArgResult._prebuiltEmptyResultObject).toBeNull();
    });
});

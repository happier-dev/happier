import Fastify from "fastify";
import { type ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod/mini";
import { V2SessionListResponseSchema, V2SessionRecordSchema } from "@happier-dev/protocol/sessions/control/contract";
import { enableSchemaValidation, orderAsDeclared } from "@/app/api/utils/enableSchemaValidation";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import { register } from "@/app/monitoring/metrics/registry";
import { readWebLatencyRequestId, withWebLatencyTrace } from "@/utils/webLatencyTrace";
import type { Fastify as HappierFastify } from "@/app/api/types";

describe("W71 clean CPU hot-path contracts (orderAsDeclared, enableMonitoring, webLatencyTrace)", () => {
    it("orderAsDeclared preserves exact schema declaration order, nested ordering, passthrough keys, and zero-copy identity on ordered objects", () => {
        void V2SessionRecordSchema._zod;
        void V2SessionListResponseSchema._zod;

        const outOfOrderRow: Record<string, unknown> = {
            transcriptShareable: false,
            thinkingAt: 0,
            thinking: false,
            viewer: { attentionStanding: false, pinned: false, includeInVoice: false, following: true, lastViewedSessionSeq: 100, unread: false },
            access: { canApprovePermissions: true, level: "owner" },
            pendingExecutionRunIds: ["run-1"],
            pendingVersion: 2,
            pendingCount: 1,
            encryptionMode: "plain",
            dataEncryptionKey: null,
            agentStateVersion: 0,
            agentState: null,
            metadataLayoutVersion: 1,
            metadataVersion: 3,
            metadata: "{\"name\":\"test\"}",
            archivedAt: null,
            activeAt: 1700000100000,
            active: true,
            updatedAt: 1700000100000,
            createdAt: 1700000000000,
            seq: 100,
            pendingReviewRuns: 0,
            receivedRuleCount: 0,
            managedSessions: { attentionPrimary: null, finished: 0, archived: 0, stalled: 0, needsYou: 0, working: 0, total: 0 },
            ownerAccountId: "acc-1",
            id: "sess-1",
            primaryTeamId: null,
            acceptedTeamCredentialBinding: null,
            customPassthroughB: "b",
            customPassthroughA: "a",
        };

        const ordered = orderAsDeclared(V2SessionRecordSchema, outOfOrderRow);
        expect(ordered).not.toBe(outOfOrderRow);
        expect(ordered).toEqual(outOfOrderRow);

        const shape = (V2SessionRecordSchema as unknown as { _zod: { def: { shape: Record<string, unknown> } } })._zod.def.shape;
        const schemaKeys = Object.keys(shape);
        const orderedKeys = Object.keys(ordered);
        const expectedDeclared = schemaKeys.filter(k => Object.hasOwn(outOfOrderRow, k));
        const expectedPassthrough = Object.keys(outOfOrderRow).filter(k => !Object.hasOwn(shape, k));
        expect(orderedKeys).toEqual([...expectedDeclared, ...expectedPassthrough]);

        // Re-running orderAsDeclared on an already-ordered record must return the exact same object reference.
        const secondPass = orderAsDeclared(V2SessionRecordSchema, ordered);
        expect(secondPass).toBe(ordered);

        // Nested flat objects (access, managedSessions) must also be ordered and zero-copy on second pass.
        expect(Object.keys(ordered.managedSessions as object)).toEqual([
            "total", "working", "needsYou", "stalled", "finished", "attentionPrimary", "archived",
        ]);

        // Sparse flat schema (>2x span) with explicit undefined own-property and null prototype.
        const sparseFlatSchema = z.looseObject({
            a: z.optional(z.string()),
            b: z.optional(z.string()),
            c: z.optional(z.string()),
            d: z.optional(z.string()),
            e: z.optional(z.string()),
            f: z.optional(z.string()),
            g: z.optional(z.string()),
            h: z.optional(z.string()),
            i: z.optional(z.string()),
            j: z.optional(z.string()),
        });
        const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, {
            extra: 1,
            j: undefined,
            a: "first",
        });
        const orderedFlat = orderAsDeclared(sparseFlatSchema, nullProto);
        expect(Object.keys(orderedFlat)).toEqual(["a", "j", "extra"]);
        expect(Object.hasOwn(orderedFlat, "j")).toBe(true);
        expect(orderedFlat.j).toBeUndefined();
        expect(orderAsDeclared(sparseFlatSchema, orderedFlat)).toBe(orderedFlat);
    });

    it("enableMonitoring records exact metrics across normal, hot, and unmatched routes and survives register.resetMetrics()", async () => {
        register.resetMetrics();
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
        enableSchemaValidation(app);
        enableMonitoring(app);
        app.get("/v2/changes", async () => ({ ok: true }));
        app.get("/v1/ping", async () => ({ ok: true }));
        await app.ready();

        try {
            for (let i = 0; i < 5; i++) {
                expect((await app.inject({ method: "GET", url: "/v2/changes" })).statusCode).toBe(200);
                expect((await app.inject({ method: "GET", url: "/v1/ping" })).statusCode).toBe(200);
                expect((await app.inject({ method: "GET", url: `/unknown-${i}` })).statusCode).toBe(404);
            }
            const beforeReset = await register.getSingleMetric("http_requests_total")!.get();
            expect(beforeReset.values).toEqual(expect.arrayContaining([
                expect.objectContaining({ labels: { method: "GET", route: "/v2/changes", status: "200" }, value: 5 }),
                expect.objectContaining({ labels: { method: "GET", route: "/v1/ping", status: "200" }, value: 5 }),
                expect.objectContaining({ labels: { method: "GET", route: "unmatched", status: "404" }, value: 5 }),
            ]));
            const hotBeforeReset = await register.getSingleMetric("http_hot_endpoint_requests_total")!.get();
            expect(hotBeforeReset.values).toEqual(expect.arrayContaining([
                expect.objectContaining({ labels: { family: "changes", method: "GET", route: "/v2/changes", status: "200" }, value: 5 }),
            ]));

            // Reset metrics and verify cached label objects continue recording accurately.
            register.resetMetrics();
            expect((await app.inject({ method: "GET", url: "/v2/changes" })).statusCode).toBe(200);
            expect((await app.inject({ method: "GET", url: "/v1/ping" })).statusCode).toBe(200);
            const afterReset = await register.getSingleMetric("http_requests_total")!.get();
            expect(afterReset.values).toEqual(expect.arrayContaining([
                expect.objectContaining({ labels: { method: "GET", route: "/v2/changes", status: "200" }, value: 1 }),
                expect.objectContaining({ labels: { method: "GET", route: "/v1/ping", status: "200" }, value: 1 }),
            ]));
        } finally {
            await app.close();
        }
    });

    it("withWebLatencyTrace admits valid req-*, UUID, and new-session-attempt-UUID IDs and rejects invalid values identically", () => {
        const validIds = [
            "req-1",
            "req-abc123XYZ",
            "REQ-9f0a",
            "123e4567-e89b-12d3-a456-426614174000",
            "new-session-attempt-123e4567-e89b-12d3-a456-426614174000",
            "NEW-SESSION-ATTEMPT-123E4567-E89B-12D3-A456-426614174000",
        ];
        const invalidIds = [
            "",
            "req-",
            "req-1_2",
            "req-1 2",
            "req-1;drop",
            "not-a-uuid",
            "123e4567-e89b-12d3-a456-426614174000-extra",
            "prefix-req-1",
        ];
        for (const id of validIds) {
            expect(withWebLatencyTrace(id, () => readWebLatencyRequestId()), `valid id ${id}`).toBe(id);
        }
        for (const id of invalidIds) {
            expect(withWebLatencyTrace(id, () => readWebLatencyRequestId()), `invalid id ${id}`).toBeUndefined();
        }
    });
});

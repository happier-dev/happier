import { afterEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { PendingRequestedActionV1Schema } from "@happier-dev/protocol/sessions/pending/pendingRequestedActionV1";

import { mapPendingMessageRow } from "./pending/mapPendingMessageRow";
import { projectSessionMessageAccountActors } from "./messages/projectSessionMessageAccountActors";
import { captureSqlTelemetry, recordSqlOrmOperation, recordSqlPhysicalStatement } from "@/utils/sqlTelemetry";

const mockQueryRawUnsafe = vi.hoisted(() => vi.fn());

// Mock only the DB transport boundary so readSessionMessagePage exercises its full real pipeline.
vi.mock("@/storage/inTx", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/storage/inTx")>();
    return {
        ...actual,
        inReadSnapshot: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
            fn({ $queryRawUnsafe: mockQueryRawUnsafe }),
        ),
    };
});

const { readSessionMessagePage } = await import("@/app/api/routes/session/readSessionMessagePage");

describe("W31-L pending row mapping, actor projection, and SQL telemetry V8 hot-path cost contracts", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it("mapPendingMessageRow skips Zod safeParse for default null/undefined requestedAction rows", () => {
        const now = new Date("2026-12-08T00:00:00Z");
        const safeParseSpy = vi.spyOn(PendingRequestedActionV1Schema, "safeParse");

        for (let i = 0; i < 50; i += 1) {
            const mapped = mapPendingMessageRow({
                localId: `pending-${i}`,
                messageRole: "user",
                content: { t: "encrypted", c: "AAEC" },
                requestedAction: i % 2 === 0 ? null : undefined,
                status: "queued",
                deliveryState: null,
                deliveryBlockedReason: null,
                position: i,
                createdAt: now,
                updatedAt: now,
                discardedAt: null,
                discardedReason: null,
                authorAccountId: null,
                replyProgress: null,
                inputAdmissionReceipt: null,
            });
            expect(mapped.requestedAction).toEqual({ v: 1, kind: "enqueue" });
            expect(mapped.requestedActionMalformed).toBeUndefined();
            expect(mapped.deliveryStatus).toEqual({ status: "queued" });
        }

        expect(safeParseSpy).toHaveBeenCalledTimes(0);

        // Explicit malformed requestedAction still fails closed as unsupported_action.
        const malformed = mapPendingMessageRow({
            localId: "pending-bad",
            messageRole: "user",
            content: { t: "encrypted", c: "AAEC" },
            requestedAction: { v: 1, kind: "unknown_future_action" },
            status: "queued",
            deliveryState: null,
            deliveryBlockedReason: null,
            position: 99,
            createdAt: now,
            updatedAt: now,
            discardedAt: null,
            discardedReason: null,
            authorAccountId: null,
            replyProgress: null,
        });
        expect(malformed.requestedActionMalformed).toBe(true);
        expect(malformed.deliveryStatus).toEqual({ status: "blocked", reason: "unsupported_action" });
    });

    it("projectSessionMessageAccountActors fast-paths all-null rows without touching the DB reader", async () => {
        const findMany = vi.fn(async () => []);
        const rows = Array.from({ length: 100 }, () => ({
            messageRole: "agent",
            inputAdmissionReceipt: null,
            authorAccountId: null,
        }));

        const result = await projectSessionMessageAccountActors({ account: { findMany }, readSupporterEnabled: async () => false }, rows);
        expect(result).toHaveLength(100);
        expect(result.every((entry) => entry === null)).toBe(true);
        expect(findMany).toHaveBeenCalledTimes(0);
    });

    it("sqlTelemetry indexes Prisma DMMF models and fields once via WeakMap instead of O(M)/O(F) linear scans per query", async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");

        const syntheticModels = Array.from({ length: 80 }, (_, idx) => ({
            name: idx === 79 ? "Session" : `Model${idx}`,
            dbName: null as string | null,
            fields: Array.from({ length: 30 }, (_, fIdx) => ({
                name: fIdx === 29 ? "id" : fIdx === 28 ? "account" : `field${fIdx}`,
                kind: fIdx === 28 ? "object" : "scalar",
                type: fIdx === 28 ? "Model0" : "String",
            })),
        }));

        const modelsFindSpy = vi.spyOn(syntheticModels, "find");
        const sessionFieldsFindSpy = vi.spyOn(syntheticModels[79]!.fields, "find");

        const { summary } = await captureSqlTelemetry(() => {
            for (let i = 0; i < 60; i += 1) {
                recordSqlOrmOperation(
                    "Session",
                    "findUnique",
                    { where: { id: `sess_${i}` }, select: { id: true, account: { select: { field0: true } } } },
                    syntheticModels,
                );
            }
            recordSqlPhysicalStatement('SELECT "id" FROM "Session" WHERE "id" = $1');
        });

        expect(modelsFindSpy).toHaveBeenCalledTimes(0);
        expect(sessionFieldsFindSpy).toHaveBeenCalledTimes(0);
        expect(summary?.ormCount).toBe(60);
        expect(summary?.n1).toEqual([
            expect.objectContaining({
                shape: "Session.findUnique:select[account,account.select,account.select.field0,id]:where[id]",
                count: 60,
            }),
        ]);
    });
});

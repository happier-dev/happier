import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transaction = vi.hoisted(() => vi.fn());
beforeEach(() => vi.stubEnv("HAPPIER_DB_PROVIDER", "sqlite"));
afterEach(() => vi.unstubAllEnvs());
vi.mock("@/storage/db", () => ({ db: { $transaction: transaction } }));

import { inTx, type Tx } from "@/storage/inTx";
import { supersedeQueuedAutomationRunsTx } from "./automationRunSucceeded";

describe("W85 server automation terminal schedule cursor batching cost contract", () => {
    it("batches N terminal schedule cursor reads, updates, and shared workflow summary invalidations", async () => {
        const N = 10;
        const now = new Date("2026-12-11T01:00:00.000Z");
        const scheduledFor = new Date("2026-12-11T00:30:00.000Z");
        const counts = {
            triggerFindFirst: 0,
            triggerFindMany: 0,
            triggerUpdateMany: 0,
            automationFindMany: 0,
        };

        const runs = Array.from({ length: N }, (_, i) => ({
            id: `run-${i}`,
            accountId: "acc-1",
            automationId: `auto-${i % 4}`,
            triggerId: `trig-${i}`,
            occurrenceKey: createHash("sha256").update(`occ-${i}`).digest("base64url"),
            originKind: "automation",
            causeKind: "trigger",
            causeTriggerKind: "schedule",
            causeTriggerRevision: 1,
            causeOccurredAt: scheduledFor,
            causeScheduledFor: scheduledFor,
            causeScheduleTimezone: null,
            causeSourceSessionId: null,
            causeSourceTurnId: null,
            causeSessionLifecycleEvent: null,
            causeOriginRunId: null,
            causeEventId: null,
            causeEventKey: null,
            causeConversationConnectionId: null,
            causeConversationBindingId: null,
            causeConversationMessageId: null,
            causeConversationSenderId: null,
            causeActionId: null,
            causeActionMachineId: null,
            state: "queued",
            scheduledAt: scheduledFor,
            dueAt: scheduledFor,
            claimedAt: null,
            startedAt: null,
            finishedAt: null,
            claimedByMachineId: null,
            claimedByMachineInstallationId: null,
            leaseExpiresAt: null,
            attempt: 0,
            summaryCiphertext: null,
            errorCode: null,
            errorMessage: null,
            producedSessionId: null,
            targetSessionId: null,
            workflowCustodyState: null,
            workflowAcceptedSnapshotEnvelope: "snap-1",
            replyHandoffState: null,
            replyHandoffDueAt: null,
            revision: 1,
            createdAt: scheduledFor,
            updatedAt: scheduledFor,
        }));

        const triggersById = new Map(runs.map((r, i) => [r.triggerId, {
            id: r.triggerId,
            automationId: r.automationId,
            revision: 1,
            enabled: true,
            deletedAt: null,
            scheduleKind: i < 5 ? "once" : "interval",
            scheduleExpr: null,
            everyMs: i < 5 ? null : 600_000,
            timezone: null,
            nextRunAt: scheduledFor,
        }]));

        const mockTx: any = {
            automationRun: {
                findMany: vi.fn(async () => runs),
                updateMany: vi.fn(async () => ({ count: runs.length })),
            },
            automationRunEvent: {
                createMany: vi.fn(async () => ({ count: runs.length })),
            },
            automationTrigger: {
                findFirst: vi.fn(async ({ where }: any) => {
                    counts.triggerFindFirst += 1;
                    const row = triggersById.get(where.id);
                    if (!row) return null;
                    if (row.revision !== where.revision) return null;
                    if (row.nextRunAt?.getTime() !== where.nextRunAt?.getTime()) return null;
                    return row;
                }),
                findMany: vi.fn(async ({ where }: any) => {
                    counts.triggerFindMany += 1;
                    const ids: string[] = where?.id?.in ?? [];
                    return ids.map((id) => triggersById.get(id)).filter(Boolean);
                }),
                updateMany: vi.fn(async ({ where }: any) => {
                    counts.triggerUpdateMany += 1;
                    if (Array.isArray(where?.OR)) return { count: where.OR.length };
                    return { count: 1 };
                }),
            },
            automation: {
                findMany: vi.fn(async () => {
                    counts.automationFindMany += 1;
                    return [];
                }),
            },
            managedMachine: { findMany: vi.fn(async () => []) },
            accountChange: {
                upsert: vi.fn(async () => ({ cursor: 1 })),
                findMany: vi.fn(async () => []),
                deleteMany: vi.fn(async () => ({ count: 0 })),
                createMany: vi.fn(async () => ({ count: 1 })),
            },
            account: {
                findUnique: vi.fn(async () => ({ seq: 1 })),
                findMany: vi.fn(async () => [{ id: "acc-1", seq: 2 }]),
                update: vi.fn(async () => ({ seq: 2 })),
                updateMany: vi.fn(async () => ({ count: 1 })),
            },
            $executeRaw: vi.fn(async () => 0),
            $executeRawUnsafe: vi.fn(async () => 1),
            $queryRaw: vi.fn(async () => [{ id: "acc-1", seq: 2 }]),
            $queryRawUnsafe: vi.fn(async () => [{ id: "acc-1", seq: 2 }]),
        };

        transaction.mockImplementationOnce(async (cb: (tx: Tx) => Promise<unknown>) => cb(mockTx as Tx));
        await inTx(async (tx) => {
            await supersedeQueuedAutomationRunsTx({
                tx,
                accountId: "acc-1",
                triggerId: "trig-0",
                now,
            });
        });

        expect(counts.triggerFindFirst).toBe(0);
        expect(counts.triggerFindMany).toBe(1);
        expect(counts.triggerUpdateMany).toBeLessThanOrEqual(2);
        // One read for the shared Workflow summaries, one for the Machines of the spent one-time schedules;
        // neither grows with the number of schedules.
        expect(counts.automationFindMany).toBe(2);
    });
});

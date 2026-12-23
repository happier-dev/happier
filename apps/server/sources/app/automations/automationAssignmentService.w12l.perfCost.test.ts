import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
    queryRaw: vi.fn(),
    definitionAssignments: vi.fn(),
    runAssignmentsFindMany: vi.fn(),
    runAssignmentsFindFirst: vi.fn(),
    automations: vi.fn(),
    triggers: vi.fn(),
    runGroupBy: vi.fn(),
}));

function readMockRawSql(query: unknown): string {
    if (typeof query === "string") return query;
    if (query && typeof query === "object") {
        const record = query as { sql?: unknown; strings?: readonly string[] };
        if (typeof record.sql === "string") return record.sql;
        if (Array.isArray(record.strings)) return record.strings.join("");
    }
    return "";
}

const recipeParserMocks = vi.hoisted(() => ({
    parseV2: vi.fn(),
}));

vi.mock("@/storage/db", () => ({
    db: {
        $queryRaw: dbMocks.queryRaw,
        automationAssignment: { findMany: dbMocks.definitionAssignments },
        automationRunAssignment: {
            findMany: dbMocks.runAssignmentsFindMany,
            findFirst: dbMocks.runAssignmentsFindFirst,
        },
        automation: { findMany: dbMocks.automations },
        automationTrigger: { findMany: dbMocks.triggers },
        automationRun: { groupBy: dbMocks.runGroupBy },
    },
}));

vi.mock("@happier-dev/protocol/automations/automationWorkflowRecipeV2", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@happier-dev/protocol/automations/automationWorkflowRecipeV2")>();
    return {
        ...actual,
        parseAutomationStoredWorkflowDefinitionRecipeV2: (...args: Parameters<typeof actual.parseAutomationStoredWorkflowDefinitionRecipeV2>) => {
            recipeParserMocks.parseV2(...args);
            return actual.parseAutomationStoredWorkflowDefinitionRecipeV2(...args);
        },
    };
});

import { listDaemonAssignments } from "./automationAssignmentService";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";

describe("W12-L: listDaemonAssignments perf cost contracts", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        dbMocks.queryRaw.mockResolvedValue([]);
        dbMocks.definitionAssignments.mockResolvedValue([]);
        dbMocks.runAssignmentsFindMany.mockResolvedValue([]);
        dbMocks.runAssignmentsFindFirst.mockResolvedValue(null);
        dbMocks.automations.mockResolvedValue([]);
        dbMocks.triggers.mockResolvedValue([]);
        dbMocks.runGroupBy.mockResolvedValue([]);
    });

    it("uses bounded groupBy MIN(dueAt)/MIN(leaseExpiresAt) without nesting runs or unbounded runAssignments.findMany", async () => {
        const now = new Date("2026-12-06T12:00:00.000Z");
        const dueAt = new Date("2026-12-06T12:05:00.000Z");
        const leaseExpiresAt = new Date("2026-12-06T12:03:00.000Z");
        const frozenDueAt = new Date("2026-12-06T12:02:00.000Z");

        const plainV2 = JSON.stringify(
            createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Run" }),
        );
        const encryptedV2 = JSON.stringify({
            v: 2,
            templateVersion: 1,
            workflow: { t: "encrypted", c: "ciphertext-blob" },
            triggerEvidence: null,
        });

        dbMocks.definitionAssignments.mockResolvedValue([
            {
                id: "assign-1",
                machineId: "machine-1",
                enabled: true,
                priority: 1,
                updatedAt: now,
                automation: {
                    id: "auto-plain-v2",
                    name: "Plain V2",
                    enabled: true,
                    targetType: null,
                    templateCiphertext: plainV2,
                    templateVersion: 1,
                    updatedAt: now,
                },
            },
            {
                id: "assign-2",
                machineId: "machine-1",
                enabled: true,
                priority: 0,
                updatedAt: now,
                automation: {
                    id: "auto-encrypted-v2",
                    name: "Encrypted V2",
                    enabled: true,
                    targetType: null,
                    templateCiphertext: encryptedV2,
                    templateVersion: 1,
                    updatedAt: now,
                },
            },
            {
                id: "assign-3",
                machineId: "machine-1",
                enabled: true,
                priority: 0,
                updatedAt: now,
                automation: {
                    id: "auto-legacy",
                    name: "Legacy",
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: JSON.stringify({ ciphertexts: ["legacy"] }),
                    templateVersion: 1,
                    updatedAt: now,
                },
            },
        ]);

        // groupBy call 1: queued MIN(dueAt); call 2: leased MIN(leaseExpiresAt)
        dbMocks.runGroupBy.mockImplementation(async (args: { _min?: { dueAt?: boolean; leaseExpiresAt?: boolean } }) => {
            if (args._min?.dueAt) {
                return [
                    { automationId: "auto-plain-v2", _min: { dueAt } },
                    { automationId: "auto-frozen", _min: { dueAt: frozenDueAt } },
                ];
            }
            if (args._min?.leaseExpiresAt) {
                return [
                    { automationId: "auto-plain-v2", _min: { leaseExpiresAt } },
                ];
            }
            return [];
        });

        dbMocks.automations.mockResolvedValue([
            {
                id: "auto-frozen",
                name: "Frozen",
                enabled: false,
                targetType: null,
                templateCiphertext: encryptedV2,
                templateVersion: 1,
                updatedAt: now,
            },
        ]);
        dbMocks.queryRaw.mockImplementation(async (query: unknown) => (
            readMockRawSql(query).includes("ROW_NUMBER()")
                ? [{
                    machineId: "machine-1",
                    priority: 2,
                    runId: "run-frozen-rep",
                    automationId: "auto-frozen",
                    updatedAt: frozenDueAt,
                }]
                : []
        ));
        dbMocks.triggers.mockResolvedValue([{ automationId: "auto-plain-v2" }]);

        const rows = await listDaemonAssignments({
            accountId: "account-1",
            machineId: "machine-1",
            recipeFeaturePolicy: { workflowsEnabled: true },
        });

        // 1. Zero nested runs select on automationAssignment.findMany
        const activeSelect = dbMocks.definitionAssignments.mock.calls[0]?.[0]?.select?.automation?.select;
        expect(activeSelect).toBeDefined();
        expect(activeSelect).not.toHaveProperty("runs");

        // 2. Zero unbounded automationRunAssignment.findMany or per-frozen findFirst fetch
        expect(dbMocks.runAssignmentsFindMany).not.toHaveBeenCalled();
        expect(dbMocks.runAssignmentsFindFirst).not.toHaveBeenCalled();

        // 3. Uses groupBy for MIN(dueAt) and MIN(leaseExpiresAt)
        expect(dbMocks.runGroupBy).toHaveBeenCalledTimes(2);

        // 4. Zero full Zod parseAutomationStoredWorkflowDefinitionRecipeV2 calls
        expect(recipeParserMocks.parseV2).not.toHaveBeenCalled();

        // 5. Exact semantics for nextClaimAt, executionRecipeVersion, and hasBackupFreshnessTrigger
        const byId = new Map(rows.map((row) => [row.automation.id, row]));
        expect(byId.get("auto-plain-v2")?.nextClaimAt).toEqual(leaseExpiresAt);
        expect(byId.get("auto-plain-v2")?.executionRecipeVersion).toBe(2);
        expect((byId.get("auto-plain-v2") as { hasBackupFreshnessTrigger?: boolean })?.hasBackupFreshnessTrigger).toBe(true);

        expect(byId.get("auto-encrypted-v2")?.nextClaimAt).toBeNull();
        expect(byId.get("auto-encrypted-v2")?.executionRecipeVersion).toBe(2);
        expect((byId.get("auto-encrypted-v2") as { hasBackupFreshnessTrigger?: boolean })?.hasBackupFreshnessTrigger).toBe(false);

        expect(byId.get("auto-legacy")?.nextClaimAt).toBeNull();
        expect(byId.get("auto-legacy")?.executionRecipeVersion).toBeNull();
        expect((byId.get("auto-legacy") as { hasBackupFreshnessTrigger?: boolean })?.hasBackupFreshnessTrigger).toBe(false);

        expect(byId.get("auto-frozen")?.nextClaimAt).toEqual(frozenDueAt);
        expect(byId.get("auto-frozen")?.executionRecipeVersion).toBe(2);
        expect((byId.get("auto-frozen") as { hasBackupFreshnessTrigger?: boolean })?.hasBackupFreshnessTrigger).toBe(false);
    });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
    queryRaw: vi.fn(),
    definitionAssignments: vi.fn(),
    runAssignments: vi.fn(),
    runAssignmentFirst: vi.fn(),
    automations: vi.fn(),
    triggers: vi.fn(),
    latestScheduledOccurrences: vi.fn(),
    scheduledRuns: vi.fn(),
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

vi.mock("@/storage/db", () => ({
    db: {
        $queryRaw: dbMocks.queryRaw,
        automationAssignment: { findMany: dbMocks.definitionAssignments },
        automationRunAssignment: { findMany: dbMocks.runAssignments, findFirst: dbMocks.runAssignmentFirst },
        automation: { findMany: dbMocks.automations },
        automationTrigger: { findMany: dbMocks.triggers },
        automationRun: { groupBy: dbMocks.latestScheduledOccurrences, findMany: dbMocks.scheduledRuns },
    },
}));

import {
    assertAutomationAssignmentLiveness,
    listDaemonAssignments,
} from "./automationAssignmentService";
import { AutomationValidationError } from "./automationValidation";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";

describe("listDaemonAssignments", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        dbMocks.queryRaw.mockResolvedValue([]);
        dbMocks.definitionAssignments.mockResolvedValue([]);
        dbMocks.runAssignments.mockResolvedValue([]);
        dbMocks.runAssignmentFirst.mockResolvedValue(null);
        dbMocks.automations.mockResolvedValue([]);
        dbMocks.triggers.mockResolvedValue([]);
        dbMocks.latestScheduledOccurrences.mockResolvedValue([]);
        dbMocks.scheduledRuns.mockResolvedValue([]);
    });

    it.each(["workflow", "unclassified"] as const)("projects the canonical %s recipe version on both active and frozen assignment inventory", async (kind) => {
        const now = new Date("2026-08-10T12:01:00.000Z");
        const automation = { id: "automation-current", name: "Current", enabled: true, targetType: null,
            templateCiphertext: kind === "workflow" ? JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Work" })) : "{}",
            templateVersion: 1, lastRunAt: null, updatedAt: now, triggers: [], runs: [] };
        dbMocks.definitionAssignments.mockResolvedValue([{ id: "assignment-current", machineId: "machine-1", enabled: true, priority: 0, updatedAt: now, automation }]);
        dbMocks.latestScheduledOccurrences.mockImplementation(async (args: { _min?: { dueAt?: boolean } }) => (
            args._min?.dueAt ? [{ automationId: "automation-frozen", _min: { dueAt: now } }] : []
        ));
        dbMocks.queryRaw.mockImplementation(async (query: unknown) => (
            readMockRawSql(query).includes("ROW_NUMBER()")
                ? [{ machineId: "machine-1", priority: 0, runId: "run-frozen", automationId: "automation-frozen", updatedAt: now }]
                : []
        ));
        dbMocks.automations.mockResolvedValue([{ ...automation, id: "automation-frozen", enabled: false }]);
        const rows = await listDaemonAssignments({ accountId: "account-1", machineId: "machine-1",
            recipeFeaturePolicy: { workflowsEnabled: true } });
        expect(rows).toHaveLength(2);
        expect(rows.map(row => row.executionRecipeVersion)).toEqual([kind === "workflow" ? 2 : null, kind === "workflow" ? 2 : null]);
    });

    it("loads each frozen Run's Automation projection once without nesting its complete open-Run set", async () => {
        const dueAt = new Date("2026-08-10T12:01:00.000Z");
        dbMocks.latestScheduledOccurrences.mockImplementation(async (args: { _min?: { dueAt?: boolean } }) => (
            args._min?.dueAt ? [{ automationId: "automation-1", _min: { dueAt } }] : []
        ));
        dbMocks.queryRaw.mockImplementation(async (query: unknown) => (
            readMockRawSql(query).includes("ROW_NUMBER()")
                ? [{
                    machineId: "machine-1",
                    priority: 2,
                    runId: "run-1",
                    automationId: "automation-1",
                    updatedAt: dueAt,
                }]
                : []
        ));
        dbMocks.automations.mockResolvedValue([{
            id: "automation-1",
            accountId: "account-1",
            name: "Frozen assignment",
            description: null,
            enabled: false,
            targetType: "new_session",
            templateCiphertext: "{}",
            templateVersion: 1,
            lastRunAt: null,
            createdAt: dueAt,
            updatedAt: dueAt,
            assignments: [],
            triggers: [],
        }]);

        await expect(listDaemonAssignments({
            accountId: "account-1",
            machineId: "machine-1",
            recipeFeaturePolicy: { workflowsEnabled: true },
        })).resolves.toEqual([
            expect.objectContaining({
                automation: expect.objectContaining({ id: "automation-1" }),
                nextClaimAt: dueAt,
            }),
        ]);

        const representativeQueries = dbMocks.queryRaw.mock.calls
            .map(([query]) => readMockRawSql(query))
            .filter((sql) => sql.includes("ROW_NUMBER()"));
        expect(representativeQueries).toHaveLength(1);
        expect(representativeQueries[0]).toContain("automationId");
        expect(dbMocks.runAssignmentFirst).not.toHaveBeenCalled();
        expect(dbMocks.runAssignments).not.toHaveBeenCalled();
        expect(dbMocks.automations).toHaveBeenCalledTimes(1);
        expect(dbMocks.automations).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: { in: ["automation-1"] }, accountId: "account-1" },
        }));

    });

    it("R2-BE-6: omits unused AutomationTrigger joins from both active and frozen daemon assignment queries", async () => {
        const dueAt = new Date("2026-08-10T12:01:00.000Z");
        dbMocks.definitionAssignments.mockResolvedValue([{
            id: "assignment-1",
            machineId: "machine-1",
            enabled: true,
            priority: 0,
            updatedAt: dueAt,
            automation: {
                id: "automation-active",
                name: "Active",
                enabled: true,
                targetType: null,
                templateCiphertext: "{}",
                templateVersion: 1,
                updatedAt: dueAt,
                runs: [],
            },
        }]);
        dbMocks.latestScheduledOccurrences.mockImplementation(async (args: { _min?: { dueAt?: boolean } }) => (
            args._min?.dueAt ? [{ automationId: "automation-frozen", _min: { dueAt } }] : []
        ));
        dbMocks.queryRaw.mockImplementation(async (query: unknown) => (
            readMockRawSql(query).includes("ROW_NUMBER()")
                ? [{
                    machineId: "machine-1",
                    priority: 0,
                    runId: "run-frozen",
                    automationId: "automation-frozen",
                    updatedAt: dueAt,
                }]
                : []
        ));
        dbMocks.automations.mockResolvedValue([{
            id: "automation-frozen",
            name: "Frozen",
            enabled: false,
            targetType: null,
            templateCiphertext: "{}",
            templateVersion: 1,
            updatedAt: dueAt,
        }]);

        const rows = await listDaemonAssignments({
            accountId: "account-1",
            machineId: "machine-1",
            recipeFeaturePolicy: { workflowsEnabled: true },
        });
        expect(rows).toHaveLength(2);

        const activeSelect = dbMocks.definitionAssignments.mock.calls[0]?.[0]?.select?.automation?.select;
        const frozenSelect = dbMocks.automations.mock.calls[0]?.[0]?.select;
        expect(activeSelect).toBeDefined();
        expect(activeSelect).not.toHaveProperty("triggers");
        expect(frozenSelect).toBeDefined();
        expect(frozenSelect).not.toHaveProperty("triggers");
    });
});

describe("assertAutomationAssignmentLiveness", () => {
    it("requires an enabled Automation to own at least one enabled assignment", () => {
        expect(() => assertAutomationAssignmentLiveness({
            enabled: true,
            assignments: [],
        })).toThrow(/^automation_assignment_required$/);
        expect(() => assertAutomationAssignmentLiveness({
            enabled: true,
            assignments: [{ machineId: "m1", enabled: false }],
        })).toThrow(/^automation_assignment_required$/);
    });

    it("accepts enabled Automation with an enabled assignment and disabled drafts with none", () => {
        expect(() => assertAutomationAssignmentLiveness({
            enabled: true,
            assignments: [
                { machineId: "m1", enabled: false },
                { machineId: "m2", enabled: true },
            ],
        })).not.toThrow();
        expect(() => assertAutomationAssignmentLiveness({
            enabled: false,
            assignments: [],
        })).not.toThrow();
        // Assignment enablement defaults to enabled, matching persistence.
        expect(() => assertAutomationAssignmentLiveness({
            enabled: true,
            assignments: [{ machineId: "m1" }],
        })).not.toThrow();
    });

    it("dedupes repeated machineIds before counting enabled assignments", () => {
        expect(() => assertAutomationAssignmentLiveness({
            enabled: true,
            assignments: [
                { machineId: "m1", enabled: true },
                // Persistence keeps the last entry per machineId, so the
                // disabled repeat must win the dedupe decision.
                { machineId: "m1", enabled: false },
            ],
        })).toThrow(AutomationValidationError);
        expect(() => assertAutomationAssignmentLiveness({
            enabled: true,
            assignments: [
                { machineId: "m1", enabled: false },
                { machineId: "m1", enabled: true },
            ],
        })).not.toThrow();
    });
});

import { describe, expect, it, vi } from "vitest";
import {
    AutomationV3ClearRunHistoryResponseSchema,
    AutomationV3SettingsSchema,
    AutomationV3SettingsUpdateRequestSchema,
    AutomationV3WorkerHeartbeatRequestSchema,
    AutomationV3WorkerHeartbeatResponseSchema,
} from "@happier-dev/protocol/automations/automationApiV3";

import { createRouteTestBuilder } from "../../testkit/routeTestBuilder";
import { registerAutomationV3Routes } from "./registerAutomationV3Routes";

const mocks = vi.hoisted(() => ({
    updateAutomationSettings: vi.fn(),
    getAutomationSettings: vi.fn(),
    clearAutomationRunHistory: vi.fn(),
    heartbeatAutomationRun: vi.fn(),
    resolveAutomationRunWorkerPublisher: vi.fn(),
}));

vi.mock("@/app/automations/automationSettingsService", () => ({
    getAutomationSettings: mocks.getAutomationSettings,
    updateAutomationSettings: mocks.updateAutomationSettings,
}));
vi.mock("@/app/automations/automationCrudService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/automations/automationCrudService")>();
    return {
        ...actual,
        clearAutomationRunHistory: mocks.clearAutomationRunHistory,
    };
});
vi.mock("@/app/automations/automationClaimService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/automations/automationClaimService")>();
    return {
        ...actual,
        heartbeatAutomationRun: mocks.heartbeatAutomationRun,
    };
});
vi.mock("@/app/api/routes/automations/automationWorkerPublisher", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/api/routes/automations/automationWorkerPublisher")>();
    return {
        ...actual,
        resolveAutomationRunWorkerPublisher: mocks.resolveAutomationRunWorkerPublisher,
    };
});

describe("registerAutomationV3Routes Zod parse cost contract (R2-BE-8)", () => {
    it("does not redundantly re-parse Fastify-validated request bodies or server-constructed response DTOs", async () => {
        const settingsReqSpy = vi.spyOn(AutomationV3SettingsUpdateRequestSchema, "parse");
        const settingsResSpy = vi.spyOn(AutomationV3SettingsSchema, "parse");
        const clearResSpy = vi.spyOn(AutomationV3ClearRunHistoryResponseSchema, "parse");
        const heartbeatReqSpy = vi.spyOn(AutomationV3WorkerHeartbeatRequestSchema, "parse");
        const heartbeatResSpy = vi.spyOn(AutomationV3WorkerHeartbeatResponseSchema, "parse");

        try {
            mocks.updateAutomationSettings.mockResolvedValueOnce({
                maxActiveRunsPerMachine: 3,
                runRetention: "thirtyDays",
            });
            const settingsRoute = createRouteTestBuilder({
                method: "PUT",
                path: "/v3/automations/settings",
                defaultRequest: { authAuthority: "present_user", authTokenKind: "account" },
                registerRoutes(app) {
                    registerAutomationV3Routes(app as any);
                },
            });
            const settingsOut = await settingsRoute.invoke({
                userId: "account-1",
                body: { maxActiveRunsPerMachine: 3, runRetention: "thirtyDays" },
            });
            expect(settingsOut.response).toEqual({
                maxActiveRunsPerMachine: 3,
                runRetention: "thirtyDays",
            });

            mocks.clearAutomationRunHistory.mockResolvedValueOnce({ status: "ok", clearedRuns: 5 });
            const clearRoute = createRouteTestBuilder({
                method: "POST",
                path: "/v3/automations/:id/runs/clear-history",
                defaultRequest: { authAuthority: "present_user", authTokenKind: "account" },
                registerRoutes(app) {
                    registerAutomationV3Routes(app as any);
                },
            });
            const clearOut = await clearRoute.invoke({
                userId: "account-1",
                params: { id: "automation-1" },
            });
            expect(clearOut.response).toEqual({ clearedRuns: 5 });

            mocks.resolveAutomationRunWorkerPublisher.mockResolvedValueOnce({ kind: "publisherProof" });
            mocks.heartbeatAutomationRun.mockResolvedValueOnce({
                ok: true,
                leaseExpiresAt: new Date(1_700_000_000_000),
            });
            const heartbeatRoute = createRouteTestBuilder({
                method: "POST",
                path: "/v3/automations/runs/:runId/heartbeat",
                registerRoutes(app) {
                    registerAutomationV3Routes(app as any);
                },
            });
            const heartbeatOut = await heartbeatRoute.invoke({
                userId: "account-1",
                params: { runId: "run-1" },
                body: { machineId: "machine-1", attempt: 1, leaseDurationMs: 30_000 },
            });
            expect(heartbeatOut.reply.send).toHaveBeenCalledWith({
                ok: true,
                leaseExpiresAt: 1_700_000_000_000,
            });

            expect(settingsReqSpy).toHaveBeenCalledTimes(0);
            expect(settingsResSpy).toHaveBeenCalledTimes(0);
            expect(clearResSpy).toHaveBeenCalledTimes(0);
            expect(heartbeatReqSpy).toHaveBeenCalledTimes(0);
            expect(heartbeatResSpy).toHaveBeenCalledTimes(0);
        } finally {
            settingsReqSpy.mockRestore();
            settingsResSpy.mockRestore();
            clearResSpy.mockRestore();
            heartbeatReqSpy.mockRestore();
            heartbeatResSpy.mockRestore();
        }
    });
});

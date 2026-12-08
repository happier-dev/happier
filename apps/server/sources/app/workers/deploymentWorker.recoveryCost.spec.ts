import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDbMocks, installDbModuleMock } from "@/app/api/testkit/dbMocks";

const { recoverStaleHostedDeploymentInTx } = vi.hoisted(() => ({
    recoverStaleHostedDeploymentInTx: vi.fn(),
}));

const dbMocks = createDbMocks({
    deployment: ["findFirst", "findMany"],
} as const);
installDbModuleMock({ db: dbMocks.db });

vi.mock("@/storage/prisma", () => ({
    getActivePrismaRuntime: () => ({ DbNull: Symbol.for("DbNull") }),
}));
vi.mock("@/storage/inTx", () => ({
    inTx: async <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
    inReadSnapshot: async <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
}));
vi.mock("@/app/deployments/deploymentService", () => ({
    claimHostedDeploymentInTx: vi.fn().mockResolvedValue(null),
    isHostedDeploymentExecutionActiveInTx: vi.fn().mockResolvedValue(true),
    recoverStaleHostedDeploymentInTx,
    settleHostedDeploymentInTx: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/app/deployments/deploymentEnvironmentService", () => ({
    deploymentWriteIsolationLevel: () => "ReadCommitted",
}));
vi.mock("./homeWorkerWake", () => ({
    subscribeHomeWorkerWake: () => () => {},
}));
vi.mock("./hostedWorkerExecution", () => ({
    runHostedApiDeployment: vi.fn(),
}));
vi.mock("@/utils/logging/log", () => ({ warn: vi.fn(), log: vi.fn() }));

const { startDeploymentWorker, HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE } = await import("./deploymentWorker");

describe("deploymentWorker recovery cost contract", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
        dbMocks.reset();
        recoverStaleHostedDeploymentInTx.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("queries only stale running deployments with bounded take and reads at most 1 next-deadline row instead of all running rows", async () => {
        const staleRunningAfterMs = 5 * 60_000;
        const expectedCutoff = new Date(Date.now() - staleRunningAfterMs);
        const nextStartedAt = new Date(Date.now() - 60_000);

        // 1st findFirst: queued deployment check -> none
        // 2nd findFirst: next non-stale running deployment deadline -> 1 row
        dbMocks.db.deployment.findFirst
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ startedAt: nextStartedAt });
        // Stale running query -> none
        dbMocks.db.deployment.findMany.mockResolvedValueOnce([]);

        const worker = startDeploymentWorker({ staleRunningAfterMs });
        await worker.settled();
        await worker.stop();

        expect(dbMocks.db.deployment.findMany).toHaveBeenCalledTimes(1);
        expect(dbMocks.db.deployment.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                state: "running",
                startedAt: { lte: expectedCutoff },
            }),
            orderBy: [{ startedAt: "asc" }, { id: "asc" }],
            take: HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE,
        }));
        expect(dbMocks.db.deployment.findFirst).toHaveBeenCalledTimes(2);
        expect(dbMocks.db.deployment.findFirst).toHaveBeenNthCalledWith(2, expect.objectContaining({
            where: expect.objectContaining({
                state: "running",
                startedAt: { gt: expectedCutoff },
            }),
            orderBy: [{ startedAt: "asc" }, { id: "asc" }],
            select: { startedAt: true },
        }));
        expect(recoverStaleHostedDeploymentInTx).not.toHaveBeenCalled();
    });
});

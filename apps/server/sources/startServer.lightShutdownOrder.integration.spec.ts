import { createWakeSubscriberConnection } from "@/testkit/wakeSubscriberConnection";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createStartServerDbMocks,
    installStartServerDbModuleMock,
} from "@/testkit/startServerMocks";
import { createStartServerHarness } from "@/testkit/startServerHarness";

const callOrder: string[] = [];

const dbDisconnect = vi.fn(async () => {
    callOrder.push("db.$disconnect");
});

const shutdownDbPglite = vi.fn(async () => {
    callOrder.push("shutdownDbPglite");
});
const startServerDbMocks = createStartServerDbMocks({
    getDbProviderFromEnv: () => "pglite",
});
/** The deployment worker's one candidate read per pass. */
const readDeployments = vi.fn(async () => []);
Object.assign(startServerDbMocks.module.db, { deployment: { findFirst: async () => null, findMany: readDeployments } });

async function expectDeploymentPassPerWake(publishWake: () => void) {
    await vi.waitFor(() => expect(readDeployments).toHaveBeenCalled(), { timeout: 15_000 });
    readDeployments.mockClear();
    publishWake();
    await vi.waitFor(() => expect(readDeployments).toHaveBeenCalled(), { timeout: 15_000 });
}
startServerDbMocks.dbDisconnect.mockImplementation(dbDisconnect);
startServerDbMocks.shutdownDbPglite.mockImplementation(shutdownDbPglite);

installStartServerDbModuleMock(startServerDbMocks);
vi.doMock("@/storage/prisma", async () => {
    const actual = await vi.importActual<typeof import("@/storage/prisma")>("@/storage/prisma");
    return {
        ...actual,
        withSqliteReadSnapshot: startServerDbMocks.readSnapshot,
        getActivePrismaRuntime: () => actual.prismaRuntime,
    };
});


vi.mock("@/storage/redis/redis", () => ({
    getRedisClient: () => ({
        ping: async () => "PONG",
        publish: async () => 1,
        duplicate: () => createWakeSubscriberConnection(),
    }),
}));

async function withStartedServer(check: () => void | Promise<void>) {
    const { startServer } = await import("./startServer");
    const { initiateShutdown } = await import("@/utils/process/shutdown");
    const { log } = await import("@/utils/logging/log");
    const running = startServer("light");
    try {
        await Promise.race([running, vi.waitFor(() => expect(log).toHaveBeenCalledWith("Ready"), { timeout: 15_000 })]);
        await check();
    } finally {
        await initiateShutdown("test");
        await running;
    }
}

describe("startServer light shutdown ordering", () => {
    const startServerHarness = createStartServerHarness();

    beforeEach(() => {
        startServerDbMocks.reset();
        startServerDbMocks.dbDisconnect.mockImplementation(dbDisconnect);
        startServerDbMocks.shutdownDbPglite.mockImplementation(shutdownDbPglite);
        startServerHarness.reset();
    });

    afterEach(() => {
        startServerHarness.restore();
    });

    it("disconnects Prisma before stopping pglite", async () => {
        callOrder.length = 0;
        startServerHarness.prepareImport({
            SERVER_ROLE: "all",
            HAPPIER_WORKER_ROLES: undefined,
            REDIS_URL: undefined,
        });

        await withStartedServer(() => {});

        expect(callOrder).toEqual(["db.$disconnect", "shutdownDbPglite"]);
    });

    it.each(["api", "all", "worker"] as const)("consumes hosted deployment wakeups only in worker-capable role %s", async (role) => {
        startServerHarness.prepareImport({
            SERVER_ROLE: role,
            HAPPIER_WORKER_ROLES: undefined,
            REDIS_URL: role === "worker" ? "redis://localhost:6379" : undefined,
            HAPPIER_SOCKET_ADAPTER: role === "worker" ? "redis-streams" : undefined,
        });
        const { publishHomeWorkerWake } = await import("@/app/workers/homeWorkerWake");
        await withStartedServer(async () => {
            if (role !== "api") await expectDeploymentPassPerWake(() => publishHomeWorkerWake("deployment"));
            else expect(readDeployments).not.toHaveBeenCalled();
        });
        readDeployments.mockClear();
        publishHomeWorkerWake("deployment");
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(readDeployments).not.toHaveBeenCalled();
    });

    it.each([
        ["worker", "deployment"],
        ["all", "deployment_worker"],
    ] as const)("starts only the selected deployment worker in %s mode (%s)", async (role, roles) => {
        startServerHarness.prepareImport({
            SERVER_ROLE: role,
            HAPPIER_WORKER_ROLES: roles,
            HAPPIER_HOME_MONITOR_WORKER_ENABLED: "true",
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            REDIS_URL: "redis://localhost:6379",
            HAPPIER_SOCKET_ADAPTER: "redis-streams",
        });
        const findScheduledMonitor = vi.fn(async () => null);
        Object.assign(startServerDbMocks.module.db, {
            automationTrigger: { findFirst: findScheduledMonitor },
        });
        const { startApi } = await import("@/app/api/api");
        const { shouldConsumePresenceFromRedis } = await import("@/app/presence/presenceMode");
        const { startPresenceRedisWorker } = await import("@/app/presence/presenceRedisQueue");
        const { startRetentionWorker } = await import("@/app/retention/runtime/startRetentionWorker");
        const { publishHomeWorkerWake } = await import("@/app/workers/homeWorkerWake");
        vi.mocked(shouldConsumePresenceFromRedis).mockReturnValueOnce(true);

        await withStartedServer(async () => {
            await expectDeploymentPassPerWake(() => publishHomeWorkerWake("deployment"));
            expect(findScheduledMonitor).not.toHaveBeenCalled();
            expect(startPresenceRedisWorker).not.toHaveBeenCalled();
            expect(startRetentionWorker).not.toHaveBeenCalled();
            expect(startApi).toHaveBeenCalledTimes(role === "all" ? 1 : 0);
        });

        readDeployments.mockClear();
        publishHomeWorkerWake("deployment");
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(readDeployments).not.toHaveBeenCalled();
        expect(dbDisconnect).toHaveBeenCalledTimes(1);
        expect(shutdownDbPglite).toHaveBeenCalledTimes(1);
    });
});

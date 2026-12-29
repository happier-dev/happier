import { EventEmitter } from "node:events";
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


const redisPublish = vi.hoisted(() => vi.fn());
const redisPing = vi.hoisted(() => vi.fn());
const duplicateWakeConnection = vi.hoisted(() => vi.fn());

vi.mock("@/storage/redis/redis", () => {
    const client = Object.assign(new EventEmitter(), {
        status: "ready",
        ping: redisPing,
        publish: redisPublish,
        options: { retryStrategy: () => 50 },
        duplicate: () => duplicateWakeConnection(),
    });
    return { getRedisClient: () => client };
});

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
        redisPublish.mockReset().mockResolvedValue(1);
        redisPing.mockReset().mockResolvedValue("PONG");
        readDeployments.mockClear();
        Object.assign(startServerDbMocks.module.db, { $queryRaw: async () => [] });
        duplicateWakeConnection.mockReset().mockImplementation(createWakeSubscriberConnection);
    });

    afterEach(() => {
        startServerHarness.restore();
    });

    it("starts durable Voice work before Redis acknowledges the due-work subscription", async () => {
        startServerHarness.prepareImport({
            SERVER_ROLE: "worker",
            HAPPIER_WORKER_ROLES: "runtime",
            REDIS_URL: "redis://localhost:6379",
            HAPPIER_SOCKET_ADAPTER: "redis-streams",
            VOICE_BRIDGE_INTERNAL_PORT: undefined,
        });
        const acknowledgement = Promise.withResolvers<number>();
        const subscribe = vi.fn((_channel: string) => acknowledgement.promise);
        duplicateWakeConnection.mockReturnValueOnce(Object.assign(new EventEmitter(), {
            status: "ready",
            subscribe,
            disconnect() {},
        }));
        const readVoiceLeases = vi.fn(async () => []);
        Object.assign(startServerDbMocks.module.db, {
            voiceSessionLease: { findMany: readVoiceLeases },
            $queryRaw: async () => [{ remainingCount: 0 }],
        });

        await withStartedServer(async () => {
            expect(subscribe).toHaveBeenCalledWith(expect.stringMatching(/#due-work$/));
            await vi.waitFor(() => expect(readVoiceLeases).toHaveBeenCalledTimes(2));
            acknowledgement.resolve(1);
            await vi.waitFor(() => expect(readVoiceLeases).toHaveBeenCalledTimes(4));
        });
    });

    it("recovers a deployment when only the admitting API restarts after losing its wake", async () => {
        const cluster = { REDIS_URL: "redis://localhost:6379", HAPPIER_SOCKET_ADAPTER: "redis-streams" };
        startServerHarness.prepareImport({ ...cluster, SERVER_ROLE: "worker", HAPPIER_WORKER_ROLES: "deployment" });
        const subscriber = createWakeSubscriberConnection();
        duplicateWakeConnection.mockReturnValueOnce(subscriber);

        await withStartedServer(async () => {
            await vi.waitFor(() => expect(readDeployments).toHaveBeenCalled());
            await new Promise<void>(resolve => setImmediate(resolve));
            startServerHarness.prepareImport({ ...cluster, SERVER_ROLE: "api", HAPPIER_WORKER_ROLES: undefined });
            await withStartedServer(async () => {
                redisPublish.mockClear().mockImplementation(async (channel: string, payload: string) => {
                    if (channel === "happier:home-deployments:changed" && payload.includes("committed-deployment")) {
                        throw new Error("Redis rejected PUBLISH");
                    }
                    return 1;
                });
                const { publishHomeWorkerWake } = await import("@/app/workers/homeWorkerWake");
                publishHomeWorkerWake("deployment", "committed-deployment");
                await vi.waitFor(() => expect(redisPublish).toHaveBeenCalledWith(
                    "happier:home-deployments:changed", expect.stringContaining("committed-deployment")));
            });
            expect(redisPublish.mock.calls.filter(([channel, payload]) =>
                String(channel).includes("home-deployments") && String(payload).includes("committed-deployment")).length)
                .toBeGreaterThanOrEqual(2);
            expect(readDeployments).not.toHaveBeenCalled();

            startServerHarness.prepareImport({ ...cluster, SERVER_ROLE: "api", HAPPIER_WORKER_ROLES: undefined });
            redisPublish.mockClear().mockImplementation(async (channel: string, payload: string) => {
                if (channel === "happier:home-deployments:changed") subscriber.emit("message", channel, payload);
                return 1;
            });
            await withStartedServer(async () => {
                await vi.waitFor(() => expect(readDeployments).toHaveBeenCalledTimes(1));
                await vi.waitFor(() => expect(redisPublish).toHaveBeenCalledTimes(7));
                expect(redisPublish.mock.calls.map(([channel]) => channel)).toEqual(expect.arrayContaining([
                    expect.stringMatching(/#due-work$/),
                    "happier:hosted-preset:wake",
                    "happier:home-deployments:changed",
                    "happier:home-growth:changed",
                    "happier:home-monitor:changed",
                    "happier:home-billing-grants:changed",
                    "happier:home-discord:bindings-changed",
                ]));
            });
        });
    });

    it("reads durable deployment work even when Redis is unavailable at worker startup", async () => {
        startServerHarness.prepareImport({
            SERVER_ROLE: "worker",
            HAPPIER_WORKER_ROLES: "deployment",
            REDIS_URL: "redis://localhost:6379",
            HAPPIER_SOCKET_ADAPTER: "redis-streams",
        });
        redisPing.mockRejectedValue(new Error("Redis is unavailable"));
        const subscriber = Object.assign(new EventEmitter(), {
            status: "connecting",
            subscribe: vi.fn(async (_channel: string) => 1),
            disconnect() {},
        });
        duplicateWakeConnection.mockReturnValueOnce(subscriber);

        await withStartedServer(async () => {
            await vi.waitFor(() => expect(readDeployments).toHaveBeenCalledTimes(1));
            expect(subscriber.subscribe).not.toHaveBeenCalled();
            subscriber.status = "ready";
            subscriber.emit("ready");
            await vi.waitFor(() => expect(readDeployments).toHaveBeenCalledTimes(2));
        });
    });

    it("reads persisted presence once the Redis presence reader has its cursor", async () => {
        startServerHarness.prepareImport({
            SERVER_ROLE: "worker",
            HAPPIER_WORKER_ROLES: "connection",
            REDIS_URL: "redis://localhost:6379",
            HAPPIER_SOCKET_ADAPTER: "redis-streams",
        });
        const { shouldConsumePresenceFromRedis } = await import("@/app/presence/presenceMode");
        const { startPresenceRedisWorker } = await import("@/app/presence/presenceRedisQueue");
        const cursor = Promise.withResolvers<void>();
        vi.mocked(shouldConsumePresenceFromRedis).mockReturnValueOnce(true);
        vi.mocked(startPresenceRedisWorker).mockReturnValueOnce({ ready: cursor.promise, stop: async () => {} });
        const readActiveSessions = vi.fn(async () => null);
        Object.assign(startServerDbMocks.module.db, { session: { findFirst: readActiveSessions } });

        await withStartedServer(async () => {
            expect(readActiveSessions).not.toHaveBeenCalled();
            cursor.resolve();
            await vi.waitFor(() => expect(readActiveSessions).toHaveBeenCalled(), { timeout: 15_000 });
        });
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

import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { performance, type monitorEventLoopDelay } from "node:perf_hooks";
import Fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { Server as SocketServer } from "socket.io";
import { io as connectSocket } from "socket.io-client";

import type { Fastify as HappierFastify } from "@/app/api/types";

vi.mock("@/utils/logging/log", () => ({ log: vi.fn() }));

const monitors = vi.hoisted(() => [] as ReturnType<typeof monitorEventLoopDelay>[]);

// Observe the native sampling boundary; the histogram and GC observer stay real.
vi.mock("node:perf_hooks", async (importOriginal) => {
    const native = await importOriginal<typeof import("node:perf_hooks")>();
    return {
        ...native,
        monitorEventLoopDelay: (options: Parameters<typeof monitorEventLoopDelay>[0]) => {
            const monitor = native.monitorEventLoopDelay(options);
            monitors.push(monitor);
            return monitor;
        },
    };
});

afterEach(async () => {
    const { initiateShutdown } = await import("@/utils/process/shutdown");
    await initiateShutdown("runtime-metrics-exporter-test");
    monitors.length = 0;
    vi.unstubAllEnvs();
    vi.resetModules();
});

describe("runtime metric sampling demand", () => {
    it("installs zero event-loop sampling timers at idle when the exporter is disabled", async () => {
        vi.stubEnv("METRICS_ENABLED", "false");
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        try {
            await import("./runtimeMetrics");
            expect(monitors).toHaveLength(0);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            const { initiateShutdown } = await import("@/utils/process/shutdown");
            await initiateShutdown("runtime-metrics-idle-test");
            vi.useRealTimers();
        }
    });

    it("samples an in-flight HTTP request without enabling the exporter or its histogram", async () => {
        vi.stubEnv("METRICS_ENABLED", "false");
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
        try {
            const { enableMonitoring } = await import("@/app/api/utils/enableMonitoring");
            enableMonitoring(app);
            let timersDuringRequest: number | undefined;
            app.get("/diagnostic", async () => {
                timersDuringRequest = vi.getTimerCount();
                return { ok: true };
            });

            expect((await app.inject("/diagnostic")).statusCode).toBe(200);
            expect(timersDuringRequest).toBe(1);
            expect(vi.getTimerCount()).toBe(0);
            expect(monitors).toHaveLength(0);
        } finally {
            await app.close();
            const { initiateShutdown } = await import("@/utils/process/shutdown");
            await initiateShutdown("runtime-metrics-disabled-request-test");
            vi.useRealTimers();
        }
    });

    it.each([650, 0])("reports a %ims stall with only the in-flight route template", async (blockMs) => {
        vi.stubEnv("METRICS_ENABLED", "false");
        const { enableMonitoring } = await import("@/app/api/utils/enableMonitoring");
        const { log } = await import("@/utils/logging/log");
        vi.mocked(log).mockClear();
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;

        try {
            enableMonitoring(app);
            app.get("/diagnostic/:id", async () => {
                if (blockMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, blockMs);
                return { ok: true };
            });
            await app.ready();
            await new Promise(resolve => setTimeout(resolve, 40));
            const startedAt = Date.now();
            expect((await app.inject("/diagnostic/private-id?token=private-token")).statusCode).toBe(200);
            await new Promise(resolve => setTimeout(resolve, 40));

            const warnings = vi.mocked(log).mock.calls.filter(([entry, message]) =>
                entry?.module === "runtime-metrics" && entry.level === "warn"
                // Its own warning, on a computer where the native allocator is not built.
                && message !== "Native allocator release unavailable");
            if (blockMs) {
                expect(warnings).toEqual([[
                    {
                        module: "runtime-metrics",
                        level: "warn",
                        durationMs: expect.any(Number),
                        cpuMs: expect.any(Number),
                        mainCpuMs: expect.any(Number),
                        httpRoutes: [{ route: "/diagnostic/:id", startedAtMs: expect.any(Number) }],
                        socketEvents: [],
                    },
                    "Long event-loop block",
                ]]);
                expect(warnings[0]![0].durationMs).toBeGreaterThan(500);
                expect(warnings[0]![0].httpRoutes[0].startedAtMs).toBeGreaterThanOrEqual(startedAt);
            } else {
                expect(warnings).toEqual([]);
            }
        } finally {
            await app.close();
        }
    });

    it.each([
        { stall: "waiting", usedCpuMs: 20 },
        { stall: "working", usedCpuMs: 640 },
    ])("reports the processor time a $stall stall used beside its length", async ({ usedCpuMs }) => {
        vi.stubEnv("METRICS_ENABLED", "false");
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        let monotonicMs = 0;
        let cpuMs = 9_000;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => monotonicMs);
        const threadClock = vi.spyOn(process, "threadCpuUsage").mockImplementation(
            (since) => ({ user: cpuMs * 400 - (since?.user ?? 0), system: cpuMs * 100 - (since?.system ?? 0) }),
        );
        const cpuClock = vi.spyOn(process, "cpuUsage").mockImplementation(
            (since) => ({ user: cpuMs * 750 - (since?.user ?? 0), system: cpuMs * 250 - (since?.system ?? 0) }),
        );
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
        try {
            const { enableMonitoring } = await import("@/app/api/utils/enableMonitoring");
            const { log } = await import("@/utils/logging/log");
            vi.mocked(log).mockClear();
            enableMonitoring(app);
            app.get("/stall", async () => {
                // Work before the last sample is not part of the stall.
                cpuMs += 300;
                monotonicMs += 20;
                vi.advanceTimersByTime(20);
                cpuMs += usedCpuMs;
                monotonicMs += 650;
                return { ok: true };
            });
            await app.ready();
            expect((await app.inject("/stall")).statusCode).toBe(200);

            const warnings = vi.mocked(log).mock.calls.filter(([, message]) => message === "Long event-loop block");
            expect(warnings).toEqual([[
                expect.objectContaining({ durationMs: 650, cpuMs: usedCpuMs, mainCpuMs: usedCpuMs / 2 }),
                "Long event-loop block",
            ]]);
        } finally {
            await app.close();
            clock.mockRestore();
            cpuClock.mockRestore();
            threadClock.mockRestore();
            vi.useRealTimers();
        }
    });

    it.each([500, 501])("applies the stall threshold at %ims and returns to idle", async (blockMs) => {
        vi.stubEnv("METRICS_ENABLED", "false");
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        let monotonicMs = 0;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => monotonicMs);
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
        const { initiateShutdown } = await import("@/utils/process/shutdown");
        try {
            const { enableMonitoring } = await import("@/app/api/utils/enableMonitoring");
            const { log } = await import("@/utils/logging/log");
            vi.mocked(log).mockClear();
            enableMonitoring(app);
            app.get("/threshold", async () => {
                expect(vi.getTimerCount()).toBe(1);
                // The loop makes no progress while the monotonic clock advances.
                monotonicMs += blockMs;
                return { ok: true };
            });
            await app.ready();
            // Starting a request after a long idle period resets the sample baseline.
            monotonicMs += 30_000;
            expect((await app.inject("/threshold")).statusCode).toBe(200);
            expect(vi.getTimerCount()).toBe(0);

            const warnings = vi.mocked(log).mock.calls.filter(([, message]) => message === "Long event-loop block");
            if (blockMs === 501) {
                expect(warnings).toEqual([[
                    expect.objectContaining({
                        durationMs: 501,
                        httpRoutes: [{ route: "/threshold", startedAtMs: expect.any(Number) }],
                    }),
                    "Long event-loop block",
                ]]);
            } else {
                expect(warnings).toEqual([]);
            }
        } finally {
            await app.close();
            await initiateShutdown("runtime-metrics-threshold-test");
            clock.mockRestore();
            vi.useRealTimers();
        }
    });

    it("keeps a registered socket event in flight across an asynchronous handler continuation", async () => {
        vi.stubEnv("METRICS_ENABLED", "false");
        const { trackRuntimeSocketHandlers } = await import("./runtimeMetrics");
        const { log } = await import("@/utils/logging/log");
        vi.mocked(log).mockClear();
        const server = createServer();
        const sockets = new SocketServer(server);
        sockets.on("connection", socket => {
            trackRuntimeSocketHandlers(socket);
            socket.on("diagnostic", async (_payload: unknown, acknowledge: () => void) => {
                await new Promise(resolve => setImmediate(resolve));
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
                acknowledge();
            });
        });
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address() as AddressInfo;
        const client = connectSocket(`http://127.0.0.1:${port}`, { transports: ["websocket"], reconnection: false });
        try {
            await client.timeout(10_000).emitWithAck("diagnostic", { token: "private-token" });
            const warnings = vi.mocked(log).mock.calls.filter(([entry, message]) =>
                entry?.module === "runtime-metrics" && entry.level === "warn"
                // Its own warning, on a computer where the native allocator is not built.
                && message !== "Native allocator release unavailable");
            expect(warnings).toEqual([[
                {
                    module: "runtime-metrics",
                    level: "warn",
                    durationMs: expect.any(Number),
                    cpuMs: expect.any(Number),
                    mainCpuMs: expect.any(Number),
                    httpRoutes: [],
                    socketEvents: [{ event: "diagnostic", startedAtMs: expect.any(Number) }],
                },
                "Long event-loop block",
            ]]);
        } finally {
            client.close();
            await sockets.close();
        }
    });

    it("shows a block in its own minute to every reader, and not in the next minute", async () => {
        vi.stubEnv("METRICS_ENABLED", "true");
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        try {
            const { runtimeEventLoopLagSecondsGauge } = await import("./runtimeMetrics");
            const sample = () => new Promise(resolve => setTimeout(resolve, 80));
            const read = async () => Object.fromEntries((await runtimeEventLoopLagSecondsGauge.get()).values
                .map(value => [value.labels.stat, value.value]));

            await sample();
            expect(await read()).toEqual({});
            const blockedUntil = performance.now() + 200;
            while (performance.now() < blockedUntil) { /* hold the thread */ }
            await sample();
            vi.advanceTimersByTime(60_000);
            const blocked = await read();
            expect(blocked.max).toBeGreaterThanOrEqual(0.19);
            expect(blocked.p99).toBeGreaterThanOrEqual(0.19);
            expect(blocked.mean).toBeLessThan(blocked.max!);
            await sample();
            expect(await read()).toEqual(blocked);

            vi.advanceTimersByTime(60_000);
            const quiet = await read();
            expect(quiet.max).toBeGreaterThan(0);
            expect(quiet.max).toBeLessThan(0.19);
        } finally {
            vi.useRealTimers();
        }
    });

    it("samples for an enabled exporter and stops at shutdown", async () => {
        vi.stubEnv("METRICS_ENABLED", "true");
        await import("./runtimeMetrics");
        expect(monitors).toHaveLength(1);
        await new Promise(resolve => setTimeout(resolve, 80));
        expect(monitors[0]!.count).toBeGreaterThan(0);
        const { initiateShutdown } = await import("@/utils/process/shutdown");
        await initiateShutdown("runtime-metrics-exporter-test");
        const samples = monitors[0]!.count;
        await new Promise(resolve => setTimeout(resolve, 80));
        expect(monitors[0]!.count).toBe(samples);
    });
});

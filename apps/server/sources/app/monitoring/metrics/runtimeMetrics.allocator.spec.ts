import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { constants, type PerformanceEntry, type PerformanceObserverCallback } from "node:perf_hooks";

const boundary = vi.hoisted(() => ({
    trim: vi.fn<() => Promise<boolean>>(),
    observers: [] as Array<{ callback: PerformanceObserverCallback; active: boolean }>,
}));

// GC delivery and native allocation are OS boundaries; metric and shutdown owners stay real.
vi.mock("node:perf_hooks", async (importOriginal) => {
    const native = await importOriginal<typeof import("node:perf_hooks")>();
    return {
        ...native,
        PerformanceObserver: class {
            private readonly state;
            constructor(callback: PerformanceObserverCallback) {
                this.state = { callback, active: false };
                boundary.observers.push(this.state);
            }
            observe() { this.state.active = true; }
            disconnect() { this.state.active = false; }
        },
    };
});
vi.mock("@happier-dev/iroh-native/node", () => ({ trimProcessAllocator: boundary.trim }));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

function collect(kind: number, startTime = 0, duration = 1): void {
    const entry: PerformanceEntry & { detail: { kind: number } } = {
        name: "gc", entryType: "gc", startTime, duration,
        detail: { kind }, toJSON: () => ({}),
    };
    for (const observer of boundary.observers) {
        if (observer.active) observer.callback({
            getEntries: () => [entry],
            getEntriesByName: () => [entry],
            getEntriesByType: () => [entry],
        }, {} as InstanceType<typeof import("node:perf_hooks").PerformanceObserver>);
    }
}

async function settle(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
}

beforeEach(() => {
    vi.stubEnv("METRICS_ENABLED", "false");
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    boundary.trim.mockReset().mockResolvedValue(false);
    boundary.observers.length = 0;
});

afterEach(async () => {
    const { initiateShutdown } = await import("@/utils/process/shutdown");
    await initiateShutdown("allocator-maintenance-test");
    Object.defineProperty(process, "platform", platform);
    vi.unstubAllEnvs();
    vi.resetModules();
});

describe("server allocator maintenance", () => {
    it("releases free native pages after major GC even without a metrics exporter", async () => {
        await import("./runtimeMetrics");
        collect(constants.NODE_PERFORMANCE_GC_MINOR);
        await settle();
        expect(boundary.trim).not.toHaveBeenCalled();
        collect(constants.NODE_PERFORMANCE_GC_MAJOR);
        await settle();
        expect(boundary.trim).toHaveBeenCalledTimes(1);
    });

    it("keeps one native release in flight across repeated collections", async () => {
        let complete!: (released: boolean) => void;
        boundary.trim.mockReturnValueOnce(new Promise<boolean>((resolve) => { complete = resolve; }));
        await import("./runtimeMetrics");
        for (let i = 0; i < 100; i++) collect(constants.NODE_PERFORMANCE_GC_MAJOR);
        expect(boundary.trim).toHaveBeenCalledTimes(1);
        complete(true);
        await settle();
        collect(constants.NODE_PERFORMANCE_GC_MAJOR);
        await settle();
        expect(boundary.trim).toHaveBeenCalledTimes(2);
    });

    it("continues serving and permits a later release when the optional native addon fails", async () => {
        boundary.trim.mockRejectedValueOnce(new Error("native addon unavailable"));
        await import("./runtimeMetrics");
        collect(constants.NODE_PERFORMANCE_GC_MAJOR);
        await settle();
        collect(constants.NODE_PERFORMANCE_GC_MAJOR);
        await settle();
        expect(boundary.trim).toHaveBeenCalledTimes(2);
    });

    it("stops maintenance at server shutdown", async () => {
        await import("./runtimeMetrics");
        collect(constants.NODE_PERFORMANCE_GC_MAJOR);
        await settle();
        const { initiateShutdown } = await import("@/utils/process/shutdown");
        await initiateShutdown("allocator-maintenance-test");
        collect(constants.NODE_PERFORMANCE_GC_MAJOR);
        await settle();
        expect(boundary.trim).toHaveBeenCalledTimes(1);
    });

    it("names the collection and the native release that fell into a long standstill", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        let now = 1_000;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
        vi.doMock("@/utils/logging/log", () => ({ log: vi.fn() }));
        boundary.trim.mockReturnValue(new Promise<boolean>(() => undefined));
        try {
            const { log } = await import("@/utils/logging/log");
            const metrics = await import("./runtimeMetrics");
            const response = new EventEmitter() as unknown as ServerResponse;
            collect(constants.NODE_PERFORMANCE_GC_MAJOR, 900, 10);
            metrics.trackRuntimeHttpRequest(response, "/work", 1);
            now = 1_600;
            metrics.finishRuntimeHttpRequest(response);
            // Node hands the collection's times over after the standstill.
            collect(constants.NODE_PERFORMANCE_GC_MAJOR, 1_100, 450);
            collect(constants.NODE_PERFORMANCE_GC_MINOR, 1_700, 5);

            const entries = vi.mocked(log).mock.calls.filter(([, message]) => String(message).includes("event-loop block"));
            expect(entries).toEqual([
                [expect.objectContaining({ durationMs: 600, allocatorReleaseMs: 600 }), "Long event-loop block"],
                [expect.objectContaining({ blockMs: 600, gcMs: 450, majorGcMs: 450 }), "Collections during a long event-loop block"],
            ]);
        } finally {
            clock.mockRestore();
            vi.doUnmock("@/utils/logging/log");
            vi.useRealTimers();
        }
    });

    it.each(["darwin", "win32"])("does not load native maintenance on %s", async (value) => {
        Object.defineProperty(process, "platform", { ...platform, value });
        await import("./runtimeMetrics");
        collect(constants.NODE_PERFORMANCE_GC_MAJOR);
        await settle();
        expect(boundary.trim).not.toHaveBeenCalled();
    });
});

import type { ServerResponse } from "node:http";
import { constants, monitorEventLoopDelay, performance, PerformanceObserver } from "node:perf_hooks";
import type { Socket } from "socket.io";

import { Counter, Gauge } from "prom-client";
import { trimProcessAllocator } from "@happier-dev/iroh-native/node";
import { isShutdown, onShutdown } from "@/utils/process/shutdown";
import { readMetricsServerConfigFromEnv } from "@/config/monitoring";
import { log } from "@/utils/logging/log";

import { getOrCreateMetric, register } from "./registry";

type RuntimeGcKind = "major" | "minor" | "incremental" | "weakcb";

const RUNTIME_GC_KINDS: readonly RuntimeGcKind[] = [
    "major",
    "minor",
    "incremental",
    "weakcb",
];

const runtimeMetricsEnabled = readMetricsServerConfigFromEnv(process.env).enabled;

const EVENT_LOOP_SAMPLE_MS = 20;
const LONG_BLOCK_MS = 500;
// Prometheus' default scrape interval: each reader sees every period, however many read.
const EVENT_LOOP_PERIOD_MS = 60_000;
const inFlightHttpRoutes = new Map<ServerResponse, { route: string; startedAtMs: number }>();
const inFlightSocketEvents = new Set<{ event: string; startedAtMs: number }>();
let lastSampleAt = 0;
let lastSampleCpu: NodeJS.CpuUsage | undefined;
let lastSampleMainCpu: NodeJS.CpuUsage | undefined;
let lastLongBlock: Readonly<{ startedAt: number; endedAt: number }> | undefined;
let allocatorReleaseStartedAt: number | undefined;
let longBlockTimer: NodeJS.Timeout | undefined;

// Not every runtime counts the processor time of its main thread by itself.
function readMainThreadCpu(previous?: NodeJS.CpuUsage): NodeJS.CpuUsage | undefined {
    return typeof process.threadCpuUsage === "function" ? process.threadCpuUsage(previous) : undefined;
}

function startLongBlockSampling(): void {
    if (longBlockTimer || isShutdown()) return;
    lastSampleAt = performance.now();
    lastSampleCpu = process.cpuUsage();
    lastSampleMainCpu = readMainThreadCpu();
    longBlockTimer = setInterval(() => {
        const now = performance.now();
        reportLongBlock(now);
        lastSampleAt = now;
        lastSampleCpu = process.cpuUsage();
        lastSampleMainCpu = readMainThreadCpu();
    }, EVENT_LOOP_SAMPLE_MS).unref();
}

function stopLongBlockSampling(): void {
    clearInterval(longBlockTimer);
    longBlockTimer = undefined;
}

function stopLongBlockSamplingIfIdle(): void {
    if (inFlightHttpRoutes.size === 0 && inFlightSocketEvents.size === 0) {
        stopLongBlockSampling();
    }
}

// Stall diagnostics are local process logs, independent of exporting metrics.
onShutdown("runtime-freeze-watch", async () => stopLongBlockSampling());

function reportLongBlock(now: number): void {
    // Measuring from the last sample also catches a stall just after a tick.
    // The estimate can include up to one sampling interval.
    if (!longBlockTimer) return;
    const durationMs = Math.round(now - lastSampleAt);
    if (durationMs <= LONG_BLOCK_MS) return;
    // Main thread close to the length: it was working. Far below it: it waited for
    // the computer or the disk. The whole process counts its helper threads too.
    const cpu = process.cpuUsage(lastSampleCpu);
    const mainCpu = lastSampleMainCpu && readMainThreadCpu(lastSampleMainCpu);
    lastLongBlock = { startedAt: lastSampleAt, endedAt: now };
    lastSampleAt = now;
    lastSampleCpu = process.cpuUsage();
    lastSampleMainCpu = readMainThreadCpu();
    log({
        module: "runtime-metrics",
        level: "warn",
        durationMs,
        cpuMs: Math.round((cpu.user + cpu.system) / 1000),
        mainCpuMs: mainCpu && Math.round((mainCpu.user + mainCpu.system) / 1000),
        allocatorReleaseMs: allocatorReleaseStartedAt === undefined ? undefined : Math.round(now - allocatorReleaseStartedAt),
        httpRoutes: Array.from(inFlightHttpRoutes.values()),
        socketEvents: Array.from(inFlightSocketEvents),
    }, "Long event-loop block");
}

export function trackRuntimeHttpRequest(response: ServerResponse, route: string, startedAtMs: number): void {
    if (isShutdown()) return;
    inFlightHttpRoutes.set(response, { route, startedAtMs });
    if (longBlockTimer === undefined) startLongBlockSampling();
    // A closed client may never produce a Fastify onResponse callback.
    response.on("close", finishClosedHttpRequest);
}

function finishClosedHttpRequest(this: ServerResponse): void {
    finishRuntimeHttpRequest(this);
}

export function finishRuntimeHttpRequest(response: ServerResponse): string | undefined {
    if (inFlightHttpRoutes.size === 0) return undefined;
    const request = inFlightHttpRoutes.get(response);
    if (!request) return undefined;
    // Recovery can finish the blocking request before the timer callback runs.
    reportLongBlock(performance.now());
    inFlightHttpRoutes.delete(response);
    if (inFlightHttpRoutes.size === 0 && inFlightSocketEvents.size === 0) {
        stopLongBlockSampling();
    }
    response.removeListener("close", finishClosedHttpRequest);
    return request.route;
}

export function trackRuntimeSocketHandlers(socket: Socket): void {
    if (isShutdown()) return;
    const registerHandler = socket.on;
    socket.on = function (event, handler) {
        // The application's registration supplies the template. Lifecycle listeners
        // such as disconnect retain their original registration and removal behavior.
        if (typeof event !== "string" || event === "disconnect" || event === "disconnecting"
            || event === "error" || event === "newListener" || event === "removeListener") {
            return registerHandler.call(this, event, handler);
        }
        const trackedHandler = function (this: Socket) {
            const work = { event, startedAtMs: Date.now() };
            inFlightSocketEvents.add(work);
            startLongBlockSampling();
            let result: unknown;
            try {
                // Fast-dispatch common 0–3 argument socket events without allocating a rest array.
                switch (arguments.length) {
                    case 0:
                        result = (handler as (this: Socket) => unknown).call(this);
                        break;
                    case 1:
                        result = (handler as (this: Socket, a0: unknown) => unknown).call(this, arguments[0]);
                        break;
                    case 2:
                        result = (handler as (this: Socket, a0: unknown, a1: unknown) => unknown).call(this, arguments[0], arguments[1]);
                        break;
                    case 3:
                        result = (handler as (this: Socket, a0: unknown, a1: unknown, a2: unknown) => unknown).call(this, arguments[0], arguments[1], arguments[2]);
                        break;
                    default:
                        result = Reflect.apply(handler, this, arguments);
                        break;
                }
            } catch (error) {
                finishRuntimeSocketEvent(work);
                throw error;
            }
            if (result instanceof Promise) {
                return result.finally(() => finishRuntimeSocketEvent(work));
            }
            finishRuntimeSocketEvent(work);
            return result;
        };
        return Reflect.apply(registerHandler, this, [event, Object.assign(trackedHandler, { listener: handler })]);
    };
}

function finishRuntimeSocketEvent(work: { event: string; startedAtMs: number }): void {
    reportLongBlock(performance.now());
    inFlightSocketEvents.delete(work);
    stopLongBlockSamplingIfIdle();
}

export const runtimeEventLoopLagSecondsGauge = getOrCreateMetric("runtime_event_loop_lag_seconds", () => {
    const gauge = new Gauge({
        name: "runtime_event_loop_lag_seconds",
        help: "Event loop lag in the last full minute in seconds, including the 20 ms sampling step",
        labelNames: ["stat"] as const,
        registers: [register],
    });
    if (!runtimeMetricsEnabled) return gauge;
    const monitor = monitorEventLoopDelay({ resolution: EVENT_LOOP_SAMPLE_MS });
    monitor.enable();
    // The Home ends the period, not a reader: a reset drops the sample in progress,
    // so a reset per scrape would hide blocks from every other reader and around each scrape.
    const period = setInterval(() => {
        gauge.set({ stat: "mean" }, monitor.mean / 1_000_000_000);
        gauge.set({ stat: "p99" }, monitor.percentile(99) / 1_000_000_000);
        gauge.set({ stat: "max" }, monitor.max / 1_000_000_000);
        monitor.reset();
    }, EVENT_LOOP_PERIOD_MS).unref();
    onShutdown("runtime-metrics", async () => {
        clearInterval(period);
        monitor.disable();
    });
    return gauge;
});

// Share a single process.memoryUsage() snapshot across the four memory gauges during one
// synchronous scrape turn, then release on the next microtask so subsequent scrapes stay fresh.
let cachedMemoryUsage: NodeJS.MemoryUsage | null = null;
function readScrapeMemoryUsage(): NodeJS.MemoryUsage {
    if (cachedMemoryUsage === null) {
        cachedMemoryUsage = process.memoryUsage();
        queueMicrotask(() => {
            cachedMemoryUsage = null;
        });
    }
    return cachedMemoryUsage;
}

export const runtimeHeapUsedBytesGauge = getOrCreateMetric("runtime_heap_used_bytes", () => new Gauge({
    name: "runtime_heap_used_bytes",
    help: "Current Node.js heap used in bytes",
    registers: [register],
    collect() {
        this.set(readScrapeMemoryUsage().heapUsed);
    },
}));

export const runtimeHeapTotalBytesGauge = getOrCreateMetric("runtime_heap_total_bytes", () => new Gauge({
    name: "runtime_heap_total_bytes",
    help: "Current Node.js heap total in bytes",
    registers: [register],
    collect() {
        this.set(readScrapeMemoryUsage().heapTotal);
    },
}));

export const runtimeRssBytesGauge = getOrCreateMetric("runtime_rss_bytes", () => new Gauge({
    name: "runtime_rss_bytes",
    help: "Current process RSS in bytes",
    registers: [register],
    collect() {
        this.set(readScrapeMemoryUsage().rss);
    },
}));

export const runtimeExternalBytesGauge = getOrCreateMetric("runtime_external_bytes", () => new Gauge({
    name: "runtime_external_bytes",
    help: "Current external memory in bytes",
    registers: [register],
    collect() {
        this.set(readScrapeMemoryUsage().external);
    },
}));

const runtimeGcMetricsAlreadyRegistered = register.getSingleMetric("runtime_gc_events_total") !== undefined;

export const runtimeGcEventsCounter = getOrCreateMetric("runtime_gc_events_total", () => new Counter({
    name: "runtime_gc_events_total",
    help: "Cumulative Node.js GC events by kind",
    labelNames: ["kind"] as const,
    registers: [register],
}));

export const runtimeGcDurationSecondsCounter = getOrCreateMetric("runtime_gc_duration_seconds_total", () => new Counter({
    name: "runtime_gc_duration_seconds_total",
    help: "Cumulative Node.js GC duration in seconds by kind",
    labelNames: ["kind"] as const,
    registers: [register],
}));

const runtimeGcEventHandles: Readonly<Record<RuntimeGcKind, ReturnType<typeof runtimeGcEventsCounter.labels>>> = {
    major: runtimeGcEventsCounter.labels("major"),
    minor: runtimeGcEventsCounter.labels("minor"),
    incremental: runtimeGcEventsCounter.labels("incremental"),
    weakcb: runtimeGcEventsCounter.labels("weakcb"),
};

const runtimeGcDurationHandles: Readonly<Record<RuntimeGcKind, ReturnType<typeof runtimeGcDurationSecondsCounter.labels>>> = {
    major: runtimeGcDurationSecondsCounter.labels("major"),
    minor: runtimeGcDurationSecondsCounter.labels("minor"),
    incremental: runtimeGcDurationSecondsCounter.labels("incremental"),
    weakcb: runtimeGcDurationSecondsCounter.labels("weakcb"),
};

function initializeRuntimeGcMetrics(): void {
    for (const kind of RUNTIME_GC_KINDS) {
        runtimeGcEventHandles[kind].inc(0);
        runtimeGcDurationHandles[kind].inc(0);
    }
}

export function resetRuntimeMetricsTrackingState(): void {
    runtimeGcEventsCounter.reset();
    runtimeGcDurationSecondsCounter.reset();
    initializeRuntimeGcMetrics();
}

export function recordRuntimeGcEvent(params: Readonly<{
    kind: RuntimeGcKind;
    durationMs: number;
}>): void {
    runtimeGcEventHandles[params.kind].inc();
    runtimeGcDurationHandles[params.kind].inc(
        params.durationMs > 0 ? params.durationMs / 1000 : 0,
    );
}

initializeRuntimeGcMetrics();

// Metric-module re-evaluation reuses the same registry and its existing observer.
if ((runtimeMetricsEnabled || process.platform === "linux") && !runtimeGcMetricsAlreadyRegistered) {
    const kinds = new Map<number, RuntimeGcKind>([
        [constants.NODE_PERFORMANCE_GC_MAJOR, "major"],
        [constants.NODE_PERFORMANCE_GC_MINOR, "minor"],
        [constants.NODE_PERFORMANCE_GC_INCREMENTAL, "incremental"],
        [constants.NODE_PERFORMANCE_GC_WEAKCB, "weakcb"],
    ]);
    const observer = new PerformanceObserver((list) => {
        let blockGcMs = 0;
        let blockMajorGcMs = 0;
        for (const entry of list.getEntries()) {
            const detail: unknown = "detail" in entry ? entry.detail : undefined;
            if (typeof detail !== "object" || detail === null || !("kind" in detail) || typeof detail.kind !== "number") continue;
            const kind = kinds.get(detail.kind);
            if (kind && runtimeMetricsEnabled) recordRuntimeGcEvent({ kind, durationMs: entry.duration });
            if (lastLongBlock && entry.startTime < lastLongBlock.endedAt
                && entry.startTime + entry.duration > lastLongBlock.startedAt) {
                blockGcMs += entry.duration;
                if (kind === "major") blockMajorGcMs += entry.duration;
            }
            // glibc can keep freed native pages resident after allocation churn.
            // Reuse collection delivery rather than adding a maintenance timer.
            // The native owner runs malloc_trim on Node's existing worker pool.
            if (kind === "major" && process.platform === "linux" && allocatorReleaseStartedAt === undefined) {
                allocatorReleaseStartedAt = performance.now();
                void trimProcessAllocator().catch(() => {
                    log({ module: "runtime-metrics", level: "warn" }, "Native allocator release unavailable");
                }).finally(() => {
                    allocatorReleaseStartedAt = undefined;
                });
            }
        }
        // Node hands collections over after the standstill they fell into was written.
        if (lastLongBlock && blockGcMs > 0) {
            log({
                module: "runtime-metrics",
                level: "warn",
                blockMs: Math.round(lastLongBlock.endedAt - lastLongBlock.startedAt),
                gcMs: Math.round(blockGcMs),
                majorGcMs: Math.round(blockMajorGcMs),
            }, "Collections during a long event-loop block");
        }
    });
    observer.observe({ entryTypes: ["gc"] });
    onShutdown("runtime-metrics", async () => {
        observer.disconnect();
    });
}

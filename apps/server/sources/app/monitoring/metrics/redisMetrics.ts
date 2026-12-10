import { Counter, Histogram } from "prom-client";

import { bindFastCounterLabels, bindFastHistogramLabels, getOrCreateMetric, register } from "./registry";

type RedisFailureReason = "connection" | "timeout" | "unknown";

export const redisCommandsCounter = getOrCreateMetric("redis_commands_total", () => new Counter({
    name: "redis_commands_total",
    help: "Total app-owned Redis command executions by command and result",
    labelNames: ["command", "result"] as const,
    registers: [register],
}));

export const redisCommandDurationHistogram = getOrCreateMetric("redis_command_duration_seconds", () => new Histogram({
    name: "redis_command_duration_seconds",
    help: "Duration of app-owned Redis command executions in seconds",
    labelNames: ["command", "result"] as const,
    buckets: [0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
    registers: [register],
}));

export const redisCommandFailuresCounter = getOrCreateMetric("redis_command_failures_total", () => new Counter({
    name: "redis_command_failures_total",
    help: "Total app-owned Redis command failures by classified reason",
    labelNames: ["command", "reason"] as const,
    registers: [register],
}));

function classifyRedisFailureReason(error: unknown): RedisFailureReason {
    if (!(error instanceof Error)) {
        return "unknown";
    }
    const message = error.message.toLowerCase();
    if (message.includes("connect") || message.includes("connection") || message.includes("closed")) {
        return "connection";
    }
    if (message.includes("timeout")) {
        return "timeout";
    }
    return "unknown";
}

export type RedisCommandObserver = Readonly<{
    ok: (durationMs: number) => void;
    error: (durationMs: number, error?: unknown) => void;
}>;

const COMMAND_OBSERVER_CACHE_MAX_ENTRIES = 256;
const commandObserverCache = new Map<string, RedisCommandObserver>();

/**
 * Pre-binds `prom-client` counter and histogram label handles once per Redis command name so
 * high-frequency commands avoid per-call label-object allocations and `Histogram.observe`
 * closure creation. Safe across `register.resetMetrics()` because `prom-client`'s bound label
 * closures look up `this.hashMap` dynamically on each observation.
 */
export function createRedisCommandObserver(command: string): RedisCommandObserver {
    const cached = commandObserverCache.get(command);
    if (cached !== undefined) return cached;

    const okCounter = bindFastCounterLabels(redisCommandsCounter, { command, result: "ok" });
    const errorCounter = bindFastCounterLabels(redisCommandsCounter, { command, result: "error" });
    const okDuration = bindFastHistogramLabels(redisCommandDurationHistogram, { command, result: "ok" });
    const errorDuration = bindFastHistogramLabels(redisCommandDurationHistogram, { command, result: "error" });
    const connectionFailureCounter = bindFastCounterLabels(redisCommandFailuresCounter, { command, reason: "connection" });
    const timeoutFailureCounter = bindFastCounterLabels(redisCommandFailuresCounter, { command, reason: "timeout" });
    const unknownFailureCounter = bindFastCounterLabels(redisCommandFailuresCounter, { command, reason: "unknown" });

    const observer: RedisCommandObserver = {
        ok(durationMs: number): void {
            okCounter.inc();
            okDuration.observe(durationMs > 0 ? durationMs / 1000 : 0);
        },
        error(durationMs: number, error?: unknown): void {
            errorCounter.inc();
            errorDuration.observe(durationMs > 0 ? durationMs / 1000 : 0);
            const reason = classifyRedisFailureReason(error);
            if (reason === "connection") connectionFailureCounter.inc();
            else if (reason === "timeout") timeoutFailureCounter.inc();
            else unknownFailureCounter.inc();
        },
    };

    if (commandObserverCache.size < COMMAND_OBSERVER_CACHE_MAX_ENTRIES) {
        commandObserverCache.set(command, observer);
    }
    return observer;
}

export function observeRedisCommand(params: Readonly<{
    command: string;
    durationMs: number;
    result: "ok" | "error";
    error?: unknown;
}>): void {
    const observer = createRedisCommandObserver(params.command);
    if (params.result === "ok") {
        observer.ok(params.durationMs);
    } else {
        observer.error(params.durationMs, params.error);
    }
}

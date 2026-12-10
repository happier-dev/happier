import { Counter, Histogram } from "prom-client";

import {
    bindFastCounterLabels,
    bindFastHistogramLabels,
    getOrCreateMetric,
    register,
    type FastCounterHandle,
    type FastHistogramHandle,
} from "./registry";

type CreateSessionMessageStage = "access" | "persist" | "change_tracking" | "total";
type CreateSessionMessageResult = "ok" | "error";

export const createSessionMessageDurationHistogram = getOrCreateMetric("session_write_create_message_duration_seconds", () => new Histogram({
    name: "session_write_create_message_duration_seconds",
    help: "Create-session-message duration by pre-ack stage",
    labelNames: ["stage", "result"] as const,
    buckets: [0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 5],
    registers: [register],
}));

export const databaseTransactionRetriesCounter = getOrCreateMetric("database_transaction_retries_total", () => new Counter({
    name: "database_transaction_retries_total",
    help: "Total retried database transactions by provider",
    labelNames: ["provider"] as const,
    registers: [register],
}));

export const sessionMessageRoleMismatchCounter = getOrCreateMetric("session_message_role_mismatch_total", () => new Counter({
    name: "session_message_role_mismatch_total",
    help: "Total session message role mismatches between supplied metadata and derived plaintext content",
    labelNames: ["supplied_role", "derived_role", "final_role", "content_kind", "storage_mode", "source"] as const,
    registers: [register],
}));

const createSessionMessageStageHandles: Readonly<Record<CreateSessionMessageStage, Readonly<Record<CreateSessionMessageResult, FastHistogramHandle>>>> = {
    access: {
        ok: bindFastHistogramLabels(createSessionMessageDurationHistogram, { stage: "access", result: "ok" }),
        error: bindFastHistogramLabels(createSessionMessageDurationHistogram, { stage: "access", result: "error" }),
    },
    persist: {
        ok: bindFastHistogramLabels(createSessionMessageDurationHistogram, { stage: "persist", result: "ok" }),
        error: bindFastHistogramLabels(createSessionMessageDurationHistogram, { stage: "persist", result: "error" }),
    },
    change_tracking: {
        ok: bindFastHistogramLabels(createSessionMessageDurationHistogram, { stage: "change_tracking", result: "ok" }),
        error: bindFastHistogramLabels(createSessionMessageDurationHistogram, { stage: "change_tracking", result: "error" }),
    },
    total: {
        ok: bindFastHistogramLabels(createSessionMessageDurationHistogram, { stage: "total", result: "ok" }),
        error: bindFastHistogramLabels(createSessionMessageDurationHistogram, { stage: "total", result: "error" }),
    },
};

const MAX_CACHED_RETRY_PROVIDER_HANDLES = 32;
const databaseTransactionRetryHandles = new Map<string, FastCounterHandle>();

export function observeCreateSessionMessageStage(params: Readonly<{
    stage: CreateSessionMessageStage;
    durationMs: number;
    result: CreateSessionMessageResult;
}>): void {
    createSessionMessageStageHandles[params.stage][params.result].observe(params.durationMs / 1000);
}

export function recordDatabaseTransactionRetry(provider: string): void {
    let handle = databaseTransactionRetryHandles.get(provider);
    if (handle === undefined) {
        handle = bindFastCounterLabels(databaseTransactionRetriesCounter, { provider });
        if (databaseTransactionRetryHandles.size < MAX_CACHED_RETRY_PROVIDER_HANDLES) {
            databaseTransactionRetryHandles.set(provider, handle);
        }
    }
    handle.inc();
}

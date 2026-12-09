import { Counter, Histogram } from "prom-client";

import { getOrCreateMetric, register } from "./registry";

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

type BoundHistogramHandle = ReturnType<typeof createSessionMessageDurationHistogram.labels>;

const createSessionMessageStageHandles: Readonly<Record<CreateSessionMessageStage, Readonly<Record<CreateSessionMessageResult, BoundHistogramHandle>>>> = {
    access: {
        ok: createSessionMessageDurationHistogram.labels("access", "ok"),
        error: createSessionMessageDurationHistogram.labels("access", "error"),
    },
    persist: {
        ok: createSessionMessageDurationHistogram.labels("persist", "ok"),
        error: createSessionMessageDurationHistogram.labels("persist", "error"),
    },
    change_tracking: {
        ok: createSessionMessageDurationHistogram.labels("change_tracking", "ok"),
        error: createSessionMessageDurationHistogram.labels("change_tracking", "error"),
    },
    total: {
        ok: createSessionMessageDurationHistogram.labels("total", "ok"),
        error: createSessionMessageDurationHistogram.labels("total", "error"),
    },
};

const MAX_CACHED_RETRY_PROVIDER_HANDLES = 32;
const databaseTransactionRetryHandles = new Map<string, ReturnType<typeof databaseTransactionRetriesCounter.labels>>();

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
        handle = databaseTransactionRetriesCounter.labels(provider);
        if (databaseTransactionRetryHandles.size < MAX_CACHED_RETRY_PROVIDER_HANDLES) {
            databaseTransactionRetryHandles.set(provider, handle);
        }
    }
    handle.inc();
}

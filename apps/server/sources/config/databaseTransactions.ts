import type { DbProvider } from './databaseProvider';
import { resolveLightSqliteBusyTimeoutMsFromEnv } from "@/flavors/light/sqliteConnectionConfig";
import { readRuntimeHomeBaseEnv } from "@/app/home/settings/runtimeHomeBaseEnv";
import { parseFloatEnv, parseIntEnv } from "./env";

type EnvLike = Record<string, string | undefined>;

export type DatabaseTransactionConfig = Readonly<{
    maxRetries: number;
    retryBaseDelayMs: number;
    retryMaxDelayMs: number;
    retryJitterFactor: number;
    timeoutMs: number;
    maxWaitMs: number;
    totalRetryBudgetMs: number;
}>;

function getDefaultMaxRetries(provider: DbProvider): number {
    if (provider === "sqlite") return 8;
    return 8;
}

function getDefaultRetryBaseDelayMs(provider: DbProvider): number {
    if (provider === "sqlite") return 100;
    return 200;
}

function getDefaultRetryMaxDelayMs(provider: DbProvider): number {
    if (provider === "sqlite") return 1_600;
    return 5_000;
}

function getDefaultRetryJitterFactor(provider: DbProvider): number {
    if (provider === "sqlite") return 0;
    return 0.25;
}

export type DatabaseTransactionTimeouts = Readonly<{
    timeoutMs: number;
    maxWaitMs: number;
}>;

let frozenTransactionTimeoutsEnv: Readonly<NodeJS.ProcessEnv> | null = null;
let frozenTransactionTimeoutsNonSqlite: DatabaseTransactionTimeouts | null = null;
let frozenTransactionTimeoutsSqlite: DatabaseTransactionTimeouts | null = null;

function computeDatabaseTransactionTimeoutsFromEnv(
    env: EnvLike,
    provider: DbProvider,
): DatabaseTransactionTimeouts {
    // A pooled SQLite connection can be occupied for the entire native lock
    // wait. Acquisition and execution must not expire before that owner does.
    // Retain the existing transaction configuration's minimum when lock waiting
    // is explicitly disabled; explicit transaction overrides still take priority.
    const sqliteLockBudgetMs = provider === "sqlite"
        ? Math.max(1_000, resolveLightSqliteBusyTimeoutMsFromEnv(env))
        : 0;
    const timeoutMs = parseIntEnv(
        env.HAPPIER_DB_TX_TIMEOUT_MS ?? env.HAPPY_DB_TX_TIMEOUT_MS,
        provider === "sqlite" ? sqliteLockBudgetMs : 15_000,
        { min: 1_000, max: 600_000 },
    );
    const maxWaitMs = parseIntEnv(
        env.HAPPIER_DB_TX_MAX_WAIT_MS ?? env.HAPPY_DB_TX_MAX_WAIT_MS,
        provider === "sqlite" ? sqliteLockBudgetMs : 10_000,
        { min: 1_000, max: 600_000 },
    );
    return { timeoutMs, maxWaitMs };
}

/**
 * Reads only the timeout and maxWait bounds needed on the happy path of `inTx()`.
 * Under the frozen startup runtime env, caches the immutable result by env identity
 * so steady-state transactions avoid 4 C++ `process.env` reads per `inTx()`.
 * When unfrozen (tests) or passed a custom env object, reads live values immediately.
 */
export function readDatabaseTransactionTimeoutsFromEnv(
    env: EnvLike,
    provider: DbProvider,
): DatabaseTransactionTimeouts {
    if (env === process.env) {
        const frozenBase = readRuntimeHomeBaseEnv();
        if (frozenBase !== null) {
            if (frozenBase !== frozenTransactionTimeoutsEnv) {
                frozenTransactionTimeoutsEnv = frozenBase;
                frozenTransactionTimeoutsNonSqlite = null;
                frozenTransactionTimeoutsSqlite = null;
            }
            if (provider === "sqlite") {
                return frozenTransactionTimeoutsSqlite
                    ?? (frozenTransactionTimeoutsSqlite = Object.freeze(
                        computeDatabaseTransactionTimeoutsFromEnv(frozenBase, provider),
                    ));
            }
            return frozenTransactionTimeoutsNonSqlite
                ?? (frozenTransactionTimeoutsNonSqlite = Object.freeze(
                    computeDatabaseTransactionTimeoutsFromEnv(frozenBase, provider),
                ));
        }
        if (frozenTransactionTimeoutsEnv !== null) {
            frozenTransactionTimeoutsEnv = null;
            frozenTransactionTimeoutsNonSqlite = null;
            frozenTransactionTimeoutsSqlite = null;
        }
    }
    return computeDatabaseTransactionTimeoutsFromEnv(env, provider);
}

export function readDatabaseTransactionConfigFromEnv(
    env: EnvLike,
    provider: DbProvider,
): DatabaseTransactionConfig {
    const retryBaseDelayMs = parseIntEnv(
        env.HAPPIER_DB_TX_RETRY_BASE_DELAY_MS ?? env.HAPPY_DB_TX_RETRY_BASE_DELAY_MS,
        getDefaultRetryBaseDelayMs(provider),
        { min: 0, max: 60_000 },
    );
    const retryMaxDelayMs = parseIntEnv(
        env.HAPPIER_DB_TX_RETRY_MAX_DELAY_MS ?? env.HAPPY_DB_TX_RETRY_MAX_DELAY_MS,
        Math.max(retryBaseDelayMs, getDefaultRetryMaxDelayMs(provider)),
        { min: retryBaseDelayMs, max: 600_000 },
    );
    const retryJitterFactor = parseFloatEnv(
        env.HAPPIER_DB_TX_RETRY_JITTER_FACTOR ?? env.HAPPY_DB_TX_RETRY_JITTER_FACTOR,
        getDefaultRetryJitterFactor(provider),
        { min: 0, max: 1 },
    );
    const { timeoutMs, maxWaitMs } = readDatabaseTransactionTimeoutsFromEnv(env, provider);

    return {
        maxRetries: parseIntEnv(
            env.HAPPIER_DB_TX_MAX_RETRIES ?? env.HAPPY_DB_TX_MAX_RETRIES,
            getDefaultMaxRetries(provider),
            { min: 0, max: 100 },
        ),
        retryBaseDelayMs,
        retryMaxDelayMs,
        retryJitterFactor,
        timeoutMs,
        maxWaitMs,
        totalRetryBudgetMs: parseIntEnv(
            env.HAPPIER_DB_TX_TOTAL_RETRY_BUDGET_MS ?? env.HAPPY_DB_TX_TOTAL_RETRY_BUDGET_MS,
            // Two complete attempts plus the first backoff, derived from the
            // same budgets rather than a competing fixed retry cutoff.
            provider === "sqlite" ? 2 * (maxWaitMs + timeoutMs) + retryBaseDelayMs : 600_000,
            { min: 1, max: 600_000 },
        ),
    };
}

export function resolveTransactionRetryDelayMs(params: Readonly<{
    attempt: number;
    retryBaseDelayMs: number;
    retryMaxDelayMs: number;
    retryJitterFactor: number;
    randomUnit?: number;
}>): number {
    const cappedExponentialDelay =
        params.attempt <= 1
            ? params.retryBaseDelayMs
            : Math.min(params.retryMaxDelayMs, params.retryBaseDelayMs * 2 ** (params.attempt - 1));

    if (params.retryJitterFactor <= 0) {
        return cappedExponentialDelay;
    }

    const randomUnit = Math.min(1, Math.max(0, params.randomUnit ?? Math.random()));
    const lowerBound = Math.max(0, cappedExponentialDelay * (1 - params.retryJitterFactor));
    const upperBound = Math.min(params.retryMaxDelayMs, cappedExponentialDelay * (1 + params.retryJitterFactor));
    return Math.round(lowerBound + (upperBound - lowerBound) * randomUnit);
}

import { parseBooleanEnv, parseIntEnv } from "@/config/env";
import { delay } from "@/utils/runtime/delay";
import { db } from "@/storage/db";
import { getDbProviderFromEnv, isPrismaErrorCode, type TransactionClient } from "@/storage/prisma";
import { isRetryableSqliteWriteError } from "@/storage/sqliteRetryClassifier";
import {
    AccountRowClaimedError,
    accountRowClaims,
    isInsideGatedTransaction,
    runInsideGatedTransaction,
    transactionRetryGate,
    transactionWriteLanes,
    type TransactionAttempt,
    type TransactionGateRelease,
} from "@/storage/transactionRetryGate";

export type Tx = TransactionClient;

export type InTxOptions = Readonly<{
    deadlineAtMs?: number;
    /**
     * Transactions with the same key run one at a time in this process (see
     * TransactionWriteLanes). Hot writers of one account pass accountWriteLaneKey(accountId).
     */
    writeLaneKey?: string;
}>;

export class TransactionAcquisitionUnavailableError extends Error {
    readonly code = "P2028";
    readonly cause: unknown;

    constructor(cause: unknown) {
        super("Database transaction acquisition is temporarily unavailable");
        this.name = "TransactionAcquisitionUnavailableError";
        this.cause = cause;
    }
}

export class TransactionDeadlineExceededError extends Error {
    readonly cause: unknown;

    constructor(cause: unknown) {
        super("Database transaction request deadline expired");
        this.name = "TransactionDeadlineExceededError";
        this.cause = cause;
    }
}

const symbol = Symbol();

type SqliteTransactionConfig = Readonly<{
    maxRetries: number;
    maxWaitMs: number;
    retryBaseDelayMs: number;
    retryMaxDelayMs: number;
    timeoutMs: number;
    totalRetryBudgetMs: number;
}>;

const DEFAULT_SQLITE_TRANSACTION_MAX_RETRIES = 8;
const DEFAULT_SQLITE_TRANSACTION_MAX_WAIT_MS = 5_000;
const DEFAULT_SQLITE_TRANSACTION_RETRY_BASE_DELAY_MS = 100;
const DEFAULT_SQLITE_TRANSACTION_RETRY_MAX_DELAY_MS = 800;
const DEFAULT_SQLITE_TRANSACTION_TIMEOUT_MS = 10_000;
// Keep default inTx retry scheduling inside request/client timeout envelopes; raise via env only for known background paths.
const DEFAULT_SQLITE_TRANSACTION_TOTAL_RETRY_BUDGET_MS = 25_000;
const DEFAULT_POSTGRES_TRANSACTION_MAX_RETRIES = 3;
const DEFAULT_TRANSACTION_RETRY_GATE_MAX_WAIT_MS = 15_000;
const POSTGRES_TRANSACTION_RETRY_BASE_DELAY_MS = 100;
const POSTGRES_TRANSACTION_RETRY_MAX_DELAY_MS = 1_600;
const POSTGRES_TRANSACTION_RETRY_JITTER_MIN = 0.5;
const POSTGRES_TRANSACTION_RETRY_JITTER_SPAN = 1;

function readTransactionMaxRetriesFromEnv(env: NodeJS.ProcessEnv, fallback: number): number {
    return parseIntEnv(
        env.HAPPIER_DB_TX_MAX_RETRIES ?? env.HAPPY_DB_TX_MAX_RETRIES,
        fallback,
        { min: 0, max: 100 },
    );
}

type TransactionRetryGateConfig = Readonly<{ maxWaitMs: number }>;

function readTransactionRetryGateConfigFromEnv(
    env: NodeJS.ProcessEnv,
    provider: string,
): TransactionRetryGateConfig | null {
    // SQLite already serializes writers; MySQL keeps its own locking behaviour.
    if (provider !== "postgres") return null;
    const enabled = parseBooleanEnv(
        env.HAPPIER_DB_TX_SERIALIZE_CONFLICT_RETRIES ?? env.HAPPY_DB_TX_SERIALIZE_CONFLICT_RETRIES,
        true,
    );
    if (!enabled) return null;
    return {
        maxWaitMs: parseIntEnv(
            env.HAPPIER_DB_TX_RETRY_GATE_MAX_WAIT_MS ?? env.HAPPY_DB_TX_RETRY_GATE_MAX_WAIT_MS,
            DEFAULT_TRANSACTION_RETRY_GATE_MAX_WAIT_MS,
            { min: 0, max: 600_000 },
        ),
    };
}

function readSqliteTransactionConfigFromEnv(env: NodeJS.ProcessEnv): SqliteTransactionConfig {
    const retryBaseDelayMs = parseIntEnv(
        env.HAPPIER_DB_TX_RETRY_BASE_DELAY_MS ?? env.HAPPY_DB_TX_RETRY_BASE_DELAY_MS,
        DEFAULT_SQLITE_TRANSACTION_RETRY_BASE_DELAY_MS,
        { min: 0, max: 60_000 },
    );

    return {
        maxRetries: readTransactionMaxRetriesFromEnv(env, DEFAULT_SQLITE_TRANSACTION_MAX_RETRIES),
        maxWaitMs: parseIntEnv(
            env.HAPPIER_DB_TX_MAX_WAIT_MS ?? env.HAPPY_DB_TX_MAX_WAIT_MS,
            DEFAULT_SQLITE_TRANSACTION_MAX_WAIT_MS,
            { min: 1_000, max: 600_000 },
        ),
        retryBaseDelayMs,
        retryMaxDelayMs: parseIntEnv(
            env.HAPPIER_DB_TX_RETRY_MAX_DELAY_MS ?? env.HAPPY_DB_TX_RETRY_MAX_DELAY_MS,
            DEFAULT_SQLITE_TRANSACTION_RETRY_MAX_DELAY_MS,
            { min: retryBaseDelayMs, max: 600_000 },
        ),
        timeoutMs: parseIntEnv(
            env.HAPPIER_DB_TX_TIMEOUT_MS ?? env.HAPPY_DB_TX_TIMEOUT_MS,
            DEFAULT_SQLITE_TRANSACTION_TIMEOUT_MS,
            { min: 1_000, max: 600_000 },
        ),
        totalRetryBudgetMs: parseIntEnv(
            env.HAPPIER_DB_TX_TOTAL_RETRY_BUDGET_MS ?? env.HAPPY_DB_TX_TOTAL_RETRY_BUDGET_MS,
            DEFAULT_SQLITE_TRANSACTION_TOTAL_RETRY_BUDGET_MS,
            { min: 1, max: 600_000 },
        ),
    };
}

function resolvePostgresTransactionRetryDelayMs(attempt: number): number {
    const exponentialDelayMs = Math.min(
        POSTGRES_TRANSACTION_RETRY_MAX_DELAY_MS,
        POSTGRES_TRANSACTION_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
    );
    return Math.round(exponentialDelayMs * (
        POSTGRES_TRANSACTION_RETRY_JITTER_MIN
        + POSTGRES_TRANSACTION_RETRY_JITTER_SPAN * Math.random()
    ));
}

function resolveSqliteTransactionRetryDelayMs(
    attempt: number,
    config: Pick<SqliteTransactionConfig, "retryBaseDelayMs" | "retryMaxDelayMs">,
): number {
    return Math.min(config.retryMaxDelayMs, attempt * config.retryBaseDelayMs);
}

function canStartAnotherSqliteTransactionAttempt(params: Readonly<{
    config: SqliteTransactionConfig;
    retryDelayMs: number;
    startedAtMs: number;
}>): boolean {
    const elapsedMs = Math.max(0, Date.now() - params.startedAtMs);
    const nextAttemptBudgetMs = params.config.maxWaitMs + params.config.timeoutMs;
    return elapsedMs + params.retryDelayMs + nextAttemptBudgetMs <= params.config.totalRetryBudgetMs;
}

export function isRetryableTransactionError(params: Readonly<{ provider: string; err: unknown }>): boolean {
    // Acquisition-shaped P2028 requires callback-entry context, which only inTx owns.
    if (isTransactionAcquisitionTimeout(params.err)) return false;
    if (isPrismaErrorCode(params.err, "P2034")) return true;

    if (params.provider === "sqlite") {
        if (isRetryableSqliteWriteError(params.err)) return true;
    }

    return false;
}

function readTransactionErrorMessage(error: unknown): string {
    if (error && typeof error === "object" && "meta" in error) {
        const metaError = (error as { meta?: { error?: unknown } }).meta?.error;
        if (typeof metaError === "string") return metaError;
    }
    return error instanceof Error ? error.message : "";
}

export function isTransactionAcquisitionTimeout(error: unknown): boolean {
    return isPrismaErrorCode(error, "P2028")
        && readTransactionErrorMessage(error).toLowerCase().includes("unable to start a transaction");
}

export function isTransactionAcquisitionUnavailableError(
    error: unknown,
): error is TransactionAcquisitionUnavailableError {
    return error instanceof TransactionAcquisitionUnavailableError;
}

export function afterTx(tx: Tx, callback: () => void) {
    // Golden rule:
    // - Do NOT emit socket updates inside a DB transaction.
    // - Instead, schedule them with afterTx so they only fire after commit.
    //
    // `afterTx` is only valid for transactions created via `inTx()`.
    const callbacks = (tx as any)[symbol] as (() => void)[] | undefined;
    if (!callbacks) {
        throw new Error('afterTx(tx, ...) called outside inTx() transaction');
    }
    callbacks.push(callback);
}

function resolveBoundedTransactionOptions(params: Readonly<{
    deadlineAtMs: number;
    maxWaitMs: number;
    timeoutMs: number;
}>): Readonly<{ maxWait: number; timeout: number }> {
    const remainingMs = Math.floor(params.deadlineAtMs - Date.now());
    if (remainingMs < 2) throw new TransactionDeadlineExceededError(null);
    const maxWait = Math.max(1, Math.min(params.maxWaitMs, Math.floor(remainingMs / 3)));
    return {
        maxWait,
        timeout: Math.max(1, Math.min(params.timeoutMs, remainingMs - maxWait)),
    };
}

export function isTransactionDeadlineExceededError(error: unknown): error is TransactionDeadlineExceededError {
    return error instanceof TransactionDeadlineExceededError;
}

export async function inTx<T>(fn: (tx: Tx) => Promise<T>, options: InTxOptions = {}): Promise<T> {
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const sqliteTransactionConfig = provider === "sqlite" ? readSqliteTransactionConfigFromEnv(process.env) : null;
    // Postgres serialization failures and deadlocks (P2034) clear on retry. The default of 3
    // is too few when many transactions contend on one Account row (markAccountChanged bumps
    // Account.seq), as when a server pod shuts down and drops every socket at once.
    // A retry after a conflict therefore runs alone behind the retry gate (transactionRetryGate.ts).
    const retryGateConfig = isInsideGatedTransaction()
        ? null
        : readTransactionRetryGateConfigFromEnv(process.env, provider);
    if (retryGateConfig && options.writeLaneKey) {
        // Held across every attempt, so a retry keeps its turn in the lane. Like the gate, a
        // deadline-bound request never waits on the lane: it takes the lane only when it is free.
        const releaseLane = options.deadlineAtMs === undefined
            ? await transactionWriteLanes.acquire(options.writeLaneKey, retryGateConfig.maxWaitMs)
            : transactionWriteLanes.tryAcquire(options.writeLaneKey);
        try {
            return await runTransactionAttempts(fn, options, { provider, sqliteTransactionConfig, retryGateConfig, inWriteLane: true });
        } finally {
            releaseLane?.();
        }
    }
    return await runTransactionAttempts(fn, options, { provider, sqliteTransactionConfig, retryGateConfig, inWriteLane: false });
}

async function runTransactionAttempts<T>(fn: (tx: Tx) => Promise<T>, options: InTxOptions, context: Readonly<{
    provider: ReturnType<typeof getDbProviderFromEnv>;
    sqliteTransactionConfig: ReturnType<typeof readSqliteTransactionConfigFromEnv> | null;
    retryGateConfig: ReturnType<typeof readTransactionRetryGateConfigFromEnv>;
    inWriteLane: boolean;
}>): Promise<T> {
    const { provider, sqliteTransactionConfig, retryGateConfig, inWriteLane } = context;
    let conflicts = 0;
    const maxRetries = sqliteTransactionConfig?.maxRetries
        ?? readTransactionMaxRetriesFromEnv(process.env, DEFAULT_POSTGRES_TRANSACTION_MAX_RETRIES);
    const startedAtMs = Date.now();
    let counter = 0;
    let transactionCallbackEntered = false;
    // Account rows the last failed attempt bumped; its conflict retry claims them (AccountRowClaims).
    let previousAccounts = new Set<string>();
    let wrapped = async (tx: Tx) => {
        transactionCallbackEntered = true;
        (tx as any)[symbol] = [];
        let result = await fn(tx);
        let callbacks = (tx as any)[symbol] as (() => void)[];
        return { result, callbacks };
    }
    while (true) {
        transactionCallbackEntered = false;
        let releaseGate: TransactionGateRelease | null = null;
        let releaseClaim: TransactionGateRelease | null = null;
        let attempt: TransactionAttempt | null = null;
        try {
            if (retryGateConfig) {
                const gateMode = conflicts > 0 ? "exclusive" : "shared";
                // Only conflict retries and first attempts of write-lane (hot account) writers wait
                // on the gate. Any other first attempt, and every deadline-bound attempt, holds the
                // gate only when it is free, so another writer's retry cannot delay it.
                const waitForGate = options.deadlineAtMs === undefined && (conflicts > 0 || inWriteLane);
                releaseGate = waitForGate
                    ? await transactionRetryGate.acquire(gateMode, retryGateConfig.maxWaitMs)
                    : transactionRetryGate.tryAcquire(gateMode);
                attempt = { accounts: new Set(), deadlineBound: options.deadlineAtMs !== undefined };
                if (conflicts > 0 && options.deadlineAtMs === undefined && previousAccounts.size > 0) {
                    releaseClaim = await accountRowClaims.claim(attempt, previousAccounts, retryGateConfig.maxWaitMs);
                }
            }
            const bounded = options.deadlineAtMs === undefined
                ? null
                : resolveBoundedTransactionOptions({
                    deadlineAtMs: options.deadlineAtMs,
                    maxWaitMs: sqliteTransactionConfig?.maxWaitMs ?? 2_000,
                    timeoutMs: sqliteTransactionConfig?.timeoutMs ?? 10_000,
                });
            const txOpts = sqliteTransactionConfig
                ? {
                    timeout: bounded?.timeout ?? sqliteTransactionConfig.timeoutMs,
                    maxWait: bounded?.maxWait ?? sqliteTransactionConfig.maxWaitMs,
                }
                : {
                    isolationLevel: "Serializable" as const,
                    timeout: bounded?.timeout ?? 10_000,
                    ...(bounded ? { maxWait: bounded.maxWait } : {}),
                };
            let result = attempt
                ? await runInsideGatedTransaction(attempt, () => db.$transaction(wrapped, txOpts))
                : await db.$transaction(wrapped, txOpts);
            if (attempt) accountRowClaims.end(attempt);
            releaseClaim?.();
            releaseClaim = null;
            releaseGate?.();
            releaseGate = null;
            for (let callback of result.callbacks) {
                try {
                    callback();
                } catch {
                    // Ignore callback failures; transactional result is already committed.
                }
            }
            return result.result;
        } catch (e) {
            if (attempt) {
                accountRowClaims.end(attempt);
                // Writes are recorded only inside the callback. An attempt that failed before its
                // callback ran keeps the rows of the last attempt that did, so the claim stays.
                if (transactionCallbackEntered) previousAccounts = new Set(attempt.accounts);
                if (e instanceof AccountRowClaimedError) previousAccounts.add(e.accountId);
            }
            releaseClaim?.();
            releaseClaim = null;
            releaseGate?.();
            releaseGate = null;
            const claimedRow = e instanceof AccountRowClaimedError;
            const acquisitionTimeout = isTransactionAcquisitionTimeout(e) && !transactionCallbackEntered;
            const retryable = claimedRow || acquisitionTimeout || isRetryableTransactionError({ provider, err: e });
            if (
                options.deadlineAtMs !== undefined
                && transactionCallbackEntered
                && (
                    Date.now() >= options.deadlineAtMs
                    || isPrismaErrorCode(e, "P2028")
                )
            ) {
                throw new TransactionDeadlineExceededError(e);
            }
            if (retryable && counter < maxRetries) {
                const nextAttempt = counter + 1;
                const retryDelayMs = sqliteTransactionConfig
                    ? resolveSqliteTransactionRetryDelayMs(nextAttempt, sqliteTransactionConfig)
                    // Exponential with jitter, so transactions that collided do not collide again
                    // in lockstep: 100ms, 200ms, 400ms ... capped at 1.6s, each scaled by 0.5-1.5x.
                    : resolvePostgresTransactionRetryDelayMs(nextAttempt);
                if (
                    sqliteTransactionConfig &&
                    !canStartAnotherSqliteTransactionAttempt({
                        config: sqliteTransactionConfig,
                        retryDelayMs,
                        startedAtMs,
                    })
                ) {
                    if (acquisitionTimeout) {
                        throw new TransactionAcquisitionUnavailableError(e);
                    }
                    throw e;
                }
                if (
                    options.deadlineAtMs !== undefined
                    && Date.now() + retryDelayMs >= options.deadlineAtMs
                ) {
                    throw new TransactionDeadlineExceededError(e);
                }
                counter = nextAttempt;
                if (claimedRow || isPrismaErrorCode(e, "P2034")) conflicts += 1;
                await delay(retryDelayMs);
                continue;
            }
            if (acquisitionTimeout) {
                if (options.deadlineAtMs !== undefined) {
                    throw new TransactionDeadlineExceededError(e);
                }
                throw new TransactionAcquisitionUnavailableError(e);
            }
            throw e;
        }
    }
}

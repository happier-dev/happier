import { performance } from "node:perf_hooks";
import { AsyncLocalStorage } from "node:async_hooks";
import { types } from "node:util";
import { TransactionConflictExhaustedError, TransactionAcquisitionUnavailableError, TransactionDeadlineExceededError, isTransactionDeadlineExceededError } from "@/storage/transactionErrors";
export { TransactionConflictExhaustedError, TransactionAcquisitionUnavailableError, TransactionDeadlineExceededError,
    isTransactionConflictExhaustedError, isTransactionAcquisitionUnavailableError, isTransactionDeadlineExceededError } from "@/storage/transactionErrors";
import {
    readDatabaseTransactionConfigFromEnv,
    readDatabaseTransactionTimeoutsFromEnv,
    resolveTransactionRetryDelayMs,
    type DatabaseTransactionConfig,
} from "@/config/databaseTransactions";
import type { DbProvider } from "@/config/databaseProvider";
import { recordDatabaseTransactionRetry } from "@/app/monitoring/metrics/sessionWriteMetrics";
import { readMetricsServerConfigFromEnv } from "@/config/monitoring";
import { databaseTransactionAdmissionWaitHistogram, readDatabasePoolLogFields } from "@/app/monitoring/metrics/databaseDriverMetrics";
import { delay } from "@/utils/runtime/delay";
import { db } from "@/storage/db";
import { getDbProviderFromEnv, getPooledTransactionAdmission, isPrismaErrorCode, prismaRuntime, withSqliteReadSnapshot, type TransactionClient } from "@/storage/prisma";
import { runWithPostgresTransactionFrame, type PostgresTransactionFrame } from "@/storage/prismaDriverAdapters";
import { isLockAdmissionDeadlineExceededError, LockAdmissionDeadlineExceededError } from "@/utils/runtime/lock";
import { isRetryableSqliteWriteError } from "@/storage/sqliteRetryClassifier";
import { readPrismaDriverErrorCause } from "@/storage/prismaErrors";
import { log } from "@/utils/logging/log";
import { createWebLatencyTransactionAttempt, readWebLatencyRequestId, settleWebLatencyTransactionAttempt,
    timeWebLatencyPhase, type WebLatencyTransactionAttempt } from '@/utils/webLatencyTrace';
import { flushAccountChangesInTx } from '@/app/changes/markAccountChanged';

import { isSqlTelemetryEnabled, recordSqlTransaction, withSqlOperationSite } from "@/utils/sqlTelemetry";

const measureAdmissionWait = readMetricsServerConfigFromEnv(process.env).enabled;

export type Tx = TransactionClient;
const transactionResultSymbol = Symbol('transaction-result');
/** Explicit projection of values that are allocated by terminal publication. */
export interface TransactionResult<T> {
    readonly [transactionResultSymbol]: true;
    resolveResult(): T;
}

export type ResolvedTransactionResult<T> = T extends TransactionResult<infer Result> ? Result : T;

export function transactionResult<T>(resolveResult: () => T): TransactionResult<T> {
    return { [transactionResultSymbol]: true, resolveResult };
}

function resolveTransactionResult<T>(value: T): ResolvedTransactionResult<T> {
    if (value && typeof value === 'object' && transactionResultSymbol in value
        && value[transactionResultSymbol] === true && 'resolveResult' in value
        && typeof value.resolveResult === 'function') {
        return value.resolveResult();
    }
    return value as ResolvedTransactionResult<T>;
}
export type InTxOptions = Readonly<{
    readOnly?: boolean;
    /**
     * With `readOnly`: the callback issues exactly one read statement, which is
     * atomic on its own. PostgreSQL and MySQL run it on the primary client with
     * no transaction, because the frame (BEGIN, isolation, READ ONLY, SHOW, SET
     * LOCAL, COMMIT) costs more CPU than the read. SQLite runs it on the
     * read-only connection, so it stays off the writer queue, without the
     * BEGIN/ROLLBACK frame. A callback that issues
     * two statements, or needs afterTx, must not set this. Combining it with
     * `prepare` or a deadline/timeout option is refused: none of them can apply.
     * The read carries only an operator's `statement_timeout`, as any direct
     * `db.*` read does; a cancellation projects as the transaction path's does.
     */
    singleStatementRead?: boolean;
    isolationLevel?: "Serializable" | "RepeatableRead" | "ReadCommitted";
    timeoutMs?: number;
    maxWaitMs?: number;
    deadlineAtMs?: number;
    signal?: AbortSignal;
    transactionClass?: string;
    /** A read snapshot can replay only before its caller publishes captured data. */
    canReplay?: () => boolean;
    /** Refresh before each attempt; the returned fence precedes callback reads. */
    prepare?: () => Promise<(tx: Tx) => Promise<void>>;
}>;

/** A coherent read view, without certifying a serial ordering with writers. */
export function inReadSnapshot<T>(read: (tx: Tx) => Promise<T>, options?: Pick<InTxOptions, "transactionClass" | "singleStatementRead" | "timeoutMs" | "signal" | "canReplay">): Promise<T> {
    // A snapshot captures caller-owned data; only write transaction results
    // participate in terminal publication projection.
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const txOptions: InTxOptions = {
        ...options,
        readOnly: true,
        isolationLevel: provider === "postgres" ? "RepeatableRead" : "Serializable",
    };
    return (isSqlTelemetryEnabled()
        ? withSqlOperationSite(() => runTransaction(read, txOptions, false, provider))
        : runTransaction(read, txOptions, false, provider)) as Promise<T>;
}

export type TransactionReplayReason = "session-account-audience-changed"
    | "session-machine-access-key-conflict"
    | "session-initial-access-admission-changed"
    | "discussion-participant-birth-admission-changed"
    | "automation-assignment-admission-changed"
    | "automation-turn-end-trigger-saved"
    | "automation-idle-pool-placement-changed"
    | "automation-event-source-status-conflict"
    | "automation-event-source-status-materialization-changed"
    | "workflow-observation-reservation-conflict"
    | "workflow-on-stop-address-changed"
    | "workflow-stop-progress"
    | "hosted-artifact-removal-mode-changed"
    | "username-admission-changed"
    | "review-verdict-changed"
    | "session-input-reply-progress-changed"
    | "autonomous-exchange-root-changed"
    | "follow-input-settlement-conflict"
    | "follow-rule-progress-conflict"
    | "follow-relation-progress-conflict"
    | "pending-activation-target-changed"
    | "deployment-environment-revision-changed"
    | "deployment-version-revision-changed"
    | "transaction-account-audience-changed"
    | "transaction-account-busy"
    | "home-settings-revision-changed"
    | "home-connection-descriptor-initial-publication-raced"
    | "home-provider-erased-spend-changed"
    | "directory-source-currentness-changed"
    | "usage-runtime-order-changed"
    | "usage-native-order-changed"
    | "usage-native-delete-overlap"
    | "usage-event-order-changed"
    | "native-coverage-overlap"
    | "public-profile-changed"
    | "plugin-intent-changed"
    | "artifact-review-link-revision-changed"
    | "artifact-hint-revision-changed"
    | "review-comment-create-identity-changed";

/** Abort the current transaction when its fenced audience no longer matches its reads. */
export class TransactionReplayRequiredError extends Error {
    constructor(readonly reason: TransactionReplayReason) {
        super("Database transaction must replay its current account audience");
        this.name = "TransactionReplayRequiredError";
    }
}

/** Thrown inside the interactive callback, whose rejection rolls back this
 * attempt. It must not masquerade as exhaustion of the containing request. */
class TransactionAttemptDeadlineExceededError extends Error {
    constructor() {
        super("Database transaction attempt deadline expired");
        this.name = "TransactionAttemptDeadlineExceededError";
    }
}

// Keyed by each transaction client's own JS object identity, so distinct Prisma
// transaction proxies sharing one backing target stay completely isolated without
// wrapping `tx` in an outer Proxy or writing properties onto the backing target.
const transactionContexts = new WeakMap<object, TransactionContext>();
const transactionProbeSymbol = Symbol("transaction-context-probe");
interface ActiveTransactionFrame {
    readonly tx: Tx;
    readonly context: TransactionContext;
    readonly parent: ActiveTransactionFrame | undefined;
    readonly usesProbeTrap: boolean;
}
const activeTransactionContextStorage = new AsyncLocalStorage<ActiveTransactionFrame>();
let activeProbeFrame: ActiveTransactionFrame | undefined;
let activeProbeToken: symbol | undefined;

interface TransactionContext extends TransactionContextView {
    callbacks: (() => unknown)[];
}

export interface TransactionContextView {
    readonly readOnly: boolean;
    readonly transactionClass: string;
    readonly requestId: string | undefined;
}

function proxyForwardsToTransactionClient(candidate: Tx, frame: ActiveTransactionFrame): boolean {
    const token = Symbol();
    if (frame.usesProbeTrap) {
        const previousFrame = activeProbeFrame;
        const previousToken = activeProbeToken;
        activeProbeFrame = frame;
        activeProbeToken = token;
        try {
            return (candidate as unknown as Record<symbol, unknown>)[transactionProbeSymbol] === token;
        } catch {
            return false;
        } finally {
            activeProbeFrame = previousFrame;
            activeProbeToken = previousToken;
        }
    }
    const probe = Symbol();
    let installed = false;
    try {
        if (!Object.isExtensible(frame.tx)) return false;
        installed = Reflect.set(frame.tx as unknown as object, probe, token);
        if (!installed) return false;
        return (candidate as unknown as Record<symbol, unknown>)[probe] === token;
    } catch {
        return false;
    } finally {
        if (installed) {
            try {
                Reflect.deleteProperty(frame.tx as unknown as object, probe);
            } catch {
                // Best-effort cleanup if a custom Proxy blocks deletion.
            }
        }
    }
}

function resolveTransactionContext(tx: Tx): TransactionContext | undefined {
    const direct = transactionContexts.get(tx);
    if (direct) return direct;
    // WeakMap-miss fallback only: support callers/harnesses that wrap `tx` in
    // `new Proxy(tx, ...)` while keeping zero outer Proxy overhead on the happy path.
    if (!tx || typeof tx !== "object" || tx === db || !types.isProxy(tx)) return undefined;
    for (let frame = activeTransactionContextStorage.getStore(); frame !== undefined; frame = frame.parent) {
        if (transactionContexts.get(frame.tx) !== frame.context) continue;
        if (proxyForwardsToTransactionClient(tx, frame)) return frame.context;
    }
    return undefined;
}

/** Native Prisma transaction proxies may share their property backing target. */
export function getTransactionContext(tx: Tx): object;
export function getTransactionContext(tx: Tx, options: Readonly<{ optional: true }>): TransactionContextView | undefined;
export function getTransactionContext(tx: Tx, options?: Readonly<{ optional: true }>): object | undefined {
    const context = resolveTransactionContext(tx);
    if (!context && !options?.optional) throw new Error('Account publication requires an inTx() transaction');
    return context;
}

function errorMessage(err: unknown): string {
    if (err instanceof Error && typeof err.message === "string") return err.message;
    if (err && typeof err === "object" && "message" in err) {
        const value = (err as { message?: unknown }).message;
        if (typeof value === "string") return value;
    }
    return "";
}

export function readPostgresTransactionSqlState(error: unknown): "40001" | "40P01" | "55P03" | "57014" | undefined {
    if (isPrismaErrorCode(error, "40001")) return "40001";
    if (isPrismaErrorCode(error, "40P01")) return "40P01";
    if (isPrismaErrorCode(error, "55P03")) return "55P03";
    if (isPrismaErrorCode(error, "57014")) return "57014";
    // Prisma errors carry the server SQLSTATE in their driver adapter cause.
    const code = readPrismaDriverErrorCause(error)?.code;
    if (code === "40001" || code === "40P01" || code === "55P03" || code === "57014") return code;
    return undefined;
}

/** Emit only fixed driver failure text: wrappers and DETAIL may contain SQL or values. */
function readContentFreeDriverErrorMessage(error: unknown): string | undefined {
    const message = readPrismaDriverErrorCause(error)?.message ?? errorMessage(error);
    return [
        'could not serialize access due to read/write dependencies among transactions',
        'could not serialize access due to concurrent update',
        'could not serialize access due to concurrent delete',
        'could not serialize access due to concurrent ddl',
        'deadlock detected',
        'canceling statement due to lock timeout',
        'canceling statement due to statement timeout',
    ].find(summary => message.toLowerCase().includes(summary));
}

/** A query-cancel/lock SQLSTATE alone does not identify a deadline (for example, user cancellation or NOWAIT). */
function isDriverDeadlineCancellation(sqlState: string | undefined, driverErrorMessage: string | undefined): boolean {
    return (sqlState === "57014" && driverErrorMessage === "canceling statement due to statement timeout")
        || (sqlState === "55P03" && driverErrorMessage === "canceling statement due to lock timeout");
}

export function isRetryableTransactionError(params: Readonly<{ provider: string; err: unknown }>): boolean {
    // Acquisition-shaped P2028 requires callback-entry context, which only inTx owns.
    if (isTransactionAcquisitionTimeout(params.err)) return false;
    if (params.provider === "postgres") {
        const sqlState = readPostgresTransactionSqlState(params.err);
        // Only genuine concurrency aborts can replay the complete operation.
        // Expired execution/acquisition and ordinary lock timeouts settle;
        // unstructured messages cannot authorize replay of an unknown outcome.
        return isPrismaErrorCode(params.err, "P2034") || sqlState === "40001" || sqlState === "40P01";
    }

    if (isPrismaErrorCode(params.err, "P2034")) return true;
    if (isExpiredTransactionError(params.err)) return true;
    if (params.err instanceof TransactionAttemptDeadlineExceededError) return true;

    if (params.provider === "sqlite") {
        if (isRetryableSqliteWriteError(params.err)) return true;
    }
    // Deadlock: InnoDB rolled the whole transaction back. A raw statement reports it only in its driver cause.
    if (params.provider === "mysql" && readPrismaDriverErrorCause(params.err)?.code === "1213") return true;

    return false;
}

function readTransactionErrorMessage(error: unknown): string {
    if (error && typeof error === "object" && "meta" in error) {
        const metaError = (error as { meta?: { error?: unknown } }).meta?.error;
        if (typeof metaError === "string") return metaError;
    }
    return errorMessage(error);
}

/** Prisma names the operation that found the expired transaction: query, batch query or commit. */
function isExpiredTransactionError(error: unknown): boolean {
    return isPrismaErrorCode(error, "P2028")
        && readTransactionErrorMessage(error).toLowerCase()
            .includes("cannot be executed on an expired transaction");
}

function isMissingPrismaTransactionError(error: unknown): boolean {
    return error instanceof prismaRuntime.PrismaClientKnownRequestError
        && error.code === "P2028"
        && readTransactionErrorMessage(error).startsWith("Transaction not found.");
}

export function isTransactionAcquisitionTimeout(error: unknown): boolean {
    return isPrismaErrorCode(error, "P2028")
        && readTransactionErrorMessage(error).toLowerCase().includes("unable to start a transaction");
}


export function afterTx(tx: Tx, callback: () => unknown) {
    // Golden rule:
    // - Do NOT emit socket updates inside a DB transaction.
    // - Instead, schedule them with afterTx so they only fire after commit.
    //
    // `afterTx` is only valid for transactions created via `inTx()`.
    const context = resolveTransactionContext(tx);
    if (!context) throw new Error('afterTx(tx, ...) called outside inTx() transaction');
    context.callbacks.push(callback);
}

/** Roll back a fallible part of domain work, including its queued publications and after-commit callbacks. */
export async function inTxSavepoint<T>(tx: Tx, work: (child: Tx) => Promise<T>): Promise<T> {
    const parent = resolveTransactionContext(tx);
    if (!parent || parent.readOnly) throw new Error('inTxSavepoint requires a writable inTx transaction');
    const context: TransactionContext = {
        readOnly: false, transactionClass: parent.transactionClass, requestId: parent.requestId, callbacks: [],
    };
    const result = await tx.$transaction(async child => {
        transactionContexts.set(child, context);
        try {
            const result = await work(child);
            await flushAccountChangesInTx(child);
            return result;
        } finally {
            transactionContexts.delete(child);
        }
    });
    parent.callbacks.push(...context.callbacks);
    return result;
}

function canStartAnotherSqliteTransactionAttempt(params: Readonly<{
    config: DatabaseTransactionConfig;
    retryDelayMs: number;
    startedAtMs: number;
}>): boolean {
    const elapsedMs = Date.now() - params.startedAtMs;
    const nextAttemptBudgetMs = params.config.maxWaitMs + params.config.timeoutMs;
    return elapsedMs + params.retryDelayMs + nextAttemptBudgetMs <= params.config.totalRetryBudgetMs;
}

async function prepareTransactionAttempt(
    prepare: NonNullable<InTxOptions["prepare"]>,
    deadlineAtMs?: number,
    transactionClass?: string,
) {
    // Apply the same attempt-admission deadline before preparation does IO;
    // the remaining budget is measured again before opening the transaction.
    if (deadlineAtMs !== undefined && Math.floor(deadlineAtMs - Date.now()) < 2) {
        throw new TransactionDeadlineExceededError(null, transactionClass);
    }
    return prepare();
}

/**
 * The operator's PostgreSQL `statement_timeout` in ms (0 = none), read by the
 * first transaction of this process. Operators configure it (postgresql.conf,
 * ALTER ROLE/DATABASE, connection options); the server never sets it at session
 * level, so re-reading it in every transaction was a round trip for a constant.
 * A change takes effect for transactions after a server restart.
 */
let operatorStatementTimeoutMs: number | undefined;

/** Test seam: a suite that changes the session setting re-discovers it. */
export function forgetPostgresOperatorStatementTimeoutForTests(): void {
    operatorStatementTimeoutMs = undefined;
}

async function readOperatorStatementTimeoutMs(tx: Tx): Promise<number> {
    if (operatorStatementTimeoutMs !== undefined) return operatorStatementTimeoutMs;
    // Utility commands leave the caller's first Serializable snapshot/fence
    // ordering intact. A SELECT set_config here would establish it too early.
    const [setting] = await tx.$queryRaw<Array<{ statement_timeout: string }>>`SHOW statement_timeout`;
    const match = /^(\d+)(ms|s|min|h|d)?$/.exec(setting.statement_timeout);
    if (!match) throw new Error("Invalid PostgreSQL statement_timeout setting");
    const multiplier = match[2] === "d" ? 86_400_000 : match[2] === "h" ? 3_600_000
        : match[2] === "min" ? 60_000 : match[2] === "s" ? 1_000 : 1;
    operatorStatementTimeoutMs = Number(match[1]) * multiplier;
    return operatorStatementTimeoutMs;
}

function resolvePostgresStatementBudgetMs(configuredMs: number, timeoutMs: number): number {
    return configuredMs !== 0 && configuredMs < timeoutMs ? configuredMs : timeoutMs;
}

async function applyPostgresStatementBudget(tx: Tx, timeoutMs: number, startedAtMs: number): Promise<void> {
    const configuredMs = await readOperatorStatementTimeoutMs(tx);
    const remainingMs = Math.floor(timeoutMs - (Date.now() - startedAtMs));
    if (remainingMs < 1) throw new TransactionAttemptDeadlineExceededError();
    // Set the attempt's SQL budget once, before the prepared fence and domain
    // callback, keeping a stricter operator limit. The value is always set
    // explicitly, so a limit the operator later loosens never leaves a
    // transaction unbounded. Prisma continues to own the interactive
    // transaction deadline, including between statements.
    const budgetMs = resolvePostgresStatementBudgetMs(configuredMs, remainingMs);
    // PostgreSQL SET accepts no bound parameter. This integer comes only from
    // the operator setting or the existing transaction budget.
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${budgetMs}`);
}

function readTransactionCallSite(stack: string | undefined): string | undefined {
    for (const line of stack?.split("\n").slice(1) ?? []) {
        // Emit only the source location. Function names and absolute paths are unnecessary.
        const location = /(?:^|[\\/])(?:sources|dist)[\\/]([^():]+:\d+:\d+)\)?$/.exec(line)?.[1];
        if (location && !/^(?:storage[\\/](?:inTx|captureReadSnapshot)\.|inTx\.)/.test(location)) return location;
    }
    return undefined;
}

export function inTx<T>(fn: (tx: Tx) => Promise<T>, options?: InTxOptions): Promise<ResolvedTransactionResult<T>> {
    return isSqlTelemetryEnabled()
        ? withSqlOperationSite(() => runTransaction(fn, options, true))
        : runTransaction(fn, options, true);
}

async function runTransaction<T>(
    fn: (tx: Tx) => Promise<T>,
    options?: InTxOptions,
    projectTransactionResult: boolean = true,
    knownProvider?: DbProvider,
): Promise<ResolvedTransactionResult<T>> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    const startedAtMs = Date.now();
    const provider = knownProvider ?? getDbProviderFromEnv(process.env, "postgres");
    const isReadOnly = options?.readOnly === true;
    if (options?.singleStatementRead && (options.prepare || options.deadlineAtMs !== undefined
        || options.timeoutMs !== undefined || options.maxWaitMs !== undefined || signal)) {
        throw new Error("singleStatementRead cannot combine with prepare or a deadline/timeout option");
    }
    if (provider === "sqlite" && isReadOnly) {
        if (options?.prepare) {
            const fence = await prepareTransactionAttempt(options.prepare, options.deadlineAtMs, options.transactionClass);
            return await withSqliteReadSnapshot(async tx => {
                await fence(tx);
                const result = await fn(tx);
                return projectTransactionResult ? resolveTransactionResult(result) : result as ResolvedTransactionResult<T>;
            }, { deadlineAtMs: options.deadlineAtMs });
        }
        return await withSqliteReadSnapshot(async tx => {
            const result = await fn(tx);
            return projectTransactionResult ? resolveTransactionResult(result) : result as ResolvedTransactionResult<T>;
        }, {
            deadlineAtMs: options?.deadlineAtMs, singleStatement: options?.singleStatementRead === true,
            timeoutMs: options?.timeoutMs, signal,
        });
    }
    if (isReadOnly && options?.singleStatementRead) {
        try {
            const result = await fn(db);
            return projectTransactionResult ? resolveTransactionResult(result) : result as ResolvedTransactionResult<T>;
        } catch (e) {
            const sqlState = readPostgresTransactionSqlState(e);
            if (sqlState !== "57014" && sqlState !== "55P03") throw e;
            const expired = isDriverDeadlineCancellation(sqlState, readContentFreeDriverErrorMessage(e));
            log({ module: "storage-tx", level: "warn", event: "single-statement-read", provider, sqlState,
                transactionClass: options.transactionClass ?? "unspecified",
                outcome: expired ? "deadline-exceeded" : "cancelled" }, "Single-statement database read was cancelled");
            if (expired) throw new TransactionDeadlineExceededError(e, options.transactionClass, "rolled_back");
            throw new TransactionConflictExhaustedError(e);
        }
    }
    const requestId = readWebLatencyRequestId();
    const invocation: { stack?: string } = {};
    Error.captureStackTrace(invocation, runTransaction);
    let configuredMaxWaitMs = options?.maxWaitMs;
    let configuredTimeoutMs = options?.timeoutMs;
    if (configuredMaxWaitMs === undefined || configuredTimeoutMs === undefined) {
        const timeouts = readDatabaseTransactionTimeoutsFromEnv(process.env, provider);
        configuredMaxWaitMs ??= timeouts.maxWaitMs;
        configuredTimeoutMs ??= timeouts.timeoutMs;
    }
    let transactionConfig: DatabaseTransactionConfig | undefined;
    // One operation owns preparation, admission, execution and retry backoff.
    // Legacy PostgreSQL callers derive it from the existing phase allowances;
    // never import SQLite's total retry budget or renew it on replay.
    const deadlineAtMs = options?.deadlineAtMs ?? (provider === "postgres"
        ? startedAtMs + configuredMaxWaitMs + configuredTimeoutMs : undefined);
    const admission = provider === "postgres" ? getPooledTransactionAdmission() : undefined;
    const webLatencyTraceEnabled = process.env.HAPPIER_WEB_LATENCY_TRACE === '1';
    let counter = 0;
    let ambiguousAttemptFailure: { error: unknown } | undefined;
    let transactionCallbackEntered = false;
    let transactionCallbackCompleted = false;
    let attemptTrace: WebLatencyTransactionAttempt | undefined;
    let wrapped = async (tx: Tx, timeoutMs: number, acquisitionDeadlineAtMs: number, fence?: (tx: Tx) => Promise<void>, trace?: WebLatencyTransactionAttempt, postgresFrame?: PostgresTransactionFrame) => {
        const attemptStartedAtMs = Date.now();
        if (isSqlTelemetryEnabled()) recordSqlTransaction();
        if (trace) trace.nativeCallbackStartedAtMs = attemptStartedAtMs;
        const connectionLost = postgresFrame?.connectionLost;
        connectionLost?.throwIfAborted();
        signal?.throwIfAborted();
        if (deadlineAtMs !== undefined && attemptStartedAtMs >= deadlineAtMs) {
            throw new TransactionDeadlineExceededError(null, options?.transactionClass);
        }
        // Prisma's acquisition can be followed by a delayed BEGIN acknowledgement.
        if (attemptStartedAtMs >= acquisitionDeadlineAtMs) throw new LockAdmissionDeadlineExceededError();
        transactionCallbackEntered = true;

        const expiresAtMs = Math.min(attemptStartedAtMs + timeoutMs, deadlineAtMs ?? Infinity);
        const assertActive = () => {
            connectionLost?.throwIfAborted();
            signal?.throwIfAborted();
            if (Date.now() >= expiresAtMs) throw new TransactionAttemptDeadlineExceededError();
        };
        const executeCallback = async () => {
            if (provider === "postgres" && isReadOnly && !postgresFrame?.appliedReadOnly) {
                await tx.$executeRaw`SET TRANSACTION READ ONLY`;
            }
            if (provider === "postgres") {
                // Prisma's interactive deadline does not interrupt an in-flight SQL
                // lock wait. Bound each SQL statement using the initial attempt budget;
                // a late statement may finish after the interactive deadline.
                if (postgresFrame?.appliedStatementTimeoutMs !== undefined) {
                    const remainingMs = Math.floor(timeoutMs - (Date.now() - attemptStartedAtMs));
                    if (remainingMs < 1) throw new TransactionAttemptDeadlineExceededError();
                } else {
                    await applyPostgresStatementBudget(tx, timeoutMs, attemptStartedAtMs);
                }
            }
            // Associate per-attempt state in WeakMap keyed by the transaction client's
            // own object identity, avoiding a per-attempt Proxy wrapper on the happy path.
            // Fall back to a thin Proxy only if a mock client is reused concurrently
            // or inside a nested inTx so shared-target Prisma proxies stay distinguishable.
            const context: TransactionContext = {
                callbacks: [], readOnly: isReadOnly,
                transactionClass: options?.transactionClass ?? "unspecified",
                requestId,
            };
            const parentFrame = activeTransactionContextStorage.getStore();
            const needsScopedProxy = parentFrame !== undefined || transactionContexts.has(tx);
            let frame!: ActiveTransactionFrame;
            const scopedTx = needsScopedProxy
                ? new Proxy(tx, {
                    get(target, property) {
                        if (property === transactionProbeSymbol) {
                            return activeProbeFrame === frame ? activeProbeToken : undefined;
                        }
                        return Reflect.get(target, property, target);
                    },
                })
                : tx;
            frame = { tx: scopedTx, context, parent: parentFrame, usesProbeTrap: needsScopedProxy };
            transactionContexts.set(scopedTx, context);
            try {
                return await activeTransactionContextStorage.run(frame, async () => {
                    assertActive();
                    if (fence) await fence(scopedTx);
                    assertActive();
                    const result = webLatencyTraceEnabled
                        ? await timeWebLatencyPhase('db.transaction.callback', () => fn(scopedTx), options?.transactionClass)
                        : await fn(scopedTx);
                    assertActive();
                    if (!isReadOnly) {
                        await flushAccountChangesInTx(scopedTx);
                    }
                    if (trace) trace.publicationCompletedAtMs = Date.now();
                    const resolvedResult = projectTransactionResult
                        ? resolveTransactionResult(result)
                        : result as ResolvedTransactionResult<T>;
                    assertActive();
                    return { result: resolvedResult, callbacks: context.callbacks };
                });
            } finally {
                transactionContexts.delete(scopedTx);
            }
        };

        // The native timeout releases PostgreSQL's connection but Prisma still
        // waits for the user callback to settle. Reject inside that callback
        // on the same budget so it cannot keep the operation pending.
        let stopWaiting = () => {};
        const stopped = new Promise<never>((_resolve, reject) => {
            const abort = () => reject(signal?.reason);
            const disconnect = () => reject(connectionLost?.reason);
            const timeout = setTimeout(() => reject(new TransactionAttemptDeadlineExceededError()),
                Math.max(0, expiresAtMs - Date.now()));
            timeout.unref();
            signal?.addEventListener("abort", abort, { once: true });
            connectionLost?.addEventListener("abort", disconnect, { once: true });
            stopWaiting = () => {
                clearTimeout(timeout);
                signal?.removeEventListener("abort", abort);
                connectionLost?.removeEventListener("abort", disconnect);
            };
        });
        try {
            const result = await Promise.race([executeCallback(), stopped]);
            assertActive();
            transactionCallbackCompleted = true;
            return result;
        } finally {
            stopWaiting();
            if (trace) trace.nativeCallbackEndedAtMs = Date.now();
        }
    }
    while (true) {
        let transactionStartSubmitted = false;
        transactionCallbackEntered = false;
        transactionCallbackCompleted = false;
        attemptTrace = webLatencyTraceEnabled ? createWebLatencyTransactionAttempt({
            transactionClass: options?.transactionClass ?? 'unspecified', provider,
            isolationLevel: provider === 'sqlite' ? null : options?.isolationLevel ?? 'ReadCommitted',
            entryAtMs: startedAtMs, deadlineAtMs: deadlineAtMs ?? null, configuredMaxWaitMs, configuredTimeoutMs,
        }) : undefined;
        try {
            const fence = options?.prepare
                ? await prepareTransactionAttempt(options.prepare, deadlineAtMs, options.transactionClass)
                : undefined;
            const acquisitionStartedAtMs = Date.now();
            if (attemptTrace) attemptTrace.admissionSubmittedAtMs = acquisitionStartedAtMs;
            const acquisitionDeadlineAtMs = Math.min(acquisitionStartedAtMs + configuredMaxWaitMs, deadlineAtMs ?? Infinity);
            const admissionStartedAt = admission && measureAdmissionWait ? performance.now() : undefined;
            const attempt = async () => {
                if (admissionStartedAt !== undefined) {
                    databaseTransactionAdmissionWaitHistogram.observe(performance.now() - admissionStartedAt);
                }
                signal?.throwIfAborted();
                if (attemptTrace) attemptTrace.admissionAcquiredAtMs = Date.now();
                const remainingMs = deadlineAtMs === undefined
                    ? null
                    : Math.floor(deadlineAtMs - Date.now());
                if (remainingMs !== null && remainingMs < 2) {
                    throw new TransactionDeadlineExceededError(null, options?.transactionClass);
                }
                // Local admission and Prisma acquisition consume the same budget.
                // Recompute after queueing, before opening any pooled transaction.
                const remainingMaxWaitMs = admission
                    ? configuredMaxWaitMs - (Date.now() - acquisitionStartedAtMs) : configuredMaxWaitMs;
                if (remainingMaxWaitMs < 1) throw new LockAdmissionDeadlineExceededError();
                const boundedMaxWaitMs = remainingMs === null
                    ? remainingMaxWaitMs
                    : Math.max(1, Math.min(remainingMaxWaitMs, Math.floor(remainingMs / 3)));
                const boundedTimeoutMs = remainingMs === null
                    ? configuredTimeoutMs
                    : Math.max(1, Math.min(configuredTimeoutMs, remainingMs - boundedMaxWaitMs));
                const attemptAcquisitionDeadlineAtMs = Math.min(acquisitionDeadlineAtMs, Date.now() + boundedMaxWaitMs);
                // Admission stability precedes domain reads; resource locks/CAS
                // protect domain writes and Account publication flushes last.
                // Keep Serializable opt-in for predicates not protected by those
                // locks/CAS. Isolation cannot change after a caller has read rows.
                // Coherent readers use inReadSnapshot rather than joining SSI.
                const txOpts =
                    provider === "sqlite"
                        ? {
                              timeout: boundedTimeoutMs,
                              maxWait: boundedMaxWaitMs,
                          }
                        : {
                              isolationLevel: options?.isolationLevel ?? "ReadCommitted",
                              timeout: boundedTimeoutMs,
                              maxWait: boundedMaxWaitMs,
                          };
                if (attemptTrace) {
                    attemptTrace.boundedMaxWaitMs = boundedMaxWaitMs;
                    attemptTrace.boundedTimeoutMs = boundedTimeoutMs;
                }
                const trace = attemptTrace;
                transactionStartSubmitted = true;
                const runDbTransaction = (postgresFrame?: PostgresTransactionFrame) =>
                    db.$transaction(tx => wrapped(tx, boundedTimeoutMs, attemptAcquisitionDeadlineAtMs, fence, trace, postgresFrame), txOpts);
                const framedStatementTimeoutMs = operatorStatementTimeoutMs !== undefined
                    ? resolvePostgresStatementBudgetMs(operatorStatementTimeoutMs, boundedTimeoutMs)
                    : undefined;
                const executeDbTransaction = () => provider === "postgres"
                    ? runWithPostgresTransactionFrame({
                        readOnly: isReadOnly,
                        statementTimeoutMs: framedStatementTimeoutMs,
                        signal: isReadOnly ? signal : undefined,
                    }, runDbTransaction)
                    : runDbTransaction();
                return webLatencyTraceEnabled
                    ? await timeWebLatencyPhase('db.transaction.attempt', executeDbTransaction, options?.transactionClass, trace)
                    : await executeDbTransaction();
            };
            const result = admission
                ? await admission.inLock(attempt, { deadlineAtMs: acquisitionDeadlineAtMs })
                : await attempt();
            if (attemptTrace) settleWebLatencyTransactionAttempt(attemptTrace, 'committed');
            // The committed result stands, so a failed after-commit
            // callback never fails the transaction. It is still the
            // only signal that a post-commit consequence — a socket
            // eviction, an alert, a projection refresh — did not run,
            // so it is reported rather than discarded.
            const reportFailure = (callbackError: unknown) => log(
                { module: "storage-tx", level: "error" },
                "after-commit callback failed",
                callbackError,
            );
            for (let callback of result.callbacks) {
                try {
                    // Nobody waits for asynchronous work, but an unobserved
                    // rejection would shut the whole Home down.
                    void Promise.resolve(callback()).catch(reportFailure);
                } catch (callbackError) {
                    reportFailure(callbackError);
                }
            }
            return result.result;
        } catch (e) {
            // P2024 is the pool-acquisition form of the same pre-callback
            // failure. Reuse this owner's recovery budget and no-effect result;
            // a failure after callback entry must retain its outcome certainty.
            const acquisitionTimeout = !transactionCallbackEntered
                && (isLockAdmissionDeadlineExceededError(e) || isTransactionAcquisitionTimeout(e) || isPrismaErrorCode(e, "P2024"));
            const postgresAcquisitionTimeout = provider === "postgres" && acquisitionTimeout;
            const sqlState = provider === "postgres" ? readPostgresTransactionSqlState(e) : undefined;
            const driverErrorMessage = sqlState ? readContentFreeDriverErrorMessage(e) : undefined;
            const expired = isTransactionDeadlineExceededError(e) || isExpiredTransactionError(e)
                || e instanceof TransactionAttemptDeadlineExceededError || isDriverDeadlineCancellation(sqlState, driverErrorMessage);
            // Prisma evicts old closed-transaction diagnostics under churn. A
            // missing native transaction before our callback completes cannot
            // have committed: only $transaction may commit after that return.
            // After the return, the same error remains an unknown outcome.
            const missingBeforeCommit = transactionCallbackEntered && !transactionCallbackCompleted
                && isMissingPrismaTransactionError(e);
            const retryable = (provider !== "postgres" && (acquisitionTimeout || missingBeforeCommit))
                || (transactionCallbackEntered && e instanceof TransactionReplayRequiredError)
                || isRetryableTransactionError({ provider, err: e });
            const confirmedRollback = (transactionCallbackEntered && e instanceof TransactionReplayRequiredError)
                || missingBeforeCommit
                || (transactionCallbackEntered && e instanceof TransactionAttemptDeadlineExceededError)
                || isPrismaErrorCode(e, "P2034")
                // Prisma has already rolled back an expired interactive
                // transaction. Other P2028 states do not prove no commit.
                || isExpiredTransactionError(e)
                || sqlState === "40001" || sqlState === "40P01" || sqlState === "55P03" || sqlState === "57014";
            if (attemptTrace) settleWebLatencyTransactionAttempt(attemptTrace,
                acquisitionTimeout ? 'not-started' : confirmedRollback ? 'rolled-back' : 'unknown', e, sqlState);
            // Retryable transport failures and legacy message heuristics do
            // not prove an earlier attempt failed to commit. Later rollback or
            // acquisition failure cannot erase that unknown outcome.
            if (retryable && !acquisitionTimeout && !confirmedRollback) {
                ambiguousAttemptFailure ??= { error: e };
            }
            const reportFailure = () => {
                const meta = typeof e === "object" && e !== null && "meta" in e ? e.meta : undefined;
                const failedStatementRelation = typeof meta === "object" && meta !== null
                    && "modelName" in meta && typeof meta.modelName === "string" ? meta.modelName : undefined;
                const prismaCode = typeof e === "object" && e !== null && "code" in e
                    && typeof e.code === "string" && /^P\d{4}$/.test(e.code) ? e.code : undefined;
                // Reuse the recovery owner's classifications, never raw
                // Prisma messages (which may contain SQL and parameters).
                const prismaTransactionErrorKind = prismaCode !== "P2028" ? undefined
                    : acquisitionTimeout ? "acquisition-unavailable"
                    : isExpiredTransactionError(e) ? "expired-timeout"
                    : isMissingPrismaTransactionError(e) ? "transaction-not-found" : "unclassified";
                log({
                    requestId, callSite: readTransactionCallSite(invocation.stack),
                    module: "storage-tx", level: "warn", event: acquisitionTimeout ? "transaction-acquisition" : "transaction-rollback",
                    ...(postgresAcquisitionTimeout ? {
                        phase: !transactionStartSubmitted && isLockAdmissionDeadlineExceededError(e) ? "local-admission" : "transaction-start",
                        pool: readDatabasePoolLogFields(),
                    } : {}),
                    transactionClass: options?.transactionClass ?? "unspecified",
                    provider, sqlState, prismaCode, prismaTransactionErrorKind, failedStatementRelation,
                    outcome: acquisitionTimeout ? "acquisition-unavailable" : expired ? "deadline-exceeded" : "conflict-exhausted",
                    driverErrorCode: sqlState,
                    driverErrorMessage,
                    isolationLevel: provider === "sqlite" ? undefined : options?.isolationLevel ?? "ReadCommitted",
                    readOnly: options?.readOnly === true,
                    attempts: counter + 1,
                    ...(e instanceof TransactionReplayRequiredError ? { replayReason: e.reason } : {}),
                }, acquisitionTimeout ? "Database transaction acquisition is unavailable"
                    : expired ? "Database transaction deadline expired" : "Database transaction rollback recovery exhausted");
            };
            if (expired && transactionCallbackEntered) reportFailure();
            const throwExhausted = (): never => {
                if (postgresAcquisitionTimeout) reportFailure();
                if (isTransactionDeadlineExceededError(e)) {
                    throw ambiguousAttemptFailure
                        ? new TransactionDeadlineExceededError(ambiguousAttemptFailure.error, options?.transactionClass)
                        : e;
                }
                if (acquisitionTimeout && options?.deadlineAtMs !== undefined) {
                    throw new TransactionDeadlineExceededError(ambiguousAttemptFailure?.error ?? e, options?.transactionClass);
                }
                if (ambiguousAttemptFailure) throw ambiguousAttemptFailure.error;
                if (confirmedRollback || acquisitionTimeout) {
                    if (!postgresAcquisitionTimeout && (!expired || !transactionCallbackEntered)) reportFailure();
                    if (acquisitionTimeout) throw new TransactionAcquisitionUnavailableError(e);
                    if (expired) throw new TransactionDeadlineExceededError(e, options?.transactionClass, 'rolled_back');
                    throw new TransactionConflictExhaustedError(e);
                }
                throw e;
            };
            if (signal?.aborted && (isReadOnly || e === signal.reason)) throw signal.reason;
            if (provider === "postgres" && (confirmedRollback || acquisitionTimeout)
                && (!retryable || (deadlineAtMs !== undefined && Date.now() >= deadlineAtMs))) {
                // Execution/admission exhaustion never opens another window.
                // Keep this owner's established rollback/availability certainty.
                throwExhausted();
            }
            if (
                options?.deadlineAtMs !== undefined
                && transactionCallbackEntered
                && (Date.now() >= options.deadlineAtMs || isPrismaErrorCode(e, "P2028") || sqlState === "57014")
            ) {
                throw new TransactionDeadlineExceededError(ambiguousAttemptFailure?.error ?? e, options?.transactionClass,
                    !ambiguousAttemptFailure && confirmedRollback ? 'rolled_back' : undefined);
            }
            if (retryable) {
                transactionConfig ??= readDatabaseTransactionConfigFromEnv(process.env, provider);
            }
            if (retryable && transactionConfig && counter < transactionConfig.maxRetries && options?.canReplay?.() !== false) {
                const nextAttempt = counter + 1;
                const retryDelayMs = resolveTransactionRetryDelayMs({
                    attempt: nextAttempt,
                    retryBaseDelayMs: transactionConfig.retryBaseDelayMs,
                    retryMaxDelayMs: transactionConfig.retryMaxDelayMs,
                    retryJitterFactor: transactionConfig.retryJitterFactor,
                });
                if (
                    provider === "sqlite" &&
                    !canStartAnotherSqliteTransactionAttempt({
                        config: transactionConfig,
                        retryDelayMs,
                        startedAtMs,
                    })
                ) {
                    throwExhausted();
                }
                if (deadlineAtMs !== undefined && Date.now() + retryDelayMs >= deadlineAtMs) {
                    if (provider === "postgres") throwExhausted();
                    throw new TransactionDeadlineExceededError(ambiguousAttemptFailure?.error ?? e, options?.transactionClass,
                        !ambiguousAttemptFailure && confirmedRollback ? 'rolled_back' : undefined);
                }
                counter = nextAttempt;
                recordDatabaseTransactionRetry(provider);
                await delay(retryDelayMs);
                continue;
            }
            throwExhausted();
        }
    }
}

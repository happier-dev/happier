import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readRuntimeHomeBaseEnv } from '@/app/home/settings/startupHomeEnv';
import { log, logger } from '@/utils/logging/log';
import { readPrismaDriverErrorCause } from '@/storage/prismaErrors';

let cachedFrozenTraceEnv: object | null = null;
let cachedFrozenTraceEnabled = false;

/** O(1) check against the frozen post-startup env snapshot; live `process.env` when unfrozen. */
export function isWebLatencyTraceEnabled(): boolean {
    const frozenBase = readRuntimeHomeBaseEnv();
    if (frozenBase !== null) {
        if (frozenBase !== cachedFrozenTraceEnv) {
            cachedFrozenTraceEnv = frozenBase;
            cachedFrozenTraceEnabled = frozenBase.HAPPIER_WEB_LATENCY_TRACE === '1';
        }
        return cachedFrozenTraceEnabled;
    }
    return process.env.HAPPIER_WEB_LATENCY_TRACE === '1';
}

import type { SqlTelemetryAccumulator } from '@/utils/sqlTelemetry';

const context = new AsyncLocalStorage<Readonly<{
    requestId?: string;
    sessionId?: string;
    sequence: { next: number; sqliteStatementAttempts?: number };
    spanId?: number;
    parentSpanId?: number;
    attempt?: WebLatencyTransactionAttempt;
    driverStatements?: true;
    sqlTelemetry?: SqlTelemetryAccumulator;
    sqlOperationSite?: string;
}>>();

export function runWithWebLatencySqlTelemetry<T>(sqlTelemetry: SqlTelemetryAccumulator, run: () => T): T {
    const parent = context.getStore();
    return context.run({ sequence: { next: 0 }, ...parent, sqlTelemetry }, run);
}

export function readWebLatencySqlTelemetry(): SqlTelemetryAccumulator | undefined {
    return context.getStore()?.sqlTelemetry;
}

export function runWithWebLatencySqlOperationSite<T>(sqlOperationSite: string | undefined, run: () => T): T {
    const parent = context.getStore();
    return parent ? context.run({ ...parent, sqlOperationSite }, run) : run();
}

export function readWebLatencySqlOperationSite(): string | undefined {
    return context.getStore()?.sqlOperationSite;
}

type WebLatencyPhaseDetails = Readonly<{
    rowCount?: number;
    pool?: Readonly<{ totalCount: number; idleCount: number; waitingCount: number; max?: number; pool_timeout?: number }> | null;
}>;

/** Mutable capture belongs to one managed attempt; absent phases remain explicit. */
export interface WebLatencyTransactionAttempt {
    readonly requestId: string | undefined;
    readonly attemptId: number;
    readonly transactionClass: string;
    readonly provider: string;
    readonly isolationLevel: string | null;
    readonly entryAtMs: number;
    readonly deadlineAtMs: number | null;
    readonly configuredMaxWaitMs: number;
    readonly configuredTimeoutMs: number;
    admissionSubmittedAtMs: number | null;
    admissionAcquiredAtMs: number | null;
    nativeCallbackStartedAtMs: number | null;
    nativeCallbackEndedAtMs: number | null;
    publicationCompletedAtMs: number | null;
    boundedMaxWaitMs: number | null;
    boundedTimeoutMs: number | null;
    failedSqlPhase?: string;
}

let unattributedAttemptSequence = 0;

/** Call only behind the enabled check, so disabled attempts allocate nothing. */
export function createWebLatencyTransactionAttempt(input: Pick<WebLatencyTransactionAttempt,
    'transactionClass' | 'provider' | 'isolationLevel' | 'entryAtMs' | 'deadlineAtMs'
    | 'configuredMaxWaitMs' | 'configuredTimeoutMs'>): WebLatencyTransactionAttempt {
    const current = context.getStore();
    return { ...input, transactionClass: /^[a-z0-9_.-]+$/iu.test(input.transactionClass) ? input.transactionClass : 'unspecified',
        requestId: current?.requestId, attemptId: current ? ++current.sequence.next : ++unattributedAttemptSequence,
        admissionSubmittedAtMs: null, admissionAcquiredAtMs: null, nativeCallbackStartedAtMs: null,
        nativeCallbackEndedAtMs: null, publicationCompletedAtMs: null, boundedMaxWaitMs: null, boundedTimeoutMs: null };
}

/** A PostgreSQL SQLSTATE from the driver cause; never its message. */
function readSqlState(error: unknown): string | undefined {
    const code = readPrismaDriverErrorCause(error)?.code;
    return code !== undefined && /^[0-9A-Z]{5}$/u.test(code) ? code : undefined;
}

/** One content-free settlement record, using inTx's existing outcome certainty. */
export function settleWebLatencyTransactionAttempt(attempt: WebLatencyTransactionAttempt,
    settlement: 'committed' | 'rolled-back' | 'not-started' | 'unknown', error?: unknown, sqlState?: string): void {
    try {
        if (!logger.isLevelEnabled('trace')) return;
        const meta = error && typeof error === 'object' && 'meta' in error ? error.meta : undefined;
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            && /^P\d{4}$/u.test(error.code) ? error.code : undefined;
        const message = meta && typeof meta === 'object' && 'error' in meta && typeof meta.error === 'string' ? meta.error
            : error instanceof Error ? error.message : '';
        // Parse only Prisma's fixed expired-transaction diagnostic. Never emit
        // the message, model names, SQL, parameters or arbitrary metadata.
        const discovery = code === 'P2028' ? /\b(query|batch query|commit) cannot be executed on an expired transaction/iu.exec(message) : null;
        const timing = discovery ? /The timeout for this transaction was (\d+) ms, however (\d+) ms passed/iu.exec(message) : null;
        const settledAtMs = Date.now();
        const nativeSqlState = sqlState ?? readSqlState(error);
        log({ level: 'trace', module: 'web-latency', phase: 'db.transaction.phases', ...attempt,
            settledAtMs, elapsedMs: settledAtMs - attempt.entryAtMs, settlement,
            ...(code ? { code } : {}), ...(nativeSqlState ? { sqlState: nativeSqlState } : {}),
            ...(discovery ? { discoveryPoint: discovery[1].toLowerCase() } : {}),
            ...(timing && Number.isSafeInteger(Number(timing[1])) && Number.isSafeInteger(Number(timing[2]))
                ? { nativeTimeoutMs: Number(timing[1]), nativeElapsedMs: Number(timing[2]) } : {}),
        }, '[web-latency]');
    } catch { /* Diagnostic only: preserve the transaction's result/failure. */ }
}

const WEB_LATENCY_UUID_REQUEST_ID_RE = /^(?:new-session-attempt-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

function isValidWebLatencyRequestId(value: string): boolean {
    const len = value.length;
    if (len >= 5
        && (value.charCodeAt(0) | 32) === 114
        && (value.charCodeAt(1) | 32) === 101
        && (value.charCodeAt(2) | 32) === 113
        && value.charCodeAt(3) === 45) {
        for (let i = 4; i < len; i += 1) {
            const c = value.charCodeAt(i);
            const lower = c | 32;
            if (!((c >= 48 && c <= 57) || (lower >= 97 && lower <= 122))) return false;
        }
        return true;
    }
    return (len === 36 || len === 56) && WEB_LATENCY_UUID_REQUEST_ID_RE.test(value);
}

export function withWebLatencyTrace<T>(requestId: unknown, operation: () => T, sessionId?: string): T {
    // Nested action dispatch keeps the request's identity and span sequence.
    const current = context.getStore();
    if (current) return sessionId && !current.sessionId
        ? context.run({ ...current, sessionId }, operation) : operation();
    // RPC forwards need the existing HTTP root even when detailed phase timing
    // is disabled. Emission and SQL annotation keep their own existing gate.
    return typeof requestId === 'string' && isValidWebLatencyRequestId(requestId)
        ? context.run({ requestId, ...(sessionId ? { sessionId } : {}), sequence: { next: 0 } }, operation) : operation();
}

/** The existing trace owner admits only content-free request identities. */
export function readWebLatencyRequestId(): string | undefined {
    return context.getStore()?.requestId;
}

/** Called by the enabled SQLite binding before each single-statement attempt. */
export function recordWebLatencySqliteStatementAttempt(): void {
    const current = context.getStore();
    if (current?.requestId) {
        current.sequence.sqliteStatementAttempts = (current.sequence.sqliteStatementAttempts ?? 0) + 1;
    }
}

/** Only explicitly selected owners emit driver detail in an existing request trace. */
export function withWebLatencyDriverStatements<T>(operation: () => T): T {
    if (!isWebLatencyTraceEnabled()) return operation();
    const current = context.getStore();
    return current?.requestId && logger.isLevelEnabled('trace')
        ? context.run({ ...current, driverStatements: true }, operation) : operation();
}

export function hasWebLatencyDriverStatements(): boolean {
    if (!isWebLatencyTraceEnabled()) return false;
    return context.getStore()?.driverStatements === true;
}

/** Only validated trace identities enter SQL; never copy input, Session ids or query values. */
export function annotateWebLatencyQuery(sql: string): string {
    if (!isWebLatencyTraceEnabled()) return sql;
    const current = context.getStore();
    return current?.requestId && current.spanId !== undefined
        ? `${sql}\n/* happier-web-latency:${current.requestId}:${current.spanId} */` : sql;
}

/** Identify dispatch and its asynchronous descendants; duration covers dispatch only. */
export function withWebLatencyProducerTrace<T>(producer: string, operation: () => T): T {
    if (!isWebLatencyTraceEnabled()) return operation();
    // Timers inherit their arming context; a later pass is a new producer.
    return context.run({ requestId: randomUUID(), sequence: { next: 0 } }, () => {
        const started = performance.now();
        try {
            return operation();
        } finally {
            recordWebLatencyPhase(producer, performance.now() - started);
        }
    });
}

export function timeWebLatencyPhase<T>(phase: string, operation: () => T | PromiseLike<T>, transactionClass?: string,
    attempt?: WebLatencyTransactionAttempt, describeResult?: (result: T) => WebLatencyPhaseDetails): Promise<T> {
    if (!isWebLatencyTraceEnabled()) {
        try {
            const value = operation();
            return value instanceof Promise ? value : Promise.resolve(value);
        } catch (error) {
            return Promise.reject(error);
        }
    }
    return timeWebLatencyPhaseEnabled(phase, operation, transactionClass, attempt, describeResult);
}

async function timeWebLatencyPhaseEnabled<T>(phase: string, operation: () => T | PromiseLike<T>, transactionClass?: string,
    attempt?: WebLatencyTransactionAttempt, describeResult?: (result: T) => WebLatencyPhaseDetails): Promise<T> {
    const started = performance.now();
    const parent: ReturnType<typeof context.getStore> = context.getStore()
        ?? (attempt ? { requestId: attempt.requestId, sequence: { next: attempt.attemptId } } : undefined);
    const span = parent ? { ...parent, spanId: ++parent.sequence.next,
        ...(parent.spanId === undefined ? {} : { parentSpanId: parent.spanId }), ...(attempt ? { attempt } : {}) } : undefined;
    let status: 'completed' | 'failed' = 'failed';
    let outcome: { code?: string; sqlState?: string } = {};
    let details: WebLatencyPhaseDetails | undefined;
    try {
        // Lazy promises (including Prisma queries) start when awaited. Keep that
        // assimilation inside the owning span rather than the caller's context.
        const result = await (span ? context.run(span, async () => await operation()) : operation());
        status = 'completed';
        try { details = describeResult?.(result); } catch { /* Diagnostic only. */ }
        return result;
    } catch (error) {
        if (span?.attempt && phase.startsWith('db.') && !phase.startsWith('db.transaction.')) span.attempt.failedSqlPhase = phase;
        // Diagnostic projection only: preserve the original exception and never log its message/SQL.
        try {
            if (typeof error === 'object' && error !== null) {
                if ('code' in error && typeof error.code === 'string' && /^P\d{4}$/u.test(error.code)) outcome.code = error.code;
                const sqlState = readSqlState(error);
                if (sqlState) outcome.sqlState = sqlState;
            }
        } catch { /* Diagnostics cannot replace the operation's failure. */ }
        throw error;
    } finally {
        emitWebLatencyPhase(phase, performance.now() - started, transactionClass, status, outcome, span, details);
    }
}

/** Lifecycle hooks already own their stopwatch; keep their output and scope identical. */
export function recordWebLatencyPhase(phase: string, elapsedMs: number, transactionClass?: string, details?: WebLatencyPhaseDetails): void {
    if (!isWebLatencyTraceEnabled()) return;
    emitWebLatencyPhase(phase, elapsedMs, transactionClass, undefined, undefined, context.getStore(), details);
}

function emitWebLatencyPhase(phase: string, elapsedMs: number, transactionClass?: string,
    status?: 'completed' | 'failed', outcome?: Readonly<{ code?: string; sqlState?: string }>, current?: ReturnType<typeof context.getStore>,
    details?: WebLatencyPhaseDetails): void {
    if (!isWebLatencyTraceEnabled()) return;
    const active = current === undefined ? context.getStore() : current;
    // Successful per-query/callback timings dominate long-lived diagnostic logs.
    // Keep request summaries and failed spans at debug; full SQL span detail is trace.
    const level = phase.startsWith('db.') && status !== 'failed' ? 'trace' : 'debug';
    try {
        if (!logger.isLevelEnabled(level)) return;
        const sqliteStatementAttempts = phase.startsWith('http.') ? active?.sequence.sqliteStatementAttempts : undefined;
        log({ level, module: 'web-latency', phase, elapsedMs,
        ...(sqliteStatementAttempts === undefined ? {} : { sqliteStatementAttempts }),
        ...details,
        ...(transactionClass ? { transactionClass } : {}),
        ...(status ? { status, ...outcome } : {}),
        ...(active ? { requestId: active.requestId, ...(active.sessionId ? { sessionId: active.sessionId } : {}),
            ...(active.spanId === undefined ? {} : { spanId: active.spanId }),
            ...(active.attempt ? { attemptId: active.attempt.attemptId } : {}),
            ...(active.parentSpanId === undefined ? {} : { parentSpanId: active.parentSpanId }) } : {}),
    }, '[web-latency]'); } catch { /* Diagnostic only. */ }
}

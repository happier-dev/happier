import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';

import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginDaemonDatabaseContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/daemonDatabases';
import { PluginContributionLocalIdSchema } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import type { PluginDaemonDatabaseContributionV1 } from '@happier-dev/protocol';
import type {
    DaemonDatabase,
    DaemonDatabaseExecutionResult,
    DaemonDatabaseIncumbentQueryFixture,
    DaemonDatabaseMigration,
    DaemonDatabaseMigrationReadTransaction,
    DaemonDatabaseMigrationTransaction,
    DaemonDatabaseOperationOptions,
    DaemonDatabaseRow,
    DaemonDatabaseRetentionChange,
    DaemonDatabaseService,
    DaemonDatabaseTransaction,
    DaemonDatabaseValue,
} from '@happier-dev/plugin-sdk/storage';
import type {
    PluginDaemonDatabaseRuntimeProjection as SdkPluginDaemonDatabaseRuntimeProjection,
} from '@happier-dev/plugin-sdk';

import type { PluginStorePaths } from '@/plugins/store/paths';

import { PluginContextServiceError } from './errors';
import {
    createDaemonDatabaseWorkerClient,
    type DaemonDatabaseWorkerClient,
    type DaemonDatabaseWorkerAllRequestOptions,
    type DaemonDatabaseWorkerLease,
    type DaemonDatabaseWorkerRequestOptions,
} from './daemonDatabaseWorker';
import { normalizePluginStorageNamespace } from './pluginNamespace';
import { resolveAnalyticsRetentionDays } from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';
import { runDatabaseRetention, type DaemonDatabaseRetentionOperation, type DaemonDatabaseRetentionPassResult } from './databaseRetention';

type DatabaseValue = DaemonDatabaseValue;
type DatabaseRow = DaemonDatabaseRow;
type DatabaseCancellation = DaemonDatabaseOperationOptions;
type DatabaseExecutionResult = DaemonDatabaseExecutionResult;
type DatabaseTransaction = DaemonDatabaseTransaction;
type DatabaseMigrationTransaction = DaemonDatabaseMigrationTransaction;
type DatabaseMigrationReadTransaction = DaemonDatabaseMigrationReadTransaction;
type DatabaseMigration = DaemonDatabaseMigration;
type DatabaseIncumbentQueryFixture = DaemonDatabaseIncumbentQueryFixture;
type DatabaseOpenOptions = Parameters<DaemonDatabaseService['database']>[1];
type ActiveDatabaseTransaction = Readonly<{
    handle: DatabaseTransaction;
    queryClassified<TRow extends DatabaseRow>(sql: string, values: readonly DatabaseValue[],
        options: DatabaseCancellation | undefined, classification: ReturnType<typeof assertClassifiedPluginStatement>): Promise<readonly TRow[]>;
    assertCommittable: () => void;
    end: () => void;
}>;

type NormalizedDatabaseOpenOptions = Readonly<{
    migrations: readonly DatabaseMigration[];
    incumbentQueryFixture: DatabaseIncumbentQueryFixture;
    signal?: AbortSignal;
}>;

export type PluginDaemonDatabaseLimits = Readonly<{
    /** Host configuration; no unmeasured quota default is manufactured here. */
    maximumDatabaseBytes: number;
    maximumInputBytes: number;
    maximumResultBytes: number;
    maximumResultRows: number;
    maximumAffectedRows: number;
    maximumElapsedMs: number;
}>;

export type PluginDaemonDatabasePreparedContract = Readonly<{
    id: string;
    incumbentQueryFixtureId: string;
    incumbentQueryFixture: DatabaseIncumbentQueryFixture;
}>;

export type PluginDaemonDatabaseQuiescence = Readonly<{
    /** Restores the incumbent owner only when candidate preparation does not adopt. */
    resume(): Promise<void>;
}>;

type PreparedDatabaseContract = PluginDaemonDatabasePreparedContract;
type DatabaseStorageScope = Required<DaemonDatabaseService>;
type DatabaseHandle = DaemonDatabase;

export type PluginDaemonDatabaseOwner = Readonly<{
    /** The private producer that the public storage facade binds into `storage.daemon`. */
    storage: DatabaseStorageScope;
    prepareDatabase(name: string, options: DatabaseOpenOptions): Promise<void>;
    runRetention(days: number | null, nowMs: number, operation?: DaemonDatabaseRetentionOperation): Promise<DaemonDatabaseRetentionPassResult>;
    /** Candidate lifecycle consumes this exact generation-owned fixture registry after adoption. */
    readPreparedContracts: () => readonly PreparedDatabaseContract[];
    /** Candidate preparation drains incumbent SQLite workers while retaining its handles. */
    quiesce: () => Promise<PluginDaemonDatabaseQuiescence>;
    /** Retirement/shutdown/removal waits for in-flight work, then releases OS handles. */
    close: () => Promise<void>;
}>;

type DatabaseEntry = {
    readonly localId: string;
    readonly filePath: string;
    readonly worker: DaemonDatabaseWorkerClient;
    tail: Promise<void>;
    initialized: Promise<boolean> | null;
    pageBytes: number | null;
    retainedOverheadBytes: number;
    readPendingPageBytes: (() => Promise<number>) | null;
    /** Connection-local SQLite policy is reapplied only when the child changes. */
    configuredWorkerSessionId: number | null;
    /** True once the persisted header is confirmed in auto_vacuum=INCREMENTAL (2). */
    incrementalAutoVacuumVerified: boolean;
    /** True while a prior retention DELETE still owes a queued page-reclamation pass. */
    pendingPageReclaim: boolean;
    /** True once this owner entry has checked or reclaimed pre-existing freelist pages on a retention pass. */
    coldFreelistChecked: boolean;
    closed: boolean;
};

type SqliteRunResult = Readonly<{
    changes?: unknown;
    lastInsertRowid?: unknown;
    lastInsertRowId?: unknown;
}>;

const databaseOperationContext = new AsyncLocalStorage<ReadonlySet<DatabaseEntry>>();
const LEDGER_TABLE = '_happier_plugin_schema';
const DATABASE_FILE_SUFFIX = '.sqlite';

function fail(code: string, message: string, retryable = false): never {
    throw new PluginContextServiceError(code, message, retryable);
}

function projectDatabaseOpenError(error: unknown): unknown {
    if (isPluginError(error)) return error;
    const failureCause = projectActionFailureCauseV1(error, 'plugin.daemon_database_open', {
        allowUnknownErrorCode: isNonArrayRecord(error) && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code),
    });
    return new PluginError({
        code: 'daemon_database_unavailable',
        message: 'Could not open plugin daemon database storage',
        failureCause,
    });
}

function requirePositiveSafeInteger(value: number, name: string): number {
    if (!Number.isSafeInteger(value) || value <= 0) {
        fail('daemon_database_limits_invalid', `${name} must be a positive safe integer`);
    }
    return value;
}

function validateLimits(limits: PluginDaemonDatabaseLimits): PluginDaemonDatabaseLimits {
    return Object.freeze({
        maximumDatabaseBytes: limits.maximumDatabaseBytes === 0 ? 0 : requirePositiveSafeInteger(limits.maximumDatabaseBytes, 'maximumDatabaseBytes'),
        maximumInputBytes: requirePositiveSafeInteger(limits.maximumInputBytes, 'maximumInputBytes'),
        maximumResultBytes: requirePositiveSafeInteger(limits.maximumResultBytes, 'maximumResultBytes'),
        maximumResultRows: requirePositiveSafeInteger(limits.maximumResultRows, 'maximumResultRows'),
        maximumAffectedRows: requirePositiveSafeInteger(limits.maximumAffectedRows, 'maximumAffectedRows'),
        maximumElapsedMs: requirePositiveSafeInteger(limits.maximumElapsedMs, 'maximumElapsedMs'),
    });
}

function assertCurrent(params: Readonly<{
    signal: AbortSignal;
    isOccurrenceCurrent: () => boolean;
    operationSignal?: AbortSignal;
}>): void {
    if (params.signal.aborted || params.operationSignal?.aborted) {
        fail('daemon_database_cancelled', 'Plugin daemon database operation was cancelled', true);
    }
    if (!params.isOccurrenceCurrent()) {
        fail('plugin_generation_stale', 'Plugin daemon database invocation generation is stale');
    }
}

function assertDatabaseLocalId(value: string): string {
    const parsed = PluginContributionLocalIdSchema.safeParse(value);
    if (!parsed.success) {
        fail('daemon_database_id_invalid', 'Daemon database name must be a canonical bounded plugin-local id');
    }
    return parsed.data;
}

function assertRuntimeIdentity(value: string, label: string): string {
    const parsed = PluginContributionLocalIdSchema.safeParse(value);
    if (!parsed.success) {
        fail('daemon_database_declaration_mismatch', `${label} must be a canonical bounded local id`);
    }
    return parsed.data;
}

function assertMigrationSequence(
    migrations: readonly Readonly<{ version: number; id: string }>[],
    label: string,
): void {
    let previousVersion = 0;
    const ids = new Set<string>();
    for (const migration of migrations) {
        if (!Number.isSafeInteger(migration.version) || migration.version <= previousVersion) {
            fail('daemon_database_declaration_mismatch', `${label} migrations must be positive and strictly ascending`);
        }
        const id = assertRuntimeIdentity(migration.id, `${label} migration id`);
        if (ids.has(id)) {
            fail('daemon_database_declaration_mismatch', `${label} migration ids must be unique`);
        }
        ids.add(id);
        previousVersion = migration.version;
    }
}

function normalizeDatabaseOpenOptions(options: DatabaseOpenOptions): NormalizedDatabaseOpenOptions {
    return Object.freeze({
        migrations: Object.freeze([...(options.migrations ?? [])]),
        incumbentQueryFixture: options.incumbentQueryFixture,
        ...(options.signal ? { signal: options.signal } : {}),
    });
}

function byteLengthOfValue(value: DatabaseValue): number {
    if (value === null) return 1;
    if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
    if (typeof value === 'number') return 8;
    if (typeof value === 'bigint') return Buffer.byteLength(value.toString(), 'utf8');
    return value.byteLength;
}

function assertDatabaseValue(value: unknown): asserts value is DatabaseValue {
    if (value === null || typeof value === 'string' || typeof value === 'bigint') return;
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (value instanceof Uint8Array) return;
    fail('daemon_database_value_invalid', 'SQLite parameters and results must use supported scalar values');
}

function assertParameters(params: readonly DatabaseValue[], maximumInputBytes: number, sql: string): void {
    let total = Buffer.byteLength(sql, 'utf8');
    for (const value of params) {
        assertDatabaseValue(value);
        total += byteLengthOfValue(value);
        if (total > maximumInputBytes) {
            fail('daemon_database_input_too_large', 'SQLite statement input exceeds the daemon database limit');
        }
    }
    if (total > maximumInputBytes) {
        fail('daemon_database_input_too_large', 'SQLite statement input exceeds the daemon database limit');
    }
}

const SQLITE_TABLE_SOURCE_CLAUSE_BOUNDARIES = new Set([
    'SELECT', 'WHERE', 'ON', 'USING', 'SET', 'VALUES', 'RETURNING',
    'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'WINDOW', 'UNION', 'INTERSECT',
    'EXCEPT',
]);

function followsTableSourceSeparator(source: string): boolean {
    let cursor = source.length - 1;
    const skipWhitespace = (): void => {
        while (cursor >= 0 && /\s/u.test(source[cursor]!)) cursor -= 1;
    };
    const previousWord = (): Readonly<{ word: string; start: number }> | null => {
        skipWhitespace();
        const end = cursor + 1;
        while (cursor >= 0 && /[A-Z0-9_]/iu.test(source[cursor]!)) cursor -= 1;
        return end === cursor + 1
            ? null
            : { word: source.slice(cursor + 1, end).toUpperCase(), start: cursor + 1 };
    };

    skipWhitespace();
    while (source[cursor] === '(') {
        cursor -= 1;
        skipWhitespace();
    }
    const direct = previousWord();
    if (direct?.word === 'FROM' || direct?.word === 'JOIN') return true;
    cursor = direct ? direct.start - 1 : cursor;
    skipWhitespace();
    if (source[cursor] !== ',') return false;
    cursor -= 1;

    let closedParentheses = 0;
    while (cursor >= 0) {
        skipWhitespace();
        const character = source[cursor];
        if (character === ')') {
            closedParentheses += 1;
            cursor -= 1;
            continue;
        }
        if (character === '(') {
            cursor -= 1;
            if (closedParentheses > 0) {
                closedParentheses -= 1;
                continue;
            }
            const owner = previousWord();
            if (owner?.word === 'FROM' || owner?.word === 'JOIN') return true;
            // An unmatched parenthesis owned by a word is a function or
            // expression argument, not a parenthesized table-source list.
            if (owner) return false;
            continue;
        }
        if (/[A-Z0-9_]/iu.test(character ?? '')) {
            const token = previousWord();
            if (!token) return false;
            if (closedParentheses === 0) {
                if (token.word === 'FROM' || token.word === 'JOIN') return true;
                if (SQLITE_TABLE_SOURCE_CLAUSE_BOUNDARIES.has(token.word)) return false;
            }
            continue;
        }
        cursor -= 1;
    }
    return false;
}

/**
 * SQLite's Node/Bun sync adapters expose a prepared statement but not the
 * parser tail pointer. This is intentionally a one-statement boundary scan,
 * not a migration splitter: SQLite still parses the submitted source, while
 * this scan refuses any non-comment token after the first complete statement.
 */
function stripCommentsAndValidateTail(sql: string): Readonly<{
    stripped: string;
    singleQuotedIdentifiers: readonly string[];
}> {
    let state: 'plain' | 'single' | 'double' | 'backtick' | 'bracket' | 'lineComment' | 'blockComment' = 'plain';
    let sawTerminator = false;
    let stripped = '';
    let singleQuotedToken = '';
    let singleQuotedIdentifier = false;
    const singleQuotedIdentifiers: string[] = [];

    for (let index = 0; index < sql.length; index += 1) {
        const character = sql[index]!;
        const next = sql[index + 1];

        if (state === 'lineComment') {
            if (character === '\n' || character === '\r') {
                state = 'plain';
                stripped += ' ';
            }
            continue;
        }
        if (state === 'blockComment') {
            if (character === '*' && next === '/') {
                index += 1;
                state = 'plain';
                stripped += ' ';
            }
            continue;
        }
        if (state === 'single') {
            stripped += ' ';
            if (character === "'") {
                if (next === "'") {
                    index += 1;
                    stripped += ' ';
                    singleQuotedToken += "'";
                } else {
                    if (singleQuotedIdentifier) {
                        singleQuotedIdentifiers.push(singleQuotedToken);
                    }
                    singleQuotedToken = '';
                    singleQuotedIdentifier = false;
                    state = 'plain';
                }
            } else {
                singleQuotedToken += character;
            }
            continue;
        }
        if (state === 'double') {
            stripped += character;
            if (character === '"') {
                if (next === '"') {
                    index += 1;
                    stripped += next;
                } else {
                    state = 'plain';
                }
            }
            continue;
        }
        if (state === 'backtick') {
            stripped += character;
            if (character === '`') {
                if (next === '`') {
                    index += 1;
                    stripped += next;
                } else {
                    state = 'plain';
                }
            }
            continue;
        }
        if (state === 'bracket') {
            stripped += character;
            if (character === ']') state = 'plain';
            continue;
        }

        if (character === '-' && next === '-') {
            index += 1;
            state = 'lineComment';
            stripped += ' ';
            continue;
        }
        if (character === '/' && next === '*') {
            index += 1;
            state = 'blockComment';
            stripped += ' ';
            continue;
        }
        if (character === "'") {
            state = 'single';
            singleQuotedToken = '';
            singleQuotedIdentifier = /(?:\b(?:FROM|JOIN|INTO|TABLE|REINDEX|ANALYZE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?|\.\s*)$/iu.test(stripped)
                || /\bUPDATE(?:\s+OR\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE))?\s+$/iu.test(stripped)
                || /^\s*CREATE\s+(?:(?:UNIQUE\s+)?INDEX|(?:TEMP(?:ORARY)?\s+)?TRIGGER)\b[\s\S]*\bON\s*$/iu.test(stripped)
                || /\bPRAGMA(?:_[A-Z0-9_]+)?\s*(?:[=(]|[A-Z0-9_]+\s*[=(])$/iu.test(stripped)
                || followsTableSourceSeparator(stripped);
            stripped += ' ';
            continue;
        }
        if (character === '"') {
            state = 'double';
            stripped += character;
            continue;
        }
        if (character === '`') {
            state = 'backtick';
            stripped += character;
            continue;
        }
        if (character === '[') {
            state = 'bracket';
            stripped += character;
            continue;
        }
        if (character === ';') {
            if (sawTerminator) {
                fail('daemon_database_statement_tail', 'SQLite statement contains more than one statement terminator');
            }
            sawTerminator = true;
            stripped += ' ';
            continue;
        }
        if (sawTerminator && !/\s/u.test(character)) {
            fail('daemon_database_statement_tail', 'SQLite statement has executable parser tail bytes');
        }
        stripped += character;
    }

    if (state === 'blockComment' || state === 'single' || state === 'double' || state === 'backtick' || state === 'bracket') {
        fail('daemon_database_sql_invalid', 'SQLite statement has an unterminated token');
    }
    if (!stripped.trim()) {
        fail('daemon_database_sql_invalid', 'SQLite statement must not be empty');
    }
    return Object.freeze({
        stripped,
        singleQuotedIdentifiers: Object.freeze(singleQuotedIdentifiers),
    });
}

function firstSqlKeyword(stripped: string): string {
    const keyword = /[A-Za-z_][A-Za-z0-9_]*/u.exec(stripped)?.[0];
    if (!keyword) fail('daemon_database_sql_invalid', 'SQLite statement has no command keyword');
    return keyword.toUpperCase();
}

function containsReservedSchemaEnumerationPragma(source: string): boolean {
    const pragmaIdentifier = /\bPRAGMA_TABLE_LIST\b/gu;
    for (const match of source.matchAll(pragmaIdentifier)) {
        const identifierStart = match.index;
        if (identifierStart === undefined) continue;
        const identifierEnd = identifierStart + match[0].length;
        const followingSource = source
            .slice(identifierEnd)
            .replace(/^\s*(?:["`\]])?\s*/u, '');
        if (followingSource.startsWith('(')) return true;

        const precedingSource = source
            .slice(0, identifierStart)
            .replace(/["`\[]\s*$/u, '')
            .replace(/(?:["`\[]?[A-Z_][A-Z0-9_]*["`\]]?\s*\.\s*)$/u, '');
        if (followsTableSourceSeparator(precedingSource)) return true;
    }
    return false;
}

/**
 * A CTE can wrap a write. Only the top-level statement determines whether
 * it can run without a write transaction or is eligible for an incumbent fixture.
 */
function isReadOnlyStatement(executableSource: string, keyword: string, allowValues: boolean): boolean {
    if (keyword === 'SELECT' || (allowValues && keyword === 'VALUES')) return true;
    if (keyword !== 'WITH') return false;

    let quote: 'plain' | 'double' | 'backtick' | 'bracket' = 'plain';
    let depth = 0;
    let awaitingCteBody = false;
    let cteBodyDepth: number | null = null;
    let completedCte = false;

    for (let index = 0; index < executableSource.length; index += 1) {
        const character = executableSource[index]!;
        const next = executableSource[index + 1];

        if (quote === 'double') {
            if (character === '"') {
                if (next === '"') index += 1;
                else quote = 'plain';
            }
            continue;
        }
        if (quote === 'backtick') {
            if (character === '`') {
                if (next === '`') index += 1;
                else quote = 'plain';
            }
            continue;
        }
        if (quote === 'bracket') {
            if (character === ']') quote = 'plain';
            continue;
        }
        if (character === '"') {
            quote = 'double';
            continue;
        }
        if (character === '`') {
            quote = 'backtick';
            continue;
        }
        if (character === '[') {
            quote = 'bracket';
            continue;
        }
        if (character === '(') {
            if (depth === 0 && awaitingCteBody) {
                cteBodyDepth = 1;
                awaitingCteBody = false;
            }
            depth += 1;
            continue;
        }
        if (character === ')') {
            if (depth === 0) return false;
            depth -= 1;
            if (depth === 0 && cteBodyDepth !== null) {
                cteBodyDepth = null;
                completedCte = true;
            }
            continue;
        }
        if (character === ',' && depth === 0 && completedCte) {
            completedCte = false;
            awaitingCteBody = false;
            continue;
        }
        if (!/[A-Z_]/u.test(character)) continue;

        let wordEnd = index + 1;
        while (wordEnd < executableSource.length && /[A-Z0-9_]/u.test(executableSource[wordEnd]!)) {
            wordEnd += 1;
        }
        const word = executableSource.slice(index, wordEnd);
        index = wordEnd - 1;

        if (depth !== 0) continue;
        if (completedCte) return word === 'SELECT' || (allowValues && word === 'VALUES');
        if (word === 'AS') awaitingCteBody = true;
    }

    return false;
}

function assertClassifiedPluginStatement(params: Readonly<{
    sql: string;
    mode: 'ordinary' | 'migration' | 'fixture';
    limits: PluginDaemonDatabaseLimits;
}>): Readonly<{ mayMutate: boolean; mutatesRows: boolean }> {
    if (Buffer.byteLength(params.sql, 'utf8') > params.limits.maximumInputBytes) {
        fail('daemon_database_input_too_large', 'SQLite statement input exceeds the daemon database limit');
    }
    const scanned = stripCommentsAndValidateTail(params.sql);
    const { stripped } = scanned;
    const normalized = stripped.toUpperCase();
    const normalizedSource = normalized.trim();
    const isExplain = /^EXPLAIN(?:\s+QUERY\s+PLAN)?\s+/u.test(normalizedSource);
    const executableSource = normalizedSource.replace(/^EXPLAIN(?:\s+QUERY\s+PLAN)?\s+/u, '');
    const keyword = firstSqlKeyword(executableSource);
    const transactionControl = new Set([
        'BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE',
    ]);
    if (
        transactionControl.has(keyword)
        || keyword === 'DETACH'
        || keyword === 'PRAGMA'
        || keyword === 'VACUUM'
    ) {
        fail('daemon_database_statement_forbidden', `SQLite ${keyword} is host-controlled`);
    }
    if (/\b_HAPPIER_PLUGIN_SCHEMA\b/u.test(normalized)
        || /\bSQLITE_(?:SEQUENCE|STAT[0-9]*)\b/u.test(normalized)
        || containsReservedSchemaEnumerationPragma(normalized)
        || scanned.singleQuotedIdentifiers.some((identifier) => (
            /^_HAPPIER_PLUGIN_SCHEMA$/iu.test(identifier)
            || /^SQLITE_(?:SEQUENCE|STAT[0-9]*)$/iu.test(identifier)
            || /^PRAGMA_TABLE_LIST$/iu.test(identifier)
        ))) {
        fail('daemon_database_reserved_schema', 'SQLite host schema is not visible to plugins');
    }
    const isReadOnly = isReadOnlyStatement(executableSource, keyword, params.mode !== 'fixture');
    if (params.mode === 'fixture' && !isReadOnly) {
        fail('daemon_database_fixture_not_read_only', 'Incumbent query fixtures may execute only read-only SQLite statements');
    }
    return Object.freeze({
        mayMutate: !isExplain && !isReadOnly,
        mutatesRows: !isExplain && (keyword === 'INSERT'
            || keyword === 'UPDATE'
            || keyword === 'DELETE'
            || keyword === 'REPLACE'
            || (keyword === 'WITH' && !isReadOnly)),
    });
}

function workerResultOptions(
    limits: PluginDaemonDatabaseLimits,
    options?: DaemonDatabaseWorkerRequestOptions,
): DaemonDatabaseWorkerAllRequestOptions {
    return Object.freeze({
        ...options,
        resultLimits: Object.freeze({
            maximumResultBytes: limits.maximumResultBytes,
            maximumResultRows: limits.maximumResultRows,
        }),
    });
}

async function runStatement(
    worker: DaemonDatabaseWorkerLease,
    sql: string,
    params: readonly DatabaseValue[],
    options?: DaemonDatabaseWorkerRequestOptions,
): Promise<SqliteRunResult> {
    return await worker.run(sql, params, options) as SqliteRunResult;
}

function normalizeExecutionResult(
    raw: SqliteRunResult,
    maximumAffectedRows: number,
): DatabaseExecutionResult {
    const changes = raw.changes;
    if (typeof changes !== 'number' || !Number.isSafeInteger(changes) || changes < 0) {
        fail('daemon_database_result_invalid', 'SQLite execution result did not include a valid change count');
    }
    if (changes > maximumAffectedRows) {
        fail('daemon_database_affected_rows_exceeded', 'SQLite statement exceeds the daemon database affected-row limit');
    }
    const lastInsertRowId = raw.lastInsertRowId ?? raw.lastInsertRowid;
    if (lastInsertRowId !== undefined && typeof lastInsertRowId !== 'number' && typeof lastInsertRowId !== 'bigint') {
        fail('daemon_database_result_invalid', 'SQLite execution result included an invalid insert row id');
    }
    return Object.freeze({
        changes,
        ...(lastInsertRowId === undefined ? {} : { lastInsertRowId }),
    });
}

function readPragmaNumber(
    raw: unknown,
    field: string,
    allowZero = false,
): number {
    if (!raw || typeof raw !== 'object') {
        fail('daemon_database_host_policy_invalid', `SQLite did not return ${field}`);
    }
    const value = (raw as Record<string, unknown>)[field];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || (!allowZero && value === 0)) {
        fail('daemon_database_host_policy_invalid', `SQLite returned an invalid ${field}`);
    }
    return value;
}

async function readDatabasePageBytes(
    worker: DaemonDatabaseWorkerLease,
    options?: DaemonDatabaseWorkerRequestOptions,
): Promise<number> {
    const accounting = await worker.readPageAccounting(options);
    const pageSize = readPragmaNumber(accounting, 'page_size');
    const pageCount = readPragmaNumber(accounting, 'page_count', true);
    return pageSize * pageCount;
}

async function assertDatabaseQuota(
    worker: DaemonDatabaseWorkerLease,
    maximumDatabaseBytes: number | undefined,
    options?: DaemonDatabaseWorkerRequestOptions,
): Promise<number> {
    const pageBytes = await readDatabasePageBytes(worker, options);
    if (maximumDatabaseBytes !== undefined && pageBytes > maximumDatabaseBytes) {
        fail('daemon_database_quota_exceeded', 'SQLite database exceeds the daemon database byte budget');
    }
    return pageBytes;
}

/**
 * The plugin-wide budget covers every database file the plugin retains on the
 * shared daemon disk, not only the handles this owner currently holds open.
 * Open entries contribute their live pages plus any retained footprint beyond
 * those pages at admission. Unopened entries contribute their on-disk size.
 */
function aggregatePluginDatabaseBytes(
    entries: Iterable<DatabaseEntry>,
    persistedFileBytes: ReadonlyMap<string, number>,
): number {
    let totalBytes = 0;
    const openFileNames = new Set<string>();
    for (const entry of entries) {
        // Until preparation reads the page count, use the retained on-disk size.
        if (entry.pageBytes === null) continue;
        totalBytes += entry.pageBytes + entry.retainedOverheadBytes;
        openFileNames.add(basename(entry.filePath));
    }
    for (const [fileName, fileBytes] of persistedFileBytes) {
        if (openFileNames.has(fileName)) continue;
        totalBytes += fileBytes;
    }
    return totalBytes;
}

async function configureHostDatabase(
    entry: DatabaseEntry,
    worker: DaemonDatabaseWorkerLease,
    fixedMaximumDatabaseBytes: number | undefined,
    options?: DaemonDatabaseWorkerRequestOptions,
): Promise<void> {
    if (entry.configuredWorkerSessionId === worker.sessionId) return;
    // Set incremental auto_vacuum before journal_mode=WAL initializes page 1 on
    // a new database so post-retention incremental_vacuum can reclaim pages.
    await worker.exec('PRAGMA auto_vacuum=INCREMENTAL', options);
    await worker.exec('PRAGMA journal_mode=WAL', options);
    await worker.exec('PRAGMA synchronous=NORMAL', options);
    await worker.exec('PRAGMA foreign_keys=ON', options);
    if (!entry.incrementalAutoVacuumVerified) {
        entry.incrementalAutoVacuumVerified = readPragmaNumber(
            await worker.get('PRAGMA auto_vacuum', [], options),
            'auto_vacuum',
            true,
        ) === 2;
    }
    if (fixedMaximumDatabaseBytes !== undefined) {
        const pageSize = readPragmaNumber(await worker.get('PRAGMA page_size', [], options), 'page_size');
        if (fixedMaximumDatabaseBytes < pageSize) {
            fail('daemon_database_quota_exceeded', 'No SQLite page growth is available within the daemon database byte budget');
        }
        await worker.exec(`PRAGMA max_page_count=${Math.floor(fixedMaximumDatabaseBytes / pageSize)}`, options);
    } else {
        // Keep dirty pages out of the WAL until the Machine admits actual growth.
        await worker.exec('PRAGMA cache_spill=OFF', options);
    }
    entry.pageBytes = await assertDatabaseQuota(worker, fixedMaximumDatabaseBytes, options);
    entry.configuredWorkerSessionId = worker.sessionId;
}

function assertPluginDatabaseNamespace(pluginId: string): string {
    const parsed = PluginIdSchema.safeParse(pluginId);
    if (!parsed.success) {
        fail('daemon_database_identity_invalid', 'Daemon database requires a canonical plugin id');
    }
    const namespace = normalizePluginStorageNamespace(parsed.data);
    if (namespace !== parsed.data) {
        fail('daemon_database_identity_invalid', 'Daemon database requires an unambiguous plugin namespace');
    }
    return namespace;
}

async function ensurePluginDatabasesDirectory(params: Readonly<{
    namespace: string;
    paths: PluginStorePaths;
    probe?: true;
}>): Promise<string> {
    const namespace = params.namespace;
    if (!params.probe) await mkdir(params.paths.storageDir, { recursive: true });
    const storageRoot = await realpath(params.paths.storageDir);
    const pluginDirectory = resolve(storageRoot, namespace);
    if (relative(storageRoot, pluginDirectory) !== namespace) {
        fail('daemon_database_path_invalid', 'Plugin daemon database path escaped its storage namespace');
    }
    if (!params.probe) await mkdir(pluginDirectory, { recursive: false }).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    const pluginMetadata = await lstat(pluginDirectory);
    if (!pluginMetadata.isDirectory() || pluginMetadata.isSymbolicLink()) {
        fail('daemon_database_path_invalid', 'Plugin daemon database namespace must be a real directory');
    }
    const pluginRealPath = await realpath(pluginDirectory);
    if (relative(storageRoot, pluginRealPath) !== namespace) {
        fail('daemon_database_path_invalid', 'Plugin daemon database namespace escaped its storage root');
    }
    const databasesDirectory = resolve(pluginRealPath, 'databases');
    if (relative(pluginRealPath, databasesDirectory) !== 'databases') {
        fail('daemon_database_path_invalid', 'Plugin daemon database directory escaped its namespace');
    }
    if (!params.probe) await mkdir(databasesDirectory, { recursive: false }).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    const databasesMetadata = await lstat(databasesDirectory);
    if (!databasesMetadata.isDirectory() || databasesMetadata.isSymbolicLink()) {
        fail('daemon_database_path_invalid', 'Plugin daemon database directory must be a real directory');
    }
    const databasesRealPath = await realpath(databasesDirectory);
    if (relative(pluginRealPath, databasesRealPath) !== 'databases') {
        fail('daemon_database_path_invalid', 'Plugin daemon database directory escaped its namespace');
    }
    return databasesRealPath;
}

function pluginDatabaseFileName(localId: string): string {
    return `${encodeURIComponent(localId)}${DATABASE_FILE_SUFFIX}`;
}

/**
 * Every database file the plugin retains in its own storage namespace, by file
 * name, including declarations left behind by a superseded plugin. For Machine
 * allocation, group each database with its WAL and shared-memory footprint.
 */
async function readPersistedPluginDatabaseFileBytes(params: Readonly<{
    pluginId: string;
    paths: PluginStorePaths;
    includeSidecars: boolean;
}>): Promise<ReadonlyMap<string, number>> {
    const namespace = assertPluginDatabaseNamespace(params.pluginId);
    const directory = await ensurePluginDatabasesDirectory({ namespace, paths: params.paths });
    const fileBytes = new Map<string, number>();
    for (const fileName of await readdir(directory)) {
        const databaseFileName = params.includeSidecars ? fileName.replace(/-(wal|shm)$/, '') : fileName;
        if (!databaseFileName.endsWith(DATABASE_FILE_SUFFIX)) continue;
        const metadata = await lstat(resolve(directory, fileName)).catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
        });
        // A symlink is never a database this owner can open, and its own inode
        // holds only a path, so it contributes nothing measurable here.
        if (!metadata || !metadata.isFile() || metadata.isSymbolicLink()) continue;
        fileBytes.set(databaseFileName, (fileBytes.get(databaseFileName) ?? 0) + metadata.size);
    }
    return fileBytes;
}

async function ensurePluginDatabasePath(params: Readonly<{
    pluginId: string;
    paths: PluginStorePaths;
    localId: string;
    probe?: true;
}>): Promise<string> {
    const namespace = assertPluginDatabaseNamespace(params.pluginId);
    const localId = assertDatabaseLocalId(params.localId);
    const databasesRealPath = await ensurePluginDatabasesDirectory({ namespace, paths: params.paths, ...(params.probe ? { probe: true as const } : {}) });
    const fileName = pluginDatabaseFileName(localId);
    const filePath = resolve(databasesRealPath, fileName);
    if (relative(databasesRealPath, filePath) !== fileName || filePath.includes(`..${sep}`)) {
        fail('daemon_database_path_invalid', 'Plugin daemon database file escaped its namespace');
    }
    try {
        const metadata = await lstat(filePath);
        if (!metadata.isFile() || metadata.isSymbolicLink()) {
            fail('daemon_database_path_invalid', 'Plugin daemon database file must be a regular non-symlink file');
        }
    } catch (error) {
        if (params.probe || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return filePath;
}

async function hasLedger(worker: DaemonDatabaseWorkerLease): Promise<boolean> {
    const row = await worker.get(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
        [LEDGER_TABLE],
    );
    return Boolean(row);
}

async function readLedger(worker: DaemonDatabaseWorkerLease): Promise<readonly Readonly<{ version: number; id: string }>[]> {
    if (!await hasLedger(worker)) return Object.freeze([]);
    const ledger: Array<Readonly<{ version: number; id: string }>> = [];
    let previousVersion = 0;
    const ids = new Set<string>();
    while (true) {
        // Ledger records are fixed host schema, not plugin query output. Read
        // one record at a time through the existing single-row IPC operation so
        // public result caps neither become a migration compatibility limit nor
        // leave an unbounded worker `all()` bypass.
        const row = await worker.get(
            `SELECT version, id FROM ${LEDGER_TABLE} WHERE version > ? ORDER BY version ASC LIMIT 1`,
            [previousVersion],
        );
        if (row === undefined) break;
        if (!row || typeof row !== 'object') {
            fail('daemon_database_ledger_invalid', 'SQLite migration ledger contains an invalid row');
        }
        const version = (row as Record<string, unknown>).version;
        const id = (row as Record<string, unknown>).id;
        if (typeof version !== 'number' || !Number.isSafeInteger(version) || version <= previousVersion || typeof id !== 'string' || !id || ids.has(id)) {
            fail('daemon_database_ledger_invalid', 'SQLite migration ledger identities are invalid');
        }
        ids.add(id);
        previousVersion = version;
        ledger.push(Object.freeze({ version, id }));
    }
    return Object.freeze(ledger);
}

async function hasApplicationSchema(worker: DaemonDatabaseWorkerLease): Promise<boolean> {
    const row = await worker.get(
        "SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name != ? LIMIT 1",
        [LEDGER_TABLE],
    );
    return Boolean(row);
}

async function ensureLedger(
    worker: DaemonDatabaseWorkerLease,
    options?: DaemonDatabaseWorkerRequestOptions,
): Promise<void> {
    await worker.exec(
        `CREATE TABLE IF NOT EXISTS ${LEDGER_TABLE} (`
        + 'version INTEGER PRIMARY KEY CHECK (version > 0), '
        + 'id TEXT NOT NULL UNIQUE'
        + ')',
        options,
    );
}

function verifyLedgerPrefix(params: Readonly<{
    ledger: readonly Readonly<{ version: number; id: string }>[];
    declaration: PluginDaemonDatabaseContributionV1;
}>): void {
    if (params.ledger.length > params.declaration.migrations.length) {
        fail('daemon_database_declaration_mismatch', 'SQLite migration ledger is newer than the declared runtime contract');
    }
    for (const [index, row] of params.ledger.entries()) {
        const expected = params.declaration.migrations[index];
        if (!expected || expected.version !== row.version || expected.id !== row.id) {
            fail('daemon_database_declaration_mismatch', 'SQLite migration ledger does not match declared migration identities');
        }
    }
}

function validateRuntimeContract(params: Readonly<{
    localId: string;
    declarations: readonly PluginDaemonDatabaseContributionV1[];
    options: NormalizedDatabaseOpenOptions;
}>): PluginDaemonDatabaseContributionV1 {
    const declarations = params.declarations.filter((declaration) => declaration.id === params.localId);
    if (declarations.length !== 1) {
        fail('daemon_database_declaration_mismatch', 'Daemon database must have exactly one static declaration');
    }
    const declaration = declarations[0]!;
    assertMigrationSequence(params.options.migrations, 'Runtime daemon database');
    if (declaration.incumbentQueryFixtureId !== assertRuntimeIdentity(
        params.options.incumbentQueryFixture.id,
        'Runtime incumbent query fixture id',
    )) {
        fail('daemon_database_declaration_mismatch', 'Runtime incumbent query fixture does not match the declaration');
    }
    if (declaration.migrations.length !== params.options.migrations.length) {
        fail('daemon_database_declaration_mismatch', 'Runtime migration count does not match the declaration');
    }
    for (const [index, declared] of declaration.migrations.entries()) {
        const runtime = params.options.migrations[index];
        if (!runtime || runtime.version !== declared.version || runtime.id !== declared.id || typeof runtime.up !== 'function') {
            fail('daemon_database_declaration_mismatch', 'Runtime migrations must exactly match the declaration');
        }
    }
    if (typeof params.options.incumbentQueryFixture.run !== 'function') {
        fail('daemon_database_declaration_mismatch', 'Runtime incumbent query fixture must be executable');
    }
    return declaration;
}

function isExactPreparedIncumbentContract(
    value: unknown,
    localId: string,
): value is PreparedDatabaseContract {
    if (!value || typeof value !== 'object') return false;
    const contract = value as Partial<PreparedDatabaseContract>;
    const fixture = contract.incumbentQueryFixture;
    return contract.id === localId
        && typeof contract.incumbentQueryFixtureId === 'string'
        && PluginContributionLocalIdSchema.safeParse(contract.incumbentQueryFixtureId).success
        && Boolean(fixture)
        && typeof fixture?.id === 'string'
        && fixture.id === contract.incumbentQueryFixtureId
        && typeof fixture.run === 'function';
}

type HostTransactionContext = Readonly<{
    worker: DaemonDatabaseWorkerLease;
    requestOptionsFor(operationSignal?: AbortSignal): DaemonDatabaseWorkerRequestOptions;
    assertUsable(operationSignal?: AbortSignal): void;
}>;

function createTransactionDeadline(params: Readonly<{
    limits: PluginDaemonDatabaseLimits;
    signal: AbortSignal;
    isOccurrenceCurrent: () => boolean;
    operationSignal?: AbortSignal;
}>): Readonly<{
    context: Pick<HostTransactionContext, 'requestOptionsFor' | 'assertUsable'>;
    beginCommit(): void;
    dispose(): void;
}> {
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), params.limits.maximumElapsedMs);
    timer.unref?.();
    const baseSignal = AbortSignal.any([
        params.signal,
        timeoutController.signal,
        ...(params.operationSignal ? [params.operationSignal] : []),
    ]);
    const createAbortError = (): Error => {
        // Both outcomes are transient: the statement was abandoned, not
        // rejected, so the same operation can be issued again.
        if (timeoutController.signal.aborted) {
            return new PluginContextServiceError(
                'daemon_database_timeout',
                'SQLite operation exceeded the daemon database elapsed-time limit',
                true,
            );
        }
        return new PluginContextServiceError(
            'daemon_database_cancelled',
            'Plugin daemon database operation was cancelled',
            true,
        );
    };
    const assertUsable = (operationSignal?: AbortSignal): void => {
        if (timeoutController.signal.aborted) throw createAbortError();
        assertCurrent({
            signal: params.signal,
            isOccurrenceCurrent: params.isOccurrenceCurrent,
            ...(params.operationSignal ? { operationSignal: params.operationSignal } : {}),
        });
        if (operationSignal?.aborted) throw createAbortError();
    };
    return Object.freeze({
        context: Object.freeze({
            requestOptionsFor: (operationSignal?: AbortSignal): DaemonDatabaseWorkerRequestOptions => Object.freeze({
                signal: operationSignal ? AbortSignal.any([baseSignal, operationSignal]) : baseSignal,
                createAbortError,
            }),
            assertUsable,
        }),
        // Once the host admits the short final COMMIT, cancellation races report
        // the observed commit result instead of claiming an unobservable rollback.
        beginCommit: () => clearTimeout(timer),
        dispose: () => clearTimeout(timer),
    });
}

type DatabaseGrowthAllowance = Readonly<{
    availableBytes: number;
    limitedBy: 'machineDiskSpace' | 'pluginQuota';
}>;
type ReadDatabaseGrowthAllowance = (committedBytes?: number) => Promise<DatabaseGrowthAllowance | null>;
type HostDatabaseAccess = Readonly<{
    entry: DatabaseEntry;
    limits: PluginDaemonDatabaseLimits;
    fixedMaximumDatabaseBytes: number | undefined;
    signal: AbortSignal;
    isOccurrenceCurrent: () => boolean;
    operationSignal?: AbortSignal;
}>;

type ReserveDatabaseQuota = (
    entry: DatabaseEntry,
    pageBytes: number,
    context: HostTransactionContext,
) => Promise<void>;

async function withHostDatabase<T>(
    params: HostDatabaseAccess,
    operation: (context: HostTransactionContext, beginCommit: () => void) => Promise<T>,
): Promise<T> {
    // The elapsed budget applies to admitted SQL. Opening a
    // cold worker remains cancellable without charging process startup to SQL.
    const worker = await params.entry.worker.acquire({
        signal: composeDatabaseOperationSignal(params.signal, params.operationSignal),
    });
    const deadline = createTransactionDeadline(params);
    const context: HostTransactionContext = Object.freeze({
        worker,
        ...deadline.context,
    });
    try {
        context.assertUsable();
        await configureHostDatabase(
            params.entry, worker, params.fixedMaximumDatabaseBytes, context.requestOptionsFor(),
        );
        return await operation(context, deadline.beginCommit);
    } finally {
        deadline.dispose();
    }
}

async function withHostTransaction<T>(params: HostDatabaseAccess & Readonly<{
    reserveQuota: ReserveDatabaseQuota;
    operation: (context: HostTransactionContext) => Promise<T>;
}>): Promise<T> {
    return await withHostDatabase(params, async (context, beginCommit) => {
        const { worker } = context;
        const committedPageBytes = params.entry.pageBytes;
        const requestOptions = context.requestOptionsFor();
        const maximumDatabaseBytes = params.fixedMaximumDatabaseBytes;
        await worker.exec('BEGIN IMMEDIATE', requestOptions);
        let finalPageBytes: Promise<number> | undefined;
        params.entry.readPendingPageBytes = async () => {
            try {
                if (!worker.isRetired() && !requestOptions.signal?.aborted) {
                    return await (finalPageBytes ?? assertDatabaseQuota(worker, maximumDatabaseBytes, requestOptions));
                }
            } catch (error) {
                if (!worker.isRetired() && !requestOptions.signal?.aborted) throw error;
            }
            return params.entry.pageBytes ?? 0;
        };
        try {
            const result = await params.operation(context);
            context.assertUsable();
            finalPageBytes = assertDatabaseQuota(worker, maximumDatabaseBytes, requestOptions);
            const pageBytes = await finalPageBytes;
            await params.reserveQuota(params.entry, pageBytes, context);
            context.assertUsable();
            beginCommit();
            await worker.exec('COMMIT');
            params.entry.pageBytes = pageBytes;
            return result;
        } catch (error) {
            if (!worker.isRetired()) {
                try {
                    await worker.exec('ROLLBACK');
                    params.entry.pageBytes = committedPageBytes;
                } catch {
                    // Keep the reservation when the transaction outcome could not be observed.
                }
            }
            throw error;
        } finally {
            params.entry.readPendingPageBytes = null;
        }
    });
}

function queueEntry<T>(params: Readonly<{
    entry: DatabaseEntry;
    ownerSignal: AbortSignal;
    isOccurrenceCurrent: () => boolean;
    assertOwnerUsable?: () => void;
    operationSignal?: AbortSignal;
    releaseImmediatelyOnDrain?: boolean;
    operation: () => Promise<T>;
}>): Promise<T> {
    params.assertOwnerUsable?.();
    assertCurrent({
        signal: params.ownerSignal,
        isOccurrenceCurrent: params.isOccurrenceCurrent,
        ...(params.operationSignal ? { operationSignal: params.operationSignal } : {}),
    });
    if (params.entry.closed) {
        return Promise.reject(new PluginContextServiceError(
            'daemon_database_closed',
            'Plugin daemon database handle is closed',
        ));
    }
    const preceding = params.entry.tail;
    let release!: () => void;
    const tail = new Promise<void>((resolveRelease) => {
        release = resolveRelease;
    });
    params.entry.tail = tail;
    return (async () => {
        try {
            await preceding;
            params.assertOwnerUsable?.();
            assertCurrent({
                signal: params.ownerSignal,
                isOccurrenceCurrent: params.isOccurrenceCurrent,
                ...(params.operationSignal ? { operationSignal: params.operationSignal } : {}),
            });
            if (params.entry.closed) {
                fail('daemon_database_closed', 'Plugin daemon database handle is closed');
            }
            return await params.operation();
        } finally {
            try {
                // Startup preparation releases its worker immediately when drained
                // so idle databases consume zero background processes; live query
                // bursts keep the worker warm under a bounded unref'd idle TTL.
                if (params.entry.tail === tail) {
                    if (params.releaseImmediatelyOnDrain) await params.entry.worker.release();
                    else params.entry.worker.scheduleIdleRelease();
                }
            } finally {
                release();
            }
        }
    })();
}

function createTransactionHandle(params: Readonly<{
    entry: DatabaseEntry;
    limits: PluginDaemonDatabaseLimits;
    worker: DaemonDatabaseWorkerLease;
    requestOptionsFor(operationSignal?: AbortSignal): DaemonDatabaseWorkerRequestOptions;
    assertHostTransactionUsable(operationSignal?: AbortSignal): void;
    mode: 'ordinary' | 'migration' | 'fixture';
}>): ActiveDatabaseTransaction {
    let active = true;
    let rollbackOnly = false;
    let rollbackOnlyError: unknown;
    const markRollbackOnly = (mayMutate: boolean, error: unknown): void => {
        if (mayMutate && !rollbackOnly) {
            rollbackOnly = true;
            rollbackOnlyError = error;
        }
    };
    const assertUsable = (operationSignal?: AbortSignal): void => {
        if (!active || params.entry.closed) {
            fail('daemon_database_transaction_ended', 'Plugin daemon database transaction is no longer active');
        }
        params.assertHostTransactionUsable(operationSignal);
    };
    const queryClassified = async <TRow extends DatabaseRow = DatabaseRow>(
        sql: string,
        values: readonly DatabaseValue[],
        options?: DatabaseCancellation,
        admitted?: ReturnType<typeof assertClassifiedPluginStatement>,
    ): Promise<readonly TRow[]> => {
        assertUsable(options?.signal);
        const classification = admitted ?? assertClassifiedPluginStatement({ sql, mode: params.mode, limits: params.limits });
        assertParameters(values, params.limits.maximumInputBytes, sql);
        try {
            const workerOptions = workerResultOptions(params.limits, params.requestOptionsFor(options?.signal));
            let rows: readonly DatabaseRow[];
            if (classification.mutatesRows) {
                const result = await params.worker.allWithChanges(sql, values, workerOptions);
                normalizeExecutionResult({ changes: result.changes }, params.limits.maximumAffectedRows);
                rows = result.rows;
            } else {
                rows = await params.worker.all(sql, values, workerOptions);
            }
            assertUsable(options?.signal);
            return rows as readonly TRow[];
        } catch (error) {
            markRollbackOnly(classification.mayMutate, error);
            throw error;
        }
    };
    const execute = async (
        sql: string,
        values: readonly DatabaseValue[] = [],
        options?: DatabaseCancellation,
    ): Promise<DatabaseExecutionResult> => {
        if (params.mode === 'fixture') {
            fail('daemon_database_fixture_not_read_only', 'Incumbent query fixtures cannot execute SQLite mutations');
        }
        assertUsable(options?.signal);
        const classification = assertClassifiedPluginStatement({ sql, mode: params.mode, limits: params.limits });
        assertParameters(values, params.limits.maximumInputBytes, sql);
        try {
            const result = normalizeExecutionResult(
                await runStatement(params.worker, sql, values, params.requestOptionsFor(options?.signal)),
                params.limits.maximumAffectedRows,
            );
            assertUsable(options?.signal);
            return result;
        } catch (error) {
            markRollbackOnly(classification.mayMutate, error);
            throw error;
        }
    };
    const handle: DatabaseTransaction = Object.freeze({
        query: <TRow extends DatabaseRow = DatabaseRow>(sql: string, values: readonly DatabaseValue[] = [],
            options?: DatabaseCancellation) => queryClassified<TRow>(sql, values, options),
        execute,
    });
    return Object.freeze({
        handle,
        queryClassified,
        assertCommittable: () => {
            if (rollbackOnly) throw rollbackOnlyError;
        },
        end: () => { active = false; },
    });
}

function createPublicDatabaseHandle(params: Readonly<{
    entry: DatabaseEntry;
    limits: PluginDaemonDatabaseLimits;
    reserveQuota: ReserveDatabaseQuota;
    fixedMaximumDatabaseBytes: number | undefined;
    ownerSignal: AbortSignal;
    isOccurrenceCurrent: () => boolean;
    assertOwnerUsable?: () => void;
}>): DatabaseHandle {
    const assertNoReentrantCall = (): void => {
        if (databaseOperationContext.getStore()?.has(params.entry)) {
            fail('daemon_database_transaction_reentry', 'Use the active daemon database transaction handle');
        }
    };
    const queueOperation = async <T>(
        operation: (access: HostDatabaseAccess) => Promise<T>,
        options?: DatabaseCancellation,
    ): Promise<T> => {
        params.assertOwnerUsable?.();
        assertNoReentrantCall();
        return await queueEntry({
            entry: params.entry,
            ownerSignal: params.ownerSignal,
            isOccurrenceCurrent: params.isOccurrenceCurrent,
            ...(params.assertOwnerUsable ? { assertOwnerUsable: params.assertOwnerUsable } : {}),
            ...(options?.signal ? { operationSignal: options.signal } : {}),
            operation: async () => await operation({
                entry: params.entry,
                limits: params.limits,
                fixedMaximumDatabaseBytes: params.fixedMaximumDatabaseBytes,
                signal: params.ownerSignal,
                isOccurrenceCurrent: params.isOccurrenceCurrent,
                ...(options?.signal ? { operationSignal: options.signal } : {}),
            }),
        });
    };
    const runTransaction = async <T>(
        access: HostDatabaseAccess,
        operation: (transaction: ActiveDatabaseTransaction) => Promise<T>,
    ): Promise<T> => await withHostTransaction({
        ...access,
        reserveQuota: params.reserveQuota,
        operation: async (context) => {
            const transaction = createTransactionHandle({
                entry: params.entry,
                limits: params.limits,
                worker: context.worker,
                requestOptionsFor: context.requestOptionsFor,
                assertHostTransactionUsable: context.assertUsable,
                mode: 'ordinary',
            });
            try {
                const result = await databaseOperationContext.run(
                    new Set([params.entry]),
                    async () => await operation(transaction),
                );
                transaction.assertCommittable();
                return result;
            } finally {
                transaction.end();
            }
        },
    });
    return Object.freeze({
        query: async <TRow extends DatabaseRow = DatabaseRow>(
            sql: string,
            values: readonly DatabaseValue[] = [],
            options?: DatabaseCancellation,
        ): Promise<readonly TRow[]> => await queueOperation(async (access) => {
            const classification = assertClassifiedPluginStatement({ sql, mode: 'ordinary', limits: params.limits });
            if (classification.mayMutate) {
                return await runTransaction(access, async (transaction) => await transaction.queryClassified<TRow>(sql, values, options, classification));
            }
            assertParameters(values, params.limits.maximumInputBytes, sql);
            return await withHostDatabase(access, async (context) => {
                const rows = await context.worker.all(
                    sql,
                    values,
                    workerResultOptions(params.limits, context.requestOptionsFor()),
                );
                context.assertUsable();
                return rows as readonly TRow[];
            });
        }, options),
        execute: async (
            sql: string,
            values: readonly DatabaseValue[] = [],
            options?: DatabaseCancellation,
        ): Promise<DatabaseExecutionResult> => await queueOperation(
            async (access) => await runTransaction(access, async (transaction) => await transaction.handle.execute(sql, values, options)),
            options,
        ),
        transaction: async <T>(
            operation: (transaction: DatabaseTransaction) => Promise<T>,
            options?: DatabaseCancellation,
        ): Promise<T> => await queueOperation(async (access) => await runTransaction(access, transaction => operation(transaction.handle)), options),
    });
}

/**
 * The daemon-local database producer. Its declaration input is deliberately
 * private until the canonical manifest projection hands it normalized facts;
 * it owns no manifest registry or candidate-currentness fact of its own.
 */
export function createPluginDaemonDatabaseOwner(params: Readonly<{
    pluginId: string;
    paths: PluginStorePaths;
    signal: AbortSignal;
    isOccurrenceCurrent: () => boolean;
    limits: PluginDaemonDatabaseLimits;
    retainedFileBytes?: ReadonlyMap<string, number>;
    readGrowthAllowance?: ReadDatabaseGrowthAllowance;
    declarations: readonly PluginDaemonDatabaseContributionV1[];
    analyticsRetentionDays?: number;
    coldDatabaseOptions?: ReadonlyMap<string, DatabaseOpenOptions>;
    onRetention?(databaseId: string, change: DaemonDatabaseRetentionChange): void;
    /** Exact adopted prior-generation fixtures, keyed by declared database id. */
    incumbentContracts?: ReadonlyMap<string, PreparedDatabaseContract>;
    /** Overrides the default idle TTL before releasing a warm SQLite worker child. */
    workerIdleTimeoutMs?: number;
}>): PluginDaemonDatabaseOwner {
    const limits = validateLimits(params.limits);
    const declarations = Object.freeze(params.declarations.map((declaration) => (
        PluginDaemonDatabaseContributionV1Schema.parse(declaration)
    )));
    const analyticsDays = resolveAnalyticsRetentionDays(params.analyticsRetentionDays ?? process.env.HAPPIER_ANALYTICS_RETENTION_DAYS);
    const entries = new Map<string, DatabaseEntry>();
    /**
     * On-disk sizes of the plugin's retained database files. The set of open
     * entries is applied at use time, so this stays valid until the files
     * themselves can have changed behind this owner: an entry closing, or a
     * candidate writing them while this owner is quiesced.
     */
    let persistedFileBytes: ReadonlyMap<string, number> | null = null;
    const invalidatePersistedCensus = (): void => {
        persistedFileBytes = null;
    };
    const readCensus = async (signal: AbortSignal | undefined) =>
        persistedFileBytes ??= await raceWithAbort(readPersistedPluginDatabaseFileBytes({
            pluginId: params.pluginId,
            paths: params.paths,
            includeSidecars: params.retainedFileBytes !== undefined,
        }), signal);
    const readGrowthAllowance = params.readGrowthAllowance;
    const fixedMaximumDatabaseBytes = readGrowthAllowance ? undefined : limits.maximumDatabaseBytes;
    const reserveQuota: ReserveDatabaseQuota = async (entry, pageBytes, context) => {
        // A plugin already at its limit must still be able to delete and shrink.
        const previousPageBytes = entry.pageBytes ?? 0;
        if (pageBytes <= previousPageBytes) return;
        const { signal } = context.requestOptionsFor();
        try {
            const census = await readCensus(signal);
            let maximumPluginDatabaseBytes = limits.maximumDatabaseBytes;
            let growthAllowance: DatabaseGrowthAllowance | null | undefined;
            if (readGrowthAllowance) {
                // Charge peers that reserve growth while the capacity sample is pending.
                const committedBytes = aggregatePluginDatabaseBytes(entries.values(), census);
                growthAllowance = await raceWithAbort(readGrowthAllowance(committedBytes), signal);
                maximumPluginDatabaseBytes = committedBytes + (growthAllowance?.availableBytes ?? 0);
            }
            // A concurrent writer may have grown a different database. Count its
            // pages while it remains active, without accounting after each statement.
            const peers = await raceWithAbort(Promise.all(Array.from(entries.values(), async (peer) => {
                const probe = peer.readPendingPageBytes;
                return peer !== entry && probe ? { peer, probe, pageBytes: await probe() } : null;
            })), signal);
            context.assertUsable();
            let totalBytes = aggregatePluginDatabaseBytes(entries.values(), census) + pageBytes - previousPageBytes;
            for (const captured of peers) {
                if (!captured || captured.peer.readPendingPageBytes !== captured.probe) continue;
                totalBytes += Math.max(0, captured.pageBytes - (captured.peer.pageBytes ?? 0));
            }
            if (totalBytes > maximumPluginDatabaseBytes) {
                if (growthAllowance?.limitedBy === 'machineDiskSpace') {
                    fail('daemon_database_quota_exceeded', 'There is not enough free space on the database volume. Free up space, then retry.');
                }
                if (growthAllowance === null) {
                    fail('daemon_database_quota_exceeded', 'The Machine could not check available space on the database volume. Check that the volume is available, then retry.');
                }
                fail('daemon_database_quota_exceeded', 'Plugin daemon databases exceed the aggregate byte budget');
            }
            // Publish growth before yielding. Reclaim it after observed rollback
            // or after configuring a reopened connection.
            entry.pageBytes = pageBytes;
        } catch (error) {
            context.assertUsable();
            throw error;
        }
    };
    // Publish one pending entry before awaiting path validation so all callers
    // share its initialization and operation queue.
    const openingEntries = new Map<string, Promise<DatabaseEntry>>();
    const preparedContracts = new Map<string, PreparedDatabaseContract>();
    let ownerClosed = false;
    let ownerQuiesced = false;
    let closePromise: Promise<void> | null = null;

    const assertOwnerUsable = (operationSignal?: AbortSignal): void => {
        if (ownerClosed) fail('daemon_database_closed', 'Plugin daemon database owner is closed');
        if (ownerQuiesced) {
            fail(
                'daemon_database_quiesced',
                'Plugin daemon database is temporarily quiesced for candidate preparation',
            );
        }
        assertCurrent({
            signal: params.signal,
            isOccurrenceCurrent: params.isOccurrenceCurrent,
            ...(operationSignal ? { operationSignal } : {}),
        });
    };

    const createEntry = async (localId: string): Promise<DatabaseEntry> => {
        const filePath = await ensurePluginDatabasePath({
            pluginId: params.pluginId,
            paths: params.paths,
            localId,
        });
        return {
            localId,
            filePath,
            worker: createDaemonDatabaseWorkerClient(
                filePath,
                params.workerIdleTimeoutMs === undefined ? undefined : { idleTimeoutMs: params.workerIdleTimeoutMs },
            ),
            tail: Promise.resolve(),
            initialized: null,
            pageBytes: null,
            retainedOverheadBytes: 0,
            configuredWorkerSessionId: null,
            incrementalAutoVacuumVerified: false,
            pendingPageReclaim: false,
            coldFreelistChecked: false,
            readPendingPageBytes: null,
            closed: false,
        };
    };

    const readOrOpenEntry = (localId: string): Promise<DatabaseEntry> => {
        const existing = entries.get(localId);
        if (existing) return Promise.resolve(existing);

        const opening = openingEntries.get(localId);
        if (opening) return opening;

        const created = createEntry(localId).then((entry) => {
            entries.set(localId, entry);
            invalidatePersistedCensus();
            return entry;
        });
        openingEntries.set(localId, created);
        const clearOpening = (): void => {
            if (openingEntries.get(localId) === created) {
                openingEntries.delete(localId);
            }
        };
        void created.then(clearOpening, clearOpening);
        return created;
    };

    const prepareEntry = async (
        entry: DatabaseEntry,
        options: NormalizedDatabaseOpenOptions,
        declaration: PluginDaemonDatabaseContributionV1,
        deferEmptyOnQuota: boolean,
    ): Promise<boolean> => {
        const initialWorker = await entry.worker.acquire();
        await configureHostDatabase(entry, initialWorker, fixedMaximumDatabaseBytes);
        const retainedBytes = params.retainedFileBytes?.get(basename(entry.filePath)) ?? 0;
        // Pages already visible through the WAL belong to the live page count.
        // Keep the remaining retained footprint charged so sidecars do not buy
        // growth when the Machine grants no headroom.
        entry.retainedOverheadBytes = Math.max(0, retainedBytes - (entry.pageBytes ?? 0));
        const ledger = await readLedger(initialWorker);
        verifyLedgerPrefix({ ledger, declaration });
        const pending = options.migrations.slice(ledger.length);
        if (pending.length === 0) {
            preparedContracts.set(entry.localId, Object.freeze({
                id: entry.localId,
                incumbentQueryFixtureId: options.incumbentQueryFixture.id,
                incumbentQueryFixture: options.incumbentQueryFixture,
            }));
            return true;
        }
        const incumbentContract = params.incumbentContracts?.get(entry.localId);
        if (incumbentContract && !isExactPreparedIncumbentContract(incumbentContract, entry.localId)) {
            fail(
                'daemon_database_migration_requires_future_contract',
                'A live daemon database migration requires the exact incumbent query fixture',
            );
        }
        // The ledger proves which migrations the retained file has applied. A
        // live incumbent additionally needs its query contract to survive adoption.
        const initializing = !incumbentContract && ledger.length === 0;
        if (initializing && await hasApplicationSchema(initialWorker)) {
            fail(
                'daemon_database_ledger_invalid',
                'The retained daemon database is missing its migration history. Restore a backup with its ledger or contact the plugin author for recovery.',
            );
        }
        const incumbentFixture = incumbentContract?.incumbentQueryFixture;
        const migrated = await withHostTransaction({
            entry,
            limits,
            reserveQuota,
            fixedMaximumDatabaseBytes,
            signal: params.signal,
            isOccurrenceCurrent: params.isOccurrenceCurrent,
            ...(options.signal ? { operationSignal: options.signal } : {}),
            operation: async (context) => {
                await ensureLedger(context.worker, context.requestOptionsFor());
                const migrationTransaction = createTransactionHandle({
                    entry,
                    limits,
                    worker: context.worker,
                    requestOptionsFor: context.requestOptionsFor,
                    assertHostTransactionUsable: context.assertUsable,
                    mode: 'migration',
                });
                try {
                    await databaseOperationContext.run(new Set([entry]), async () => {
                        for (const migration of pending) {
                            await migration.up(migrationTransaction.handle);
                            migrationTransaction.assertCommittable();
                            assertOwnerUsable(options.signal);
                            await runStatement(
                                context.worker,
                                `INSERT INTO ${LEDGER_TABLE} (version, id) VALUES (?, ?)`,
                                [migration.version, migration.id],
                                context.requestOptionsFor(),
                            );
                        }
                    });
                } catch (error) {
                    if (error instanceof PluginContextServiceError
                        || (isNonArrayRecord(error) && error.code === 'daemon_database_quota_exceeded')) throw error;
                    throw new PluginContextServiceError(
                        'daemon_database_migration_failed',
                        error instanceof Error ? error.message : 'Daemon database migration failed',
                    );
                } finally {
                    migrationTransaction.end();
                }
                if (incumbentFixture) {
                    const fixtureTransaction = createTransactionHandle({
                        entry,
                        limits,
                        worker: context.worker,
                        requestOptionsFor: context.requestOptionsFor,
                        assertHostTransactionUsable: context.assertUsable,
                        mode: 'fixture',
                    });
                    try {
                        await databaseOperationContext.run(new Set([entry]), async () => {
                            await incumbentFixture.run(fixtureTransaction.handle);
                        });
                    } catch (error) {
                        if (
                            error instanceof PluginContextServiceError
                            && (
                                error.code === 'plugin_generation_stale'
                                || error.code === 'daemon_database_cancelled'
                                || error.code === 'daemon_database_timeout'
                            )
                        ) {
                            throw error;
                        }
                        throw new PluginContextServiceError(
                            'daemon_database_migration_requires_future_contract',
                            error instanceof Error
                                ? error.message
                                : 'The prior-generation daemon database query fixture failed',
                        );
                    } finally {
                        fixtureTransaction.end();
                    }
                }
            },
        }).then(() => true, (error: unknown) => {
            if (deferEmptyOnQuota && initializing && isNonArrayRecord(error)
                && error.code === 'daemon_database_quota_exceeded') return false;
            throw error;
        });
        if (!migrated) return false;
        preparedContracts.set(entry.localId, Object.freeze({
            id: entry.localId,
            incumbentQueryFixtureId: options.incumbentQueryFixture.id,
            incumbentQueryFixture: options.incumbentQueryFixture,
        }));
        return true;
    };

    const publicHandle = (entry: DatabaseEntry): DatabaseHandle => createPublicDatabaseHandle({
        entry, limits, reserveQuota, fixedMaximumDatabaseBytes,
        ownerSignal: params.signal,
        isOccurrenceCurrent: params.isOccurrenceCurrent,
        assertOwnerUsable: () => assertOwnerUsable(),
    });
    const initializeDatabase = async (
        name: string, options: DatabaseOpenOptions, deferEmptyOnQuota = false,
    ): Promise<DatabaseEntry | undefined> => {
        assertOwnerUsable(options.signal);
        const localId = assertDatabaseLocalId(name);
        const normalizedOptions = normalizeDatabaseOpenOptions(options);
        // Reused handles must match the same declared runtime contract.
        const declaration = validateRuntimeContract({ localId, declarations, options: normalizedOptions });
        const entry = await readOrOpenEntry(localId).catch((error: unknown) => {
            assertOwnerUsable(options.signal);
            throw projectDatabaseOpenError(error);
        });
        assertOwnerUsable(options.signal);
        if (!entry.initialized) {
            const discard = async () => {
                if (entries.get(localId) === entry) {
                    entries.delete(localId);
                    invalidatePersistedCensus();
                }
                entry.closed = true;
                await entry.worker.close().catch(() => undefined);
            };
            entry.initialized = queueEntry({
                entry,
                ownerSignal: params.signal,
                isOccurrenceCurrent: params.isOccurrenceCurrent,
                assertOwnerUsable: () => assertOwnerUsable(options.signal),
                ...(options.signal ? { operationSignal: options.signal } : {}),
                releaseImmediatelyOnDrain: true,
                operation: async () => await prepareEntry(entry, normalizedOptions, declaration, deferEmptyOnQuota),
            }).then(async initialized => {
                if (!initialized) await discard();
                return initialized;
            }, async (error: unknown) => {
                await discard();
                throw projectDatabaseOpenError(error);
            });
        }
        const initialized = await entry.initialized;
        assertOwnerUsable(options.signal);
        return initialized ? entry : undefined;
    };
    const storage: DatabaseStorageScope = Object.freeze({
        async databaseExists(name: string, options?: DatabaseCancellation) {
            assertOwnerUsable(options?.signal);
            const localId = assertDatabaseLocalId(name);
            if (!declarations.some(declaration => declaration.id === localId)) {
                fail('daemon_database_declaration_mismatch', 'Daemon database must have exactly one static declaration');
            }
            const exists = await ensurePluginDatabasePath({ pluginId: params.pluginId, paths: params.paths, localId, probe: true })
                .then(() => true, (error: unknown) => {
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
                    throw error;
                });
            assertOwnerUsable(options?.signal);
            return exists;
        },
        async acquireDatabase(name: string, options: DatabaseOpenOptions) {
            const entry = await initializeDatabase(name, options);
            if (!entry) fail('daemon_database_quota_exceeded', 'SQLite schema creation exceeds the daemon database byte budget');
            let closing: Promise<void> | undefined;
            const database = bindDatabaseHandle(publicHandle(entry), {
                signal: options.signal ?? params.signal,
                isOccurrenceCurrent: params.isOccurrenceCurrent,
                assertOpen() {
                    if (closing) fail('daemon_database_closed', 'Plugin daemon database acquisition is closed');
                },
            });
            return Object.freeze({ database, close() {
                closing ??= (async () => {
                    // Ignore client cancellation for cleanup. The canonical queue
                    // drains earlier work, and retirement closes a retired entry.
                    if (entry.closed || params.signal.aborted || !params.isOccurrenceCurrent()) return;
                    await queueEntry({ entry, ownerSignal: params.signal, isOccurrenceCurrent: params.isOccurrenceCurrent,
                        releaseImmediatelyOnDrain: true, operation: async () => {} });
                })();
                return closing;
            } });
        },
        async database(name: string, options: DatabaseOpenOptions): Promise<DaemonDatabase> {
            const entry = await initializeDatabase(name, options);
            if (!entry) fail('daemon_database_quota_exceeded', 'SQLite schema creation exceeds the daemon database byte budget');
            return publicHandle(entry);
        },
    });

    const drainOpenEntries = async (): Promise<DatabaseEntry[]> => {
        // Include entries whose path validation was already in flight when
        // quiescence or retirement started before waiting for their queues.
        await Promise.allSettled([...openingEntries.values()]);
        const openEntries = [...entries.values()];
        await Promise.all(openEntries.map(entry => entry.tail));
        return openEntries;
    };

    const closeOpenEntries = async (): Promise<void> => {
        for (const entry of await drainOpenEntries()) {
            if (entry.closed) continue;
            entry.closed = true;
            await entry.worker.close();
        }
        entries.clear();
        invalidatePersistedCensus();
    };

    const reclaimRetainedPages = async (
        entry: DatabaseEntry,
        hasPrunedRows: boolean,
        operation?: DaemonDatabaseRetentionOperation,
    ): Promise<void> => await queueEntry({
        entry,
        ownerSignal: params.signal,
        isOccurrenceCurrent: params.isOccurrenceCurrent,
        assertOwnerUsable: () => assertOwnerUsable(),
        operation: async () => await withHostDatabase({
            entry,
            limits,
            fixedMaximumDatabaseBytes,
            signal: params.signal,
            isOccurrenceCurrent: params.isOccurrenceCurrent,
        }, async (context) => {
            const requestOptions = context.requestOptionsFor();
            const autoVacuum = entry.incrementalAutoVacuumVerified
                ? 2
                : readPragmaNumber(
                    await context.worker.get('PRAGMA auto_vacuum', [], requestOptions),
                    'auto_vacuum',
                    true,
                );
            if (autoVacuum === 2) {
                entry.incrementalAutoVacuumVerified = true;
                if (!hasPrunedRows && entry.coldFreelistChecked) return;
            }
            if (!hasPrunedRows) {
                const freelistCount = readPragmaNumber(
                    await context.worker.get('PRAGMA freelist_count', [], requestOptions),
                    'freelist_count',
                    true,
                );
                if (freelistCount === 0) return;
            }
            await operation?.beforeEffect?.();
            context.assertUsable();
            if (autoVacuum === 2) {
                // Run incremental_vacuum before wal_checkpoint(TRUNCATE) so the
                // shrunken page count flushes to the main file and truncates WAL.
                await context.worker.exec('PRAGMA incremental_vacuum', requestOptions);
            } else {
                // Legacy databases created before incremental auto_vacuum need a
                // one-time host VACUUM rewrite to persist auto_vacuum=INCREMENTAL
                // and reclaim freed pages into the logical quota.
                await context.worker.exec('PRAGMA auto_vacuum=INCREMENTAL', requestOptions);
                let upgraded = false;
                try {
                    await context.worker.exec('VACUUM', requestOptions);
                    upgraded = true;
                } catch (error) {
                    // A legacy database pinned right at max_page_count can lack the
                    // single pointer-map page needed until more rows are pruned.
                    if ((error as { code?: unknown })?.code !== 'daemon_database_quota_exceeded') {
                        throw error;
                    }
                }
                if (upgraded) {
                    entry.incrementalAutoVacuumVerified = readPragmaNumber(
                        await context.worker.get('PRAGMA auto_vacuum', [], requestOptions),
                        'auto_vacuum',
                        true,
                    ) === 2;
                }
            }
            await context.worker.exec('PRAGMA wal_checkpoint(TRUNCATE)', requestOptions);
            const pageBytes = await readDatabasePageBytes(context.worker, requestOptions);
            entry.pageBytes = pageBytes;
            invalidatePersistedCensus();
            if (entry.retainedOverheadBytes > 0) {
                const census = await readCensus(requestOptions.signal);
                entry.retainedOverheadBytes = Math.max(0, (census.get(basename(entry.filePath)) ?? 0) - pageBytes);
            }
        }),
    });

    return Object.freeze({
        storage,
        async prepareDatabase(name, options) {
            await initializeDatabase(name, options, readGrowthAllowance !== undefined);
        },
        async runRetention(days, nowMs, operation = {}): Promise<DaemonDatabaseRetentionPassResult> {
            const result = { pruned: 0, nextDueAtMs: null as number | null };
            for (const declaration of declarations) {
                const retentionDays = declaration.retentionClass === 'analytics' ? analyticsDays : days;
                if (retentionDays === null || !declaration.retention?.length) continue;
                let entry = entries.get(declaration.id);
                if (!entry) {
                    const options = params.coldDatabaseOptions?.get(declaration.id);
                    if (options && (params.retainedFileBytes?.get(pluginDatabaseFileName(declaration.id)) ?? 0) > 0) {
                        await operation.beforeEffect?.();
                        entry = await initializeDatabase(declaration.id, options, true);
                    }
                }
                if (!entry || !await entry.initialized) continue;
                const activeEntry = entry;
                const pass = await runDatabaseRetention({ database: publicHandle(activeEntry), retention: declaration.retention,
                    days: retentionDays, nowMs, maximumAffectedRows: limits.maximumAffectedRows, maximumResultRows: limits.maximumResultRows, operation,
                    onRetention: change => params.onRetention?.(declaration.id, change),
                    onCommittedPrune: () => {
                        activeEntry.pendingPageReclaim = true;
                    } });
                if (activeEntry.pendingPageReclaim || !activeEntry.incrementalAutoVacuumVerified || !activeEntry.coldFreelistChecked) {
                    await reclaimRetainedPages(activeEntry, activeEntry.pendingPageReclaim, operation);
                    activeEntry.pendingPageReclaim = false;
                    activeEntry.coldFreelistChecked = true;
                }
                result.pruned += pass.pruned;
                if (pass.nextDueAtMs !== null) result.nextDueAtMs = Math.min(result.nextDueAtMs ?? Infinity, pass.nextDueAtMs);
            }
            return result;
        },
        readPreparedContracts: () => Object.freeze([...preparedContracts.values()].sort((left, right) => (
            left.id.localeCompare(right.id)
        ))),
        quiesce: async (): Promise<PluginDaemonDatabaseQuiescence> => {
            if (ownerClosed) fail('daemon_database_closed', 'Plugin daemon database owner is closed');
            if (ownerQuiesced) {
                fail('daemon_database_quiesced', 'Plugin daemon database owner is already quiesced');
            }
            ownerQuiesced = true;
            try {
                for (const entry of await drainOpenEntries()) {
                    await entry.worker.release();
                    // Use the on-disk census until a reopened worker reads the
                    // page count. The released connection's footprint is stale.
                    entry.pageBytes = null;
                    entry.retainedOverheadBytes = 0;
                }
                invalidatePersistedCensus();
                if (params.coldDatabaseOptions) {
                    // Replacement must still prove compatibility with the prior
                    // declaration when this process has not opened retained data.
                    const census = await readCensus(params.signal);
                    for (const [id, options] of params.coldDatabaseOptions) {
                        if (preparedContracts.has(id) || !(census.get(pluginDatabaseFileName(id)) ?? 0)) continue;
                        preparedContracts.set(id, Object.freeze({
                            id,
                            incumbentQueryFixtureId: options.incumbentQueryFixture.id,
                            incumbentQueryFixture: options.incumbentQueryFixture,
                        }));
                    }
                }
            } catch (error) {
                ownerQuiesced = false;
                throw error;
            }
            let resumed = false;
            return Object.freeze({
                async resume(): Promise<void> {
                    if (resumed) return;
                    resumed = true;
                    // A candidate owned these files while this owner was
                    // quiesced, so the census taken before that is stale.
                    invalidatePersistedCensus();
                    if (!ownerClosed) ownerQuiesced = false;
                },
            });
        },
        close: async () => {
            if (closePromise) return await closePromise;
            ownerClosed = true;
            closePromise = (async () => {
                await closeOpenEntries();
                preparedContracts.clear();
            })();
            return await closePromise;
        },
    });
}

export function usesMachineDaemonDatabaseAllocation(declarations: readonly PluginDaemonDatabaseContributionV1[]): boolean {
    return declarations.some(declaration => declaration.retention?.length);
}

type ResolvedPluginDaemonDatabaseLimits = PluginDaemonDatabaseLimits & Readonly<{
    protocolMaximumDatabaseBytes?: number;
    readGrowthAllowance?: ReadDatabaseGrowthAllowance;
}>;

/** Preparation projects the current allocation, and growing commits admit fresh headroom. */
export type PluginDaemonDatabaseLimitsPolicy = Readonly<{
    protocolMaximumDatabaseBytes: number;
    resolvePluginLimits(pluginId: string, context?: Readonly<{
        declarations: readonly PluginDaemonDatabaseContributionV1[];
        directory: string;
        retainedBytes: number;
    }>): ResolvedPluginDaemonDatabaseLimits | null | Promise<ResolvedPluginDaemonDatabaseLimits | null>;
}>;

/**
 * Candidate-local executable callbacks, keyed by their already-normalized
 * manifest declaration. This is not a second registry: lifecycle activation
 * produces it from the named module export and this owner consumes it once.
 */
export type PluginDaemonDatabaseRuntimeProjection = SdkPluginDaemonDatabaseRuntimeProjection;

export type PluginDaemonDatabaseCapability = Readonly<
    | {
        status: 'available';
        protocolMaximumDatabaseBytes: number;
        limits: PluginDaemonDatabaseLimits;
    }
    | {
        status: 'unavailable';
        code: 'daemon_database_policy_unavailable' | 'daemon_database_unavailable';
    }
>;

export type StablePluginDaemonDatabaseHost = Readonly<{
    runRetention(days: number | null, nowMs: number, operation?: DaemonDatabaseRetentionOperation): Promise<DaemonDatabaseRetentionPassResult>;
    /**
     * Registers exact callbacks and allocation. Replacement candidates also
     * prove migrations and the incumbent fixture before adoption.
     */
    prepare(input: Readonly<{
        pluginId: string;
        occurrenceId: string;
        signal: AbortSignal;
        isOccurrenceCurrent(): boolean;
        declarations: readonly PluginDaemonDatabaseContributionV1[];
        runtime: PluginDaemonDatabaseRuntimeProjection;
        deferStorageOpen?: boolean;
        incumbentContracts?: readonly PluginDaemonDatabasePreparedContract[];
    }>): Promise<void>;
    /** Binds the one prepared owner to an individual invocation lifetime. */
    bind(input: Readonly<{
        pluginId: string;
        occurrenceId: string;
        signal: AbortSignal;
        isOccurrenceCurrent(): boolean;
    }>): DatabaseStorageScope;
    /** Exact adopted fixture callbacks available to a successor candidate. */
    readPreparedContracts(pluginId: string): readonly PluginDaemonDatabasePreparedContract[];
    /** Stops only selected incumbent handles while a candidate proves its fixture. */
    quiesce(pluginIds: readonly string[]): Promise<PluginDaemonDatabaseQuiescence>;
    /** Permanently closes only the selected plugin owners; healthy peers remain prepared. */
    retire(pluginIds: readonly string[]): Promise<void>;
    /** The supplied measured policy is visible without leaking a driver. */
    readCapability(pluginId: string): PluginDaemonDatabaseCapability;
    /** Registry retirement owns the single close path for every database. */
    close(): Promise<void>;
}>;

type PreparedPluginDaemonDatabaseOwner = Readonly<{
    protocolMaximumDatabaseBytes: number;
    occurrenceId: string;
    limits: PluginDaemonDatabaseLimits;
    owner: PluginDaemonDatabaseOwner;
}>;

type QuiescedPluginDaemonDatabaseOwner = {
    references: number;
    quiescence: PluginDaemonDatabaseQuiescence;
};

type NormalizedRuntimeDatabase = Readonly<{
    declaration: PluginDaemonDatabaseContributionV1;
    options: DatabaseOpenOptions;
}>;

function isNonArrayRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDaemonDatabaseDeclarations(
    declarations: readonly PluginDaemonDatabaseContributionV1[],
): readonly PluginDaemonDatabaseContributionV1[] {
    const normalized = declarations.map((declaration) => (
        PluginDaemonDatabaseContributionV1Schema.parse(declaration)
    ));
    const declarationIds = new Set<string>();
    for (const declaration of normalized) {
        if (declarationIds.has(declaration.id)) {
            fail('daemon_database_declaration_mismatch', 'Daemon database declarations must have unique local ids');
        }
        declarationIds.add(declaration.id);
    }
    return Object.freeze(normalized);
}

function normalizeRuntimeProjection(params: Readonly<{
    declarations: readonly PluginDaemonDatabaseContributionV1[];
    runtime: PluginDaemonDatabaseRuntimeProjection;
}>): readonly NormalizedRuntimeDatabase[] {
    const declarations = normalizeDaemonDatabaseDeclarations(params.declarations);
    const declarationIds = new Set(declarations.map((declaration) => declaration.id));
    if (!isNonArrayRecord(params.runtime)) {
        fail('daemon_database_declaration_mismatch', 'Daemon database runtime callbacks must be a record');
    }
    const runtimeIds = Object.keys(params.runtime);
    if (
        runtimeIds.length !== declarationIds.size
        || runtimeIds.some((localId) => !declarationIds.has(localId))
    ) {
        fail('daemon_database_declaration_mismatch', 'Daemon database runtime callbacks must match declarations exactly');
    }
    return Object.freeze([...declarations]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map((declaration) => {
            const runtime = params.runtime[declaration.id];
            if (!isNonArrayRecord(runtime) || !Array.isArray(runtime.migrations)) {
                fail('daemon_database_declaration_mismatch', 'Daemon database runtime callbacks are malformed');
            }
            if (runtime.onRetention !== undefined && typeof runtime.onRetention !== 'function') {
                fail('daemon_database_declaration_mismatch', 'Daemon database retention callback is malformed');
            }
            const fixture = runtime.incumbentQueryFixture;
            if (!isNonArrayRecord(fixture) || typeof fixture.id !== 'string' || typeof fixture.run !== 'function') {
                fail('daemon_database_declaration_mismatch', 'Daemon database incumbent query fixture is malformed');
            }
            if (!runtime.migrations.every((migration) => (
                isNonArrayRecord(migration)
                && typeof migration.version === 'number'
                && typeof migration.id === 'string'
                && typeof migration.up === 'function'
            ))) {
                fail('daemon_database_declaration_mismatch', 'Daemon database migrations are malformed');
            }
            const options: DatabaseOpenOptions = Object.freeze({
                migrations: Object.freeze([...runtime.migrations]) as readonly DatabaseMigration[],
                incumbentQueryFixture: Object.freeze({
                    id: fixture.id,
                    run: fixture.run as DatabaseIncumbentQueryFixture['run'],
                }),
            });
            validateRuntimeContract({
                localId: declaration.id,
                declarations,
                options: normalizeDatabaseOpenOptions(options),
            });
            return Object.freeze({ declaration, options });
        }));
}

export function createUnavailablePluginDaemonDatabaseService(
    code: 'daemon_database_policy_unavailable' | 'daemon_database_unavailable',
): DatabaseStorageScope {
    async function unavailable(): Promise<never> {
        fail(
            code,
            code === 'daemon_database_policy_unavailable'
                ? 'Plugin daemon databases are unavailable until measured host limits are configured'
                : 'Plugin daemon database is unavailable for this invocation generation',
        );
    }
    return Object.freeze({ database: unavailable, databaseExists: unavailable, acquireDatabase: unavailable });
}

function composeDatabaseOperationSignal(
    lifetimeSignal: AbortSignal,
    operationSignal: AbortSignal | undefined,
): AbortSignal {
    if (!operationSignal || operationSignal === lifetimeSignal) return lifetimeSignal;
    return AbortSignal.any([lifetimeSignal, operationSignal]);
}

function assertBoundDatabaseCurrent(params: Readonly<{
    signal: AbortSignal;
    isOccurrenceCurrent(): boolean;
}>): void {
    if (params.signal.aborted) {
        fail('daemon_database_cancelled', 'Plugin daemon database invocation was cancelled');
    }
    if (!params.isOccurrenceCurrent()) {
        fail('plugin_generation_stale', 'Plugin daemon database invocation generation is stale');
    }
}

function bindDatabaseTransaction(
    transaction: DatabaseTransaction,
    binding: Readonly<{ signal: AbortSignal; isOccurrenceCurrent(): boolean }>,
): DatabaseTransaction {
    return Object.freeze({
        async query<TRow extends DatabaseRow = DatabaseRow>(
            sql: string,
            values: readonly DatabaseValue[] = [],
            options?: DatabaseCancellation,
        ): Promise<readonly TRow[]> {
            assertBoundDatabaseCurrent(binding);
            const signal = composeDatabaseOperationSignal(binding.signal, options?.signal);
            const rows = await transaction.query<TRow>(sql, values, { signal });
            assertBoundDatabaseCurrent(binding);
            return rows;
        },
        async execute(
            sql: string,
            values: readonly DatabaseValue[] = [],
            options?: DatabaseCancellation,
        ): Promise<DatabaseExecutionResult> {
            assertBoundDatabaseCurrent(binding);
            const signal = composeDatabaseOperationSignal(binding.signal, options?.signal);
            const result = await transaction.execute(sql, values, { signal });
            assertBoundDatabaseCurrent(binding);
            return result;
        },
    });
}

function bindDatabaseHandle(
    database: DatabaseHandle,
    binding: Readonly<{ signal: AbortSignal; isOccurrenceCurrent(): boolean; assertOpen?(): void }>,
): DaemonDatabase {
    return Object.freeze({
        async query<TRow extends DatabaseRow = DatabaseRow>(
            sql: string,
            values: readonly DatabaseValue[] = [],
            options?: DatabaseCancellation,
        ): Promise<readonly TRow[]> {
            binding.assertOpen?.();
            assertBoundDatabaseCurrent(binding);
            const signal = composeDatabaseOperationSignal(binding.signal, options?.signal);
            const rows = await database.query<TRow>(sql, values, { signal });
            assertBoundDatabaseCurrent(binding);
            return rows;
        },
        async execute(
            sql: string,
            values: readonly DatabaseValue[] = [],
            options?: DatabaseCancellation,
        ): Promise<DatabaseExecutionResult> {
            binding.assertOpen?.();
            assertBoundDatabaseCurrent(binding);
            const signal = composeDatabaseOperationSignal(binding.signal, options?.signal);
            const result = await database.execute(sql, values, { signal });
            assertBoundDatabaseCurrent(binding);
            return result;
        },
        async transaction<T>(
            operation: (transaction: DatabaseTransaction) => Promise<T>,
            options?: DatabaseCancellation,
        ): Promise<T> {
            binding.assertOpen?.();
            assertBoundDatabaseCurrent(binding);
            const signal = composeDatabaseOperationSignal(binding.signal, options?.signal);
            const result = await database.transaction(
                async (transaction) => await operation(bindDatabaseTransaction(transaction, binding)),
                { signal },
            );
            assertBoundDatabaseCurrent(binding);
            return result;
        },
    });
}

/**
 * One registry-generation-local Data owner. It deliberately knows neither
 * Platform adoption nor SQL semantics beyond handing exact callbacks to the
 * existing canonical owner; lifecycle calls `prepare()` before publication and
 * `close()` once the registry retires.
 */
export function createStablePluginDaemonDatabaseHost(params: Readonly<{
    paths: PluginStorePaths;
    daemonDatabaseLimits?: PluginDaemonDatabaseLimitsPolicy;
    analyticsRetentionDays?: number;
}>): StablePluginDaemonDatabaseHost {
    const preparedByPluginId = new Map<string, PreparedPluginDaemonDatabaseOwner>();
    const quiescedByPluginId = new Map<string, QuiescedPluginDaemonDatabaseOwner>();
    const unavailableCodesByPluginId = new Map<
        string,
        'daemon_database_policy_unavailable' | 'daemon_database_unavailable'
    >();
    const retiredPluginIds = new Set<string>();
    const protocolMaximumDatabaseBytes = params.daemonDatabaseLimits
        ? requirePositiveSafeInteger(
            params.daemonDatabaseLimits.protocolMaximumDatabaseBytes,
            'protocolMaximumDatabaseBytes',
        )
        : null;
    let closed = false;
    let closePromise: Promise<void> | null = null;


    return Object.freeze({
        async runRetention(days, nowMs, operation = {}): Promise<DaemonDatabaseRetentionPassResult> {
            const result = { pruned: 0, nextDueAtMs: null as number | null };
            if (closed) return result;
            for (const [pluginId, prepared] of preparedByPluginId) {
                if (quiescedByPluginId.has(pluginId)) continue;
                const pass = await prepared.owner.runRetention(days, nowMs, operation);
                result.pruned += pass.pruned;
                if (pass.nextDueAtMs !== null) result.nextDueAtMs = Math.min(result.nextDueAtMs ?? Infinity, pass.nextDueAtMs);
            }
            return result;
        },
        async prepare(input): Promise<void> {
            if (closed) fail('daemon_database_closed', 'Plugin daemon database host is closed');
            if (retiredPluginIds.has(input.pluginId)) {
                fail('daemon_database_closed', 'Plugin daemon database owner is retired');
            }
            if (preparedByPluginId.has(input.pluginId)) {
                fail('daemon_database_duplicate_preparation', 'Plugin daemon database owner was prepared more than once');
            }
            const declarations = normalizeDaemonDatabaseDeclarations(input.declarations);
            if (declarations.length === 0) return;
            const retainedFileBytes = usesMachineDaemonDatabaseAllocation(declarations)
                ? await readPersistedPluginDatabaseFileBytes({ pluginId: input.pluginId, paths: params.paths, includeSidecars: true })
                : undefined;
            const context = retainedFileBytes ? {
                declarations,
                directory: await ensurePluginDatabasesDirectory({ namespace: assertPluginDatabaseNamespace(input.pluginId), paths: params.paths }),
                retainedBytes: [...retainedFileBytes.values()].reduce((sum, bytes) => sum + bytes, 0),
            } : undefined;
            const resolved = await params.daemonDatabaseLimits?.resolvePluginLimits(input.pluginId, context);
            const limits = resolved ? validateLimits(resolved) : null;
            const effectiveCeiling = resolved?.protocolMaximumDatabaseBytes ?? protocolMaximumDatabaseBytes;
            if (limits && (effectiveCeiling === null || limits.maximumDatabaseBytes > effectiveCeiling)) {
                fail('daemon_database_limits_invalid', 'Plugin daemon database byte budget exceeds the configured protocol hard ceiling');
            }
            if (!limits) {
                unavailableCodesByPluginId.set(input.pluginId, 'daemon_database_policy_unavailable');
                return;
            }
            const normalized = normalizeRuntimeProjection({
                declarations,
                runtime: input.runtime,
            });
            const incumbentContracts = new Map(
                (input.incumbentContracts ?? []).map((contract) => [contract.id, contract]),
            );
            const owner = createPluginDaemonDatabaseOwner({
                pluginId: input.pluginId,
                paths: params.paths,
                signal: input.signal,
                isOccurrenceCurrent: input.isOccurrenceCurrent,
                limits,
                retainedFileBytes,
                readGrowthAllowance: resolved?.readGrowthAllowance,
                analyticsRetentionDays: params.analyticsRetentionDays,
                declarations: normalized.map(({ declaration }) => declaration),
                ...(input.deferStorageOpen ? { coldDatabaseOptions: new Map(normalized
                    .map(({ declaration, options }) => [declaration.id, options])) } : {}),
                onRetention: (databaseId, change) => input.runtime[databaseId]?.onRetention?.(change),
                ...(incumbentContracts.size > 0 ? { incumbentContracts } : {}),
            });
            try {
                if (!input.deferStorageOpen) {
                    for (const { declaration, options } of normalized) {
                        await owner.prepareDatabase(declaration.id, options);
                    }
                }
            } catch (error) {
                await owner.close().catch(() => undefined);
                throw error;
            }
            if (closed) {
                await owner.close();
                fail('daemon_database_closed', 'Plugin daemon database host closed during preparation');
            }
            preparedByPluginId.set(input.pluginId, Object.freeze({
                occurrenceId: input.occurrenceId,
                protocolMaximumDatabaseBytes: effectiveCeiling!,
                limits,
                owner,
            }));
            unavailableCodesByPluginId.delete(input.pluginId);
        },
        bind(input): DatabaseStorageScope {
            const prepared = preparedByPluginId.get(input.pluginId);
            if (
                !prepared
                || prepared.occurrenceId !== input.occurrenceId
                || closed
                || retiredPluginIds.has(input.pluginId)
            ) {
                return createUnavailablePluginDaemonDatabaseService(
                    unavailableCodesByPluginId.get(input.pluginId)
                    ?? (params.daemonDatabaseLimits
                        ? 'daemon_database_unavailable'
                        : 'daemon_database_policy_unavailable'),
                );
            }
            const binding = Object.freeze({
                signal: input.signal,
                isOccurrenceCurrent: input.isOccurrenceCurrent,
            });
            return Object.freeze({
                async databaseExists(name: string, options?: DatabaseCancellation) {
                    assertBoundDatabaseCurrent(binding);
                    const signal = composeDatabaseOperationSignal(binding.signal, options?.signal);
                    const exists = await prepared.owner.storage.databaseExists(name, { signal });
                    assertBoundDatabaseCurrent(binding);
                    return exists;
                },
                async acquireDatabase(name: string, options: DatabaseOpenOptions) {
                    assertBoundDatabaseCurrent(binding);
                    const signal = composeDatabaseOperationSignal(binding.signal, options.signal);
                    const lease = await prepared.owner.storage.acquireDatabase(name, { ...options, signal });
                    try {
                        assertBoundDatabaseCurrent(binding);
                        return Object.freeze({ database: bindDatabaseHandle(lease.database, binding), close: lease.close });
                    } catch (error) {
                        await lease.close();
                        throw error;
                    }
                },
                async database(name: string, options: DatabaseOpenOptions): Promise<DaemonDatabase> {
                    assertBoundDatabaseCurrent(binding);
                    const signal = composeDatabaseOperationSignal(binding.signal, options.signal);
                    const database = await prepared.owner.storage.database(name, {
                        ...options,
                        signal,
                    });
                    assertBoundDatabaseCurrent(binding);
                    return bindDatabaseHandle(database, binding);
                },
            });
        },
        readPreparedContracts(pluginId): readonly PluginDaemonDatabasePreparedContract[] {
            if (retiredPluginIds.has(pluginId)) return Object.freeze([]);
            const prepared = preparedByPluginId.get(pluginId);
            return prepared
                ? Object.freeze([...prepared.owner.readPreparedContracts()])
                : Object.freeze([]);
        },
        async quiesce(pluginIds): Promise<PluginDaemonDatabaseQuiescence> {
            if (closed) fail('daemon_database_closed', 'Plugin daemon database host is closed');
            const acquiredPluginIds: string[] = [];
            try {
                for (const pluginId of [...new Set(pluginIds)].sort()) {
                    const prepared = preparedByPluginId.get(pluginId);
                    if (!prepared) continue;
                    const existing = quiescedByPluginId.get(pluginId);
                    if (existing) {
                        existing.references += 1;
                    } else {
                        quiescedByPluginId.set(pluginId, {
                            references: 1,
                            quiescence: await prepared.owner.quiesce(),
                        });
                    }
                    acquiredPluginIds.push(pluginId);
                }
            } catch (error) {
                await Promise.all(acquiredPluginIds.map(async (pluginId) => {
                    const quiesced = quiescedByPluginId.get(pluginId);
                    if (!quiesced) return;
                    quiesced.references -= 1;
                    if (quiesced.references === 0) {
                        quiescedByPluginId.delete(pluginId);
                        await quiesced.quiescence.resume();
                    }
                }));
                throw error;
            }
            let resumed = false;
            return Object.freeze({
                async resume(): Promise<void> {
                    if (resumed) return;
                    resumed = true;
                    const resumes: Promise<void>[] = [];
                    for (const pluginId of acquiredPluginIds) {
                        const quiesced = quiescedByPluginId.get(pluginId);
                        if (!quiesced) continue;
                        quiesced.references -= 1;
                        if (quiesced.references === 0) {
                            quiescedByPluginId.delete(pluginId);
                            resumes.push(quiesced.quiescence.resume());
                        }
                    }
                    await Promise.all(resumes);
                },
            });
        },
        async retire(pluginIds): Promise<void> {
            const owners: PreparedPluginDaemonDatabaseOwner[] = [];
            for (const pluginId of [...new Set(pluginIds)].sort()) {
                retiredPluginIds.add(pluginId);
                unavailableCodesByPluginId.set(pluginId, 'daemon_database_unavailable');
                quiescedByPluginId.delete(pluginId);
                const prepared = preparedByPluginId.get(pluginId);
                if (prepared) owners.push(prepared);
            }
            const results = await Promise.allSettled(owners.map(async ({ owner }) => await owner.close()));
            for (const pluginId of pluginIds) {
                const prepared = preparedByPluginId.get(pluginId);
                if (prepared && owners.includes(prepared)) preparedByPluginId.delete(pluginId);
            }
            const failures = results
                .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
                .map((result) => result.reason);
            if (failures.length === 1) throw failures[0];
            if (failures.length > 1) {
                throw new AggregateError(failures, 'Plugin daemon database retirement failed');
            }
        },
        readCapability(pluginId): PluginDaemonDatabaseCapability {
            const prepared = preparedByPluginId.get(pluginId);
            if (prepared && protocolMaximumDatabaseBytes !== null && !retiredPluginIds.has(pluginId)) {
                return Object.freeze({
                    status: 'available' as const,
                    protocolMaximumDatabaseBytes: prepared.protocolMaximumDatabaseBytes,
                    limits: prepared.limits,
                });
            }
            return Object.freeze({
                status: 'unavailable' as const,
                code: unavailableCodesByPluginId.get(pluginId)
                    ?? (params.daemonDatabaseLimits
                        ? 'daemon_database_unavailable' as const
                        : 'daemon_database_policy_unavailable' as const),
            });
        },
        async close(): Promise<void> {
            if (closePromise) return await closePromise;
            closed = true;
            closePromise = (async () => {
                const results = await Promise.allSettled(
                    [...preparedByPluginId.values()].map(async ({ owner }) => await owner.close()),
                );
                preparedByPluginId.clear();
                quiescedByPluginId.clear();
                unavailableCodesByPluginId.clear();
                retiredPluginIds.clear();
                const failures = results
                    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
                    .map((result) => result.reason);
                if (failures.length === 1) throw failures[0];
                if (failures.length > 1) {
                    throw new AggregateError(failures, 'Plugin daemon database host cleanup failed');
                }
            })();
            return await closePromise;
        },
    });
}

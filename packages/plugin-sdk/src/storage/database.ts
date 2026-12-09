/** @moduleRealm daemon */
import type { JsonValue } from '../identity.js';
import type { StorageScopeService } from '../storage.js';
export { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, resolveAnalyticsRetentionDays } from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';

/** The closed scalar set admitted by the host-owned SQLite boundary. */
export type DaemonDatabaseValue = null | string | number | bigint | Uint8Array;

/**
 * Query rows are host-created null-prototype records. The public type keeps
 * their values in the SQLite scalar set and does not expose a driver object.
 */
export type DaemonDatabaseRow = Readonly<Record<string, DaemonDatabaseValue>>;

export type DaemonDatabaseOperationOptions = Readonly<{
    signal?: AbortSignal;
}>;

/** A committed retention chunk; keys are the declared textual change-key values. */
export type DaemonDatabaseRetentionChange = Readonly<{ table: string; keys: readonly string[] }>;
export type DaemonDatabaseRetentionCallback = (change: DaemonDatabaseRetentionChange) => void;

export type DaemonDatabaseExecutionResult = Readonly<{
    changes: number;
    lastInsertRowId?: number | bigint;
}>;

export interface DaemonDatabaseReadTransaction {
    query<T extends DaemonDatabaseRow = DaemonDatabaseRow>(
        sql: string,
        params?: readonly DaemonDatabaseValue[],
        options?: DaemonDatabaseOperationOptions,
    ): Promise<readonly T[]>;
}

/** An ordinary database transaction deliberately has no nested transaction API. */
export interface DaemonDatabaseTransaction extends DaemonDatabaseReadTransaction {
    execute(
        sql: string,
        params?: readonly DaemonDatabaseValue[],
        options?: DaemonDatabaseOperationOptions,
    ): Promise<DaemonDatabaseExecutionResult>;
}

/** Read-only handle used solely for the retained incumbent query fixture. */
export interface DaemonDatabaseMigrationReadTransaction extends DaemonDatabaseReadTransaction {}

/**
 * Migration callbacks receive a bounded statement handle, never a driver,
 * connection, path, or transaction-control escape hatch.
 */
export interface DaemonDatabaseMigrationTransaction extends DaemonDatabaseReadTransaction {
    execute(
        sql: string,
        params?: readonly DaemonDatabaseValue[],
        options?: DaemonDatabaseOperationOptions,
    ): Promise<DaemonDatabaseExecutionResult>;
}

/** Descriptor identity is static; only its matching callback is executable. */
export type DaemonDatabaseMigrationDeclaration = Readonly<{
    version: number;
    id: string;
}>;

export type DaemonDatabaseMigration = DaemonDatabaseMigrationDeclaration & Readonly<{
    up: (transaction: DaemonDatabaseMigrationTransaction) => Promise<void>;
}>;

/**
 * The host retains this exact predecessor callback with the adopted
 * generation and runs it before a candidate migration can commit.
 */
export type DaemonDatabaseIncumbentQueryFixture = Readonly<{
    id: string;
    run: (transaction: DaemonDatabaseMigrationReadTransaction) => Promise<void>;
}>;

export interface DaemonDatabase extends DaemonDatabaseTransaction {
    transaction<T>(
        operation: (transaction: DaemonDatabaseTransaction) => Promise<T>,
        options?: DaemonDatabaseOperationOptions,
    ): Promise<T>;
}

/**
 * Async daemon-local database entry point. The host validates static
 * declaration/callback correspondence and currentness before admitting work.
 */
export interface DaemonDatabaseService {
    /** Probes the exact declared database without creating or opening SQLite. */
    databaseExists?(name: string, options?: { signal?: AbortSignal }): Promise<boolean>;
    /** A handle whose close drains its admitted work and releases the idle SQLite connection. */
    acquireDatabase?(name: string, options: Parameters<DaemonDatabaseService['database']>[1]): Promise<Readonly<{
        database: DaemonDatabase;
        close(): Promise<void>;
    }>>;
    database(
        name: string,
        options: Readonly<{
            migrations?: readonly DaemonDatabaseMigration[];
            incumbentQueryFixture: DaemonDatabaseIncumbentQueryFixture;
            signal?: AbortSignal;
        }>,
    ): Promise<DaemonDatabase>;
}

/** The daemon KV scope extended by its one host-owned database owner. */
export interface DaemonDatabaseStorageScope extends StorageScopeService, DaemonDatabaseService {
    /** Reads exact keys from one snapshot. Results follow input order and use null for missing keys. */
    getMany<T extends JsonValue = JsonValue>(
        keys: readonly string[],
        options?: { signal?: AbortSignal },
    ): Promise<readonly (T | null)[]>;
}

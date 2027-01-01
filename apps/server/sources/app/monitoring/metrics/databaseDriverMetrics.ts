import { Gauge, Histogram } from "prom-client";

import { getOrCreateMetric, optimizeZeroLabelHistogram, register } from "./registry";

/**
 * Database driver metrics. Prisma 7 removed `$metrics`, so the storage owner reports the
 * statement durations and pool state it now owns, under the series names Prisma 6 exported
 * (the dashboards and alert rules in `apps/server/observability` read these names).
 */

export interface DatabasePoolStats {
    readonly open: number;
    readonly idle: number;
    readonly waiting: number;
    readonly readAdmissionWaiting?: () => number;
    readonly max?: number;
    readonly poolTimeoutSeconds?: number;
}

let readPoolStats: (() => DatabasePoolStats | null) | null = null;

/** The runtime database client registers how to sample its pool on demand. */
export function registerDatabasePoolStatsReader(reader: (() => DatabasePoolStats | null) | null): void {
    readPoolStats = reader;
}

export function readDatabasePoolStats(): DatabasePoolStats | null {
    return readPoolStats?.() ?? null;
}

export function readDatabasePoolLogFields() {
    const stats = readDatabasePoolStats();
    return stats ? {
        totalCount: stats.open, idleCount: stats.idle, waitingCount: stats.waiting,
        max: stats.max, pool_timeout: stats.poolTimeoutSeconds,
    } : null;
}

function poolGauge(name: string, help: string, read: (stats: DatabasePoolStats) => number): Gauge {
    return getOrCreateMetric(name, () => new Gauge({
        name,
        help,
        registers: [register],
        collect() {
            const stats = readDatabasePoolStats();
            if (stats) this.set(read(stats));
        },
    }));
}

export const databasePoolOpenGauge = poolGauge(
    "prisma_pool_connections_open", "Open database connections", (stats) => stats.open);
export const databasePoolIdleGauge = poolGauge(
    "prisma_pool_connections_idle", "Idle database connections", (stats) => stats.idle);
export const databasePoolBusyGauge = poolGauge(
    "prisma_pool_connections_busy", "Database connections running a query or transaction", (stats) => stats.open - stats.idle);
export const databaseQueriesWaitingGauge = poolGauge(
    "prisma_client_queries_wait", "Queries waiting for a database connection", (stats) => stats.waiting);

export const databaseTransactionAdmissionWaitingGauge = poolGauge(
    "database_transaction_admission_waiting", "Transaction attempts waiting for a local admission permit before acquiring a connection",
    (stats) => stats.readAdmissionWaiting?.() ?? 0);

export const databaseTransactionAdmissionWaitHistogram = optimizeZeroLabelHistogram(getOrCreateMetric("database_transaction_admission_wait_ms", () => new Histogram({
    name: "database_transaction_admission_wait_ms",
    help: "Milliseconds spent in local admission by transaction attempts that received a permit",
    buckets: [0.1, 0.5, 1, 5, 10, 50, 100, 500, 1000, 5000],
    registers: [register],
})));

export const databaseQueryDurationHistogram = optimizeZeroLabelHistogram(getOrCreateMetric("prisma_datasource_queries_duration_histogram_ms", () => new Histogram({
    name: "prisma_datasource_queries_duration_histogram_ms",
    help: "Duration of SQL statements sent to the database, in milliseconds",
    // Prisma 6's bucket boundaries, so existing quantile panels keep their resolution.
    buckets: [0, 1, 5, 10, 50, 100, 500, 1000, 5000, 50000],
    registers: [register],
})));

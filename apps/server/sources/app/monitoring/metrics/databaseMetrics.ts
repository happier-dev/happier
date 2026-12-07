import { Counter, Gauge, Histogram } from "prom-client";

import { getDbProviderFromEnv } from "@/config/databaseProvider";
import { db } from "@/storage/db";

import { getOrCreateMetric, register } from "./registry";

/** Table row counts are taken only when enabled (metrics endpoint on, concurrent database). */
let databaseRecordCountsEnabled = false;
let inFlightDatabaseMetricsUpdate: Promise<void> | null = null;

const POSTGRES_RECORD_COUNT_TABLES = [
    ["Account", "accounts"],
    ["Session", "sessions"],
    ["SessionMessage", "messages"],
    ["Machine", "machines"],
] as const;

type PostgresTableRowEstimate = Readonly<{
    tableName: string;
    rowCount: bigint | number | string | null;
}>;

export const databaseRecordCountGauge = getOrCreateMetric("database_records_total", () => new Gauge({
    name: "database_records_total",
    help: "Total number of records in database tables",
    labelNames: ["table"] as const,
    registers: [register],
    // Counted when scraped, so an unscraped server issues no COUNT(*) statements.
    async collect() {
        if (!databaseRecordCountsEnabled) return;
        try {
            await updateDatabaseMetrics();
        } catch {
            databaseMetricsUpdateFailuresCounter.inc();
        }
    },
}));

export const databaseMetricsUpdateFailuresCounter = getOrCreateMetric("database_metrics_update_failures_total", () => new Counter({
    name: "database_metrics_update_failures_total",
    help: "Total database metrics update failures",
    registers: [register],
}));

export const dbReadinessChecksCounter = getOrCreateMetric("db_readiness_checks_total", () => new Counter({
    name: "db_readiness_checks_total",
    help: "Total database readiness checks by result and reason",
    labelNames: ["result", "reason"] as const,
    registers: [register],
}));

export const dbReadinessDurationHistogram = getOrCreateMetric("db_readiness_duration_seconds", () => new Histogram({
    name: "db_readiness_duration_seconds",
    help: "Database readiness check duration in seconds",
    labelNames: ["result", "reason"] as const,
    buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
    registers: [register],
}));

export const sqliteMaintenanceDurationHistogram = getOrCreateMetric("sqlite_maintenance_duration_seconds", () => new Histogram({
    name: "sqlite_maintenance_duration_seconds",
    help: "SQLite maintenance duration by operation and outcome",
    labelNames: ["operation", "outcome"] as const,
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30],
    registers: [register],
}));

function normalizeRowCount(value: bigint | number | string | null | undefined): number {
    if (typeof value === "bigint") {
        return value > 0n ? Number(value) : 0;
    }
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function readDatabaseRecordCounts(): Promise<void> {
    if (getDbProviderFromEnv(process.env, "postgres") === "postgres") {
        // Read PostgreSQL catalog/statistics estimates in one O(1) index lookup on
        // pg_class (using pg_stat_get_live_tuples directly to avoid the full-catalog
        // HashAggregate inside pg_stat_user_tables) instead of four COUNT(*) scans.
        const rows = await db.$queryRaw<PostgresTableRowEstimate[]>`
            SELECT
                c.relname AS "tableName",
                CASE
                    WHEN pg_stat_get_live_tuples(c.oid) > 0 OR c.reltuples <= 0 THEN pg_stat_get_live_tuples(c.oid)::bigint
                    WHEN c.reltuples >= 0 THEN c.reltuples::bigint
                    ELSE 0::bigint
                END AS "rowCount"
            FROM pg_class c
            INNER JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema()
              AND c.relkind = 'r'
              AND c.relname IN ('Account', 'Session', 'SessionMessage', 'Machine')
        `;
        const countsByTable = new Map(rows.map((row) => [row.tableName, normalizeRowCount(row.rowCount)]));
        for (const [tableName, label] of POSTGRES_RECORD_COUNT_TABLES) {
            databaseRecordCountGauge.set({ table: label }, countsByTable.get(tableName) ?? 0);
        }
        return;
    }

    const [accountCount, sessionCount, messageCount, machineCount] = await Promise.all([
        db.account.count(),
        db.session.count(),
        db.sessionMessage.count(),
        db.machine.count(),
    ]);

    databaseRecordCountGauge.set({ table: "accounts" }, accountCount);
    databaseRecordCountGauge.set({ table: "sessions" }, sessionCount);
    databaseRecordCountGauge.set({ table: "messages" }, messageCount);
    databaseRecordCountGauge.set({ table: "machines" }, machineCount);
}

export async function updateDatabaseMetrics(): Promise<void> {
    if (inFlightDatabaseMetricsUpdate) {
        return await inFlightDatabaseMetricsUpdate;
    }
    const pending = readDatabaseRecordCounts().finally(() => {
        if (inFlightDatabaseMetricsUpdate === pending) {
            inFlightDatabaseMetricsUpdate = null;
        }
    });
    inFlightDatabaseMetricsUpdate = pending;
    await pending;
}

export function enableDatabaseRecordCountsOnScrape(): void {
    databaseRecordCountsEnabled = true;
}

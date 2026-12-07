import { afterEach, describe, expect, it, vi } from "vitest";

import { createDbMocks, installDbModuleMock } from "@/app/api/testkit/dbMocks";

// The database is the boundary: each `count()` is one `SELECT COUNT(*)` statement,
// and `$queryRaw` is PostgreSQL's single O(1) catalog estimate query.
const dbMocks = createDbMocks({
    account: ["count"],
    session: ["count"],
    sessionMessage: ["count"],
    machine: ["count"],
} as const);
const queryRawMock = vi.fn();
installDbModuleMock({
    db: Object.assign(dbMocks.db, {
        $queryRaw: queryRawMock,
    }),
});

const countStatements = () => [
    dbMocks.db.account.count,
    dbMocks.db.session.count,
    dbMocks.db.sessionMessage.count,
    dbMocks.db.machine.count,
].reduce((total, count) => total + count.mock.calls.length, 0);

describe("database record count gauges", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
    });

    it("count nothing while idle and use one O(1) catalog query on PostgreSQL instead of 4 COUNT(*) scans", async () => {
        vi.useFakeTimers();
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        dbMocks.reset();
        queryRawMock.mockReset();
        queryRawMock.mockResolvedValue([
            { tableName: "Account", rowCount: 3n },
            { tableName: "Session", rowCount: 5n },
            { tableName: "SessionMessage", rowCount: 7n },
            { tableName: "Machine", rowCount: 2n },
        ]);
        const { enableDatabaseRecordCountsOnScrape } = await import("./databaseMetrics");
        const { register } = await import("./registry");

        enableDatabaseRecordCountsOnScrape();
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(countStatements()).toBe(0);
        expect(queryRawMock).toHaveBeenCalledTimes(0);

        const scraped = await register.getSingleMetricAsString("database_records_total");
        expect(queryRawMock).toHaveBeenCalledTimes(1);
        expect(countStatements()).toBe(0);
        expect(scraped).toContain('database_records_total{table="accounts"} 3');
        expect(scraped).toContain('database_records_total{table="sessions"} 5');
        expect(scraped).toContain('database_records_total{table="messages"} 7');
        expect(scraped).toContain('database_records_total{table="machines"} 2');
    });

    it("coalesces concurrent scrapes into a single in-flight database read", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        dbMocks.reset();
        queryRawMock.mockReset();
        let resolveQuery!: (rows: Array<{ tableName: string; rowCount: bigint }>) => void;
        queryRawMock.mockImplementation(() => new Promise((resolve) => {
            resolveQuery = resolve;
        }));
        const { enableDatabaseRecordCountsOnScrape } = await import("./databaseMetrics");
        const { register } = await import("./registry");

        enableDatabaseRecordCountsOnScrape();
        const firstScrape = register.getSingleMetricAsString("database_records_total");
        const secondScrape = register.getSingleMetricAsString("database_records_total");

        expect(queryRawMock).toHaveBeenCalledTimes(1);
        resolveQuery([
            { tableName: "Account", rowCount: 11n },
            { tableName: "Session", rowCount: 22n },
            { tableName: "SessionMessage", rowCount: 33n },
            { tableName: "Machine", rowCount: 44n },
        ]);

        const [first, second] = await Promise.all([firstScrape, secondScrape]);
        expect(queryRawMock).toHaveBeenCalledTimes(1);
        expect(first).toContain('database_records_total{table="messages"} 33');
        expect(second).toContain('database_records_total{table="messages"} 33');
    });

    it("falls back to exact table counts on non-PostgreSQL providers", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "mysql");
        dbMocks.reset();
        queryRawMock.mockReset();
        dbMocks.db.account.count.mockResolvedValue(3);
        dbMocks.db.session.count.mockResolvedValue(5);
        dbMocks.db.sessionMessage.count.mockResolvedValue(7);
        dbMocks.db.machine.count.mockResolvedValue(2);
        const { enableDatabaseRecordCountsOnScrape } = await import("./databaseMetrics");
        const { register } = await import("./registry");

        enableDatabaseRecordCountsOnScrape();
        const scraped = await register.getSingleMetricAsString("database_records_total");
        expect(queryRawMock).toHaveBeenCalledTimes(0);
        expect(countStatements()).toBe(4);
        expect(scraped).toContain('database_records_total{table="sessions"} 5');
    });
});

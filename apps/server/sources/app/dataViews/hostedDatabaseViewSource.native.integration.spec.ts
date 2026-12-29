import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { metricAlertScenarios, metricAlertSeriesFixture } from '../../../../../packages/tests/src/testkit/metricAlertSeriesFixture';
import { evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { startDatabaseWorkbenchPostgres } from '../../../../../packages/tests/src/testkit/process/databaseWorkbenchPostgres';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { runHostedDatabaseViewEffect, type HostedDatabaseViewEngine } from './hostedDatabaseViewEffect';

const execute = promisify(execFile);
const owner = 'hosted-native-owner';

function view(engine: HostedDatabaseViewEngine, sql: string) {
    return {
        view: { rowLimit: 1000, outputBytesLimit: 65536, engine },
        source: { statement: { sql, parameters: [] }, parameters: [],
            connectionRef: { ownerAccountId: owner, connectionId: 'native-connection' } },
    };
}

function privatePolicy(port: number) {
    return { address: { kind: 'privateAllowlist' as const, hostnames: ['127.0.0.1'], cidrs: ['127.0.0.0/8'] },
        allowedPorts: [port], allowLoopbackHttp: false };
}

describe('hosted Data View native database transports', () => {
    it('runs PostgreSQL through a pinned socket and returns a bounded 1000-row projection', async () => {
        const cert = await createEphemeralTlsServerFixture();
        const db = await startDatabaseWorkbenchPostgres({ tls: cert });
        try {
            const url = new URL(db.homeDatabaseUrl);
            const port = Number(url.port);
            const connection = { secretValue: url.toString(), signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 30_000), queryExpiresAt: new Date(Date.now() + 20_000), networkPolicy: privatePolicy(port),
                tls: { trust: 'verified' as const, ca: await readFile(cert.caCertificatePath, 'utf8') } };
            const result = await runHostedDatabaseViewEffect({ ...view('postgresql', 'SELECT n FROM generate_series(1, 1002) AS n'), ...connection });
            expect(result).toMatchObject({ status: 200, body: { ok: true, rowCount: 1000 } });
            if (!result.body.ok) throw new Error(result.body.code);
            expect(DatabaseStatementResultV1Schema.parse(result.body.projection).rows).toHaveLength(1000);
            const wide = await runHostedDatabaseViewEffect({
                ...view('postgresql', "SELECT n, repeat('x', 200) AS value FROM generate_series(1, 900) AS n"), ...connection });
            if (!wide.body.ok) throw new Error(wide.body.code);
            expect(wide.body.rowCount).toBeGreaterThan(100);
            expect(wide.body.projection.rows).toHaveLength(wide.body.rowCount);
            expect(wide.body.projection.completeness).toMatchObject({ complete: false });
            expect(JSON.stringify(wide.body.projection).length).toBeLessThanOrEqual(65536);
            const oversized = view('postgresql', "SELECT repeat('x', 8192) AS value");
            expect(await runHostedDatabaseViewEffect({ ...oversized, ...connection, view: { ...oversized.view, outputBytesLimit: 4096 } }))
                .toMatchObject({ status: 413, body: { ok: false, code: 'data_view_output_limit_exceeded' } });
            const guard = await runHostedDatabaseViewEffect({ ...view('postgresql',
                "SELECT (EXTRACT(epoch FROM current_setting('statement_timeout')::interval) * 1000)::integer AS limit_ms"), ...connection,
                leaseExpiresAt: new Date(Date.now() + 10_000) });
            expect(guard).toMatchObject({ status: 200, body: { ok: true,
                projection: { rows: [{ cells: [{ value: expect.stringMatching(/^\d+$/u) }] }] } } });
            if (!guard.body.ok) throw new Error(guard.body.code);
            const cell = guard.body.projection.rows[0]?.cells[0];
            const timeout = Number(cell && 'value' in cell ? cell.value : undefined);
            expect(timeout).toBeGreaterThan(0);
            expect(timeout).toBeLessThanOrEqual(10_000);
            expect(await runHostedDatabaseViewEffect({
                ...view('postgresql', 'SELECT nonexistent_column'), ...connection,
            })).toMatchObject({ status: 422, body: { ok: false, code: 'database_engine_error' } });

            const slowRead = {
                ...view('postgresql', 'SELECT 1 AS value FROM pg_sleep(5)'), ...connection,
                queryExpiresAt: new Date(Date.now() + 1_000),
            };
            expect(await runHostedDatabaseViewEffect(slowRead))
                .toMatchObject({ status: 504, body: { ok: false, code: 'data_view_query_timeout' } });

            const dayMs = 86_400_000;
            const scheduledFor = Date.UTC(2026, 11, 12);
            const mapped = view('postgresql', 'SELECT to_timestamp($1::bigint / 1000) AS period, $2::bigint - $1::bigint AS amount');
            const defaultValue = { type: 'integer', value: '0' } as const;
            const series = await runHostedDatabaseViewEffect({ ...mapped, ...connection,
                queryRef: { ownerAccountId: owner, rowId: 'native-query', revision: 1 },
                alertSeries: { scheduledFor, seasonality: 'none' },
                source: { ...mapped.source,
                    statement: { ...mapped.source.statement, parameters: [defaultValue, defaultValue] },
                    parameters: [{ name: 'from', defaultValue }, { name: 'to', defaultValue }],
                    series: { periodColumn: 'period', measureColumn: 'amount', granularity: 'day' },
                },
            });
            expect(series).toMatchObject({ status: 200, body: { ok: true, sourceRevision: 1, metricSeries: {
                periods: [{ period: { from: scheduledFor - 36 * dayMs, to: scheduledFor - 35 * dayMs }, value: 36 * dayMs }],
            } } });
        } finally { await db.stop(); await cert.cleanup(); }
    }, 120_000);

    it('selects the latest hourly points and last Monday before PostgreSQL preview limits', async () => {
        const cert = await createEphemeralTlsServerFixture();
        const db = await startDatabaseWorkbenchPostgres({ tls: cert });
        try {
            const url = new URL(db.homeDatabaseUrl);
            const connection = { secretValue: url.toString(), signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 30_000), queryExpiresAt: new Date(Date.now() + 20_000),
                networkPolicy: privatePolicy(Number(url.port)),
                tls: { trust: 'verified' as const, ca: await readFile(cert.caCertificatePath, 'utf8') } };
            const scheduledFor = Date.UTC(2026, 11, 14, 13);
            const hour = 3_600_000;
            const latest = scheduledFor - hour;
            const lastMonday = latest - 7 * 24 * hour;
            const policy = { kind: 'percent_change', seasonality: 'weekday_hour', minAbsoluteChange: 0,
                minPercentChange: 0, percentThreshold: 50, direction: 'increase' } as const;
            for (const withBaseline of [true, false]) {
                const sql = `SELECT TIMESTAMPTZ '2026-12-14 12:00:00+00' - n * INTERVAL '1 hour' AS period,
                    CASE WHEN n = 0 THEN 20 ELSE 10 END AS amount
                    FROM generate_series(0, 1727) AS n
                    ${withBaseline ? '' : 'WHERE n = 0 OR n % 168 <> 0'} ORDER BY period; -- saved query`;
                const mapped = view('postgresql', sql);
                const result = await runHostedDatabaseViewEffect({ ...mapped, ...connection,
                    queryRef: { ownerAccountId: owner, rowId: 'native-hourly-query', revision: 1 },
                    alertSeries: { scheduledFor, seasonality: policy.seasonality },
                    source: { ...mapped.source, series: { periodColumn: 'period', measureColumn: 'amount', granularity: 'hour' } },
                });
                expect(result).toMatchObject({ status: 200, body: { ok: true, rowCount: withBaseline ? 11 : 1 } });
                if (!result.body.ok || !result.body.metricSeries || 'unavailable' in result.body.metricSeries)
                    throw new Error('Expected the bounded alert series');
                const series = result.body.metricSeries;
                expect(series.periods.at(-1)).toEqual({ period: { from: latest, to: scheduledFor }, value: 20 });
                if (withBaseline) expect(series.periods.at(-2)).toEqual({ period: { from: lastMonday, to: lastMonday + hour }, value: 10 });
                expect(evaluateWorkflowMetricSeries(series, policy).evaluation.kind)
                    .toBe(withBaseline ? 'anomaly' : 'no_comparable_baseline');
            }
            for (const scenario of metricAlertScenarios) {
                const { rows, scheduledFor, completeTo, policy, expected, otherPolicyChecks } = metricAlertSeriesFixture(scenario);
                const values = rows.map(({ period, value }) =>
                    `(TIMESTAMPTZ '${new Date(period.from).toISOString()}', ${value})`).join(', ');
                const mapped = view('postgresql', `SELECT * FROM (VALUES ${values}) AS data(period, amount)`);
                const result = await runHostedDatabaseViewEffect({ ...mapped, ...connection,
                    queryRef: { ownerAccountId: owner, rowId: 'dated-query', revision: 1 },
                    alertSeries: { scheduledFor, seasonality: policy.seasonality },
                    source: { ...mapped.source, series: { periodColumn: 'period', measureColumn: 'amount', granularity: scenario.granularity } },
                });
                if (!result.body.ok || !result.body.metricSeries || 'unavailable' in result.body.metricSeries)
                    throw new Error(`${scenario.name}: ${JSON.stringify(result.body)}`);
                expect(evaluateWorkflowMetricSeries(result.body.metricSeries, policy), scenario.name)
                    .toEqual({ evaluation: expected, periodTo: completeTo });
                expect(result.body.rowCount).toBe(scenario.samples + 1);
                for (const { policy, kind } of otherPolicyChecks) {
                    expect(evaluateWorkflowMetricSeries(result.body.metricSeries, policy), scenario.name)
                        .toEqual({ evaluation: { kind }, periodTo: completeTo });
                }
            }
            const halfHours = view('postgresql', `SELECT TIMESTAMPTZ '2026-12-14 12:30:00+00' - n * INTERVAL '1 hour' AS period,
                10 AS amount FROM generate_series(0, 200) AS n`);
            expect(await runHostedDatabaseViewEffect({ ...halfHours, ...connection,
                queryRef: { ownerAccountId: owner, rowId: 'native-hourly-query', revision: 1 },
                alertSeries: { scheduledFor, seasonality: policy.seasonality },
                source: { ...halfHours.source, series: { periodColumn: 'period', measureColumn: 'amount', granularity: 'hour' } },
            })).toMatchObject({ status: 200, body: { ok: true, metricSeries: { unavailable: 'period_start_unaligned' } } });
        } finally { await db.stop(); await cert.cleanup(); }
    }, 120_000);

    it('runs MySQL through a pinned socket and returns a bounded projection', async () => {
        const name = `hosted-data-view-${randomUUID()}`;
        const { stdout } = await execute('docker', ['run', '--detach', '--rm', '--name', name,
            '--publish', '127.0.0.1::3306', '--env', 'MYSQL_ROOT_PASSWORD=happier',
            '--env', 'MYSQL_DATABASE=happier', 'mysql:8.0']);
        const id = stdout.trim();
        try {
            let ready = false;
            for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
                ready = await execute('docker', ['exec', id, 'mysqladmin', 'ping', '-h', '127.0.0.1',
                    '-u', 'root', '-phappier']).then(() => true, () => false);
                if (!ready) await new Promise(resolve => setTimeout(resolve, 1000));
            }
            if (!ready) throw new Error('test MySQL did not become ready');
            const portLine = await execute('docker', ['port', id, '3306/tcp']);
            const port = Number(portLine.stdout.trim().match(/:(\d+)$/u)?.[1]);
            const connection = { secretValue: `mysql://root:happier@127.0.0.1:${port}/happier`, signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 30_000), queryExpiresAt: new Date(Date.now() + 20_000), networkPolicy: privatePolicy(port),
                tls: { trust: 'encrypted_unverified' as const } };
            const result = await runHostedDatabaseViewEffect({ ...view('mysql', 'SELECT 1 AS value'), ...connection });
            expect(result).toMatchObject({ status: 200, body: { ok: true, rowCount: 1 } });
            if (!result.body.ok) throw new Error(result.body.code);
            expect(DatabaseStatementResultV1Schema.parse(result.body.projection).rows).toHaveLength(1);
            const guard = await runHostedDatabaseViewEffect({ ...view('mysql', 'SELECT @@SESSION.max_execution_time AS limit_ms'),
                ...connection, leaseExpiresAt: new Date(Date.now() + 10_000) });
            expect(guard).toMatchObject({ status: 200, body: { ok: true,
                projection: { rows: [{ cells: [{ value: expect.stringMatching(/^\d+$/u) }] }] } } });
            if (!guard.body.ok) throw new Error(guard.body.code);
            const cell = guard.body.projection.rows[0]?.cells[0];
            const timeout = Number(cell && 'value' in cell ? cell.value : undefined);
            expect(timeout).toBeGreaterThan(0);
            expect(timeout).toBeLessThanOrEqual(10_000);

            const scheduledFor = Date.UTC(2026, 11, 14, 13);
            const mapped = view('mysql', `SELECT CAST('2026-12-14 12:00:00' AS DATETIME) AS period, 20 AS amount
                UNION ALL SELECT CAST('2026-12-14 11:00:00' AS DATETIME), 40
                UNION ALL SELECT CAST('2026-12-07 12:00:00' AS DATETIME), 10`);
            const series = await runHostedDatabaseViewEffect({ ...mapped, ...connection,
                queryRef: { ownerAccountId: owner, rowId: 'native-hourly-query', revision: 1 },
                alertSeries: { scheduledFor, seasonality: 'weekday_hour' },
                source: { ...mapped.source, series: { periodColumn: 'period', measureColumn: 'amount', granularity: 'hour' } },
            });
            expect(series).toMatchObject({ status: 200, body: { ok: true, rowCount: 2, metricSeries: {
                periods: [{ value: 10 }, { value: 20 }],
            } } });
        } finally { await execute('docker', ['stop', id]).catch(() => {}); }
    }, 120_000);
});

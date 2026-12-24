import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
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
            expect(series).toMatchObject({ status: 200, body: { ok: true, metricSeries: {
                periods: [{ period: { from: scheduledFor - 36 * dayMs, to: scheduledFor - 35 * dayMs }, value: 36 * dayMs }],
            } } });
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
        } finally { await execute('docker', ['stop', id]).catch(() => {}); }
    }, 120_000);
});

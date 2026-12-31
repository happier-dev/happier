import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, createServer, type Socket } from 'node:net';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFailed, vi } from 'vitest';
import { metricAlertScenarios, metricAlertSeriesFixture } from '../../../../../packages/tests/src/testkit/metricAlertSeriesFixture';
import { evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { startDatabaseWorkbenchPostgres } from '../../../../../packages/tests/src/testkit/process/databaseWorkbenchPostgres';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
    type BrokerPermissionRefV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createBrokerDataViewDeliveryOperandContextV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HOSTED_DATA_VIEW_RESULT_PATH_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { sealBrokerEntrySecret } from '@/app/deployments/privateBroker/privateBrokerEntrySecret';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { prepareInstalledBrokerEntry, prepareInstalledBrokerWithdrawal } from '../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal } from '../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';
import { runHostedDatabaseViewEffect, type HostedDatabaseViewEngine } from './hostedDatabaseViewEffect';

const execute = promisify(execFile);
const owner = 'hosted-native-owner';
const databaseDns = vi.hoisted(() => new Map<string, { address: string; family: number }>());
vi.mock('node:dns/promises', async importOriginal => {
    const dns = await importOriginal<typeof import('node:dns/promises')>();
    return { ...dns, lookup: async (hostname: string, options?: import('node:dns').LookupOptions) => {
        const fixture = databaseDns.get(hostname);
        return fixture ? (options?.all ? [fixture] : fixture) : dns.lookup(hostname, options ?? {});
    } };
});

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

async function startNativeMySql(tls?: Awaited<ReturnType<typeof createEphemeralTlsServerFixture>>) {
    const name = `hosted-data-view-${randomUUID()}`;
    const { stdout } = await execute('docker', ['run', '--detach', '--rm', '--name', name,
        '--publish', '127.0.0.1::3306', '--env', 'MYSQL_ROOT_PASSWORD=happier',
        '--env', 'MYSQL_DATABASE=happier', ...(tls ? [
            '--volume', `${tls.leafCertificatePath}:/run/test-server.crt:ro`,
            '--volume', `${tls.privateKeyPath}:/run/test-server.key:ro`,
            '--entrypoint', '/bin/bash',
        ] : []), 'mysql:8.0', ...(tls ? ['-ec', [
            'install -d -o mysql -g mysql -m 0750 /run/test-db',
            'install -o mysql -g mysql -m 0644 /run/test-server.crt /run/test-db/server.crt',
            'install -o mysql -g mysql -m 0600 /run/test-server.key /run/test-db/server.key',
            'exec /usr/local/bin/docker-entrypoint.sh mysqld --ssl-cert=/run/test-db/server.crt --ssl-key=/run/test-db/server.key',
        ].join('\n')] : [])]);
    const id = stdout.trim();
    const stop = async () => { await execute('docker', ['stop', id]); };
    try {
        let ready = false;
        for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
            ready = await execute('docker', ['exec', id, 'mysql', '-h', '127.0.0.1',
                '-u', 'root', '-phappier', 'happier', '-e', 'SELECT 1']).then(() => true, () => false);
            if (!ready) await new Promise(resolve => setTimeout(resolve, 1000));
        }
        if (!ready) throw new Error('test MySQL did not become ready');
        const portLine = await execute('docker', ['port', id, '3306/tcp']);
        const port = Number(portLine.stdout.trim().match(/:(\d+)$/u)?.[1]);
        const sql = (input: string) => execute('docker', ['exec', id, 'mysql', '-u', 'root', '-phappier', 'happier', '-e', input]);
        return { url: `mysql://root:happier@127.0.0.1:${port}/happier`, sql, stop };
    } catch (error) {
        await stop();
        throw error;
    }
}

// Let the broker enforce its production port policy while Docker owns an ephemeral host port.
async function forwardNativeDatabase(host: string, port: number, containerPort: number) {
    const sockets = new Set<Socket>();
    const server = createServer(client => {
        const database = createConnection(containerPort, '127.0.0.1');
        sockets.add(client);
        client.once('close', () => { sockets.delete(client); database.destroy(); });
        database.once('close', () => client.destroy());
        client.once('error', () => database.destroy());
        database.once('error', () => client.destroy());
        client.pipe(database).pipe(client);
    });
    server.listen(port, host);
    await once(server, 'listening');
    return async () => {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    };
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
        const fixture = await startNativeMySql();
        try {
            const port = Number(new URL(fixture.url).port);
            const connection = { secretValue: fixture.url, signal: new AbortController().signal,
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
        } finally { await fixture.stop(); }
    }, 120_000);
    it.each(['postgresql', 'mysql'] as const)('settles an offline scheduled %s View, then withdraws and renews its login', async engine => {
        const cleanup: { name: string; close: () => void | Promise<void> }[] = [];
        let phase = 'starting native database';
        const enteredAt = performance.now();
        onTestFailed(() => {
            console.info(`${engine} hosted View last phase: ${phase} after ${Math.round(performance.now() - enteredAt)}ms`);
        });
        const host = `127.65.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
        const hostname = `view-${randomUUID()}.test`;
        const homeId = `srv_${'d'.repeat(32)}`;
        try {
            const cert = await createEphemeralTlsServerFixture({ additionalDnsNames: [hostname] });
            cleanup.push({ name: 'TLS fixture', close: cert.cleanup });
            const previousCas = getCACertificates('default');
            setDefaultCACertificates([...previousCas, await readFile(cert.caCertificatePath, 'utf8')]);
            cleanup.push({ name: 'TLS trust', close: () => setDefaultCACertificates(previousCas) });
            const fixture = engine === 'postgresql' ? await startDatabaseWorkbenchPostgres({ tls: cert }).then(postgres => ({
                url: postgres.selectedDatabaseUrl, sql: (sql: string) => postgres.sql('dbw_selected', sql), stop: postgres.stop,
            })) : await startNativeMySql(cert);
            cleanup.push({ name: 'native database', close: fixture.stop });
            await fixture.sql("CREATE TABLE hosted_view_sample (sample VARCHAR(32)); INSERT INTO hosted_view_sample VALUES ('before withdrawal');");
            const dsn = new URL(fixture.url);
            cleanup.push({ name: 'native forwarding socket', close: await forwardNativeDatabase(host,
                engine === 'postgresql' ? 5432 : 3306, Number(dsn.port)) });
            databaseDns.set(hostname, { address: host, family: 4 });
            cleanup.push({ name: 'DNS fixture', close: () => { databaseDns.delete(hostname); } });
            dsn.hostname = hostname;
            dsn.port = '';

            const submissionToken = randomBytes(32).toString('base64url');
            const brokerOrigin = 'https://private-broker.invalid';
            phase = 'starting Home';
            const harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-native-view-', initAuth: true, initEncrypt: true,
                env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_HOSTED_SQL_CONCURRENCY: '1',
                    HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
                    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin, HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submissionToken },
            });
            cleanup.push({ name: 'Home database', close: harness.close });
            const recoverySecret = randomBytes(32);
            const binding = createSignedAccountContentBinding(undefined, deriveEd25519KeyPair(recoverySecret));
            const account = await db.account.create({ data: { ...binding, encryptionMode: 'plain', plan: 'pro', planSource: 'manual' } });
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: 'offline fixture',
                active: false, lastActiveAt: new Date(Date.now() - 3_600_000) } });
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id, kind: 'fixture', bodyVersion: 1,
                header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'fixture' })),
                body: decodeBase64(encodePlainArtifactStoredContent({})), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
            phase = 'starting private Broker';
            const storage = await createBrokerTestDatabase();
            cleanup.push({ name: 'broker database', close: storage.close });
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            const key = { keyId: 'native-view-test', publicKey, privateKey };
            const brokerId = 'native-view-broker';
            const wrappingKey = { keyId: key.keyId, publicKey: encodeBase64(publicKey, 'base64url') };
            const connectionRef = { ownerAccountId: account.id, connectionId: 'native-connection' };
            const savedQuery = { ownerAccountId: account.id, rowId: 'native-query', revision: 1 };
            const definition = { statement: { sql: 'SELECT sample FROM hosted_view_sample', parameters: [] }, connectionRef, parameters: [] };
            const proofLifetimeMs = 60_000;
            const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId, proofLifetimeMs,
                submissionTokens: [{ homeId, token: submissionToken }], key,
                databaseEnv: { HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: JSON.stringify({ hostnames: [hostname], cidrs: [`${host}/32`] }) },
            });
            cleanup.push({ name: 'broker app', close: broker.close });
            vi.stubGlobal('fetch', async (target: URL, init: RequestInit) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(brokerOrigin);
                const reply = await broker.app.inject({ method: 'POST', url: url.pathname + url.search,
                    headers: Object.fromEntries(new Headers(init.headers)), payload: JSON.parse(String(init.body)) });
                return new Response(reply.body, { status: reply.statusCode, headers: { 'content-type': 'application/json' } });
            });
            cleanup.push({ name: 'broker transport fixture', close: () => { vi.unstubAllGlobals(); } });
            const token = await createAccountTokenForTests(account.id, { signIn: 'new', kind: 'account', authority: 'present_user' });
            const headers = { authorization: `Bearer ${token}` };
            const authority = { homeId, accountId: account.id, isCurrent: () => true,
                credentials: { token, secret: encodeBase64(recoverySecret, 'base64url') } };

            await withAuthenticatedTestApp(app => {
                automationRoutes(app);
                registerHomeBrokerRoutes(app);
            }, async app => {
                const dataViewId = randomUUID();
                const automationId = randomUUID();
                const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
                const automationPath = `/v3/automations/${automationId}`;
                const schedule = { kind: 'interval', everyMs: 15 * 60_000, scheduleExpr: null, timezone: null } as const;
                const dataViewRevision = artifact.bodyVersion;
                const cloudDataView = { dataViewId, revision: dataViewRevision };
                const firstDue = Date.now() + 1_000;
                const secondDue = firstDue + schedule.everyMs;
                const thirdDue = secondDue + schedule.everyMs;
                vi.useFakeTimers({ toFake: ['Date'] });
                cleanup.push({ name: 'fixture clock', close: () => { vi.useRealTimers(); } });
                const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload });
                async function addLogin() {
                    const login = await prepareInstalledBrokerEntry(authority, {
                        brokerId, wrappingKey, entry: { entryId: randomUUID(), entryVersion: 1,
                            authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, destination: null, settings: {},
                            ref: { savedSecret: randomUUID(), revision: 1, purpose: 'data_view_query' } }, secret: dsn.href,
                    });
                    if (!login) throw new Error('Expected the App to seal the database login');
                    const enrolled = await post(HOME_BROKER_ENTRIES_PATH_V1, login.enrollment);
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    return login;
                }
                async function prepareDelivery(login: Awaited<ReturnType<typeof addLogin>>, triggerRevision: number, startsAt: number,
                    replaces?: BrokerPermissionRefV1,
                ) {
                    const permissionId = randomUUID();
                    const input = { sealedOperand: await sealBrokerEntrySecret(key,
                        createBrokerDataViewDeliveryOperandContextV1(permissionId, key.keyId), {
                            view: { id: dataViewId, revision: dataViewRevision },
                            source: { kind: 'database_query', engine, definition, savedQuery, entryDigest: login.entryDigest },
                            delivery: { kind: 'read' },
                        }) };
                    const permission = await prepareInstalledBrokerPermission(authority, {
                        brokerId, wrappingKey, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, input, entries: [login], permissionId,
                        startsAt, endsAt: Number.MAX_SAFE_INTEGER,
                        subject: { kind: 'schedule', automationId, triggerId, triggerRevision, schedule },
                        ...(replaces ? { replaces, withdrawsPredecessor: true } : {}),
                    });
                    if (!permission?.withdrawalSeed) throw new Error('Expected the App to sign the schedule permission');
                    const enrolled = await post(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment);
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    return { pin: { brokerId, permission: permission.ref, input }, withdrawalSeed: permission.withdrawalSeed };
                }
                const readResult = (runId: string) => app.inject({ method: 'GET', headers, url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', runId) });
                const assertResult = async (runId: string, value: string) => {
                    const result = await readResult(runId);
                    expect(result.statusCode, result.body).toBe(200);
                    expect(result.json()).toMatchObject({ ok: true, runId, viewId: dataViewId, viewRevision: dataViewRevision,
                        sourceKind: 'database_query', projection: { rows: [{ cells: [{ value }] }] } });
                };
                const runAt = async (scheduledFor: number) => {
                    vi.setSystemTime(scheduledFor);
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                    const worker = startGrowthWorker();
                    try {
                        return await vi.waitFor(async () => {
                            const run = await db.automationRun.findFirstOrThrow({ where: { automationId, causeScheduledFor: new Date(scheduledFor) },
                                include: { assignments: true } });
                            expect(['succeeded', 'failed', 'outcome_uncertain']).toContain(run.state);
                            expect(run.assignments).toEqual([]);
                            return run;
                        }, { timeout: 10_000 });
                    } finally { await worker.stop(); }
                };

                phase = 'publishing View and arming first occurrence';
                const publication = await post(HOSTED_DATA_VIEW_PUBLISH_PATH_V1, {
                    id: dataViewId, viewArtifactId: artifact.id, viewRevision: dataViewRevision, source: { kind: 'broker_delivery' },
                });
                expect(publication.statusCode, publication.body).toBe(200);
                const login = await addLogin();
                const prepared = await prepareDelivery(login, 0, firstDue);
                const created = await post('/v3/automations', {
                    automationId, name: 'Hosted database View', enabled: true, assignments: [], cloudDataView,
                    observationOnly: { kind: 'observationOnly', templateVersion: 1, brokerDelivery: prepared.pin },
                    triggers: [{ triggerId, intervalStartsAt: firstDue, trigger: { kind: 'schedule', enabled: true, schedule } }],
                });
                expect(created.statusCode, created.body).toBe(200);
                phase = 'reading the first occurrence';
                const first = await runAt(firstDue);
                expect(first).toMatchObject({ state: 'succeeded', errorCode: null });
                await assertResult(first.id, 'before withdrawal');

                phase = 'withdrawing and checking the next occurrence';
                const withdrawal = await prepareInstalledBrokerWithdrawal(authority, { brokerId, proofLifetimeMs, wrappingKey, entry: login });
                if (!withdrawal) throw new Error('Expected the App to sign the saved-secret withdrawal');
                const ended = await broker.app.inject({
                    method: 'POST', url: BROKER_WITHDRAW_ENTRY_PATH_V1,
                    headers: { authorization: `Bearer ${submissionToken}` }, payload: withdrawal,
                });
                expect(ended.statusCode, ended.body).toBe(200);
                await fixture.sql("UPDATE hosted_view_sample SET sample = 'after new permission'");
                const withdrawn = await runAt(secondDue);
                expect.soft(withdrawn).toMatchObject({ state: 'failed', errorCode: 'broker_credential_withdrawn', dataViewResultCiphertext: null });
                const absent = await readResult(withdrawn.id);
                expect(absent.statusCode, absent.body).toBe(409);
                expect(absent.json()).toEqual({ ok: false, code: 'data_view_result_unavailable' });
                await assertResult(first.id, 'before withdrawal');

                phase = 'arming replacement permission and checking the final occurrence';
                const detail = await app.inject({ method: 'GET', url: automationPath, headers });
                expect(detail.statusCode, detail.body).toBe(200);
                const current = AutomationDefinitionDetailSchema.parse(detail.json());
                const triggerRevision = current.triggers[0]!.revision;
                const replacement = await prepareDelivery(await addLogin(), triggerRevision + 1, thirdDue, prepared.pin.permission);
                const revised = await app.inject({ method: 'PUT', url: automationPath, headers, payload: {
                    name: current.name, description: current.description, enabled: true, assignments: [], removedTriggers: [], cloudDataView,
                    expectedTemplateVersion: current.templateVersion,
                    observationOnly: { kind: 'observationOnly', templateVersion: current.templateVersion + 1, brokerDelivery: replacement.pin },
                    triggers: [{ kind: 'existing', triggerId, expectedRevision: triggerRevision, enabled: true,
                        trigger: { kind: 'schedule', schedule, advanceRevision: true } }],
                } });
                expect(revised.statusCode, revised.body).toBe(200);
                expect(revised.json()).toMatchObject({ triggers: [{ nextRunAt: thirdDue, revision: triggerRevision + 1 }] });
                const withdrawPermission = await signInstalledBrokerPermissionWithdrawal({
                    v: 1, brokerId, homeId, ownerAccountId: account.id, ...prepared.pin.permission,
                }, prepared.withdrawalSeed);
                if (!withdrawPermission) throw new Error('Expected the App to withdraw the previous review');
                expect((await post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawPermission)).statusCode).toBe(200);
                const renewed = await runAt(thirdDue);
                expect(renewed).toMatchObject({ state: 'succeeded', errorCode: null });
                await assertResult(renewed.id, 'after new permission');
                expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true } })).toEqual({ active: false });
                phase = 'closing the Home app after all three occurrences';
            }, { authentication: 'real' });
        } finally {
            const cleanupErrors: unknown[] = [];
            const lastPhase = phase;
            for (const { name, close } of cleanup.reverse()) {
                phase = `closing ${name} after ${lastPhase}`;
                try { await close(); } catch (error) { cleanupErrors.push(new Error(`Could not close ${name}`, { cause: error })); }
            }
            phase = `cleanup finished after ${lastPhase}`;
            expect.soft(cleanupErrors).toEqual([]);
        }
    }, 240_000); // Includes a native database, Home, Broker, three due Runs, and their teardown.
});

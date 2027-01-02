import { once } from 'node:events';
import { createServer } from 'node:http';
import { BrokerAnalyticsViewDefinitionV1Schema } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { plugin as analyticsViewsPlugin } from '@happier-dev/plugins-analytics-views/manifest';
import { metricAlertScenarios, metricAlertSeriesFixture } from '../../../../../packages/tests/src/testkit/metricAlertSeriesFixture';
import { backtestMetricAnomaly, deriveMetricSeriesRange, evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { WorkflowMetricSeriesV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { readAnalyticsOverview } from '@happier-dev/plugins-telemetry/analytics';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from '../../../../../packages/plugins/telemetry/src/analytics/sqliteStore';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HostedDataViewPublishInputV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { registerHostedAnalyticsRoutes } from '@/app/api/routes/deployments/hostedAnalyticsRoutes';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryResultV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { auth } from '@/app/auth/auth';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { decryptString } from '@/modules/encrypt';
import { runHostedAnalyticsViewEffect } from './hostedAnalyticsViewEffect';
import { createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';
import { hostedAnalyticsPartition } from '@/app/deployments/hostedAnalyticsPartitionReads';

const serverId = `srv_${'a'.repeat(32)}`;
const env = {
    NODE_ENV: 'test' as const,
    HAPPIER_SERVER_IDENTITY_ID: serverId,
    HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123',
    HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 30, supporter: null, plans: [{
        id: 'pro', name: 'Pro', limits: {
            sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null,
            pinnedSessions: 500, artifactStorageBytes: 60_000, voiceMinutesPerMonth: 60,
            voiceConcurrentSessions: 2, hostedAnalyticsEventsPerMonth: 3,
        }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
    }], teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] } }),
};

function createFixtureArtifact(accountId: string) {
    return db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture', bodyVersion: 1,
        header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'fixture' })),
        body: decodeBase64(encodePlainArtifactStoredContent({})), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
}

async function createSource(accountId: string, teamId?: string) {
    const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
        serverId, requestKey: randomUUID(), name: 'Analytics source', audience: [],
        owner: teamId ? { kind: 'team', teamId } : undefined,
    }));
    if (!source.ok) throw new Error(source.error);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: 'test' } });
    const artifact = await createFixtureArtifact(accountId);
    const environment = await db.deploymentEnvironment.create({ data: {
        contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        projectSourceId: source.source.id, createdByAccountId: accountId, controllerMachineId: machine.id,
        purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
    } });
    return { artifact, environment };
}

describe('hosted analytics Data View source', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-analytics-view-', initEncrypt: true, initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
    });
    const freshClickHouseEnv = () => ({
        ...env, HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: `http://clickhouse-${randomUUID()}.test:8123`,
    });
    beforeEach(() => {
        Object.assign(env, freshClickHouseEnv());
        harness.resetEnv(env);
    });
    afterEach(() => vi.unstubAllGlobals());
    afterAll(async () => { await harness?.close(); });

    async function withClickHouse(
        run: (url: string, calls: { sql: string; partition: string | null }[]) => Promise<void>,
        setup: (response: import('node:http').ServerResponse) => boolean = () => false,
        events = 7,
    ) {
        const calls: { sql: string; partition: string | null }[] = [];
        const peer = createServer(async (request, response) => {
            const url = new URL(request.url!, 'http://localhost');
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            const sql = Buffer.concat(chunks).toString().trim();
            calls.push({ sql, partition: url.searchParams.get('param_partition') });
            if (sql.startsWith('CREATE TABLE')) response.end();
            else if (sql.startsWith('ALTER TABLE')) {
                if (!setup(response)) response.end();
            } else if (sql.includes('grouping(bucket)')) {
                response.end(JSON.stringify({ isTotal: 1, bucket: 0, events, actors: 0 }));
            } else response.writeHead(400).end();
        });
        await once(peer.listen(0, '127.0.0.1'), 'listening');
        try {
            const address = peer.address();
            if (!address || typeof address === 'string') throw new Error('Expected the ClickHouse HTTP listener');
            await run(`http://127.0.0.1:${address.port}`, calls);
        } finally {
            peer.closeAllConnections();
            await new Promise<void>((resolve, reject) => peer.close(error => error ? reject(error) : resolve()));
        }
    }

    function readTrend(url: string, environmentId: string, partition: string, signal = new AbortController().signal) {
        const now = Date.now();
        return runHostedAnalyticsViewEffect({
            view: { id: randomUUID(), revision: 1, rowLimit: 1000, outputBytesLimit: 65_536 },
            source: { operation: 'trend', input: { serverId, environmentId, since: 0, until: now, bucketMs: 60_000 } },
            env: { NODE_ENV: 'test', HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: url }, partition, signal,
            leaseExpiresAt: new Date(now + 20_000), queryExpiresAt: new Date(now + 20_000),
        });
    }

    it('sets up one ClickHouse store for 20 scheduled reads and uses the changed target', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const first = (await createSource(owner.id)).environment;
        const second = (await createSource(owner.id)).environment;
        const partitionFor = (environment: typeof first) => hostedAnalyticsPartition(environment.projectSourceId, environment.id);
        await withClickHouse(async (url, calls) => {
            const service = createHostedAnalyticsService({ ...env, HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: url });
            const denied = await service.queryHostedAnalytics(outsider.id, { authenticationAuthority: 'present_user' }, 'trend',
                { serverId, environmentId: first.id, since: 0, until: 60_000, bucketMs: 60_000 });
            expect(denied).toMatchObject({ status: 404, body: { ok: false, code: 'deployment_unavailable' } });
            expect(calls).toEqual([]);

            const scope = Array.from({ length: 20 }, (_, i) => i % 2 === 0 ? first : second);
            for (const environment of scope) {
                expect(await readTrend(url, environment.id, partitionFor(environment))).toMatchObject({
                    status: 200, body: { ok: true, projection: { totalEvents: 7 } },
                });
            }
            expect(calls.filter(({ partition }) => partition !== null).map(({ partition }) => partition)).toEqual(scope.map(partitionFor));
            expect.soft(calls.filter(({ partition }) => partition === null).map(({ sql }) => sql.split(' ').slice(0, 2).join(' ')))
                .toEqual(['CREATE TABLE', 'ALTER TABLE']);
            expect.soft(calls).toHaveLength(22);

            await withClickHouse(async (changedUrl, changedCalls) => {
                expect(await readTrend(changedUrl, first.id, partitionFor(first))).toMatchObject({
                    status: 200, body: { ok: true, projection: { totalEvents: 11 } },
                });
                expect(changedCalls.map(({ partition }) => partition)).toEqual([null, null, partitionFor(first)]);
            }, undefined, 11);
        });
    });

    it.each(['failed', 'cancelled'] as const)('retries %s ClickHouse setup for the next scheduled reader', async outcome => {
        const setupStarted = Promise.withResolvers<void>();
        const controller = new AbortController();
        let firstSetup = true;
        await withClickHouse(async (url, calls) => {
            const first = readTrend(url, 'environment-a', 'partition-a', controller.signal);
            await setupStarted.promise;
            const next = readTrend(url, 'environment-b', 'partition-b');
            if (outcome === 'cancelled') controller.abort();
            expect(await first).toMatchObject({ body: {
                ok: false, code: outcome === 'cancelled' ? 'data_view_cancelled' : 'analytics_store_unavailable',
            } });
            expect(await next).toMatchObject({ status: 200, body: { ok: true, projection: { totalEvents: 7 } } });
            expect(calls.map(({ partition }) => partition)).toEqual([null, null, null, null, 'partition-b']);

            expect(await readTrend(url, 'environment-a', 'partition-a')).toMatchObject({ status: 200 });
            expect(calls.map(({ partition }) => partition)).toEqual([null, null, null, null, 'partition-b', 'partition-a']);
        }, response => {
            if (!firstSetup) return false;
            firstSetup = false;
            setupStarted.resolve();
            if (outcome === 'failed') response.writeHead(503).end();
            return true;
        });
    });

    it.each([
        { operation: 'trend', seasonality: 'none' },
        { operation: 'funnel', seasonality: 'none' },
        { operation: 'funnel', seasonality: 'none', rollingWindowDays: 7 },
        { operation: 'funnel', seasonality: 'weekday', rollingWindowDays: 7 },
    ] as const)('matches a published $operation check to its View series ($seasonality, rolling: $rollingWindowDays)', async scenario => {
        const { operation, seasonality } = scenario;
        const rollingWindowDays = 'rollingWindowDays' in scenario ? scenario.rollingWindowDays : undefined;
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const { environment } = await createSource(owner.id);
        const headers = { authorization: 'Bearer ' + await auth.createToken(owner.id, undefined, {
            signIn: 'new', kind: 'account', authority: 'present_user',
        }) };
        const id = randomUUID();
        const bucketMs = rollingWindowDays ? 86_400_000 : 60_000;
        const scheduledFor = Math.floor(Date.now() / bucketMs) * bucketMs;
        const periodMs = (rollingWindowDays ?? 1) * bucketMs;
        const latestFrom = scheduledFor - periodMs;
        const from = latestFrom - (seasonality === 'weekday' ? 7 : 1) * bucketMs;
        const window = { serverId, environmentId: environment.id, since: from - bucketMs, until: scheduledFor - bucketMs, bucketMs };
        const steps = [{ event: 'checkout_started' }, { event: 'purchase' }];
        const authored = encodeAnalyticsViewArtifact({ title: 'Audience', hostedDataViewId: id,
            source: { kind: 'product-analytics', query: operation === 'trend'
                ? { operation, input: window }
                : { operation, input: { ...window, steps, ...(rollingWindowDays ? { rollingWindowDays } : {}) } } },
            presentation: { kind: 'chart', measure: operation === 'trend' ? 'uniqueActors' : 'conversionFromStart' } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, headerVersion: 1, bodyVersion: 1,
            header: decodeBase64(encodePlainArtifactStoredContent(authored.header)),
            body: decodeBase64(encodePlainArtifactStoredContent(authored.body)),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const revision = { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion };
        const kit = await createPluginTestkit({ manifest: analyticsViewsPlugin.manifest, module: analyticsViewsPlugin });
        const periods = [
            { period: { from, to: from + periodMs }, value: operation === 'trend' ? 12 : 0.4 },
            { period: { from: latestFrom, to: scheduledFor }, value: operation === 'trend' ? 15 : 0 },
        ];
        const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            if (sql.includes('grouping(bucket)')) return new Response([
                { isTotal: 1, bucket: 0, events: 100, actors: 27 },
                { isTotal: 0, bucket: from, events: 40, actors: 12 },
                { isTotal: 0, bucket: from + bucketMs, events: 60, actors: 15 },
            ].map(row => JSON.stringify(row)).join('\n'));
            if (sql.includes('windowFunnel')) {
                expect(url.searchParams.get('param_bucketMs')).toBe(String(bucketMs));
                expect(sql).toContain('AS conversionFromStart');
                if (rollingWindowDays) {
                    expect(url.searchParams.get('param_windowDays')).toBe(String(rollingWindowDays));
                    expect(url.searchParams.get('param_lastBucket')).toBe(String(latestFrom));
                }
                return new Response([
                    { at: from, conversionFromStart: 0.4 }, { at: latestFrom, conversionFromStart: 0 },
                ].map(row => JSON.stringify(row)).join('\n'));
            }
            throw new Error('Unexpected ClickHouse query');
        });
        try {
            let viewSeries: ReturnType<typeof WorkflowMetricSeriesV1Schema.parse>['periods'] = [];
            await withAuthenticatedTestApp(async app => {
                await automationRoutes(app);
                registerHostedAnalyticsRoutes(app);
            }, async app => {
                const execute = async (action: string, input: unknown): Promise<unknown> => {
                    if (action === 'artifact.get') return { artifact: { ...authored, artifactId: artifact.id,
                        revision, ownerAccountId: owner.id, access: 'owner', publicAudience: 'none', seq: artifact.seq,
                        createdAt: artifact.createdAt.getTime(), updatedAt: artifact.updatedAt.getTime() } };
                    if (action === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1) {
                        const response = await app.inject({ method: 'POST', url: HOSTED_ANALYTICS_QUERY_PATH_V1,
                            headers, payload: input as object });
                        expect(response.statusCode, response.body).toBe(200);
                        return HostedAnalyticsQueryResultV1Schema.parse(response.json());
                    }
                    return unavailable();
                };
                const invocation = { requesterAccount: { accountId: owner.id }, authority: 'present_user', surface: 'ui', services: { actions: {
                    execute: execute as ActionsService['execute'], observe: unavailable,
                    executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
                    executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
                } } } as const;
                const prepared = await kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.hostedConsent, {
                    viewRef: { artifactId: artifact.id, revision }, deliveryIntent: 'alert', consent: {
                        cloudMayReadSource: true, deliveryBinding: { connectionId: 'approved-telegram', connectionRevision: 1,
                            destinationDigest: 'a'.repeat(64), credentialResourceId: 'approved-login', credentialRevision: 1 },
                    },
                    brokerPublication: { id },
                }, invocation);
                const publication = HostedDataViewPublishInputV1Schema.parse(
                    typeof prepared === 'object' && prepared !== null ? Reflect.get(prepared, 'publication') : undefined,
                );
                expect(publication).toMatchObject({ id, viewArtifactId: artifact.id, viewRevision: artifact.bodyVersion,
                    deliveryIntent: 'alert', consent: { cloudMayReadSource: true, deliveryBinding: {
                        connectionId: 'approved-telegram', connectionRevision: 1, destinationDigest: 'a'.repeat(64),
                        credentialResourceId: 'approved-login', credentialRevision: 1,
                    } } });
                const published = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload: publication });
                expect(published.statusCode, published.body).toBe(200);
                expect(published.json()).toEqual({ ok: true, id, revision: artifact.bodyVersion });
                const series = await kit.invokeAction(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.localId, {
                    viewRef: { artifactId: artifact.id, revision }, range: { from, to: scheduledFor },
                }, invocation);
                viewSeries = WorkflowMetricSeriesV1Schema.parse(series).periods;
                expect(viewSeries).toEqual(periods);
            }, { authentication: 'real' });
            const view = await db.dataView.findUniqueOrThrow({ where: { id } });
            const source = BrokerAnalyticsViewDefinitionV1Schema.parse(JSON.parse(decryptString(
                ['storage', 'dataViews', owner.id, view.id], new Uint8Array(view.hostedSourceCiphertext),
            )));
            const partition = hostedAnalyticsPartition(environment.projectSourceId, environment.id);
            const outcome = await runHostedAnalyticsViewEffect({ view, source, partition, env: process.env, signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 20_000), queryExpiresAt: new Date(Date.now() + 20_000),
                alertSeries: { scheduledFor, seasonality } });
            expect(outcome).toMatchObject({ status: 200, body: { ok: true, metricSeries: { periods: viewSeries } } });
        } finally {
            vi.unstubAllGlobals();
            await kit.dispose();
        }
    });

    it.each([
        { entry: -2, next: 2, bounceRate: 0 },
        { entry: -16, next: 14, bounceRate: 1 }, // Exactly 30 minutes starts a new visit.
        { entry: -2, next: 16, bounceRate: 1 }, // Beyond the scheduled observation.
    ])('scores a closed hour with pageviews at minute $entry and $next on Home, Machine and preview', async ({ entry, next, bounceRate }) => {
        const minute = 60_000;
        const bucketMs = 60 * minute;
        const closedAt = Date.UTC(2026, 11, 5, 12);
        const scheduledFor = closedAt + 15 * minute;
        const period = { from: closedAt - bucketMs, to: closedAt };
        const partition = 'site';
        const viewRef = { artifactId: randomUUID(), revision: { headerVersion: 1, bodyVersion: 1 } };
        const selection = { serverId, environmentId: 'site', since: period.from, until: closedAt,
            bucketMs, limit: 1, includeVisitMetrics: true } as const;
        const source = BrokerAnalyticsViewDefinitionV1Schema.parse({ operation: 'overview', input: selection, measure: 'bounceRate' });
        const saved = encodeAnalyticsViewArtifact({ title: 'Bounce rate', source: { kind: 'product-analytics',
            query: { operation: 'overview', input: selection }, collectorMachineId: 'collector' },
            presentation: { kind: 'chart', measure: 'bounceRate' } });
        const fixture = createCaptureSqliteFixture();
        const kit = await createPluginTestkit({ manifest: analyticsViewsPlugin.manifest, module: analyticsViewsPlugin });
        try {
            for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
            const store = createSqliteAnalyticsStore(fixture.db, () => {});
            const pages = [entry, next].map(offset => ({
                id: String(offset), at: closedAt + offset * minute, actorId: 'visitor', name: '$pageview', path: '/shop',
            }));
            await store.ingest(partition, pages.filter(page => page.at < scheduledFor));
            // Substitute only the ClickHouse transport and calculate its response from real visit data.
            vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
                const sql = String(url.searchParams.get('query') ?? init.body).trim();
                if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
                expect(sql).toContain('AS bounces');
                const { buckets } = await store.queryVisits({
                    partition: url.searchParams.get('param_partition')!, since: Number(url.searchParams.get('param_windowStart')),
                    until: Number(url.searchParams.get('param_until')), bucketMs: Number(url.searchParams.get('param_bucketMs')),
                });
                return new Response(buckets.map(bucket => JSON.stringify(bucket)).join('\n'));
            });
            const now = Date.now();
            const home = await runHostedAnalyticsViewEffect({ source, partition, env, signal: new AbortController().signal,
                view: { id: viewRef.artifactId, revision: 1, rowLimit: 100, outputBytesLimit: 65_536 },
                leaseExpiresAt: new Date(now + 20_000), queryExpiresAt: new Date(now + 20_000),
                alertSeries: { scheduledFor, seasonality: 'none' } });
            expect(home.status).toBe(200);
            const homeSeries = WorkflowMetricSeriesV1Schema.parse('metricSeries' in home.body ? home.body.metricSeries : undefined);

            const unused = (): never => { throw new Error('Unexercised Actions service boundary'); };
            const execute = (async (action: string, input: unknown, options?: { machineId?: string }) => {
                if (action === 'artifact.get') return { artifact: { ...saved, ...viewRef,
                    ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } };
                expect(options?.machineId).toBe('collector');
                return readAnalyticsOverview(store, { ...TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.parse(input), partition });
            }) as ActionsService['execute'];
            const policy = { kind: 'threshold', direction: 'above', threshold: 0.5, seasonality: 'none' } as const;
            const range = deriveMetricSeriesRange(scheduledFor, bucketMs, policy.seasonality);
            const readSeries = async () => WorkflowMetricSeriesV1Schema.parse(await kit.invokeAction(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.localId,
                { viewRef, range }, { requesterAccount: { accountId: 'owner' }, services: { actions: {
                    execute, observe: unused, executeAdmittedTargetedOperation: unused, observeAdmittedTargetedOperation: unused,
                    executeWithExecutionOrigin: unused, executeAdmittedTargetedOperationWithExecutionOrigin: unused,
                } } }));
            const machine = await readSeries();
            await store.ingest(partition, pages.filter(page => page.at >= scheduledFor));
            const replay = await readSeries();
            const evaluation = { kind: bounceRate > policy.threshold ? 'anomaly' : 'normal' };
            const closedPoint = { period, value: bounceRate, sampleCount: 1 };
            expect(machine.periods.at(-1)).toEqual(closedPoint);
            expect(evaluateWorkflowMetricSeries(machine, policy)).toEqual({ evaluation, periodTo: closedAt });
            expect(backtestMetricAnomaly(replay.periods, policy, { from: period.from, to: scheduledFor })).toEqual([{ period, evaluation }]);
            expect(homeSeries.periods.at(-1)).toEqual(closedPoint);
            expect(evaluateWorkflowMetricSeries(homeSeries, policy)).toEqual({ evaluation, periodTo: closedAt });
        } finally {
            vi.unstubAllGlobals();
            try { await kit.dispose(); } finally { fixture.close(); }
        }
    });

    it.each([
        { leaseMs: 30_000, budget: 20_000, status: 504, code: 'data_view_query_timeout' },
        { leaseMs: 12_000, budget: 12_000, status: 409, code: 'data_view_lease_expired' },
    ])('uses the admitted Analytics deadline and returns $code', async ({ leaseMs, budget, status, code }) => {
        const now = Date.now();
        const deadlines = { leaseExpiresAt: new Date(now + leaseMs), queryExpiresAt: new Date(now + 20_000) };
        const deadline = new AbortController();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
        let reads = 0;
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            reads++;
            deadline.abort(new DOMException('Deadline reached', 'TimeoutError'));
            init.signal?.throwIfAborted();
            throw new Error('The Analytics transport did not receive the admitted timeout');
        });
        try {
            const result = await runHostedAnalyticsViewEffect({
                ...deadlines, signal: new AbortController().signal, env,
                view: { id: randomUUID(), revision: 1, rowLimit: 1000, outputBytesLimit: 65_536 },
                source: { operation: 'trend', input: { serverId, environmentId: 'environment',
                    since: now - 60_000, until: now, bucketMs: 60_000 } },
                partition: 'hosted:account:environment',
            });
            expect.soft(timer).toHaveBeenCalledExactlyOnceWith(budget);
            expect.soft(reads).toBe(1);
            expect.soft(result).toMatchObject({ status, body: { ok: false, code } });
        } finally {
            timer.mockRestore();
            clock.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it.each(['events', 'visits'] as const)('budgets a sparse %s digest by returned rows', async measure => {
        const bucketMs = 60_000;
        const scheduledFor = Date.UTC(2026, 0, 3);
        const from = scheduledFor - 1_440 * bucketMs;
        const input = { serverId, environmentId: 'environment', since: from - bucketMs, until: scheduledFor - bucketMs, bucketMs };
        const view = { id: randomUUID(), revision: 1, rowLimit: 1000, outputBytesLimit: 65_536 };
        let rowCount = 10;
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            const buckets = Array.from({ length: rowCount }, (_, index) => {
                const at = from + index * bucketMs;
                return measure === 'events' ? { isTotal: 0, bucket: at, events: 1, actors: 0 } : { at, visits: 1, bounces: 0 };
            });
            return new Response(buckets.map(row => JSON.stringify(row)).join('\n'));
        });
        const source = measure === 'events' ? { operation: 'trend' as const, measure, input }
            : { operation: 'overview' as const, measure, input: { ...input, limit: 1, includeVisitMetrics: true as const } };
        const read = (outputBytesLimit = view.outputBytesLimit) => runHostedAnalyticsViewEffect({
            view: { ...view, outputBytesLimit }, source, partition: 'hosted:account:environment', env,
            signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 20_000),
            queryExpiresAt: new Date(Date.now() + 20_000), digestScheduledFor: scheduledFor,
        });
        try {
            expect.soft(await read()).toMatchObject({ status: 200, body: { ok: true, rowCount: 10 } });
            expect.soft(await read(64))
                .toMatchObject({ status: 413, body: { ok: false, code: 'data_view_output_limit_exceeded' } });
            rowCount = 1001;
            expect(await read()).toMatchObject({ status: 413, body: { ok: false, code: 'data_view_row_limit_exceeded' } });
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('uses the admitted analytics partition, preserves access refusal, and returns a bounded projection', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const { environment } = await createSource(owner.id);
        const id = randomUUID();
        const input = { serverId, environmentId: environment.id, since: 0, until: Date.now() + 10_000, bucketMs: 60_000 };
        const view = { id, revision: 3, rowLimit: 1000, outputBytesLimit: 65536 };
        const source = { operation: 'trend', input } as const;
        const partition = hostedAnalyticsPartition(environment.projectSourceId, environment.id);
        const read = (overrides: Partial<Parameters<typeof runHostedAnalyticsViewEffect>[0]> = {}) =>
            runHostedAnalyticsViewEffect({ view, source, partition, env: process.env,
                signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 20_000),
                queryExpiresAt: new Date(Date.now() + 20_000), ...overrides });
        const queries: string[] = [];
        const readPartitions: Array<string | null> = [];
        let oversized = false;
        let trendBuckets: readonly { bucket: number; events: number; actors?: number }[] | undefined;
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            queries.push(sql);
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            readPartitions.push(url.searchParams.get('param_partition'));
            if (sql.includes('grouping(bucket)') && trendBuckets) {
                const since = Number(url.searchParams.get('param_since'));
                const until = Number(url.searchParams.get('param_until'));
                const buckets = trendBuckets.filter(({ bucket }) => bucket >= since && bucket < until);
                return new Response([
                    JSON.stringify({ isTotal: 1, bucket: 0, events: buckets.reduce((sum, bucket) => sum + bucket.events, 0), actors: 0 }),
                    ...buckets.map(bucket => JSON.stringify({ isTotal: 0, actors: 0, ...bucket })),
                ].join('\n'));
            }
            if (sql.includes('grouping(bucket)')) return new Response(oversized
                ? [JSON.stringify({ isTotal: 1, bucket: 0, events: 7, actors: 0 }),
                    ...Array.from({ length: 1001 }, (_, index) => JSON.stringify({ isTotal: 0, bucket: index, events: 1, actors: 0 }))].join('\n')
                : JSON.stringify({ isTotal: 1, bucket: 0, events: 7, actors: 0 }));
            throw new Error('Unexpected ClickHouse query');
        });
        const analyticsService = createHostedAnalyticsService(process.env);
        const denied = await analyticsService.queryHostedAnalytics(other.id, { authenticationAuthority: 'present_user' }, 'trend', input);
        expect(denied).toMatchObject({ status: 404, body: { ok: false, code: 'deployment_unavailable' } });
        expect(queries).toHaveLength(0);
        const missingSteps = await read({ source: { operation: 'funnel', input: {
            serverId, environmentId: environment.id, since: input.since, until: input.until,
        } } });
        expect(missingSteps).toMatchObject({ status: 409, body: { ok: false, code: 'data_view_rearm_required' } });
        expect(queries).toHaveLength(0);
        const now = Date.now();
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        const result = await read({ leaseExpiresAt: new Date(now + 27_000) }).then(result => {
            expect(timeout).toHaveBeenCalledWith(20_000);
            return result;
        }).finally(() => {
            clock.mockRestore();
            timeout.mockRestore();
        });
        expect(result).toMatchObject({ status: 200, body: { ok: true, rowCount: 0 } });
        if (!result.body.ok) throw new Error(result.body.code);
        expect(result.body.projection).toEqual({ totalEvents: 7, uniqueActors: null, buckets: [] });
        expect(readPartitions).toEqual([partition]);
        expect(await read({ view: { ...view, outputBytesLimit: 64 } }))
            .toMatchObject({ status: 413, body: { ok: false, code: 'data_view_output_limit_exceeded' } });
        expect(queries.some(sql => sql.includes('grouping(bucket)'))).toBe(true);
        const scheduledFor = Math.floor(Date.now() / input.bucketMs) * input.bucketMs;
        const from = scheduledFor - 36 * input.bucketMs;
        const authoredTrend = { ...input, since: from - input.bucketMs, until: scheduledFor - input.bucketMs };
        trendBuckets = Array.from({ length: 35 }, (_, index) => ({ bucket: from + index * input.bucketMs, events: 100 }));
        const readAlertSeries = (limits = view) => read({ view: limits,
            source: { operation: 'trend', input: authoredTrend, measure: 'events' },
            alertSeries: { scheduledFor, seasonality: 'none' } });
        const alerts = await readAlertSeries();
        if (!alerts.body.ok || !alerts.body.metricSeries || 'unavailable' in alerts.body.metricSeries) {
            throw new Error('Expected the hosted metric series');
        }
        expect(evaluateWorkflowMetricSeries(alerts.body.metricSeries, {
            robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none',
        })).toMatchObject({ periodTo: scheduledFor, evaluation: { kind: 'anomaly', score: 'infinite' } });
        const fullTrend = trendBuckets;
        trendBuckets = trendBuckets.slice(-1);
        expect(await readAlertSeries()).toMatchObject({ status: 200, body: { rowCount: 1 } });
        expect(await readAlertSeries({ ...view, rowLimit: 6 }))
            .toMatchObject({ status: 413, body: { ok: false, code: 'data_view_row_limit_exceeded' } });
        trendBuckets = fullTrend;
        const hour = 3_600_000;
        const latestHour = (Math.floor(Date.now() / hour) - 1) * hour;
        const week = 7 * 24 * hour;
        // Traffic halfway between two watched slots isn't comparable and must not count as history.
        for (const { bucketMs, seasonality, recurrence } of [
            { bucketMs: hour, seasonality: 'weekday_hour', recurrence: week },
            { bucketMs: hour, seasonality: 'weekday', recurrence: week },
            { bucketMs: 300_000, seasonality: 'hour', recurrence: 24 * hour },
        ] as const) {
            trendBuckets = [
                ...Array.from({ length: 6 }, (_, index) => [
                    { bucket: latestHour - (6 - index) * recurrence, events: 10 },
                    { bucket: latestHour - (6 - index) * recurrence + recurrence / 2, events: 5_000 },
                ]).flat(),
                { bucket: latestHour, events: 900 },
            ];
            const seasonal = await read({
                source: { operation: 'trend', input: { ...input, bucketMs }, measure: 'events' },
                alertSeries: { scheduledFor: latestHour + bucketMs, seasonality },
            });
            if (!seasonal.body.ok || !seasonal.body.metricSeries || 'unavailable' in seasonal.body.metricSeries) {
                throw new Error(`Expected a ${seasonality} series: ${JSON.stringify(seasonal.body)}`);
            }
            const { evaluation } = evaluateWorkflowMetricSeries(seasonal.body.metricSeries, {
                robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality,
            });
            expect(evaluation.kind).toBe('anomaly');
            expect(evaluation.comparableSamples).toBeGreaterThanOrEqual(6);
            expect(seasonal.body.metricSeries.periods.some(({ value }) => value === 5_000)).toBe(false);
        }
        for (const scenario of metricAlertScenarios) {
            const { rows, scheduledFor, completeTo, policy, expected, otherPolicyChecks } = metricAlertSeriesFixture(scenario);
            trendBuckets = rows.map(({ period, value }) => ({ bucket: period.from, events: value, actors: value }));
            const result = await read({
                source: { operation: 'trend', input: { ...input, bucketMs: scenario.duration },
                    measure: scenario.name === 'daily' ? 'events' : 'uniqueActors' },
                alertSeries: { scheduledFor, seasonality: policy.seasonality },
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
        trendBuckets = undefined;
        oversized = true;
        expect(await read())
            .toMatchObject({ status: 413, body: { ok: false, code: 'data_view_row_limit_exceeded' } });

        // Retention points belong to one cohort row; they are bounded by the encrypted output size.
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            if (sql.includes('WITH actor_days AS')) {
                return new Response(JSON.stringify({ cohortDay: 0, dayOffset: 0, actors: 1, dau: 0, wau: 0, mau: 0 }));
            }
            throw new Error('Unexpected ClickHouse query');
        });
        const retentionResult = await read({ env: freshClickHouseEnv(), source: { operation: 'retention',
            input: { serverId, environmentId: environment.id, since: input.since, until: input.until,
                dayOffsets: Array.from({ length: 1001 }, (_, index) => index) } } });
        expect(retentionResult).toMatchObject({ status: 200, body: { ok: true, rowCount: 1 } });

        let queryStarted!: () => void;
        const querying = new Promise<void>(resolve => { queryStarted = resolve; });
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            queryStarted();
            return new Promise<Response>((_resolve, reject) => {
                init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            });
        });
        const cancel = new AbortController();
        const pending = read({ env: freshClickHouseEnv(), signal: cancel.signal });
        await querying;
        cancel.abort();
        const outcome = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('hung'), 250))]);
        expect(outcome).toMatchObject({ status: 409, body: { ok: false, code: 'data_view_cancelled' } });

        let initializeStarted!: () => void;
        const initializing = new Promise<void>(resolve => { initializeStarted = resolve; });
        let initializationSignal: AbortSignal | undefined;
        vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
            initializationSignal = init.signal ?? undefined;
            initializeStarted();
            return new Promise<Response>((_resolve, reject) => {
                init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            });
        });
        const cancelInitialization = new AbortController();
        const pendingInitialization = read({ env: freshClickHouseEnv(), signal: cancelInitialization.signal });
        await initializing;
        cancelInitialization.abort();
        expect(await pendingInitialization).toMatchObject({ status: 409, body: { ok: false, code: 'data_view_cancelled' } });
        expect(initializationSignal?.aborted).toBe(true);

        let timedOutSignal: AbortSignal | undefined;
        vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
            timedOutSignal = init.signal ?? undefined;
            return new Promise<Response>((_resolve, reject) => {
                init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            });
        });
        const timedOut = await read({ env: freshClickHouseEnv(), queryExpiresAt: new Date(Date.now() + 30) });
        expect(timedOut).toMatchObject({ status: 504, body: { ok: false, code: 'data_view_query_timeout' } });
        expect(timedOutSignal?.aborted).toBe(true);
    });
});

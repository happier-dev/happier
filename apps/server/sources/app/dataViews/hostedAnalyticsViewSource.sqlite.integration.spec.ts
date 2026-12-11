import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { plugin as analyticsViewsPlugin } from '@happier-dev/plugins-analytics-views/manifest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, HAPPIER_CLOUD_PLANS_CONFIG_V1,
} from '@happier-dev/protocol';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HOSTED_DATA_VIEW_RESULT_PATH_V1,
    HostedDataViewReadResultSuccessV1Schema,
} from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { registerHostedAnalyticsRoutes } from '@/app/api/routes/deployments/hostedAnalyticsRoutes';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryResultV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { db } from '@/storage/db';
import { logger } from '@/utils/logging/log';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { encryptString } from '@/modules/encrypt';
import { runHostedAnalyticsViewSource } from './hostedAnalyticsViewSource';
import { openHostedDataViewRunProjection } from './hostedDataViewRunProjection';
import { createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';

const serverId = `srv_${'a'.repeat(32)}`;
const env = {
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

async function createSource(accountId: string) {
    const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
        serverId, requestKey: randomUUID(), name: 'Analytics source', audience: [],
    }));
    if (!source.ok) throw new Error(source.error);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: 'test' } });
    const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture', bodyVersion: 1,
        header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'fixture' })),
        body: decodeBase64(encodePlainArtifactStoredContent({})), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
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
        harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-analytics-view-', initEncrypt: true });
        harness.resetEnv(env);
    });
    afterAll(async () => { vi.unstubAllGlobals(); await harness?.close(); });

    it('reads the retained Run across hosted View renewal until the owner withdraws it', async () => {
        harness.resetEnv({ ...env, HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
            HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: '1' });
        const owner = await db.account.create({ data: {
            publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro', planSource: 'manual',
        } });
        const { artifact, environment } = await createSource(owner.id);
        const id = randomUUID();
        const automationId = randomUUID();
        const headers = { 'x-test-user-id': owner.id };
        const scheduledAt = Date.now() - 1_000;
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const bucketMs = 60_000;
        const until = Math.floor(scheduledAt / bucketMs) * bucketMs;
        const since = until - 2 * bucketMs;
        const rawTransportCanary = randomUUID();
        let queries = 0;
        const logSpies = (['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const)
            .map(level => vi.spyOn(logger, level));
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            if (sql.includes('grouping(bucket)')) {
                queries++;
                return new Response([
                    { isTotal: 1, bucket: 0, events: 30, actors: 0 },
                    { isTotal: 0, bucket: since, events: 10, actors: 0, rawTransportCanary },
                    { isTotal: 0, bucket: since + bucketMs, events: 20, actors: 0, rawTransportCanary },
                ].map(row => JSON.stringify(row)).join('\n'));
            }
            throw new Error('Unexpected ClickHouse query');
        });
        try {
            await withAuthenticatedTestApp(automationRoutes, async app => {
                const published = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload: {
                    id, viewArtifactId: artifact.id, viewRevision: artifact.bodyVersion,
                    sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend',
                        input: { serverId, environmentId: environment.id, since, until, bucketMs } } }),
                    consent: { cloudMayReadSource: true },
                } });
                expect(published.statusCode, published.body).toBe(200);
                expect(published.json()).toEqual({ ok: true, id, revision: artifact.bodyVersion });
                const automation = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                    automationId, name: 'Hosted analytics view', enabled: true, assignments: [],
                    cloudDataView: { dataViewId: id, revision: artifact.bodyVersion },
                    executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                        workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                            executionTarget: { kind: 'detached_run' }, inlineDefinition: {
                                version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
                                    input: { message: { kind: 'literal', value: 'Hosted analytics view' } } }],
                            } } } },
                    triggers: [{ triggerId, trigger: {
                        kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt },
                    } }],
                } });
                expect(automation.statusCode, automation.body).toBe(200);
                await runAutomationScheduleWorkerPass({ now: new Date() });
                const run = await db.automationRun.findFirstOrThrow({ where: { automationId }, include: { assignments: true } });
                expect(run).toMatchObject({
                    triggerId,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: scheduledAt },
                    }),
                    assignments: [],
                });
                const worker = startGrowthWorker();
                try {
                    const settled = await vi.waitFor(async () => {
                        const current = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                        expect(['succeeded', 'failed', 'outcome_uncertain']).toContain(current.state);
                        return current;
                    });
                    expect(settled).toMatchObject({ state: 'succeeded', errorCode: null, dataViewResultRowCount: 2 });
                    expect(settled.dataViewResultCiphertext).toBeInstanceOf(Uint8Array);
                    expect(settled.dataViewResultCiphertext!.byteLength).toBeLessThanOrEqual(65_536);
                } finally {
                    await worker.stop();
                }
                const result = await app.inject({ method: 'GET', headers,
                    url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', run.id) });
                expect(result.statusCode, result.body).toBe(200);
                expect(HostedDataViewReadResultSuccessV1Schema.parse(result.json())).toMatchObject({
                    ok: true, runId: run.id, viewId: id, viewRevision: artifact.bodyVersion, sourceKind: 'analytics_view',
                    projection: { totalEvents: 30, uniqueActors: null, buckets: [
                        { at: since, events: 10, uniqueActors: null },
                        { at: since + bucketMs, events: 20, uniqueActors: null },
                    ] },
                });
                expect(result.body.includes(rawTransportCanary)).toBe(false);
                await runAutomationScheduleWorkerPass({ now: new Date() });
                expect(await db.automationRun.count({ where: { automationId } })).toBe(1);
                expect(await db.hostedUsageBucket.findMany({
                    where: { ownerId: owner.id, metric: 'hosted_ingress_events' },
                    select: { settled: true },
                })).toEqual([{ settled: 1 }]);

                await db.artifact.update({ where: { id: artifact.id }, data: { bodyVersion: 2 } });
                const invalidated = await app.inject({ method: 'POST',
                    url: homeDomainActionPathForMethod(HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, 'POST'), headers,
                    payload: { hostedDataViewId: id, viewRevision: 2 } });
                expect(invalidated.statusCode, invalidated.body).toBe(200);
                const renewed = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload: {
                    id, viewArtifactId: artifact.id, viewRevision: 2, expectedRevision: artifact.bodyVersion,
                    sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend',
                        input: { serverId, environmentId: environment.id, since, until, bucketMs } } }),
                    consent: { cloudMayReadSource: true },
                } });
                expect(renewed.statusCode, renewed.body).toBe(200);
                const retained = await app.inject({ method: 'GET', headers,
                    url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', run.id) });
                expect(retained.statusCode, retained.body).toBe(200);
                expect(retained.json()).toMatchObject({ runId: run.id, viewRevision: artifact.bodyVersion,
                    sourceKind: 'analytics_view', rowCount: 2 });

                const removed = await app.inject({
                    method: 'POST', url: homeDomainActionPathForMethod(HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1, 'POST'),
                    headers, payload: { viewArtifactId: artifact.id },
                });
                expect(removed.statusCode, removed.body).toBe(200);
                expect(removed.json()).toEqual({ ok: true });
                const erased = await app.inject({ method: 'GET', headers,
                    url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', run.id) });
                expect(erased.statusCode).toBe(409);
                expect(erased.json()).toEqual({ ok: false, code: 'data_view_result_unavailable' });
                expect(queries).toBe(1);
                expect(logSpies.some(spy => spy.mock.calls.some(args => JSON.stringify(args).includes(rawTransportCanary))))
                    .toBe(false);
            });
        } finally {
            for (const spy of logSpies) spy.mockRestore();
            vi.unstubAllGlobals();
            harness.resetEnv(env);
        }
    });

    it.each(['trend', 'funnel'] as const)('evaluates a published %s alert and backtest using the saved measure', async operation => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const { environment } = await createSource(owner.id);
        const id = randomUUID();
        const bucketMs = 60_000;
        const scheduledFor = Math.floor(Date.now() / bucketMs) * bucketMs;
        const from = scheduledFor - 2 * bucketMs;
        const window = { serverId, environmentId: environment.id, since: from - bucketMs, until: scheduledFor - bucketMs, bucketMs };
        const steps = [{ event: 'checkout_started' }, { event: 'purchase' }];
        const authored = encodeAnalyticsViewArtifact({ title: 'Audience', hostedDataViewId: id,
            source: { kind: 'product-analytics', query: operation === 'trend'
                ? { operation, input: window }
                : { operation, input: { ...window, steps } } },
            presentation: { kind: 'chart', measure: operation === 'trend' ? 'uniqueActors' : 'conversionFromStart' } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, headerVersion: 1, bodyVersion: 1,
            header: decodeBase64(encodePlainArtifactStoredContent(authored.header)),
            body: decodeBase64(encodePlainArtifactStoredContent(authored.body)),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const revision = { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion };
        const kit = await createPluginTestkit({ manifest: analyticsViewsPlugin.manifest, module: analyticsViewsPlugin });
        const periods = [
            { period: { from, to: from + bucketMs }, value: operation === 'trend' ? 12 : 0.4 },
            { period: { from: from + bucketMs, to: scheduledFor }, value: operation === 'trend' ? 15 : 0 },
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
            if (sql.includes('windowFunnel')) return new Response([
                { bucket: from, step: 1, actors: 10, median: null },
                { bucket: from, step: 2, actors: 4, median: 1 },
                { bucket: from + bucketMs, step: 1, actors: 12, median: null },
            ].map(row => JSON.stringify(row)).join('\n'));
            throw new Error('Unexpected ClickHouse query');
        });
        try {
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
                            headers: { 'x-test-user-id': owner.id }, payload: input as object });
                        expect(response.statusCode, response.body).toBe(200);
                        return HostedAnalyticsQueryResultV1Schema.parse(response.json());
                    }
                    if (action !== 'dataViews.hosted.publish') return unavailable();
                    const response = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1,
                        headers: { 'x-test-user-id': owner.id }, payload: input as object });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                };
                const invocation = { requesterAccount: { accountId: owner.id }, authority: 'present_user', surface: 'ui', services: { actions: {
                    execute: execute as ActionsService['execute'], observe: unavailable,
                    executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
                    executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
                } } } as const;
                await expect(kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.hostedConsent, {
                    viewRef: { artifactId: artifact.id, revision }, deliveryIntent: 'alert', consent: {
                        cloudMayReadSource: true, deliveryBinding: { connectionId: 'approved-telegram', connectionRevision: 1,
                            destinationDigest: 'a'.repeat(64), credentialResourceId: 'approved-login', credentialRevision: 1 },
                    },
                }, invocation)).resolves.toEqual({ id, revision: artifact.bodyVersion });
                const series = await kit.invokeAction(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.localId, {
                    viewRef: { artifactId: artifact.id, revision }, range: { from, to: scheduledFor },
                }, invocation);
                expect(series).toMatchObject({ periods });
            });
            const view = await db.dataView.findUniqueOrThrow({ where: { id } });
            const outcome = await runHostedAnalyticsViewSource({ view, expectedRevision: artifact.bodyVersion,
                requesterAccountId: owner.id, env: process.env, signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 20_000), alertSeries: { scheduledFor, seasonality: 'none' } });
            expect(outcome).toMatchObject({ status: 200, body: { ok: true, metricSeries: { periods } } });
        } finally {
            vi.unstubAllGlobals();
            await kit.dispose();
        }
    });

    it('uses the admitted requester, preserves access refusal, and seals only a bounded projection', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const { artifact, environment } = await createSource(owner.id);
        const id = randomUUID();
        const input = { serverId, environmentId: environment.id, since: 0, until: Date.now() + 10_000, bucketMs: 60_000 };
        const view = await db.dataView.create({ data: { id, accountId: owner.id, viewArtifactId: artifact.id, sourceKind: 'analytics_view',
            sourceRef: { kind: 'analytics_view' }, revision: 3,
            hostedSourceCiphertext: encryptString(['storage', 'dataViews', owner.id, id], JSON.stringify({ operation: 'trend', input })),
            rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const queries: string[] = [];
        let oversized = false;
        let trendBuckets: readonly { bucket: number; events: number }[] | undefined;
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            queries.push(sql);
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            if (sql.includes('grouping(bucket)') && trendBuckets) {
                return new Response([
                    JSON.stringify({ isTotal: 1, bucket: 0, events: trendBuckets.reduce((sum, bucket) => sum + bucket.events, 0), actors: 0 }),
                    ...trendBuckets.map(bucket => JSON.stringify({ isTotal: 0, ...bucket, actors: 0 })),
                ].join('\n'));
            }
            if (sql.includes('grouping(bucket)')) return new Response(oversized
                ? [JSON.stringify({ isTotal: 1, bucket: 0, events: 7, actors: 0 }),
                    ...Array.from({ length: 1001 }, (_, index) => JSON.stringify({ isTotal: 0, bucket: index, events: 1, actors: 0 }))].join('\n')
                : JSON.stringify({ isTotal: 1, bucket: 0, events: 7, actors: 0 }));
            throw new Error('Unexpected ClickHouse query');
        });
        const analyticsService = createHostedAnalyticsService(process.env);
        const denied = await runHostedAnalyticsViewSource({ view, expectedRevision: 3, requesterAccountId: other.id, env: process.env,
            signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 20_000) });
        expect(denied).toMatchObject({ status: 404, body: { ok: false, code: 'deployment_unavailable' } });
        expect(queries).toHaveLength(0);
        const result = await runHostedAnalyticsViewSource({ view, expectedRevision: 3, requesterAccountId: owner.id, env: process.env, analyticsService,
            signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 20_000) });
        expect(result).toMatchObject({ status: 200, body: { ok: true } });
        if (!result.body.ok) throw new Error(result.body.code);
        expect(openHostedDataViewRunProjection({ accountId: owner.id, viewId: id },
            new Uint8Array(result.body.projectionCiphertext)))
            .toEqual({ sourceKind: 'analytics_view', projection: { totalEvents: 7, uniqueActors: null, buckets: [] } });
        expect(result.body.projectionCiphertext.byteLength).toBeLessThanOrEqual(65536);
        expect(await runHostedAnalyticsViewSource({ view: { ...view, outputBytesLimit: 64 }, analyticsService,
            expectedRevision: 3, requesterAccountId: owner.id, env: process.env,
            signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 20_000) }))
            .toMatchObject({ status: 413, body: { ok: false, code: 'data_view_output_limit_exceeded' } });
        expect(queries.filter(sql => sql.startsWith('CREATE TABLE'))).toHaveLength(1);
        expect(queries.some(sql => sql.includes('grouping(bucket)'))).toBe(true);
        const scheduledFor = Math.floor(Date.now() / input.bucketMs) * input.bucketMs;
        const from = scheduledFor - 7 * input.bucketMs;
        const authoredTrend = { ...input, since: from - input.bucketMs, until: scheduledFor - input.bucketMs };
        const pinnedView = { ...view, hostedSourceCiphertext: encryptString(['storage', 'dataViews', owner.id, id],
            JSON.stringify({ operation: 'trend', input: authoredTrend, measure: 'events' })) };
        trendBuckets = Array.from({ length: 6 }, (_, index) => ({ bucket: from + index * input.bucketMs, events: 100 }));
        const readAlertSeries = (source = pinnedView) => runHostedAnalyticsViewSource({ view: source, expectedRevision: 3, requesterAccountId: owner.id,
            env: process.env, analyticsService, signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 20_000),
            alertSeries: { scheduledFor, seasonality: 'none' } });
        const alerts = await readAlertSeries();
        if (!alerts.body.ok || !alerts.body.metricSeries || 'unavailable' in alerts.body.metricSeries) {
            throw new Error('Expected the hosted metric series');
        }
        expect(evaluateWorkflowMetricSeries(alerts.body.metricSeries, {
            robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none',
        })).toMatchObject({ periodTo: scheduledFor, evaluation: { kind: 'anomaly', score: 'infinite' } });
        expect(await readAlertSeries({ ...pinnedView, rowLimit: 6 }))
            .toMatchObject({ status: 413, body: { ok: false, code: 'data_view_row_limit_exceeded' } });
        trendBuckets = undefined;
        oversized = true;
        expect(await runHostedAnalyticsViewSource({ view, expectedRevision: 3, requesterAccountId: owner.id, env: process.env,
            signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 20_000) }))
            .toMatchObject({ status: 413, body: { ok: false, code: 'data_view_row_limit_exceeded' } });
        expect((await runHostedAnalyticsViewSource({ view, expectedRevision: 4, requesterAccountId: owner.id, env: process.env,
            signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 20_000) })))
            .toMatchObject({ status: 409, body: { ok: false, code: 'data_view_revision_invalidated' } });

        // Retention points belong to one cohort row; they are bounded by the encrypted output size.
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            if (sql.includes('WITH actor_days AS')) {
                return new Response(JSON.stringify({ cohortDay: 0, dayOffset: 0, actors: 1, dau: 0, wau: 0, mau: 0 }));
            }
            throw new Error('Unexpected ClickHouse query');
        });
        const retentionView = { ...view, hostedSourceCiphertext: encryptString(
            ['storage', 'dataViews', owner.id, id], JSON.stringify({ operation: 'retention',
                input: { serverId, environmentId: environment.id, since: input.since, until: input.until,
                    dayOffsets: Array.from({ length: 1001 }, (_, index) => index) } }),
        ) };
        const retentionResult = await runHostedAnalyticsViewSource({ view: retentionView, expectedRevision: 3,
            requesterAccountId: owner.id, env: process.env, signal: new AbortController().signal,
            leaseExpiresAt: new Date(Date.now() + 20_000) });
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
        const pending = runHostedAnalyticsViewSource({ view, expectedRevision: 3,
            requesterAccountId: owner.id, env: process.env,
            signal: cancel.signal, leaseExpiresAt: new Date(Date.now() + 20_000) });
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
        const pendingInitialization = runHostedAnalyticsViewSource({ view, expectedRevision: 3,
            requesterAccountId: owner.id, env: process.env,
            signal: cancelInitialization.signal, leaseExpiresAt: new Date(Date.now() + 20_000) });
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
        const timedOut = await runHostedAnalyticsViewSource({ view, expectedRevision: 3,
            requesterAccountId: owner.id, env: process.env,
            signal: new AbortController().signal, leaseExpiresAt: new Date(Date.now() + 30) });
        expect(timedOut).toMatchObject({ status: 504, body: { ok: false, code: 'data_view_query_timeout' } });
        expect(timedOutSignal?.aborted).toBe(true);
    });
});

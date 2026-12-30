import { randomBytes, randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, HAPPIER_CLOUD_PLANS_CONFIG_V1,
} from '@happier-dev/protocol';
import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { plugin as analyticsViewsPlugin } from '@happier-dev/plugins-analytics-views/manifest';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { metricAlertScenarios, metricAlertSeriesFixture } from '../../../../../packages/tests/src/testkit/metricAlertSeriesFixture';
import { backtestMetricAnomaly, deriveMetricSeriesRange, evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { WorkflowMetricSeriesV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { readAnalyticsOverview } from '@happier-dev/plugins-telemetry/analytics';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from '../../../../../packages/plugins/telemetry/src/analytics/sqliteStore';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1,
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1,
    PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1,
    PrivateBrokerAnalyticsViewDefinitionV1Schema,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import {
    HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HOSTED_DATA_VIEW_RESULT_PATH_V1,
    HostedDataViewPublishInputV1Schema, HostedDataViewReadResultSuccessV1Schema,
} from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { registerAccountErasureRoute } from '@/app/api/routes/auth/registerAccountErasureRoute';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { registerHostedAnalyticsRoutes } from '@/app/api/routes/deployments/hostedAnalyticsRoutes';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryResultV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { auth } from '@/app/auth/auth';
import { PRESENT_USER_REQUIRED_ERROR } from '@/app/api/utils/requirePresentUser';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { db } from '@/storage/db';
import { logger } from '@/utils/logging/log';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { decryptString } from '@/modules/encrypt';
import { runHostedAnalyticsViewEffect } from './hostedAnalyticsViewEffect';
import { freezeHostedDataViewReport } from './hostedDataViewReport';
import { HostedAnalyticsViewSourceSchema } from './hostedAnalyticsViewDefinition';
import { sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';
import { PrivateBrokerDataViewResultSchema } from './privateBrokerDataViewResult';
import { runPrivateHostedDataView } from './runPrivateHostedDataView';
import { createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';
import { hostedAnalyticsPartition } from '@/app/deployments/hostedAnalyticsPartitionReads';
import { createBrokerTestAccount, createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from '@/app/deployments/privateBroker/privateDeploymentBroker';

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
        harness.resetEnv(env);
    });
    afterAll(async () => { vi.unstubAllGlobals(); await harness?.close(); });

    it.each(['Account', 'Team'] as const)('caps each signed %s digest at its admitted query deadline', async scopeOwner => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = scopeOwner === 'Team' ? await db.team.create({ data: { name: 'Scheduled deadlines' } }) : null;
        if (team) await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const { environment } = await createSource(owner.id, team?.id);
        const storage = await createBrokerTestDatabase();
        const binding = { brokerId: 'data-view-broker', homeId: serverId, accountId: owner.id,
            tenantId: owner.id, projectId: environment.projectSourceId, resourceId: 'broker:rolling-analytics', resourceRevision: 1 };
        const account = await createBrokerTestAccount({ homeId: serverId, accountId: owner.id });
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const submissionToken = randomBytes(32).toString('base64url');
        const proofLifetimeMs = 60_000;
        const dayMs = 86_400_000;
        const now = Date.now();
        const secondDue = Math.floor(now / dayMs) * dayMs;
        const firstDue = secondDue - dayMs;
        const savedBounds = { since: firstDue - 4 * dayMs, until: firstDue - 3 * dayMs };
        const address = { serverId, environmentId: environment.id };
        const input = { ...address, ...savedBounds };
        const definitions = [
            { operation: 'trend', input: { ...input, bucketMs: dayMs }, measure: 'events' },
            { operation: 'trend', input: { ...input, bucketMs: dayMs } },
            { operation: 'overview', input: { ...input, bucketMs: dayMs, includeVisitMetrics: true, limit: 1 }, measure: 'visits' },
            { operation: 'overview', input: { ...input, bucketMs: dayMs, includeVisitMetrics: true, limit: 1 }, measure: 'bounceRate' },
            { operation: 'breakdown', input: { ...input, dimension: { kind: 'path' }, limit: 3 } },
            { operation: 'retention', input: { ...input, dayOffsets: [0, 1] } },
            { operation: 'funnel', input: { ...input, bucketMs: dayMs, steps: [{ event: 'start' }, { event: 'finish' }] },
                measure: 'conversionFromStart' },
            { operation: 'funnel', input: { ...input, bucketMs: dayMs, steps: [{ event: 'start' }, { event: 'finish' }] } },
        ].map(value => PrivateBrokerAnalyticsViewDefinitionV1Schema.parse(value));
        const providerReads: Array<{ since: number; until: number; partition: string | null }> = [];
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            const since = Number(url.searchParams.get('param_windowStart') ?? url.searchParams.get('param_since'));
            const until = Number(url.searchParams.get('param_until'));
            providerReads.push({ since, until, partition: url.searchParams.get('param_partition') });
            const events = until === firstDue ? 3 : until === secondDue ? 8 : 1;
            const jsonRows = (rows: object[]) => new Response(rows.map(row => JSON.stringify(row)).join('\n'));
            if (sql.includes('grouping(bucket)')) return jsonRows([
                { bucket: 0, isTotal: 1, events, actors: 0 }, { bucket: since, isTotal: 0, events, actors: 0 },
            ]);
            if (sql.includes('GROUP BY key')) return jsonRows([{ key: `/page-${events}`, events, actors: 0 }]);
            if (sql.includes('AS bounces')) return jsonRows([{ at: since, visits: events, bounces: 1 }]);
            if (sql.includes('WITH actor_days AS')) return jsonRows([
                { cohortDay: since / dayMs, dayOffset: 0, actors: events, dau: events, wau: events, mau: events },
            ]);
            if (sql.includes('windowFunnel')) {
                expect(url.searchParams.get('param_bucketMs')).toBe(String(dayMs));
                expect(sql).toContain('AS conversionFromStart');
                return jsonRows([{ at: since, conversionFromStart: events / 10 }]);
            }
            throw new Error('Unexpected ClickHouse query');
        });
        try {
            await registerPrivateBrokerCredential(storage.url, {
                binding, target: { kind: 'analytics_view', environmentId: environment.id },
                accountRecoveryPublicKey: account.enrollment.binding.ed25519Pk, enrollment: account.enrollment, proofLifetimeMs,
            });
            const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: binding.brokerId,
                submissionTokens: [{ homeId: serverId, token: submissionToken }],
                key: { keyId: 'rolling-view-test', publicKey, privateKey }, analyticsEnv: env });
            try {
                const post = (url: string, payload: object) => broker.app.inject({ method: 'POST', url,
                    headers: { authorization: `Bearer ${submissionToken}` }, payload });
                const projections = {
                    trend: (from: number, events: number) => ({ totalEvents: events, buckets: [{ at: from, events }] }),
                    overview: (from: number, visits: number) => ({ visits, bounces: 1, buckets: [{ at: from, visits, bounces: 1 }] }),
                    breakdown: (_from: number, events: number) => ({ rows: [{ key: `/page-${events}`, events }] }),
                    retention: (from: number, actors: number) => ({ cohorts: [{ at: from, actors }], stickiness: { dau: actors } }),
                    funnel: (from: number, events: number) => ({ conversionBuckets: [{ at: from, conversionFromStart: events / 10 }] }),
                };
                const retentionWithoutDigest = definitions.find(definition => definition.operation === 'retention')!;
                for (const [definition, rolling] of [...definitions.map(definition => [definition, true] as const),
                    [retentionWithoutDigest, false] as const]) {
                    const scope = { automationId: randomUUID(), triggerId: randomUUID(), triggerRevision: 0,
                        dataViewId: randomUUID(), dataViewRevision: 1 };
                    const issuedAt = Date.now();
                    const signed = await account.signDataView({ ...binding, ...scope, operation: 'dataView.arm',
                        issuedAt, expiresAt: issuedAt + proofLifetimeMs, startsAt: firstDue,
                        schedule: { kind: 'interval', everyMs: dayMs, scheduleExpr: null, timezone: null },
                        source: { kind: 'analytics_view', definition },
                        ...(rolling ? { series: { kind: 'digest' } } : {}),
                    });
                    const armed = await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, signed);
                    expect(armed.statusCode, armed.body).toBe(200);
                    for (const [scheduledFor, events, leaseMs, budget] of [[firstDue, 3, 30_000, 20_000], [secondDue, 8, 12_000, 12_000]] as const) {
                        const admittedAt = Date.now();
                        const clock = vi.spyOn(Date, 'now').mockReturnValue(admittedAt);
                        const timeout = vi.spyOn(AbortSignal, 'timeout');
                        const readCount = providerReads.length;
                        try {
                            const analyticsAddress = { ...address, projectSourceId: environment.projectSourceId };
                            const occurrence = { ...scope, homeId: serverId, accountId: owner.id, scheduledFor,
                                leaseExpiresAt: admittedAt + leaseMs, analyticsAddress };
                            if (team && definition === definitions[0] && scheduledFor === firstDue) {
                                const other = await db.account.create({ data: { encryptionMode: 'plain' } });
                                const differentAccount = await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, {
                                    ...occurrence, accountId: other.id,
                                });
                                const differentSource = await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, {
                                    ...occurrence, analyticsAddress: { ...analyticsAddress, projectSourceId: randomUUID() },
                                });
                                for (const refusal of [differentAccount, differentSource]) {
                                    expect(refusal.statusCode, refusal.body).toBe(409);
                                    expect(refusal.json()).toMatchObject({ ok: false, errorCode: 'data_view_rearm_required' });
                                }
                                expect(providerReads).toHaveLength(readCount);
                            }
                            const run = await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, occurrence);
                            expect(run.statusCode, `${definition.operation}: ${run.body}`).toBe(200);
                            expect.soft(timeout, 'admitted query budget').toHaveBeenCalledExactlyOnceWith(budget);
                            const bounds = rolling ? { since: scheduledFor - dayMs, until: scheduledFor } : savedBounds;
                            expect.soft(providerReads.slice(readCount), definition.operation).toEqual([
                                { ...bounds, partition: `hosted:source:${environment.projectSourceId}:${environment.id}` },
                            ]);
                            expect.soft(run.json()).toMatchObject({ ok: true, result: { kind: 'analytics_view',
                                projection: projections[definition.operation](bounds.since, rolling ? events : 1) } });
                            if (definition.operation === 'overview') {
                                const result = PrivateBrokerDataViewResultSchema.parse(run.json()).result;
                                expect(result.kind).toBe('analytics_view');
                                if (result.kind !== 'analytics_view') throw new Error('Expected the signed analytics result');
                                const view = { id: scope.dataViewId, accountId: owner.id, revision: scope.dataViewRevision, outputBytesLimit: 65536 };
                                const sealed = sealHostedDataViewRunProjection({ accountId: owner.id, viewId: view.id },
                                    { sourceKind: result.kind, projection: result.projection });
                                const frozen = freezeHostedDataViewReport(view, scheduledFor, sealed,
                                    { kind: 'analytics', definition: HostedAnalyticsViewSourceSchema.parse(definition) });
                                expect(frozen?.snapshot.preview.document.root).toMatchObject({
                                    kind: 'chart', data: { kind: 'value', value: [{ x: new Date(bounds.since).toISOString(),
                                        y: definition.measure === 'visits' ? events : 1 / events }] },
                                });
                            }
                        } finally {
                            timeout.mockRestore();
                            clock.mockRestore();
                        }
                    }
                }
            } finally {
                await broker.close();
            }
        } finally {
            vi.unstubAllGlobals();
            await storage.close();
        }
    });

    it.each(['Account', 'Team', 'Account erasure'] as const)('reads the retained Run for the %s source across hosted View renewal until withdrawal', async sourceOwner => {
        harness.resetEnv({ ...env, HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
            HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: '1' });
        const owner = await db.account.create({ data: {
            publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro', planSource: 'manual',
        } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const creator = sourceOwner === 'Team' ? await db.account.create({ data: { encryptionMode: 'plain' } }) : owner;
        const source = await createSource(creator.id);
        const { environment } = source;
        const artifact = sourceOwner === 'Team' ? await createFixtureArtifact(owner.id) : source.artifact;
        if (sourceOwner === 'Team') {
            const team = await db.team.create({ data: { name: 'Scheduled analytics', paidSeats: 2 } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: creator.id, role: 'owner', status: 'active' },
                { teamId: team.id, accountId: owner.id, role: 'owner', status: 'active' },
            ] });
            await db.projectSource.update({ where: { id: environment.projectSourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: {
                createdByAccountId: owner.id, contentArtifactId: artifact.id, controllerMachineId: null,
            } });
        }
        const id = randomUUID();
        const automationId = randomUUID();
        const signIn = { signIn: 'new', kind: 'account', authority: 'present_user' } as const;
        const headers = { authorization: `Bearer ${await auth.createToken(owner.id, undefined, signIn)}` };
        const otherHeaders = { authorization: `Bearer ${await auth.createToken(other.id, undefined, signIn)}` };
        const automationHeaders = { ...headers, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' };
        const scheduledAt = Date.now() - 1_000;
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const bucketMs = 60_000;
        const until = Math.floor(scheduledAt / bucketMs) * bucketMs;
        const since = until - 2 * bucketMs;
        const definition = { operation: 'trend' as const, input: { serverId, environmentId: environment.id, since, until, bucketMs } };
        const brokerOrigin = 'https://private-broker.invalid';
        const submissionToken = randomBytes(32).toString('base64url');
        const binding = { brokerId: 'data-view-broker', homeId: serverId, accountId: owner.id,
            tenantId: owner.id, projectId: environment.projectSourceId, resourceId: 'broker:analytics', resourceRevision: 1 };
        const account = await createBrokerTestAccount({ homeId: serverId, accountId: owner.id });
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const proofLifetimeMs = 60_000;
        const storage = await createBrokerTestDatabase();
        let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
        const rawTransportCanary = randomUUID();
        let queries = 0;
        const logSpies = (['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const)
            .map(level => vi.spyOn(logger, level));
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            if (url.origin === brokerOrigin && broker) {
                const workerResponse = await broker.app.inject({ method: 'POST', url: url.pathname,
                    headers: Object.fromEntries(new Headers(init.headers)), payload: String(init.body) });
                return new Response(workerResponse.body, { status: workerResponse.statusCode });
            }
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            if (sql.includes('grouping(bucket)')) {
                queries++;
                if (url.searchParams.get('param_partition') !== `hosted:source:${environment.projectSourceId}:${environment.id}`) return new Response('');
                return new Response([
                    { isTotal: 1, bucket: 0, events: 30, actors: 0 },
                    { isTotal: 0, bucket: since, events: 10, actors: 0, rawTransportCanary },
                    { isTotal: 0, bucket: since + bucketMs, events: 20, actors: 0, rawTransportCanary },
                ].map(row => JSON.stringify(row)).join('\n'));
            }
            throw new Error('Unexpected ClickHouse query');
        });
        try {
            await registerPrivateBrokerCredential(storage.url, {
                binding, target: { kind: 'analytics_view', environmentId: environment.id },
                accountRecoveryPublicKey: account.enrollment.binding.ed25519Pk, enrollment: account.enrollment, proofLifetimeMs,
            });
            const workerBroker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: binding.brokerId,
                submissionTokens: [{ homeId: serverId, token: submissionToken }],
                key: { keyId: 'analytics-view-test', publicKey, privateKey }, analyticsEnv: env });
            broker = workerBroker;
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', brokerOrigin);
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submissionToken);
            await withAuthenticatedTestApp(async app => {
                await automationRoutes(app);
                app.decorate('disconnectAccountSockets', () => {});
                registerAccountErasureRoute(app);
            }, async app => {
                const published = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload: {
                    id, viewArtifactId: artifact.id, viewRevision: artifact.bodyVersion,
                    sourceJson: JSON.stringify({ kind: 'analytics_view', definition }),
                    consent: { cloudMayReadSource: true },
                } });
                expect(published.statusCode, published.body).toBe(200);
                expect(published.json()).toEqual({ ok: true, id, revision: artifact.bodyVersion });
                const scheduleView = async (automationId: string, triggerId: ReturnType<typeof AutomationTriggerIdSchema.parse>, scheduledAt: number, revision: number) => {
                    const automation = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                        automationId, name: 'Hosted analytics view', enabled: true, assignments: [],
                        cloudDataView: { dataViewId: id, revision },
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
                };
                await scheduleView(automationId, triggerId, scheduledAt, artifact.bodyVersion);
                const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
                const issuedAt = Date.now();
                const arm = { ...binding, operation: 'dataView.arm',
                    issuedAt, expiresAt: issuedAt + proofLifetimeMs,
                    automationId, triggerId, triggerRevision: trigger.revision, dataViewId: id, dataViewRevision: artifact.bodyVersion,
                    schedule: { kind: 'once', scheduledAt }, startsAt: scheduledAt,
                    source: { kind: 'analytics_view', definition },
                } as const;
                const signed = await account.signDataView(arm);
                const brokerHeaders = { authorization: `Bearer ${submissionToken}` };
                const foreign = await app.inject({ method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1,
                    headers: otherHeaders, payload: signed });
                expect(foreign.statusCode, foreign.body).toBe(403);
                expect(foreign.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                const steps = [{ event: 'checkout_started' }, { event: 'purchase' }];
                const funnel = { ...arm, source: { ...arm.source, definition: {
                    operation: 'funnel' as const, input: { ...definition.input, steps },
                } } };
                const signedFunnel = await account.signDataView(funnel);
                const reordered = await app.inject({ method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1,
                    headers, payload: { ...signedFunnel, request: { ...funnel, source: { ...funnel.source,
                        definition: { ...funnel.source.definition, input: { ...funnel.source.definition.input, steps: [...steps].reverse() } },
                    } } } });
                expect(reordered.statusCode, reordered.body).toBe(403);
                expect(reordered.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                const armed = await app.inject({ method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1,
                    headers, payload: signed });
                expect(armed.statusCode, armed.body).toBe(200);
                const deniedArm = await app.inject({ method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1,
                    headers: automationHeaders, payload: signed });
                expect.soft(deniedArm.statusCode, deniedArm.body).toBe(403);
                expect.soft(deniedArm.json()).toEqual({ error: PRESENT_USER_REQUIRED_ERROR });
                if (sourceOwner === 'Team') {
                    expect(await deleteAccountForErasure({ accountId: creator.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
                    expect(await db.account.findUnique({ where: { id: creator.id } })).toBeNull();
                }
                await runAutomationScheduleWorkerPass({ now: new Date() });
                const run = await db.automationRun.findFirstOrThrow({ where: { automationId }, include: { assignments: true } });
                expect(run).toMatchObject({
                    triggerId,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: scheduledAt },
                    }),
                    assignments: [],
                });
                const view = await db.dataView.findUniqueOrThrow({ where: { id } });
                const analyticsAddress = { serverId, environmentId: environment.id, projectSourceId: environment.projectSourceId };
                const privateRun = {
                    homeId: serverId, accountId: owner.id, automationId, triggerId,
                    triggerRevision: trigger.revision, dataViewId: id, dataViewRevision: artifact.bodyVersion,
                    scheduledFor: scheduledAt, leaseExpiresAt: Date.now() + 30_000,
                };
                const legacyOwner = JSON.stringify({ ownerAccountId: creator.id });
                const writeLegacyPin = () => storage.database.query(`UPDATE broker_credential_binding SET target = target || $1::jsonb
                    WHERE resource_id = $2`, [legacyOwner, binding.resourceId]);
                const writeLegacyArm = () => storage.database.query(`UPDATE broker_data_view_arm
                    SET arm = jsonb_set(arm, '{source}', (arm->'source') || $1::jsonb) WHERE trigger_id = $2`,
                    [legacyOwner, triggerId]);
                const requiresCurrentBinding = async () => {
                    const refused = await workerBroker.app.inject({ method: 'POST',
                        url: PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, headers: brokerHeaders,
                        payload: { ...privateRun, analyticsAddress, leaseExpiresAt: Date.now() + 30_000 } });
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toMatchObject({ ok: false, errorCode: 'data_view_rearm_required' });
                };
                if (sourceOwner === 'Team') {
                    await writeLegacyPin();
                    await requiresCurrentBinding();
                    expect(queries).toBe(0);
                    await storage.database.query(`UPDATE broker_credential_binding SET target = target - 'ownerAccountId'
                        WHERE resource_id = $1`, [binding.resourceId]);
                }
                const substitutedAddress = await workerBroker.app.inject({ method: 'POST',
                    url: PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, headers: brokerHeaders,
                    payload: { ...privateRun, analyticsAddress: { ...analyticsAddress, environmentId: randomUUID() } } });
                expect(substitutedAddress.statusCode, substitutedAddress.body).toBe(409);
                expect(substitutedAddress.json()).toMatchObject({ ok: false, errorCode: 'data_view_rearm_required' });
                const substitutedSource = await workerBroker.app.inject({ method: 'POST',
                    url: PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, headers: brokerHeaders,
                    payload: { ...privateRun, analyticsAddress: { ...analyticsAddress, projectSourceId: randomUUID() } } });
                expect(substitutedSource.statusCode, substitutedSource.body).toBe(409);
                expect(substitutedSource.json()).toMatchObject({ ok: false, errorCode: 'data_view_rearm_required' });
                expect(queries).toBe(0);
                if (sourceOwner === 'Account') {
                    await db.account.update({ where: { id: owner.id }, data: { plan: 'plus' } });
                    const denied = await runPrivateHostedDataView(view, {
                        runId: run.id, requesterAccountId: owner.id, automationId, triggerId, jobKind: 'data_view_run',
                        dataViewId: id, dataViewRevision: artifact.bodyVersion, attempt: 1,
                        causeTriggerRevision: trigger.revision, causeScheduledFor: scheduledAt,
                        occurrenceKey: run.occurrenceKey!, leaseExpiresAt: new Date(privateRun.leaseExpiresAt),
                    }, process.env, new AbortController().signal);
                    expect(denied).toMatchObject({ ok: false, code: 'hosted_analytics_not_included' });
                    expect(queries).toBe(0);
                    await db.account.update({ where: { id: owner.id }, data: { plan: 'pro' } });
                }
                const settleScheduledView = async (runId: string) => {
                    const worker = startGrowthWorker();
                    try {
                        return await vi.waitFor(async () => {
                            const current = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                            expect(['succeeded', 'failed', 'outcome_uncertain']).toContain(current.state);
                            return current;
                        });
                    } finally {
                        await worker.stop();
                    }
                };
                const settled = await settleScheduledView(run.id);
                expect(settled).toMatchObject({ state: 'succeeded', errorCode: null, dataViewResultRowCount: 2 });
                expect(settled.dataViewResultCiphertext).toBeInstanceOf(Uint8Array);
                expect(settled.dataViewResultCiphertext!.byteLength).toBeLessThanOrEqual(65_536);
                const result = await app.inject({ method: 'GET', headers: automationHeaders,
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
                const replay = await workerBroker.app.inject({ method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1,
                    headers: brokerHeaders, payload: { ...privateRun, analyticsAddress, leaseExpiresAt: Date.now() + 30_000 } });
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toMatchObject({ ok: true, result: { kind: 'analytics_view', rowCount: 2 } });
                if (sourceOwner === 'Account erasure') {
                    const readArm = async () => (await storage.database.query<{ arm: object | null }>(
                        'SELECT arm FROM broker_data_view_arm WHERE home_id = $1 AND account_id = $2 AND trigger_id = $3',
                        [serverId, owner.id, triggerId],
                    )).rows[0]?.arm ?? null;
                    expect(await readArm()).toMatchObject({ triggerId, accountId: owner.id });
                    const erasure = await app.inject({ method: 'POST', url: ACCOUNT_ERASURE_HTTP_PATH_V1, headers,
                        payload: { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 } });
                    expect(erasure.statusCode, erasure.body).toBe(200);
                    expect(erasure.json()).toMatchObject({ status: 'deleted' });
                    const refused = await workerBroker.app.inject({ method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1,
                        headers: brokerHeaders, payload: { ...privateRun, analyticsAddress, leaseExpiresAt: Date.now() + 30_000 } });
                    expect.soft(refused.statusCode, refused.body).toBe(409);
                    await expect.soft(readArm()).resolves.toBeNull();
                    return;
                }
                await runAutomationScheduleWorkerPass({ now: new Date() });
                expect(await db.automationRun.count({ where: { automationId } })).toBe(1);
                expect(await db.hostedUsageBucket.findMany({
                    where: { ownerId: owner.id, metric: 'hosted_ingress_events' },
                    select: { settled: true },
                })).toEqual([{ settled: 1 }]);

                if (sourceOwner === 'Team') {
                    // A renewed pin must not let an old arm read even the retained occurrence.
                    await writeLegacyArm();
                    await requiresCurrentBinding();
                    expect(queries).toBe(1);
                    // The Account can still cancel a legacy standing arm using its signed trigger identity.
                    await writeLegacyPin();
                }
                // A different installed client can sign this exact trigger from its definition.
                // This path has no browser-local copy of the original enrollment or arming request.
                const cancellation = await account.signDataViewCancel({
                    homeId: serverId, accountId: owner.id, automationId, triggerId, triggerRevision: trigger.revision, issuedAt: Date.now(),
                });
                const withdraw = (userHeaders: typeof headers, payload: typeof cancellation) => app.inject({
                    method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1, headers: userHeaders, payload,
                });
                const foreignWithdrawal = await withdraw(otherHeaders, cancellation);
                expect(foreignWithdrawal.statusCode, foreignWithdrawal.body).toBe(403);
                expect(foreignWithdrawal.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                const wrongRevision = await withdraw(headers, { ...cancellation,
                    request: { ...cancellation.request, triggerRevision: trigger.revision + 1 },
                });
                expect(wrongRevision.statusCode, wrongRevision.body).toBe(409);
                const deniedWithdrawal = await withdraw(automationHeaders, cancellation);
                for (let attempt = 0; attempt < 2; attempt++) {
                    const removal = await withdraw(headers, cancellation);
                    expect(removal.statusCode, removal.body).toBe(200);
                }
                expect.soft(deniedWithdrawal.statusCode, deniedWithdrawal.body).toBe(403);
                expect.soft(deniedWithdrawal.json()).toEqual({ error: PRESENT_USER_REQUIRED_ERROR });
                const afterWithdrawal = await workerBroker.app.inject({ method: 'POST',
                    url: PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, headers: brokerHeaders, payload: privateRun });
                expect(afterWithdrawal.statusCode, afterWithdrawal.body).toBe(409);
                expect(afterWithdrawal.json()).toMatchObject({ ok: false, errorCode: 'data_view_rearm_required' });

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

                if (sourceOwner === 'Account') {
                    // The original one-shot has fired. Review a new occurrence of the same View.
                    const renewedAutomationId = randomUUID();
                    const renewedTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
                    const renewedScheduledAt = Date.now() - 1_000;
                    await scheduleView(renewedAutomationId, renewedTriggerId, renewedScheduledAt, 2);
                    const renewedTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: renewedTriggerId } });
                    const renewedIssuedAt = Date.now();
                    const signedRenewal = await account.signDataView({
                        ...arm, automationId: renewedAutomationId, triggerId: renewedTriggerId, triggerRevision: renewedTrigger.revision,
                        dataViewRevision: 2, schedule: { kind: 'once', scheduledAt: renewedScheduledAt }, startsAt: renewedScheduledAt,
                        issuedAt: renewedIssuedAt, expiresAt: renewedIssuedAt + proofLifetimeMs,
                    });
                    const rearmed = await app.inject({ method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1,
                        headers, payload: signedRenewal });
                    expect(rearmed.statusCode, rearmed.body).toBe(200);
                    await runAutomationScheduleWorkerPass({ now: new Date() });
                    const renewedRun = await db.automationRun.findFirstOrThrow({
                        where: { automationId: renewedAutomationId }, include: { assignments: true },
                    });
                    expect(renewedRun.assignments).toEqual([]);
                    expect(await settleScheduledView(renewedRun.id)).toMatchObject({
                        state: 'succeeded', errorCode: null, dataViewResultRowCount: 2,
                    });
                    const renewedResult = await app.inject({ method: 'GET', headers,
                        url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', renewedRun.id) });
                    expect(renewedResult.statusCode, renewedResult.body).toBe(200);
                    expect(HostedDataViewReadResultSuccessV1Schema.parse(renewedResult.json())).toMatchObject({
                        runId: renewedRun.id, viewId: id, viewRevision: 2, sourceKind: 'analytics_view',
                        projection: { totalEvents: 30 },
                    });
                }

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
                expect(queries).toBe(sourceOwner === 'Account' ? 2 : 1);
                expect(logSpies.some(spy => spy.mock.calls.some(args => JSON.stringify(args).includes(rawTransportCanary))))
                    .toBe(false);
            }, { authentication: 'real' });
        } finally {
            for (const spy of logSpies) spy.mockRestore();
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            try { await broker?.close(); } finally { await storage.close(); }
            harness.resetEnv(env);
        }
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
            const source = PrivateBrokerAnalyticsViewDefinitionV1Schema.parse(JSON.parse(decryptString(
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
        const source = PrivateBrokerAnalyticsViewDefinitionV1Schema.parse({ operation: 'overview', input: selection, measure: 'bounceRate' });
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
        const retentionResult = await read({ source: { operation: 'retention',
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
        const pending = read({ signal: cancel.signal });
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
        const pendingInitialization = read({ signal: cancelInitialization.signal });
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
        const timedOut = await read({ queryExpiresAt: new Date(Date.now() + 30) });
        expect(timedOut).toMatchObject({ status: 504, body: { ok: false, code: 'data_view_query_timeout' } });
        expect(timedOutSignal?.aborted).toBe(true);
    });
});

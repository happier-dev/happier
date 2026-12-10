import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { decryptString, encryptString } from '@/modules/encrypt';
import { runHostedAnalyticsViewSource } from './hostedAnalyticsViewSource';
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

describe('hosted analytics Data View source', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-analytics-view-', initEncrypt: true });
        harness.resetEnv(env);
    });
    afterAll(async () => { vi.unstubAllGlobals(); await harness?.close(); });

    it('uses the admitted requester, preserves access refusal, and seals only a bounded projection', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Analytics source', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id, kind: 'fixture',
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        const environment = await db.deploymentEnvironment.create({ data: {
            contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
            projectSourceId: source.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
            purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
        } });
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
        expect(JSON.parse(decryptString(['storage', 'dataViews', owner.id, id, 'result'],
            new Uint8Array(result.body.projectionCiphertext))))
            .toEqual({ totalEvents: 7, uniqueActors: null, buckets: [] });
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

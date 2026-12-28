import { createHash, randomBytes } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
    TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
    TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
    TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1,
    TELEMETRY_ANALYTICS_SCHEMAS_V1,
    TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1,
    TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1,
    TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
    TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1,
    databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { DATABASE_CAPTURE_PLUGIN } from '../manifest.js';
import { localCaptureBackground } from '../background.js';
import { createCaptureRuntime } from '../runtime.js';
import { startTelemetryCollector } from '../telemetry/collector.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('native analytics end-to-end activation journey', () => {
    it('blocks ingest/funnel while off, then activates on assignment push, ingests with pub_ key, and serves queries + deploy compare', async () => {
        const otlp = createCaptureSqliteFixture();
        const analyticsDb = createCaptureSqliteFixture();
        const signal = new AbortController().signal;
        const origin = 'https://app.acme.test';
        const bearer = 'private-collector-bearer';
        const funnelSteps = [
            { event: '$pageview', propertyFilter: { key: 'path', value: '/pricing' } },
            { event: 'signup_completed' },
        ];
        let eventsEnabled = false;
        let issuedKey: string | null = null;
        let analyticsDbOpened = 0;
        let admittedReads = 0;
        let fleetAddSettled = false;
        let notifyAssignmentsChanged: (() => void) | undefined;

        const now = Date.now();
        const deployAt = now - 60_000;
        const prevDeployAt = deployAt - 120_000;

        try {
            for (const migration of captureMigrations) await migration.up(otlp.db);
            const runtime = await createCaptureRuntime({
                database: otlp.db,
                normalizeStatement: createPostgresqlObservationNormalizer(),
                publish() {},
            });
            let analyticsMigrated = false;
            const daemonDb = {
                database: async (name: string) => {
                    if (name === 'analytics') {
                        analyticsDbOpened += 1;
                        if (!analyticsMigrated) {
                            analyticsMigrated = true;
                            for (const migration of localCaptureBackground.analyticsDatabaseDefinition.migrations) {
                                await migration.up(analyticsDb.db);
                            }
                        }
                        return analyticsDb.db;
                    }
                    return otlp.db;
                },
            };
            const storage = { daemon: daemonDb } as unknown as PluginServices['storage'];
            const store = localCaptureBackground.analyticsStore({ signal, services: { storage } });
            const collector = await startTelemetryCollector({
                port: 0,
                runtime,
                analytics: store,
                readAssignments: async () => [{
                    environmentId: 'env-prod',
                    tokenHash: sha256(bearer),
                    capabilities: { events: eventsEnabled },
                    ...(issuedKey ? { eventsPublicKeyHash: sha256(issuedKey), eventsAllowedOrigins: [origin] } : {}),
                }],
                subscribeAssignmentsChanged: (refresh) => {
                    notifyAssignmentsChanged = refresh;
                    return () => { notifyAssignmentsChanged = undefined; };
                },
            });
            const endpoint = collector.endpoint();
            if (!endpoint) throw new Error('Collector endpoint unavailable');

            const deploymentDatabases = {
                admitTelemetryClear: async ({ environmentId }: { environmentId: string }) => {
                    if (environmentId !== 'env-prod') throw new Error('Unexpected environment');
                },
                admitTelemetryRead: async (input: { serverId: string; environmentId: string }) => {
                    admittedReads += 1;
                    return {
                        environment: { ...input, revision: eventsEnabled ? 2 : 1 },
                        collectorMachineId: 'collector',
                        // The signed Home fact names the serving deployment even after Fleet Add.
                        servingDeploymentId: 'dep-v2',
                        capabilities: { metrics: false, appLlmCost: false, exceptions: false, events: eventsEnabled },
                        readProductAnalytics: async () => ({ eventsEnabled, funnel: { revision: 1, steps: funnelSteps } }),
                    };
                },
            } as unknown as PluginServices['deploymentDatabases'];

            const actions = {
                execute: async (id: string, input: { deploymentId?: string }) => {
                    if (id === 'deployments.receipts.list') {
                        return {
                            ok: true,
                            items: [
                                ...(fleetAddSettled ? [{
                                    id: 'dep-fleet-add', operation: 'deploy', state: 'succeeded', settledAtMs: deployAt + 30_000,
                                }] : []),
                                { id: 'dep-v2', operation: 'deploy', state: 'succeeded', settledAtMs: deployAt },
                                { id: 'dep-v1', operation: 'deploy', state: 'succeeded', settledAtMs: prevDeployAt },
                            ],
                            nextCursor: null,
                        };
                    }
                    if (id === 'deployments.receipts.get') {
                        return {
                            ok: true,
                            investigation: {
                                source: { kind: 'repository', projectSourceId: 'site-repository' },
                                sourceLabel: {
                                    kind: 'repository',
                                    sha: (input.deploymentId === 'dep-v1' ? '1' : '2').repeat(40),
                                },
                            },
                        };
                    }
                    throw new Error(`Unexpected host Action: ${id}`);
                },
            } as unknown as PluginServices['actions'];

            const plugin = await createPluginTestkit({
                manifest: DATABASE_CAPTURE_PLUGIN.manifest,
                module: DATABASE_CAPTURE_PLUGIN,
                services: { storage, deploymentDatabases, actions },
            });

            try {
                // 1. Fresh environment (events disabled): ingest returns 403 and funnel read fails with events_disabled
                const blockedIngest = await fetch(`${endpoint}/v1/analytics/events`, {
                    method: 'POST',
                    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
                    body: JSON.stringify({ events: [{ name: '$pageview', path: '/pricing', actorId: 'u0' }] }),
                });
                expect(blockedIngest.status).toBe(403);
                await expect(plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_FUNNEL_READ_ACTION_ID_V1), {
                    serverId: 'home', environmentId: 'env-prod', since: prevDeployAt, until: now + 10_000,
                })).rejects.toMatchObject({ code: 'events_disabled' });

                // 2. Enable events + issue pub_... key + push assignment to collector
                eventsEnabled = true;
                issuedKey = `pub_${randomBytes(16).toString('base64url')}`;
                notifyAssignmentsChanged?.();
                await collector.refresh();

                // 3. SDK sends events with the issued pub_ key (before-deploy window + after-deploy window)
                const beforeRes = await fetch(`${endpoint}/v1/analytics/events?key=${issuedKey}`, {
                    method: 'POST',
                    headers: { origin, 'content-type': 'text/plain' },
                    body: JSON.stringify({
                        events: [
                            { id: 'ev-b1', at: deployAt - 30_000, name: '$pageview', path: '/pricing', actorId: 'u1' },
                            { id: 'ev-b2', at: deployAt - 20_000, name: '$pageview', path: '/pricing', actorId: 'u2' },
                            { id: 'ev-b3', at: deployAt - 10_000, name: 'signup_completed', actorId: 'u1' },
                        ],
                    }),
                });
                expect(beforeRes.status).toBe(200);
                expect(await beforeRes.json()).toEqual({ accepted: 3 });

                // Native app event (no Origin header, valid pub_ key) in after-deploy window
                const afterRes = await fetch(`${endpoint}/v1/analytics/events?key=${issuedKey}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        events: [
                            { id: 'ev-a1', at: deployAt + 20_000, name: '$pageview', path: '/pricing', actorId: 'u3' },
                            { id: 'ev-a2', at: deployAt + 35_000, name: 'signup_completed', actorId: 'u3' },
                        ],
                    }),
                });
                expect(afterRes.status).toBe(200);
                expect(await afterRes.json()).toEqual({ accepted: 2 });
                expect(analyticsDbOpened).toBeGreaterThanOrEqual(1);

                // 4. Queries (trend, breakdown, funnel) return the ingested events
                const admittedBeforeOverview = admittedReads;
                const overview = TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.result.parse(await plugin.invokeAction(
                    databaseActionLocalIdV1(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1),
                    { serverId: 'home', environmentId: 'env-prod', since: deployAt, until: deployAt + 60_000, bucketMs: 60_000, limit: 10 },
                ));
                expect(admittedReads - admittedBeforeOverview).toBe(1);
                expect(overview).toMatchObject({
                    trend: { totalEvents: 2, uniqueActors: 1 },
                    previous: { totalEvents: 3, uniqueActors: 2 },
                    pageviews: { totalEvents: 1 },
                    previousPageviews: { totalEvents: 2, buckets: expect.arrayContaining([expect.objectContaining({
                        at: Math.floor((deployAt - 30_000) / 60_000) * 60_000,
                    })]) },
                    breakdowns: { path: { rows: [{ key: '/pricing', uniqueActors: 1 }] } },
                });

                const trend = await plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_EVENTS_TREND_ACTION_ID_V1), {
                    serverId: 'home', environmentId: 'env-prod', since: prevDeployAt, until: now + 10_000, bucketMs: 60_000,
                }) as { totalEvents: number; uniqueActors: number };
                expect(trend.totalEvents).toBe(5);
                expect(trend.uniqueActors).toBe(3);

                const breakdown = await plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1), {
                    serverId: 'home', environmentId: 'env-prod', since: prevDeployAt, until: now + 10_000,
                    dimension: { kind: 'event' }, limit: 10,
                }) as { rows: Array<{ key: string; events: number; uniqueActors: number | null }> };
                expect(breakdown.rows).toEqual([
                    { key: '$pageview', events: 3, uniqueActors: 3 },
                    { key: 'signup_completed', events: 2, uniqueActors: 2 },
                ]);

                const funnel = await plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_FUNNEL_READ_ACTION_ID_V1), {
                    serverId: 'home', environmentId: 'env-prod', since: prevDeployAt, until: now + 10_000,
                }) as { steps: Array<{ actors: number; conversionFromStart: number }> };
                expect(funnel.steps.map(step => step.actors)).toEqual([3, 2]);
                const readFunnelSeries = async (since: number, until: number) => TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.result.parse(
                    await plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_FUNNEL_READ_ACTION_ID_V1), {
                        serverId: 'home', environmentId: 'env-prod', since, until, comparisonBucketMs: 60_000,
                    }),
                );
                const priorFunnel = await readFunnelSeries(deployAt - 60_000, deployAt);
                expect(priorFunnel.conversionBuckets?.length).toBeGreaterThan(0);
                const currentFunnel = await readFunnelSeries(deployAt, deployAt + 60_000);
                expect(currentFunnel).toMatchObject({
                    previousConversionFromStart: 0.5,
                    previousConversionBuckets: priorFunnel.conversionBuckets,
                });

                // 5. Deploy comparison returns exact before/after product event & funnel conversion deltas
                const compare = await plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1), {
                    serverId: 'home', environmentId: 'env-prod',
                    windowMs: 45_000,
                    measure: { kind: 'product' },
                }, { surface: 'plugin' }) as {
                    status: string;
                    change?: number;
                    liveDeploymentId?: string;
                    previousDeploymentId?: string;
                    funnelConversion?: {
                        status: string;
                        change?: number;
                        after?: { measurements: { window: { since: number; until: number } } };
                    };
                };
                expect(compare.status).toBe('comparable');
                expect(compare.liveDeploymentId).toBe('dep-v2');
                expect(compare.previousDeploymentId).toBe('dep-v1');
                expect(compare.change).toBe(-1);
                expect(compare.funnelConversion?.status).toBe('comparable');
                // The equal-size windows are separated by a gap, and each actual funnel has a distinct latency.
                expect(compare.funnelConversion).toMatchObject({
                    before: { measurements: { window: { since: deployAt - 45_000, until: deployAt } } },
                    after: { measurements: { window: { since: expect.any(Number), until: expect.any(Number) } } },
                });
                const afterWindow = compare.funnelConversion?.after?.measurements.window;
                expect(afterWindow?.since).toBeGreaterThanOrEqual(deployAt + 15_000);
                expect(afterWindow!.until - afterWindow!.since).toBe(45_000);
                expect(compare).toMatchObject({ productDetails: {
                    repositoryComparison: { projectSourceId: 'site-repository', beforeSha: '1'.repeat(40), afterSha: '2'.repeat(40) },
                    medianSecondsToConvert: { before: 20, after: 15 },
                    funnel: [
                        { before: 1, after: 1, actors: { before: 2, after: 1 },
                            dropoffFromPrevious: { before: 0, after: 0 }, medianSecondsFromPrevious: { before: null, after: null } },
                        { before: 0.5, after: 1, actors: { before: 1, after: 1 },
                            dropoffFromPrevious: { before: 0.5, after: 0 }, medianSecondsFromPrevious: { before: 20, after: 15 } },
                    ],
                } });

                fleetAddSettled = true;
                const afterFleetAdd = await plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1), {
                    serverId: 'home', environmentId: 'env-prod',
                    windowMs: 60_000,
                    measure: { kind: 'product' },
                }, { surface: 'plugin' });
                expect(afterFleetAdd).toMatchObject({
                    status: 'comparable', liveDeploymentId: 'dep-v2', previousDeploymentId: 'dep-v1',
                    change: -1, funnelConversion: { status: 'comparable' },
                });

                const scope = { serverId: 'home', environmentId: 'env-prod' };
                const exportAction = databaseActionLocalIdV1(TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1);
                const deleteAction = databaseActionLocalIdV1(TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1);
                const exportInput = { ...scope, since: prevDeployAt, until: now + 10_000, limit: 10 };
                expect(await plugin.invokeAction(exportAction, exportInput)).toMatchObject({
                    format: 'json', events: expect.arrayContaining([expect.objectContaining({ actorId: 'u1' })]), hasMore: false,
                });
                expect(await plugin.invokeAction(deleteAction, { ...scope, actorId: 'u1' })).toMatchObject({ deleted: 2 });
                const exported = await plugin.invokeAction(exportAction, exportInput) as { events: { actorId: string }[] };
                expect(exported.events.map(event => event.actorId)).not.toContain('u1');
                expect(compare.funnelConversion?.change).toBeCloseTo(0.5);

                // The path is real in both windows but ranks outside the before side's bounded page.
                const priorAt = deployAt - 5_000;
                const currentAt = now - 5_000;
                const paths = Array.from({ length: 10 }, (_, index) => ({
                    id: `page-top-${index}`, at: priorAt, name: '$pageview', path: `/top-${index}`, actorId: `extra-${index}`,
                }));
                const coverage = await fetch(`${endpoint}/v1/analytics/events?key=${issuedKey}`, {
                    method: 'POST',
                    headers: { origin, 'content-type': 'text/plain' },
                    body: JSON.stringify({ events: [...paths,
                        { id: 'ranked-side-before', at: priorAt, name: '$pageview', path: '/z-rank', actorId: 'side-before' },
                        { id: 'ranked-side-after', at: currentAt, name: '$pageview', path: '/z-rank', actorId: 'side-after' },
                    ] }),
                });
                expect(coverage.status).toBe(200);
                expect(await coverage.json()).toEqual({ accepted: 12 });
                const truncated = await plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1), {
                    ...scope, windowMs: 30_000, measure: { kind: 'product' },
                }, { surface: 'plugin' });
                expect(truncated).toMatchObject({ status: 'comparable', productDetails: { pages: expect.arrayContaining([
                    { key: '/z-rank', before: null, after: 1, change: null },
                ]) } });

                const signups = Array.from({ length: 50 }, (_, index) => ({
                    id: `signup-${index}`, at: priorAt, name: 'sign_up',
                }));
                const current = Array.from({ length: 90 }, (_, index) => ({
                    id: `new-${index}`, at: currentAt, name: `event-${index % 10}`,
                }));
                await store.ingest('environment:env-prod', [...signups, ...current]);
                const breakdownReads = () => analyticsDb.statements.filter(sql => sql.includes('ORDER BY events DESC, key ASC, propertyType ASC')).length;
                const previousReads = breakdownReads();
                const lost = await plugin.invokeAction(databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1), {
                    ...scope, windowMs: 30_000, measure: { kind: 'product' },
                }, { surface: 'plugin' });
                expect.soft(lost).toMatchObject({
                    status: 'comparable', worsePercent: 100, worseEvent: { name: 'sign_up', changePercent: -100 },
                    productDetails: { events: expect.arrayContaining([{ key: 'sign_up', before: 50, after: 0, change: -1 }]) },
                });
                expect.soft(lost).toMatchObject({ change: expect.any(Number) });
                if (typeof lost === 'object' && lost !== null && 'change' in lost) expect.soft(lost.change).toBeGreaterThan(0);
                expect.soft(breakdownReads() - previousReads).toBe(11); // Five initial dimensions per window, then one more event page.

                // 6. The snippet a person pastes: two people open the site and go to a second page; Insights counts both.
                const visitsFrom = Date.now();
                const script = await (await fetch(`${endpoint}/v1/analytics/script.js`)).text();
                for (const userAgent of ['Mozilla/5.0 (Macintosh) Chrome/140.0', 'Mozilla/5.0 (Windows NT 10.0) Firefox/144.0']) {
                    const location = new URL('/welcome?utm_source=newsletter', origin);
                    const page: { happierAnalytics?: { flush(): Promise<void>; dispose(): void } } = {};
                    const history = { pushState(_state: unknown, _title: string, url: string) { location.href = new URL(url, origin).href; }, replaceState() {} };
                    runInNewContext(script, {
                        window: page, location, history, URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout,
                        document: Object.assign(new EventTarget(), {
                            visibilityState: 'visible',
                            currentScript: { src: `${endpoint}/v1/analytics/script.js`, getAttribute: (name: string) => name === 'data-key' ? issuedKey : null },
                        }),
                        // The browser adds where the page is and who is asking; everything else is the script's own request.
                        fetch: (target: string, init: RequestInit) => fetch(target, { ...init, headers: { ...init.headers, origin, 'user-agent': userAgent } }),
                    });
                    try {
                        history.pushState({}, '', '/docs');
                        await page.happierAnalytics!.flush();
                    } finally { page.happierAnalytics?.dispose(); }
                }
                const visits = TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.result.parse(await plugin.invokeAction(
                    databaseActionLocalIdV1(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1),
                    { ...scope, since: visitsFrom, until: Date.now() + 1, bucketMs: 60_000, limit: 10 },
                ));
                expect(visits).toMatchObject({
                    trend: { uniqueActors: 2 }, pageviews: { totalEvents: 4 },
                    breakdowns: { path: { rows: expect.arrayContaining([
                        expect.objectContaining({ key: '/welcome', events: 2, uniqueActors: 2 }),
                        expect.objectContaining({ key: '/docs', events: 2, uniqueActors: 2 }),
                    ]) } },
                });
            } finally {
                await collector.stop();
            }
        } finally {
            analyticsDb.close();
            otlp.close();
        }
    });
});

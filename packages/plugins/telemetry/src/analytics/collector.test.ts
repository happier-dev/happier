import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DatabaseCaptureStatusResultV1Schema } from '@happier-dev/database-protocol';
import { ANALYTICS_INGEST_LIMITS_V1, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { createAnalyticsClient, createDeploymentVersions, type AnalyticsClient } from '@happier-dev/analytics';
import { createCaptureSelectedSourceReaders } from '../actions.js';
import { createCaptureBackgroundOwner } from '../background.js';
import { createCaptureRuntime } from '../runtime.js';
import { startTelemetryCollector } from '../telemetry/collector.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import type { AnalyticsStore } from './types.js';
import { createAnalyticsIngressBudget } from './ingressBudget.js';

async function withCollector(run: (fixture: {
    endpoint: string;
    otlp: ReturnType<typeof createCaptureSqliteFixture>;
    analytics: ReturnType<typeof createCaptureSqliteFixture>;
    store: AnalyticsStore;
    changed: string[];
    disableEvents(): Promise<void>;
    unassign(): Promise<void>;
    clearOrigins(): Promise<void>;
    setAnalyticsQuotaFull(full: boolean): void;
    captureStatus(analyticsDeferred?: boolean): Promise<unknown>;
}) => Promise<void>) {
    const otlp = createCaptureSqliteFixture();
    const analytics = createCaptureSqliteFixture();
    const owner = createCaptureBackgroundOwner();
    const signal = new AbortController().signal;
    let eventsEnabled = true;
    let assigned = true;
    let allowedOrigins = [origin];
    let quotaFull = false;
    let deferAnalytics = false;
    let analyticsInitialized = false;
    const hash = (token: string) => createHash('sha256').update(token).digest('hex');
    const changed: string[] = [];
    const unsubscribe = owner.subscribe(['environment:shop'], () => changed.push('shop'), { kinds: ['analytics'] });
    try {
        for (const migration of captureMigrations) await migration.up(otlp.db);
        const runtime = await createCaptureRuntime({ database: otlp.db,
            normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
        const context: Parameters<typeof owner.analyticsStore>[0] = { signal, services: { storage: { daemon: { database: async () => {
            if (deferAnalytics) throw new PluginError({ code: 'daemon_database_quota_exceeded' });
            if (!analyticsInitialized) {
                for (const migration of owner.analyticsDatabaseDefinition.migrations) await migration.up(analytics.db);
                analyticsInitialized = true;
            }
            return { ...analytics.db, transaction(operation) {
                if (quotaFull) return Promise.reject(new PluginError({ code: 'daemon_database_quota_exceeded' }));
                return analytics.db.transaction(operation);
            } };
        } } } } };
        const store = owner.analyticsStore(context);
        await store.ingest('environment:withdrawn', [{ id: 'old', at: 1, name: 'buy' }]);
        const collector = await startTelemetryCollector({ port: 0, runtime, analytics: store,
            readAssignments: async () => [
                ...(assigned ? [{ environmentId: 'shop', tokenHash: hash('private-bearer'), capabilities: { events: eventsEnabled },
                    eventsPublicKeyHash: hash(key), eventsAllowedOrigins: allowedOrigins }] : []),
                { environmentId: 'other', tokenHash: null, capabilities: { events: true },
                    eventsPublicKeyHash: hash('pub_other'), eventsAllowedOrigins: [otherOrigin] },
            ],
            subscribeAssignmentsChanged: () => () => {},
        });
        try {
            const endpoint = collector.endpoint();
            if (!endpoint) throw new Error('Collector did not start');
            const source = { kind: 'environment', serverId: 'home', environmentId: 'shop' } as const;
            await run({ endpoint, otlp, analytics, store, changed, async unassign() { assigned = false; await collector.refresh(); },
                async clearOrigins() { allowedOrigins = []; await collector.refresh(); }, setAnalyticsQuotaFull: full => { quotaFull = full; },
                async captureStatus(analyticsDeferred = false) {
                    deferAnalytics = analyticsDeferred;
                    try {
                        const reads = createCaptureSelectedSourceReaders({
                            source, partition: 'environment:shop', runtime, analytics: owner.analyticsStore(context), capabilities: { events: true },
                        });
                        return DatabaseCaptureStatusResultV1Schema.parse(await reads.captureStatus({ source }));
                    } finally { deferAnalytics = false; }
                }, disableEvents: async () => {
                eventsEnabled = false;
                await collector.refresh();
            } });
        } finally { await collector.stop(); }
    } finally { unsubscribe(); analytics.close(); otlp.close(); }
}

const origin = 'https://shop.example';
const otherOrigin = 'https://other.example';
const key = 'pub_shop';
const jsonHeaders = { authorization: 'Bearer private-bearer', 'content-type': 'application/json' };

it('reads SDK flag displays by version and forgets the linked anonymous display', async () => {
    await withCollector(async ({ endpoint, store }) => {
        const partition = 'environment:shop';
        const since = Date.now();
        const responses: number[] = [];
        async function visit(version: string, visitorId: string | undefined, consent: 'allowed' | 'refused',
            outcome?: 'shown' | 'couldnt_show', signedIn = false) {
            const sdk = createAnalyticsClient({
                url: `${endpoint}/v1/analytics/events?key=${key}`, key, flushOnPageHide: false,
                readVersionContext: () => versions.readVersionContext(),
                fetch: async (target, init) => {
                    const headers = new Headers(init?.headers);
                    headers.set('origin', origin);
                    headers.set('user-agent', 'Mozilla/5.0');
                    const response = await fetch(target, { ...init, headers });
                    responses.push(response.status);
                    return response;
                },
            });
            const versions = createDeploymentVersions({
                endpoint: 'https://shop.example/versions/answer', analytics: sdk,
                fetch: async () => Response.json({
                    ...(visitorId ? { visitorId } : {}),
                    versions: [{ key: 'checkout', versionId: version, revision: 4, value: { kind: 'text', text: version } }],
                }),
            });
            try {
                await versions.load({ path: '/checkout', consent });
                expect(versions.variant('checkout')).toBe(version);
                if (outcome) {
                    versions.reportOutcome('checkout', outcome);
                    if (outcome === 'shown') versions.reportOutcome('checkout', outcome);
                }
                if (signedIn) sdk.identify('shopper');
                if (version === 'good') sdk.capture('buy');
                await sdk.flush();
            } finally { sdk.dispose(); }
        }
        const read = () => {
            const cutoff = Date.now() + 1;
            return store.queryVersionComparison({
                partition, flag: { key: 'checkout', firstRevision: 4, lastRevision: 4 },
                readAt: cutoff, enrollmentStartsAt: since, enrollmentEndsAt: cutoff, evidenceEndsAt: cutoff,
                versions: [{ version: 'good' }, { version: 'bad' }],
                goal: { id: 'buy', kind: 'rate', direction: 'higher', unit: 'share', step: { event: 'buy' }, windowMs: 1_000 },
                furtherGoals: [], limits: [], gaps: [],
            });
        };
        await visit('good', 'buyer', 'allowed', 'shown', true);
        await visit('bad', 'non-buyer', 'allowed', 'shown');
        await visit('bad', 'failed', 'allowed', 'couldnt_show');
        await visit('good', 'asked-only', 'allowed');
        const beforeRefusal = responses.length;
        await visit('bad', undefined, 'refused', 'shown');
        expect(responses).toHaveLength(beforeRefusal);
        await visit('bad', undefined, 'allowed', 'shown'); // The Only us answer carries no visitor ID.
        expect(responses).toHaveLength(beforeRefusal);
        expect(responses.length).toBeGreaterThan(0);
        expect(responses).toEqual(responses.map(() => 200));
        expect(await read()).toMatchObject({
            versions: [{ displayed: 1, couldntShow: 0 }, { displayed: 1, couldntShow: 1 }],
            goals: [{ versions: [{ n: 1, value: 1 }, { n: 1, value: 0 }] }],
        });
        expect((await store.deleteActor(partition, 'shopper')).deleted).toBeGreaterThan(2);
        expect(await read()).toMatchObject({ versions: [{ displayed: 0 }, { displayed: 1, couldntShow: 1 }] });
    });
});

it('counts a campaign landing and same-path SPA pageview as one referral entry', async () => {
    await withCollector(async ({ endpoint, analytics, store }) => {
        const post = (ua: string, events: unknown[]) => fetch(`${endpoint}/v1/analytics/events?key=${key}`, {
            method: 'POST', headers: { origin, 'content-type': 'text/plain', 'user-agent': ua },
            body: JSON.stringify({ events }),
        });
        const referrer = 'https://chatgpt.com/private-referral?token=private-referral';
        const path = '/first?utm_source=url&utm_medium=social&utm_campaign=launch&utm_content=hero&utm_term=docs&token=private-query#private-fragment';
        const since = Date.now();
        expect((await post('Mozilla/5.0 (Android) SamsungBrowser/26.1 Chrome/130 Mobile private-UA', [
            { id: 'entry', name: '$pageview', path, referrer, utm_source: 'explicit' },
            { id: 'spa', name: '$pageview', path, referrer, utm_source: 'explicit',
                properties: { navigationType: 'spa', utm_content: 'hero', step: 'checkout' } },
        ])).status).toBe(200);
        expect(await store.queryReferralChannels({ partition: 'environment:shop', since, until: Date.now() + 1 }))
            .toEqual({ rows: [{ channel: 'social_referrals', entries: 1 }] });
        expect((await post('Mozilla/5.0 Chrome/130 Googlebot/2.1 private-UA', [
            { id: 'bot', name: '$pageview', path: '/bot' },
            { id: 'bot-event', name: 'signup_completed' },
        ])).status).toBe(200);
        const rows = await analytics.db.query("SELECT * FROM analyticsEvents WHERE partition = 'environment:shop' ORDER BY id");
        expect(rows).toMatchObject([
            { id: 'entry', path: '/first', referrer: 'chatgpt.com', utm_source: 'explicit', utm_medium: 'social',
                utm_campaign: 'launch', browser: 'Samsung Internet',
                properties: JSON.stringify({ utm_content: 'hero', utm_term: 'docs', browserVersion: '26.1' }) },
            { id: 'spa', path: '/first', referrer: null, utm_source: null, utm_medium: null, utm_campaign: null },
        ]);
        expect(rows[1]).toMatchObject({
            properties: JSON.stringify({ navigationType: 'spa', step: 'checkout', browserVersion: '26.1' }),
        });
        expect(JSON.stringify(rows)).not.toContain('private-');
    });
});

it('preserves public campaign labels and drops sensitive attribution before storage', async () => {
    await withCollector(async ({ endpoint, analytics }) => {
        const path = (parameters: Record<string, string>) => `/landing?${new URLSearchParams(parameters)}`;
        const email = 'person@example.test';
        const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
        const secretUrl = 'https://user:pass@example.test/?token=private';
        const hex = '0123456789abcdef0123456789abcdef';
        const base64 = 'azE6YjI3Y0Q4ZTVGOUcxMkgyMWk3TFE3';
        const maxLabel = `${'launch '.repeat(18)}v1`;
        const response = await fetch(`${endpoint}/v1/analytics/events`, {
            method: 'POST', headers: jsonHeaders,
            body: JSON.stringify({ events: [
                { id: 'public', name: '$pageview', referrer: 'LinkedIn.COM',
                    path: path({ utm_source: 'linkedin', utm_medium: 'social', utm_campaign: 'launch-1-43', utm_content: 'hero' }),
                    properties: { utm_term: maxLabel } },
                { id: 'query', name: '$pageview', referrer: 'https://user:pass@LinkedIn.COM/private?token=private#secret',
                    path: path({ utm_source: email, utm_medium: jwt, utm_campaign: 'x'.repeat(129),
                        utm_content: secretUrl, utm_term: hex }) },
                { id: 'explicit', name: '$pageview', utm_source: email, utm_medium: 'Bearer test-token', utm_campaign: base64,
                    path: path({ utm_source: 'linkedin', utm_content: 'hero' }),
                    properties: { utm_content: email, utm_term: secretUrl, utm_campaign: base64, placement: 'header' } },
                { id: 'custom', name: 'buy', referrer: 'https://LinkedIn.COM/private?token=private', utm_source: hex,
                    properties: { utm_medium: jwt, utm_campaign: 'launch-1-43', utm_term: email } },
            ] }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ accepted: 4 });
        const rows = await analytics.db.query<{ properties: string | null }>(
            'SELECT id, path, referrer, utm_source, utm_medium, utm_campaign, properties FROM analyticsEvents WHERE partition = ? ORDER BY id',
            ['environment:shop'],
        );
        expect(rows.map(row => ({ ...row, properties: row.properties === null ? null : JSON.parse(row.properties) }))).toEqual([
            { id: 'custom', path: null, referrer: 'linkedin.com', utm_source: null, utm_medium: null, utm_campaign: null,
                properties: { utm_campaign: 'launch-1-43' } },
            { id: 'explicit', path: '/landing', referrer: null, utm_source: 'linkedin', utm_medium: null, utm_campaign: null,
                properties: { placement: 'header', utm_content: 'hero' } },
            { id: 'public', path: '/landing', referrer: 'linkedin.com', utm_source: 'linkedin', utm_medium: 'social', utm_campaign: 'launch-1-43',
                properties: { utm_term: maxLabel, utm_content: 'hero' } },
            { id: 'query', path: '/landing', referrer: 'linkedin.com', utm_source: null, utm_medium: null, utm_campaign: null, properties: null },
        ]);
    });
});

it('retains the independent publication key on entry and attributes the selected goal through the collector', async () => {
    await withCollector(async ({ endpoint, analytics, store }) => {
        const since = Date.now() - 10;
        const landing = (id: string, key: string, actorId: string) => ({ id, actorId, at: since, name: '$pageview',
            path: `/landing?utm_medium=social&utm_campaign=launch&happier_post=${key}` });
        const response = await fetch(`${endpoint}/v1/analytics/events`, {
            method: 'POST', headers: jsonHeaders, body: JSON.stringify({ events: [
                landing('landing-x', 'target-x', 'first'), landing('landing-linkedin', 'target-linkedin', 'second'),
                { id: 'later-page', actorId: 'first', at: since + 1, name: '$pageview',
                    path: '/landing?happier_post=wrong-target', properties: { navigationType: 'spa' } },
                { id: 'purchase', actorId: 'first', at: since + 2, name: 'subscription', properties: { happier_post: 'wrong-target' } },
            ] }),
        });
        expect(response.status).toBe(200);
        const until = since + 5;
        expect(await store.queryReferralChannels({ partition: 'environment:shop', since, until,
            attribution: { postKeys: ['target-linkedin', 'target-x', 'wrong-target'], goalEvents: ['subscription'] },
        })).toEqual({ rows: [{ channel: 'social_referrals', entries: 2 }], attribution: {
            since, until, observedEntries: 3, lastEntryAt: since + 1, posts: [
                { postKey: 'target-linkedin', siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: 0 }] },
                { postKey: 'target-x', siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: 1 }] },
                { postKey: 'wrong-target', siteClicks: 0, cohortLandings: 0, goals: [{ event: 'subscription', count: 0 }] },
            ],
        } });
        const statementsBefore = analytics.statements.length;
        {
            const { attribution } = TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels.input.parse({
                serverId: 'home', environmentId: 'shop', since, until, attribution: { goalEvents: ['subscription'] },
            });
            expect(await store.queryReferralChannels({ partition: 'environment:shop', since, until, attribution })).toEqual({
                rows: [{ channel: 'social_referrals', entries: 2 }], attribution: {
                    since, until, observedEntries: 3, lastEntryAt: since + 1, posts: [
                        { postKey: 'target-linkedin', siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: 0 }] },
                        { postKey: 'target-x', siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: 1 }] },
                    ],
                },
            });
            expect(analytics.statements.length - statementsBefore).toBe(1);
        }
    });
});

it('admits typed web vital samples through the existing privacy boundary', async () => {
    await withCollector(async ({ endpoint, analytics }) => {
        const sample = { id: 'vital', name: '$web_vital', path: '/checkout?secret=value',
            properties: { metric: 'CLS', value: 0.125, rating: 'needs-improvement', device: 'mobile',
                deploymentId: 'deploy-1', navigationType: 'navigate' } };
        const post = (events: unknown[], privacy: Record<string, string> = {}) => fetch(`${endpoint}/v1/analytics/events?key=${key}`, {
            method: 'POST', headers: { origin, 'content-type': 'text/plain', ...privacy },
            body: JSON.stringify({ events }),
        });
        expect(await (await post([sample], { 'sec-gpc': '1' })).json()).toMatchObject({ accepted: 0 });
        expect((await post([{ ...sample, properties: { ...sample.properties, value: '0.125' } }])).status).toBe(400);
        expect(await (await post([sample])).json()).toEqual({ accepted: 1 });
        expect(await (await post([sample])).json()).toEqual({ accepted: 0 });
        expect(await analytics.db.query("SELECT path, device FROM analyticsEvents WHERE id = 'vital'"))
            .toEqual([{ path: '/checkout', device: 'mobile' }]);
    });
});

function nativePost(endpoint: string, events: unknown[]) {
    return fetch(`${endpoint}/v1/analytics/events`, { method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${key}` },
        body: JSON.stringify({ events }) });
}

it('admits browser, native and server events only through their assigned analytics partition', async () => {
    await withCollector(async ({ endpoint, otlp, analytics, changed, disableEvents }) => {
        const url = `${endpoint}/v1/analytics/events`;
        const preflight = await fetch(url, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
        const beacon = (origin: string) => fetch(`${url}?key=${key}`, { method: 'POST',
            headers: { origin, 'content-type': 'text/plain;charset=UTF-8', 'user-agent': 'Mozilla/5.0 (Android) Chrome/130 Mobile' },
            body: JSON.stringify({ events: [{ id: 'beacon', name: '$pageview', path: '/first?private=1' }] }) });
        expect((await beacon(otherOrigin)).status).toBe(403);
        expect((await beacon('')).status).toBe(403);
        expect((await beacon('null')).status).toBe(403);
        const sent = await beacon(origin);
        expect(sent.status).toBe(200);
        expect(sent.headers.get('access-control-allow-origin')).toBe(origin);
        expect(await sent.json()).toEqual({ accepted: 1 });
        const bearer = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer private-bearer', 'content-type': 'application/json' },
            body: JSON.stringify({ events: [{ id: 'server', name: 'buy' }] }) });
        expect(await bearer.json()).toEqual({ accepted: 1 });
        const native = await nativePost(endpoint, [{ id: 'native', name: '$screen', path: '/home#private',
            properties: { platform: 'ios', os: 'iOS', appVersion: '1.2.3' } }]);
        expect(native.status).toBe(200);
        expect(native.headers.get('access-control-allow-origin')).toBeNull();
        expect(await native.json()).toEqual({ accepted: 1 });
        expect((await fetch(url, { method: 'POST', headers: { ...jsonHeaders, origin: 'https://elsewhere.example' },
            body: JSON.stringify({ events: [{ name: 'buy' }] }) })).status).toBe(403);
        expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
        for (const signal of ['traces', 'logs', 'metrics']) {
            expect((await fetch(`${endpoint}/v1/${signal}`, { method: 'POST',
                headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
        }
        expect(await otlp.db.query('SELECT id FROM captureSummaries')).toEqual([]);
        expect(await analytics.db.query("SELECT id, path, actorId, device, browser, os, serviceVersion, properties FROM analyticsEvents WHERE partition = 'environment:shop' ORDER BY id")).toEqual([
            { id: 'beacon', path: '/first', actorId: expect.stringMatching(/^[a-f0-9]{64}$/), device: 'mobile', browser: 'Chrome', os: 'Android', serviceVersion: null,
                properties: JSON.stringify({ browserVersion: '130' }) },
            { id: 'native', path: '/home', actorId: null, device: 'mobile', browser: null, os: 'iOS', serviceVersion: '1.2.3',
                properties: JSON.stringify({ platform: 'ios', os: 'iOS', appVersion: '1.2.3' }) },
            { id: 'server', path: null, actorId: null, device: null, browser: null, os: null, serviceVersion: null, properties: null },
        ]);
        expect(changed).toEqual(['shop', 'shop', 'shop']);
        await disableEvents();
        expect((await beacon(origin)).status).toBe(403);
        expect((await nativePost(endpoint, [{ name: 'buy' }])).status).toBe(401);
        expect((await fetch(url, { method: 'POST', headers: { authorization: 'Bearer private-bearer', 'content-type': 'application/json' },
            body: JSON.stringify({ events: [{ name: 'buy' }] }) })).status).toBe(403);
        expect(changed).toEqual(['shop', 'shop', 'shop']);
    });
});

it('commits OTLP traces while a product event burst is held and when analytics storage is full', async () => {
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '1002');
    try {
    await withCollector(async ({ endpoint, analytics, setAnalyticsQuotaFull, captureStatus }) => {
        const trace = (id: number, signal?: AbortSignal) => fetch(`${endpoint}/v1/traces`, {
            method: 'POST', headers: jsonHeaders, signal, body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{
                traceId: '1234567890abcdef1234567890abcdef', spanId: String(id).padStart(16, '0'), kind: 3,
                name: 'database', startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000001000000',
                attributes: [{ key: 'db.statement', value: { stringValue: 'SELECT 1' } }],
            }] }] }] }),
        });
        const baseline = await trace(1);
        expect(baseline.status).toBe(200);
        expect(await baseline.json()).toEqual({});

        const hold = analytics.holdNextCommit();
        const burst = Promise.all(Array.from({ length: 10 }, (_, batch) => nativePost(endpoint,
            Array.from({ length: 100 }, (_, index) => ({ id: `${batch}-${index}`, name: 'buy' })),
        )));
        try {
            await hold.entered;
            const start = performance.now();
            const duringBurst = await trace(2, AbortSignal.timeout(1000));
            const burstTraceMs = performance.now() - start;
            expect(duringBurst.status).toBe(200);
            expect(await duringBurst.json()).toEqual({});
            console.info(`OTLP trace response with analytics commit held: ${burstTraceMs.toFixed(2)} ms`);
        } finally {
            hold.release();
            for (const response of await burst) {
                expect(response.status).toBe(200);
                expect(await response.json()).toEqual({ accepted: 100 });
            }
        }

        setAnalyticsQuotaFull(true);
        const start = performance.now();
        const [full, afterQuota] = await Promise.all([nativePost(endpoint, [{ name: 'buy' }]), trace(3, AbortSignal.timeout(1000))]);
        expect(full.status).toBe(507);
        expect(afterQuota.status).toBe(200);
        expect(await afterQuota.json()).toEqual({});
        const gap = { reason: 'daemon_database_quota_exceeded', lostObservations: 1 };
        expect.soft(await captureStatus()).toMatchObject({ ok: true, storageFull: true, coverage: gap });
        await expect.soft(captureStatus(true)).resolves.toMatchObject({
            ok: true, storageFull: true, coverage: gap, capabilityLastSampleAt: { events: null },
        });
        expect((await trace(4)).status).toBe(200);
        expect.soft(await captureStatus()).toMatchObject({ ok: true, storageFull: true, coverage: gap });
        setAnalyticsQuotaFull(false);
        expect((await nativePost(endpoint, [{ name: 'buy' }])).status).toBe(200);
        const recovered = await captureStatus();
        expect.soft(recovered).not.toHaveProperty('storageFull');
        expect.soft(recovered).toMatchObject({ ok: true, coverage: gap });
        console.info(`Concurrent analytics quota refusal and OTLP trace responses: ${(performance.now() - start).toFixed(2)} ms`);
    });
    } finally { vi.unstubAllEnvs(); }
});

it('clears withdrawn analytics partitions while preserving the assigned neighbor', async () => {
    await withCollector(async ({ endpoint, analytics, store, unassign }) => {
        await store.ingest('environment:other', [{ id: 'neighbor', name: 'buy', at: 1 }]);
        const post = () => fetch(`${endpoint}/v1/analytics/events?key=${key}`, {
            method: 'POST', headers: { origin, 'content-type': 'text/plain' },
            body: JSON.stringify({ events: [{ id: 'withdraw', name: 'buy' }] }),
        });
        expect((await post()).status).toBe(200);
        await unassign();
        expect.soft((await post()).status).toBe(403);
        expect(await analytics.db.query('SELECT id FROM analyticsEvents ORDER BY id')).toEqual([{ id: 'neighbor' }]);
    });
});

it('counts two exact HTTP deliveries of an idempotency-keyed batch only once', async () => {
    await withCollector(async ({ endpoint, analytics }) => {
        const post = () => fetch(`${endpoint}/v1/analytics/events`, {
            method: 'POST', headers: { ...jsonHeaders, 'idempotency-key': 'batch-1' },
            body: JSON.stringify({ events: [{ name: 'buy' }] }),
        });
        expect(await (await post()).json()).toEqual({ accepted: 1 });
        expect(await (await post()).json()).toEqual({ accepted: 0 });
        expect(await analytics.db.query("SELECT COUNT(*) AS count FROM analyticsEvents WHERE partition = 'environment:shop'"))
            .toEqual([{ count: 1 }]);
    });
});

it.each(['dnt', 'sec-gpc'])('skips ingestion for %s without writing events', async header => {
    await withCollector(async ({ endpoint, analytics }) => {
        const response = await fetch(`${endpoint}/v1/analytics/events`, {
            method: 'POST', headers: { ...jsonHeaders, [header]: '1' },
            body: JSON.stringify({ events: [{ id: 'private', name: 'buy' }] }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true, accepted: 0, skipped: 'dnt' });
        expect(await analytics.db.query("SELECT id FROM analyticsEvents WHERE partition = 'environment:shop'")).toEqual([]);
    });
});

it('allows product traffic across more than a GiB of decoded ingress without an explicit monthly byte allowance', () => {
    const now = Date.UTC(2026, 11, 6);
    const budget = createAnalyticsIngressBudget({});
    const bodyBytes = 256 * 1024;
    for (let batch = 0; batch <= 1024 ** 3 / bodyBytes; batch++) {
        expect(budget.consume('environment:shop', 1, bodyBytes, now + batch * 1_000)).toBeUndefined();
    }
});

it('allows more than a million events on an unmanaged collector without an operator quota', () => {
    const now = Date.UTC(2026, 11, 6);
    const budget = createAnalyticsIngressBudget({});
    const events = ANALYTICS_INGEST_LIMITS_V1.batchEvents;
    for (let batch = 0; batch <= 1_000_000 / events; batch++) {
        if (budget.consume('environment:shop', events, events, now + batch * 1_000)) {
            expect.fail(`Unmanaged ingest refused batch ${batch}`);
        }
    }
});

it('keeps every event of a busy site that one CPU core can store', () => {
    const now = Date.UTC(2026, 11, 6);
    const budget = createAnalyticsIngressBudget({});
    for (let event = 0; event < 300 * 60; event++) {
        if (budget.consume('environment:shop', 1, 1, now + Math.floor(event / 300) * 1_000)) expect.fail(`Refused event ${event}`);
    }
});

it('keeps 60 new Origin-less IPs independently tracked in another Environment during sustained IP churn', () => {
    const budget = createAnalyticsIngressBudget({});
    const now = Date.UTC(2026, 11, 6);
    const batch = ANALYTICS_INGEST_LIMITS_V1.batchEvents;
    const flood = (events: number, at: number) => {
        for (let ip = 0; ip < 10_000; ip++) {
            budget.consume('environment:busy', events, 1, at, { publicNoOriginIp: `busy-${ip}` });
        }
    };

    flood(batch, now);
    let accepted = 0;
    for (let second = 1; second <= 60; second++) {
        const at = now + second * 1_000;
        if (second % 9 === 0) flood(batch - 10, at);
        const consume = () => budget.consume('environment:other', batch, 1, at, { publicNoOriginIp: `other-${second}` });
        if (!consume()) {
            accepted++;
            expect(consume()).toMatchObject({ code: 'rate_limited', retryAfter: 10 });
        }
    }
    expect(accepted).toBe(60);
});

it('reclaims only refilled Origin-less balances on UTC rollover', () => {
    const budget = createAnalyticsIngressBudget({
        HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_EVENTS_PER_SECOND: '1',
        HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST: '1',
    });
    const rollover = Date.UTC(2027, 0, 1);
    const consume = (partition: string, ip: string, now: number) => budget.consume(partition, 1, 1, now, { publicNoOriginIp: ip });
    expect(consume('environment:former', '198.51.100.1', rollover - 2000)).toBeUndefined();
    expect(consume('environment:current', '198.51.100.2', rollover - 2000)).toBeUndefined();
    expect(consume('environment:current', '198.51.100.3', rollover - 500)).toBeUndefined();

    // Observe the actual discarded entries and the emptied Environment without replacing Map behavior.
    const deletions = vi.spyOn(Map.prototype, 'delete');
    try {
        expect(budget.consume('environment:current', 1, 1, rollover)).toBeUndefined();
        const removed = deletions.mock.calls.map(([key]) => key).filter(key =>
            typeof key === 'string' && (key.startsWith('198.51.100.') || key === 'environment:former'));
        expect(removed).toEqual(['198.51.100.1', 'environment:former', '198.51.100.2']);
    } finally { deletions.mockRestore(); }
    expect(consume('environment:current', '198.51.100.3', rollover)).toMatchObject({ code: 'rate_limited' });
    expect(consume('environment:current', '198.51.100.2', rollover)).toBeUndefined();
});

it('admits overflow IPs without refunding spent IP balances, including across UTC rollover', () => {
    const budget = createAnalyticsIngressBudget({
        HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST: '10010',
        HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_EVENTS_PER_SECOND: '1',
        HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST: '1',
    });
    const now = Date.UTC(2026, 11, 31, 23, 59, 59, 500);
    const consume = (key: string, at = now) => budget.consume('environment:shop', 1, 1, at, { publicNoOriginIp: key });
    for (let key = 0; key < 10_000; key++) {
        if (consume(String(key))) expect.fail(`A fresh bucket was refused before capacity at ${key}`);
    }
    expect.soft(consume('new')).toBeUndefined();
    expect(consume('0')).toMatchObject({ code: 'rate_limited', retryAfter: 1 });
    for (let request = 0; request < 9; request++) {
        expect(consume('new')).toBeUndefined();
    }
    expect(consume('new')).toMatchObject({ code: 'rate_limited', retryAfter: 1 });
    expect.soft(consume('new', now + 999)).toBeUndefined();
    expect(consume('0', now + 999)).toMatchObject({ code: 'rate_limited', retryAfter: 1 });
    expect(consume('new', now + 1_000)).toBeUndefined();
    expect(consume('new', now + 1_000)).toMatchObject({ code: 'rate_limited', retryAfter: 1 });
});

it.each([
    ['batch count', { events: Array.from({ length: 101 }, () => ({ name: 'buy' })) }, 400, 'invalid_batch'],
    ['event bytes', { events: [{ name: 'buy', utm_source: 'é'.repeat(7680) }] }, 413, 'event_too_large'],
    ['request bytes', { events: [] , padding: 'x'.repeat(256 * 1024) }, 413, 'request_too_large'],
    ...Object.entries({ name: 128, path: 1024, referrer: 1024, actorId: 128, serviceName: 128, serviceVersion: 128 })
        .map(([field, max]) => [field, { events: [{ name: 'buy', [field]: 'x'.repeat(max + 1) }] }, 400, 'invalid_batch'] as const),
    ['property key', { events: [{ name: 'buy', properties: { ['x'.repeat(65)]: true } }] }, 400, 'invalid_batch'],
    ['property value', { events: [{ name: 'buy', properties: { x: 'x'.repeat(513) } }] }, 400, 'invalid_batch'],
    ['property count', { events: [{ name: 'buy', properties: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i, true])) }] }, 400, 'invalid_batch'],
    ['property bytes', { events: [{ name: 'buy', properties: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, 'x'.repeat(512)])) }] }, 413, 'properties_too_large'],
] as const)('rejects %s at the HTTP boundary', async (_label, payload, status, code) => {
    await withCollector(async ({ endpoint, analytics }) => {
        const response = await fetch(`${endpoint}/v1/analytics/events`, {
            method: 'POST', headers: jsonHeaders, body: JSON.stringify(payload),
        });
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({ ok: false, code });
        expect(await analytics.db.query("SELECT id FROM analyticsEvents WHERE partition = 'environment:shop'")).toEqual([]);
    });
});

it('accepts 100 events and values at the ingress limits', async () => {
    await withCollector(async ({ endpoint }) => {
        const event = { name: 'x'.repeat(128), path: 'x'.repeat(1024), referrer: 'x'.repeat(1024),
            actorId: 'x'.repeat(128), serviceName: 'x'.repeat(128), serviceVersion: 'x'.repeat(128),
            properties: Object.fromEntries([['x'.repeat(64), 'x'.repeat(512)],
                ...Array.from({ length: 31 }, (_, i) => [String(i), true])]) };
        const sizedEvent = (field: 'utm_campaign' | 'properties', base: Record<string, unknown>, target: number) => {
            const remaining = target - Buffer.byteLength(JSON.stringify(base));
            return { name: 'buy', [field]: field === 'properties'
                ? { ...(base.properties as Record<string, string>), last: 'x'.repeat(remaining) }
                : 'x'.repeat(remaining) };
        };
        const maxEvent = sizedEvent('utm_campaign', { name: 'buy', utm_campaign: '' }, 15 * 1024);
        const properties = Object.fromEntries([...Array.from({ length: 7 }, (_, i) => [String(i), 'x'.repeat(512)]), ['last', '']]);
        const maxProperties = sizedEvent('properties', { properties }, 4 * 1024 + Buffer.byteLength('{"properties":}'));
        const events = [event, ...Array.from({ length: 15 }, () => maxEvent), maxProperties,
            ...Array.from({ length: 83 }, () => ({ name: 'buy' }))];
        const batch = JSON.stringify({ events });
        expect(await (await fetch(`${endpoint}/v1/analytics/events`, {
            method: 'POST', headers: jsonHeaders, body: batch.padEnd(256 * 1024, ' '),
        })).json()).toEqual({ accepted: 100 });
    });
});

it.each([
    ['HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST', 'rate_limited'],
    ['HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_EVENTS', 'monthly_quota_exceeded'],
    ['HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_BYTES', 'monthly_quota_exceeded'],
] as const)('enforces %s per partition', async (setting, code) => {
    const body = JSON.stringify({ events: [{ name: 'buy' }] });
    vi.stubEnv(setting, setting.endsWith('BYTES') ? String(Buffer.byteLength(body)) : '1');
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND', '1');
    try {
        await withCollector(async ({ endpoint }) => {
            const post = (key = 'private-bearer') => fetch(`${endpoint}/v1/analytics/events`, {
                method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${key}` }, body,
            });
            expect((await post()).status).toBe(200);
            const denied = await post();
            expect(denied.status).toBe(429);
            expect(denied.headers.get('retry-after')).toMatch(/^[1-9]\d*$/);
            expect(await denied.json()).toMatchObject({ ok: false, code });
            expect((await post('pub_other')).status).toBe(200);
        });
    } finally { vi.unstubAllEnvs(); }
});

it('shows events refused by the rate limit as missed on the page', async () => {
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST', '2');
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND', '1');
    try {
        await withCollector(async ({ endpoint, captureStatus }) => {
            const post = (events: number) => fetch(`${endpoint}/v1/analytics/events`, {
                method: 'POST', headers: jsonHeaders,
                body: JSON.stringify({ events: Array.from({ length: events }, () => ({ name: 'buy' })) }),
            });
            expect((await post(1)).status).toBe(200);
            expect(await captureStatus()).toMatchObject({ coverage: { lostObservations: 0 } });
            expect((await post(3)).status).toBe(429);
            expect(await captureStatus()).toMatchObject({ coverage: { lostObservations: 3, reason: 'rate_limited' } });
        });
    } finally { vi.unstubAllEnvs(); }
});

it('rate-limits Origin-less public-key ingest per IP without blocking browser Origin or Bearer ingest', async () => {
    const body = JSON.stringify({ events: [{ name: 'ping' }] });
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '1');
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_EVENTS_PER_SECOND', '1');
    try {
        await withCollector(async ({ endpoint }) => {
            const noOriginPublic = () => fetch(`${endpoint}/v1/analytics/events`, {
                method: 'POST',
                headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
                body,
            });
            expect((await noOriginPublic()).status).toBe(200);
            const throttled = await noOriginPublic();
            expect(throttled.status).toBe(429);
            expect(throttled.headers.get('retry-after')).toMatch(/^[1-9]\d*$/);
            expect(await throttled.json()).toMatchObject({ ok: false, code: 'rate_limited' });

            // Verified browser Origin and server Bearer ingest remain unblocked.
            const browserOk = await fetch(`${endpoint}/v1/analytics/events`, {
                method: 'POST',
                headers: { authorization: `Bearer ${key}`, origin, 'content-type': 'application/json' },
                body,
            });
            expect(browserOk.status).toBe(200);
            const bearerOk = await fetch(`${endpoint}/v1/analytics/events`, {
                method: 'POST',
                headers: { authorization: 'Bearer private-bearer', 'content-type': 'application/json' },
                body,
            });
            expect(bearerOk.status).toBe(200);
        });
    } finally { vi.unstubAllEnvs(); }
});

it('preserves the Origin-less IP allowance when the Environment rate refuses a request', async () => {
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST', '3');
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND', '3');
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '3');
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_EVENTS_PER_SECOND', '1');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        await withCollector(async ({ endpoint }) => {
            const post = (events: number, browser = false) => fetch(`${endpoint}/v1/analytics/events`, {
                method: 'POST',
                headers: {
                    authorization: `Bearer ${key}`,
                    'content-type': 'application/json',
                    ...(browser ? { origin } : {}),
                },
                body: JSON.stringify({ events: Array.from({ length: events }, () => ({ name: 'buy' })) }),
            });
            expect(await (await post(3, true)).json()).toEqual({ accepted: 3 });
            for (let attempt = 0; attempt < 3; attempt++) {
                const denied = await post(1);
                expect(denied.status).toBe(429);
                expect(await denied.json()).toMatchObject({ code: 'rate_limited' });
            }

            vi.setSystemTime(Date.now() + 1_000);
            const recovered = await post(3);
            expect(recovered.status).toBe(200);
            expect(await recovered.json()).toEqual({ accepted: 3 });

            vi.setSystemTime(Date.now() + 1_000);
            const ipLimited = await post(3);
            expect(ipLimited.status).toBe(429);
            expect(ipLimited.headers.get('retry-after')).toBe('2');
            expect(await ipLimited.json()).toMatchObject({ code: 'rate_limited' });
            expect(await (await post(1)).json()).toEqual({ accepted: 1 });
        });
    } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
    }
});

it('allows a full protocol batch in the default Origin-less IP burst and refuses the next event', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        await withCollector(async ({ endpoint }) => {
            const post = (events: number) => fetch(`${endpoint}/v1/analytics/events`, {
                method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
                body: JSON.stringify({ events: Array.from({ length: events }, () => ({ name: 'buy' })) }),
            });
            const full = await post(ANALYTICS_INGEST_LIMITS_V1.batchEvents);
            expect(await full.json()).toMatchObject({ accepted: ANALYTICS_INGEST_LIMITS_V1.batchEvents });
            const denied = await post(1);
            expect(denied.status).toBe(429);
            expect(denied.headers.get('retry-after')).toBe('1');
            expect(await denied.json()).toMatchObject({ code: 'rate_limited' });
            vi.setSystemTime(Date.now() + 1_000);
            expect(await (await post(1)).json()).toMatchObject({ accepted: 1 });
        });
    } finally { vi.useRealTimers(); }
});

it('gives visitors the same refusal for an unaddressed Environment and an unknown key', async () => {
    await withCollector(async ({ endpoint, clearOrigins }) => {
        await clearOrigins();
        const submit = async (publicKey: string, visitorOrigin: string) => {
            const response = await fetch(`${endpoint}/v1/analytics/events`, {
                method: 'POST',
                headers: { authorization: `Bearer ${publicKey}`, origin: visitorOrigin, 'content-type': 'application/json' },
                body: JSON.stringify({ events: [{ name: '$pageview', path: '/' }] }),
            });
            return { status: response.status, body: await response.json() };
        };
        for (const visitorOrigin of [origin, otherOrigin]) {
            const unknownKey = await submit('pub_unknown', visitorOrigin);
            expect(unknownKey.status).toBe(visitorOrigin === origin ? 403 : 401);
            expect.soft(await submit(key, visitorOrigin)).toEqual(unknownKey);
        }
    });
});

it('serves the canonical bundled analytics browser script at GET /v1/analytics/script.js', async () => {
    await withCollector(async ({ endpoint }) => {
        const response = await fetch(`${endpoint}/v1/analytics/script.js`);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('application/javascript');
        const body = await response.text();
        expect(body.length).toBeGreaterThan(500);
        expect(body).toContain('happierAnalytics');
    });
});

it('stores long campaign labels and a purchase flushed together by the served browser script', async () => {
    await withCollector(async ({ endpoint, analytics, store }) => {
        const script = `${endpoint}/v1/analytics/script.js`;
        const served = await fetch(script);
        expect(served.status).toBe(200);
        const source = '\u65b0'.repeat(60);
        const campaign = '\u767a'.repeat(60);
        const query = new URLSearchParams({ utm_source: source, utm_medium: 'social', utm_campaign: campaign,
            utm_content: 'hero', utm_term: 'two words', happier_post: 'served-post', private_query: 'discard' });
        const location = new URL(`${origin}/landing?${query}#discard`);
        const since = Date.now() - 10;
        let observedAt = since + 1;
        class BrowserDate extends Date {
            static override now() { return observedAt; }
        }
        const acknowledgements: Array<{ status: number; accepted: number }> = [];
        const sentPaths: Array<string | undefined> = [];
        const window: { happierAnalytics?: AnalyticsClient } = {};
        runInNewContext(await served.text(), {
            window, location, URL, URLSearchParams, Date: BrowserDate, AbortSignal, setTimeout, clearTimeout,
            document: { referrer: '', currentScript: { src: script, getAttribute: (name: string) => name === 'data-key' ? key : null } },
            fetch: async (target: string, init: RequestInit) => {
                const headers = new Headers(init.headers);
                headers.set('origin', origin);
                headers.set('user-agent', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36');
                const { events } = JSON.parse(String(init.body)) as { events: Array<{ path?: string }> };
                sentPaths.push(...events.map(({ path }) => path));
                const response = await fetch(target, { ...init, headers });
                const { accepted } = await response.json() as { accepted: number };
                acknowledgements.push({ status: response.status, accepted });
                return response;
            },
        });
        const client = window.happierAnalytics;
        if (!client) throw new Error('The served browser script did not initialize Analytics');
        try {
            observedAt++;
            client.capture('subscription', { happier_post: 'unrelated-post' });
            await client.flush();
        } finally {
            client.dispose();
        }
        expect(acknowledgements).toEqual([{ status: 200, accepted: 2 }]);
        expect(sentPaths).toEqual(['/landing', undefined]);
        const rows = await analytics.db.query(
            'SELECT name, path, utm_source, utm_medium, utm_campaign, properties FROM analyticsEvents WHERE partition = ? ORDER BY at',
            ['environment:shop'],
        );
        expect(rows).toMatchObject([
            { name: '$pageview', path: '/landing', utm_source: source, utm_medium: 'social', utm_campaign: campaign },
            { name: 'subscription', path: null, utm_source: null, utm_medium: null, utm_campaign: null },
        ]);
        expect(JSON.parse(String(rows[0]?.properties))).toMatchObject({ utm_content: 'hero', utm_term: 'two words', happier_post: 'served-post' });
        expect(await store.queryReferralChannels({ partition: 'environment:shop', since, until: observedAt + 1,
            attribution: { postKeys: ['served-post', 'unrelated-post'], goalEvents: ['subscription'] },
        })).toMatchObject({ rows: [{ channel: 'social_referrals', entries: 1 }], attribution: { observedEntries: 1, posts: [
            { postKey: 'served-post', siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: 1 }] },
            { postKey: 'unrelated-post', siteClicks: 0, cohortLandings: 0, goals: [{ event: 'subscription', count: 0 }] },
        ] } });
    });
});

it('derives deterministic daily rotating visitor hashes from a shared secret across restarts and rotates on UTC date change', async () => {
    const { createDailyAnalyticsVisitorHash } = await import('./uaAndPrivacy.js');
    const day1 = Date.UTC(2026, 11, 4, 12, 0, 0);
    const day1Later = Date.UTC(2026, 11, 4, 23, 59, 0);
    const day2 = Date.UTC(2026, 11, 5, 0, 0, 1);

    const replicaA = createDailyAnalyticsVisitorHash({ visitorSaltSecret: 'shared-cluster-secret' });
    const replicaB = createDailyAnalyticsVisitorHash({ visitorSaltSecret: 'shared-cluster-secret' });
    const otherSecret = createDailyAnalyticsVisitorHash({ visitorSaltSecret: 'different-secret' });
    const localFallback = createDailyAnalyticsVisitorHash();

    const hashA = replicaA(day1, 'hosted:acct:env', '203.0.113.10', 'Mozilla/5.0 Chrome/125.0');
    const hashB = replicaB(day1Later, 'hosted:acct:env', '203.0.113.10', 'Mozilla/5.0 Chrome/125.0');
    const hashNextDay = replicaA(day2, 'hosted:acct:env', '203.0.113.10', 'Mozilla/5.0 Chrome/125.0');
    const hashOtherSecret = otherSecret(day1, 'hosted:acct:env', '203.0.113.10', 'Mozilla/5.0 Chrome/125.0');
    const hashFallback = localFallback(day1, 'hosted:acct:env', '203.0.113.10', 'Mozilla/5.0 Chrome/125.0');

    expect(hashA).toBe(hashB);
    expect(hashNextDay).not.toBe(hashA);
    expect(hashOtherSecret).not.toBe(hashA);
    expect(hashFallback).toMatch(/^[a-f0-9]{64}$/u);
});

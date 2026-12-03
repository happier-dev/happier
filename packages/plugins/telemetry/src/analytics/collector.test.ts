import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createCaptureBackgroundOwner } from '../background.js';
import { createCaptureRuntime } from '../runtime.js';
import { startTelemetryCollector } from '../telemetry/collector.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

async function withCollector(run: (fixture: {
    endpoint: string;
    otlp: ReturnType<typeof createCaptureSqliteFixture>;
    analytics: ReturnType<typeof createCaptureSqliteFixture>;
    changed: string[];
    disableEvents(): Promise<void>;
    fillAnalyticsQuota(): void;
}) => Promise<void>) {
    const otlp = createCaptureSqliteFixture();
    const analytics = createCaptureSqliteFixture();
    const owner = createCaptureBackgroundOwner();
    const signal = new AbortController().signal;
    let eventsEnabled = true;
    let quotaFull = false;
    const hash = (token: string) => createHash('sha256').update(token).digest('hex');
    const changed: string[] = [];
    const unsubscribe = owner.subscribe(['environment:shop'], () => changed.push('shop'), { kinds: ['analytics'] });
    try {
        for (const migration of captureMigrations) await migration.up(otlp.db);
        const runtime = await createCaptureRuntime({ database: otlp.db,
            normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
        const store = owner.analyticsStore({ signal, services: { storage: { daemon: { database: async () => {
            for (const migration of owner.analyticsDatabaseDefinition.migrations) await migration.up(analytics.db);
            return { ...analytics.db, transaction(operation) {
                if (quotaFull) return Promise.reject(new PluginError({ code: 'daemon_database_quota_exceeded' }));
                return analytics.db.transaction(operation);
            } };
        } } } } });
        await store.ingest('environment:withdrawn', [{ id: 'old', at: 1, name: 'buy' }]);
        const collector = await startTelemetryCollector({ port: 0, runtime, analytics: store,
            readAssignments: async () => [
                { environmentId: 'shop', tokenHash: hash('private-bearer'), capabilities: { events: eventsEnabled },
                    eventsPublicKeyHash: hash(key), eventsAllowedOrigins: [origin] },
                { environmentId: 'other', tokenHash: null, capabilities: { events: true },
                    eventsPublicKeyHash: hash('pub_other'), eventsAllowedOrigins: [otherOrigin] },
            ],
            subscribeAssignmentsChanged: () => () => {},
        });
        try {
            const endpoint = collector.endpoint();
            if (!endpoint) throw new Error('Collector did not start');
            await run({ endpoint, otlp, analytics, changed, fillAnalyticsQuota: () => { quotaFull = true; }, disableEvents: async () => {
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
        expect(await analytics.db.query('SELECT id, path, actorId, device, browser, os, serviceVersion, properties FROM analyticsEvents ORDER BY id')).toEqual([
            { id: 'beacon', path: '/first', actorId: expect.stringMatching(/^[a-f0-9]{64}$/), device: 'mobile', browser: 'Chrome', os: 'Android', serviceVersion: null, properties: null },
            { id: 'native', path: '/home', actorId: null, device: 'mobile', browser: null, os: 'iOS', serviceVersion: '1.2.3',
                properties: JSON.stringify({ platform: 'ios', os: 'iOS', appVersion: '1.2.3' }) },
            { id: 'server', path: null, actorId: null, device: null, browser: null, os: null, serviceVersion: null, properties: null },
        ]);
        expect(changed).toEqual(['shop', 'shop', 'shop']);
        await disableEvents();
        expect((await beacon(origin)).status).toBe(401);
        expect((await nativePost(endpoint, [{ name: 'buy' }])).status).toBe(401);
        expect((await fetch(url, { method: 'POST', headers: { authorization: 'Bearer private-bearer', 'content-type': 'application/json' },
            body: JSON.stringify({ events: [{ name: 'buy' }] }) })).status).toBe(403);
        expect(changed).toEqual(['shop', 'shop', 'shop']);
    });
});

it('commits OTLP traces while a product event burst is held and when analytics storage is full', async () => {
    await withCollector(async ({ endpoint, analytics, fillAnalyticsQuota }) => {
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

        fillAnalyticsQuota();
        const start = performance.now();
        const [full, afterQuota] = await Promise.all([nativePost(endpoint, [{ name: 'buy' }]), trace(3, AbortSignal.timeout(1000))]);
        expect(full.status).toBe(507);
        expect(afterQuota.status).toBe(200);
        expect(await afterQuota.json()).toEqual({});
        console.info(`Concurrent analytics quota refusal and OTLP trace responses: ${(performance.now() - start).toFixed(2)} ms`);
    });
});

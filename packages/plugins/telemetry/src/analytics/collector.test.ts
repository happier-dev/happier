import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { createCaptureBackgroundOwner } from '../background.js';
import { createCaptureRuntime } from '../runtime.js';
import { startTelemetryCollector } from '../telemetry/collector.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

it('admits browser beacons and server batches only through their assigned analytics partition', async () => {
    const otlp = createCaptureSqliteFixture();
    const analytics = createCaptureSqliteFixture();
    const owner = createCaptureBackgroundOwner();
    const signal = new AbortController().signal;
    const origin = 'https://shop.example';
    const key = 'pub_shop';
    let eventsEnabled = true;
    const hash = (token: string) => createHash('sha256').update(token).digest('hex');
    const changed: string[] = [];
    const unsubscribe = owner.subscribe(['environment:shop'], () => changed.push('shop'), { kinds: ['analytics'] });
    try {
        for (const migration of captureMigrations) await migration.up(otlp.db);
        const runtime = await createCaptureRuntime({ database: otlp.db,
            normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
        const store = owner.analyticsStore({ signal, services: { storage: { daemon: { database: async () => {
            for (const migration of owner.analyticsDatabaseDefinition.migrations) await migration.up(analytics.db);
            return analytics.db;
        } } } } });
        await store.ingest('environment:withdrawn', [{ id: 'old', at: 1, name: 'buy' }]);
        const collector = await startTelemetryCollector({ port: 0, runtime, analytics: store,
            readAssignments: async () => [{ environmentId: 'shop', tokenHash: hash('private-bearer'),
                capabilities: { events: eventsEnabled }, eventsPublicKeyHash: hash(key), eventsAllowedOrigins: [origin] }],
            subscribeAssignmentsChanged: () => () => {},
        });
        try {
            const endpoint = collector.endpoint();
            const url = `${endpoint}/v1/analytics/events`;
            const preflight = await fetch(url, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
            expect(preflight.status).toBe(204);
            expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
            const beacon = (origin: string) => fetch(`${url}?key=${key}`, { method: 'POST',
                headers: { origin, 'content-type': 'text/plain;charset=UTF-8', 'user-agent': 'Mozilla/5.0 (Android) Chrome/130 Mobile' },
                body: JSON.stringify({ events: [{ id: 'beacon', name: '$pageview', path: '/first?private=1' }] }) });
            expect((await beacon('https://elsewhere.example')).status).toBe(403);
            const sent = await beacon(origin);
            expect(sent.status).toBe(200);
            expect(sent.headers.get('access-control-allow-origin')).toBe(origin);
            expect(await sent.json()).toEqual({ accepted: 1 });
            const bearer = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer private-bearer', 'content-type': 'application/json' },
                body: JSON.stringify({ events: [{ id: 'server', name: 'buy' }] }) });
            expect(await bearer.json()).toEqual({ accepted: 1 });
            expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
            for (const signal of ['traces', 'logs', 'metrics']) {
                expect((await fetch(`${endpoint}/v1/${signal}`, { method: 'POST',
                    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
            }
            expect(await otlp.db.query('SELECT id FROM captureSummaries')).toEqual([]);
            expect(await analytics.db.query('SELECT id, path, actorId, device, browser, os FROM analyticsEvents ORDER BY id')).toEqual([
                { id: 'beacon', path: '/first', actorId: expect.stringMatching(/^[a-f0-9]{64}$/), device: 'mobile', browser: 'Chrome', os: 'Android' },
                { id: 'server', path: null, actorId: null, device: null, browser: null, os: null },
            ]);
            expect(changed).toEqual(['shop', 'shop']);
            eventsEnabled = false;
            await collector.refresh();
            expect((await beacon(origin)).status).toBe(401);
            expect((await fetch(url, { method: 'POST', headers: { authorization: 'Bearer private-bearer', 'content-type': 'application/json' },
                body: JSON.stringify({ events: [{ name: 'buy' }] }) })).status).toBe(403);
            expect(changed).toEqual(['shop', 'shop']);
        } finally { await collector.stop(); }
    } finally { unsubscribe(); analytics.close(); otlp.close(); }
});

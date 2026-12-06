import { createHash, randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { db } from '@/storage/db';
import { ANALYTICS_INGEST_LIMITS_V1 as limits } from '@happier-dev/plugins-telemetry/analytics';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerHostedAnalyticsRoutes } from '@/app/api/routes/deployments/hostedAnalyticsRoutes';

const serverId = `srv_${'a'.repeat(32)}`;
const endpoint = '/v1/hosted/analytics/events';
const origin = 'https://analytics.example.test';
const actorId = 'same-visitor';
const env = {
    HAPPIER_SERVER_IDENTITY_ID: serverId,
    HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123',
    HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST: '1',
    HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_EVENTS_PER_SECOND: '1',
    HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 30, supporter: null, plans: [{
        id: 'pro', name: 'Pro', limits: {
            sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null,
            pinnedSessions: 500, artifactStorageBytes: 60_000, voiceMinutesPerMonth: 60,
            voiceConcurrentSessions: 2, hostedAnalyticsEventsPerMonth: 3,
        }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
    }], teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] } }),
};

async function fixture(verified = true) {
    const owner = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
    const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
        serverId, requestKey: randomUUID(), name: 'Hosted analytics', audience: [],
    }));
    if (!source.ok) throw new Error(source.error);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
        kind: DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
    const reference = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    const key = `pub_${randomUUID()}`;
    const environment = await db.deploymentEnvironment.create({ data: {
        ...reference, projectSourceId: source.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
        purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
        analyticsPublicKeyHash: createHash('sha256').update(key).digest('hex'),
    } });
    if (verified) {
        const link = await db.deploymentTargetLink.create({ data: { ...reference, environmentId: environment.id,
            role: 'runtime', sourceKind: 'plugin', pluginId: 'fixture', contributionLocalId: 'fixture',
            targetKind: 'service', state: 'configured', createdByAccountId: owner.id } });
        const domainId = randomUUID();
        await db.deploymentDomain.create({ data: { ...reference, id: domainId, environmentId: environment.id,
            targetLinkId: link.id, state: 'active', createdByAccountId: owner.id, capturedPlacements: {
                kind: 'provider', analyticsOrigin: origin, content: reference, environmentContent: reference,
                targetLinkContent: reference, installationPublicKey: 'fixture-key', placement: {
                    serverId, accountId: owner.id, environmentId: environment.id, targetLinkId: link.id, domainId,
                    controller: { machineId: machine.id, installationId: 'fixture-installation' },
                    actionOperationId: 'fixture-operation', requestId: 'fixture-request',
                },
            } } });
    }
    return { key, ownerId: owner.id, sourceId: source.source.id, environmentId: environment.id,
        token: await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' }) };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Row = { partition: string; id: string; actor_id: string; name: string };
describe('Hosted analytics HTTP with SQLite admissions and a ClickHouse HTTP boundary', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let rows: Map<string, Row>;
    let writes: Row[][];
    let failInsert: boolean;
    let ttlSql: string[];
    let onInsert: (() => Promise<void>) | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-analytics-', initAuth: true, initFiles: false });
    });
    beforeEach(() => {
        harness.resetEnv(env);
        rows = new Map();
        writes = [];
        failInsert = false;
        ttlSql = [];
        onInsert = undefined;
        // Stub only ClickHouse's HTTP boundary. Its SQL, parameters and multipart rows are produced by the real store.
        vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
            const sql = String(input.searchParams.get('query') ?? init.body).trim();
            const partition = input.searchParams.get('param_partition');
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE') && !sql.includes('DELETE WHERE')) {
                if (sql.startsWith('ALTER TABLE') && sql.includes('MODIFY TTL')) ttlSql.push(sql);
                return new Response();
            }
            if (sql.startsWith('INSERT INTO')) {
                await onInsert?.();
                if (failInsert) return new Response('', { status: 503 });
                const incoming = (init.body as FormData).get('incoming') as Blob;
                const batch: Row[] = (await incoming.text()).split('\n').map(line => JSON.parse(line));
                writes.push(batch);
                for (const row of batch) {
                    expect(row.partition).toBe(partition);
                    const key = JSON.stringify([row.partition, row.id]);
                    if (!rows.has(key)) rows.set(key, row);
                }
                return new Response('', { headers: { 'X-ClickHouse-Summary': JSON.stringify({ written_rows: batch.length }) } });
            }
            expect(sql).toContain('partition = {partition:String}');
            expect(partition).toMatch(/^hosted:/u);
            const selected = [...rows.entries()].filter(([, row]) => row.partition === partition);
            if (sql.includes('SELECT DISTINCT id FROM analytics_events')) {
                const ids = new Set(JSON.parse(input.searchParams.get('param_ids') ?? '[]') as string[]);
                const existing = selected.filter(([, row]) => ids.has(row.id)).map(([, row]) => JSON.stringify({ id: row.id }));
                return new Response(existing.join('\n'));
            }
            if (sql.includes('DELETE WHERE')) {
                const actor = input.searchParams.get('param_actorId');
                for (const [key, row] of selected) if (row.actor_id === actor) rows.delete(key);
                return new Response();
            }
            if (sql.includes('windowFunnel(')) {
                expect(input.searchParams.get('param_step0_event')).toBe('pageview');
                expect(input.searchParams.get('param_step1_event')).toBe('purchase');
                return new Response(JSON.stringify({ step: 1, actors: selected.length, median: null }));
            }
            if (sql.includes('grouping(bucket)')) {
                expect(sql).toContain('FINAL');
                return new Response(JSON.stringify({ isTotal: 1, bucket: 0, events: selected.length, actors: 0 }));
            }
            if (sql.includes('count()')) return new Response(JSON.stringify({ deleted: selected.filter(([, row]) => row.actor_id === input.searchParams.get('param_actorId')).length }));
            throw new Error('Unexpected ClickHouse query in test');
        });
    });
    afterEach(async () => {
        await app?.close();
        vi.unstubAllGlobals();
    });
    afterAll(async () => { await harness?.close(); });

    async function start() {
        app = createAuthenticatedTestApp({ authentication: 'real' });
        await app.register(cors, { origin: '*' });
        registerHostedAnalyticsRoutes(app);
    }
    function ingest(f: Fixture, headers: Record<string, string> = {}, events = [{ name: 'purchase', actorId }]) {
        return app.inject({ method: 'POST', url: `${endpoint}?key=${f.key}`, headers, payload: { events } });
    }
    function query(f: Fixture, target = f, operation = 'trend') {
        return app.inject({ method: 'POST', url: '/v1/hosted/analytics/query', headers: { authorization: `Bearer ${f.token}` },
            payload: { operation, input: { serverId, environmentId: target.environmentId,
                ...(operation === 'deleteActor' ? { actorId } : { since: 0, until: Date.now() + 10_000, bucketMs: 60_000 }) } } });
    }
    function usage(f: Fixture) {
        return db.hostedUsageBucket.findFirst({ where: { ownerKind: 'account', ownerId: f.ownerId, metric: 'analytics_events' } });
    }

    it('authenticates public writes and preflight against the exact Environment and verified origin', async () => {
        await start();
        const f = await fixture();
        const unverified = await fixture(false);
        const preflight = (key: string, from: string) => app.inject({ method: 'OPTIONS', url: `${endpoint}?key=${key}`,
            headers: { origin: from, 'access-control-request-method': 'POST' } });
        expect((await preflight(f.key, origin)).statusCode).toBe(204);
        const wrong = await preflight(f.key, 'https://other.example.test');
        expect(wrong.statusCode).toBe(403);
        expect(wrong.headers['access-control-allow-origin']).toBeUndefined();
        expect(wrong.json()).toMatchObject({ code: 'origin_not_allowed' });
        const noOrigins = await ingest(unverified, { origin });
        expect(noOrigins.statusCode).toBe(403);
        expect(noOrigins.json()).toMatchObject({ code: 'analytics_origins_unverified' });
        expect((await ingest({ ...f, key: 'pub_invalid' }, { origin })).statusCode).toBe(401);
        const accepted = await app.inject({ method: 'POST', url: endpoint,
            headers: { origin, authorization: `Bearer ${f.key}` }, payload: { events: [{ name: 'purchase' }] } });
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(accepted.headers['access-control-allow-origin']).toBe(origin);
    });

    it('isolates reads and deletes across Accounts even for identical actor and event IDs', async () => {
        await start();
        const [a, b] = [await fixture(), await fixture()];
        for (const f of [a, b]) {
            expect((await ingest(f, { origin, 'idempotency-key': 'shared' })).statusCode).toBe(200);
        }
        expect((await query(a)).json()).toMatchObject({ ok: true, result: { totalEvents: 1 } });
        expect((await query(a, b)).statusCode).toBe(404);
        expect((await query(a, b, 'deleteActor')).statusCode).toBe(404);
        expect((await query(a, a, 'deleteActor')).statusCode).toBe(200);
        expect((await query(a)).json()).toMatchObject({ result: { totalEvents: 0 } });
        expect((await query(b)).json()).toMatchObject({ result: { totalEvents: 1 } });
    });

    it('uses the Team bucket and lets a Team reader query without granting deletion', async () => {
        await start();
        const f = await fixture();
        const team = await db.team.create({ data: { name: 'Analytics Team', paidSeats: 1 } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: f.ownerId, role: 'owner', status: 'active' },
            { teamId: team.id, accountId: reader.id, role: 'member', status: 'active' },
        ] });
        await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
        const token = await createAccountTokenForTests(reader.id, { kind: 'account', authority: 'present_user' });
        expect((await ingest(f, { origin })).statusCode).toBe(200);
        expect((await query({ ...f, token })).json()).toMatchObject({ result: { totalEvents: 1 } });
        expect((await query({ ...f, token }, f, 'deleteActor')).statusCode).toBe(403);
        expect(await usage(f)).toBeNull();
        expect(await db.hostedUsageBucket.findFirst({ where: { ownerKind: 'team', ownerId: team.id, metric: 'analytics_events' } }))
            .toMatchObject({ reserved: 0, settled: 1 });
    });

    it('refuses oversized public payloads without reserving or writing any events', async () => {
        await start();
        const f = await fixture();
        const send = (events: unknown[]) => app.inject({ method: 'POST', url: `${endpoint}?key=${f.key}`,
            headers: { origin }, payload: { events } });
        expect((await send(Array.from({ length: limits.batchEvents + 1 }, () => ({ name: 'too-many' })))).statusCode).toBe(400);
        const event = await send([{ name: 'too-big', utm_source: 'x'.repeat(limits.eventBytes) }]);
        expect(event.statusCode).toBe(413);
        expect(event.json()).toMatchObject({ code: 'event_too_large' });
        const props = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, 'x'.repeat(500)]));
        const properties = await send([{ name: 'too-many-properties-bytes', properties: props }]);
        expect(properties.statusCode).toBe(413);
        expect(properties.json()).toMatchObject({ code: 'properties_too_large' });
        expect((await send([{ name: 'too-big', utm_source: 'x'.repeat(limits.bodyBytes) }])).statusCode).toBe(413);
        expect(await usage(f)).toBeNull();
        expect(writes).toHaveLength(0);
    });

    it('skips DNT and GPC before accounting and limits origin-less writes by IP', async () => {
        await start();
        const f = await fixture();
        for (const header of ['dnt', 'sec-gpc']) {
            const skipped = await ingest(f, { [header]: '1' });
            expect(skipped.statusCode).toBe(200);
            expect(skipped.json()).toEqual({ ok: true, accepted: 0, skipped: 'dnt' });
        }
        expect(await usage(f)).toBeNull();
        expect(writes).toHaveLength(0);
        expect((await ingest(f)).statusCode).toBe(200);
        const limited = await ingest(f);
        expect(limited.statusCode).toBe(429);
        expect(limited.json()).toMatchObject({ code: 'rate_limited' });
    });

    it('commits reservations before ClickHouse, refuses at cap and releases on store failure', async () => {
        await start();
        const f = await fixture();
        failInsert = true;
        onInsert = async () => { expect(await usage(f)).toMatchObject({ reserved: 2, settled: 0 }); };
        const two = [{ name: 'one', actorId }, { name: 'two', actorId }];
        const failed = await ingest(f, { origin }, two);
        expect(failed.statusCode).toBe(503);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 0 });
        failInsert = false;
        onInsert = async () => {
            expect(await usage(f)).toMatchObject({ reserved: 2, settled: 0 });
            const concurrent = await ingest(f, { origin }, two);
            expect(concurrent.statusCode).toBe(429);
            expect(concurrent.json()).toMatchObject({ code: 'hosted_analytics_events_limit', limit: 3, current: 2 });
        };
        expect((await ingest(f, { origin }, two)).statusCode).toBe(200);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
    });

    it('deduplicates retried batches durably across fresh service instances without double-charging HostedUsageBucket', async () => {
        await start();
        const f = await fixture();
        for (let attempt = 0; attempt < 2; attempt++) {
            expect((await ingest(f, { origin, 'idempotency-key': 'retry-batch' })).statusCode).toBe(200);
        }
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        expect((await query(f)).json()).toMatchObject({ result: { totalEvents: 1 } });
        // Simulate server restart / second API instance: fresh Fastify + service has no process-local state.
        await app.close();
        await start();
        expect((await ingest(f, { origin, 'idempotency-key': 'retry-batch' })).statusCode).toBe(200);
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        // A second distinct event still fits inside the cap because retries did not double-charge.
        const second = [{ id: 'evt-second', name: 'purchase', actorId }];
        expect((await ingest(f, { origin }, second)).statusCode).toBe(200);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
        // Retrying the same client-generated event id on a fresh instance also does not burn quota.
        await app.close();
        await start();
        expect((await ingest(f, { origin }, second)).statusCode).toBe(200);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
        expect((await query(f)).json()).toMatchObject({ result: { totalEvents: 2 } });
    });

    it('retries transient settlement errors and never leaves persisted events unmetered on persistent failure', async () => {
        await start();
        const f = await fixture();
        const bucketMod = await import('@/app/plans/hostedUsageBucket');
        // 1. Transient settlement failure recovers automatically on retry -> 200 and settled: 1.
        const transientSpy = vi.spyOn(bucketMod, 'settleHostedUsageBucketInTx')
            .mockRejectedValueOnce(new Error('transient_settlement_db_error'));
        try {
            const recovered = await ingest(f, { origin, 'idempotency-key': 'settle-transient-batch' });
            expect(recovered.statusCode).toBe(200);
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        } finally {
            transientSpy.mockRestore();
        }
        // 2. Persistent settlement failure after ClickHouse write keeps reserved counted (never unmetered cap bypass).
        const persistentSpy = vi.spyOn(bucketMod, 'settleHostedUsageBucketInTx')
            .mockRejectedValue(new Error('persistent_settlement_db_error'));
        try {
            const failed = await ingest(f, { origin, 'idempotency-key': 'settle-fail-batch' });
            expect(failed.statusCode).toBe(503);
            expect(failed.json()).toMatchObject({ code: 'hosted_analytics_usage_settlement_failed' });
            expect(await usage(f)).toMatchObject({ reserved: 1, settled: 1 });
            // Retry sees the persisted event in ClickHouse and does not double-charge.
            const retry = await ingest(f, { origin, 'idempotency-key': 'settle-fail-batch' });
            expect(retry.statusCode).toBe(200);
            expect(await usage(f)).toMatchObject({ reserved: 1, settled: 1 });
        } finally {
            persistentSpy.mockRestore();
        }
    });

    it('coalesces concurrent retries with the same event ID without double-charging HostedUsageBucket', async () => {
        await start();
        const f = await fixture();
        let releaseInsert!: () => void;
        const insertStarted = new Promise<void>(resolve => {
            onInsert = async () => {
                resolve();
                await new Promise<void>(done => { releaseInsert = done; });
            };
        });
        const first = ingest(f, { origin, 'idempotency-key': 'concurrent-retry' });
        await insertStarted;
        const second = ingest(f, { origin, 'idempotency-key': 'concurrent-retry' });
        releaseInsert();
        const [r1, r2] = await Promise.all([first, second]);
        expect(r1.statusCode).toBe(200);
        expect(r2.statusCode).toBe(200);
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        expect((await query(f)).json()).toMatchObject({ result: { totalEvents: 1 } });
    });

    function createSharedRedisLock(lockMap = new Map<string, string>()) {
        return {
            lockMap,
            client: {
                async set(key: string, value: string, _px: 'PX', _ttlMs: number, _nx: 'NX') {
                    if (lockMap.has(key)) return null;
                    lockMap.set(key, value);
                    return 'OK';
                },
                async eval(script: string, numKeys: number, key: string, value: string) {
                    expect(numKeys).toBe(1);
                    expect(script).toContain("redis.call('get', KEYS[1]) == ARGV[1]");
                    if (lockMap.get(key) === value) {
                        lockMap.delete(key);
                        return 1;
                    }
                    return 0;
                },
            },
        };
    }

    it('coalesces concurrent same-ID retries across two separate service instances via Redis SET NX PX', async () => {
        const { createHostedAnalyticsService } = await import('./hostedAnalyticsService');
        const { lockMap, client: sharedRedis } = createSharedRedisLock();
        const replicaA = createHostedAnalyticsService(process.env, { redis: sharedRedis });
        const replicaB = createHostedAnalyticsService(process.env, { redis: sharedRedis });
        const f = await fixture();
        let releaseInsert!: () => void;
        const insertStarted = new Promise<void>(resolve => {
            onInsert = async () => {
                resolve();
                await new Promise<void>(done => { releaseInsert = done; });
            };
        });
        const req = {
            key: f.key,
            origin,
            ip: '127.0.0.1',
            batchId: 'cross-replica-retry',
            body: { events: [{ name: 'purchase', actorId }] },
            privacyOptOut: false,
        };
        const first = replicaA.ingestHostedAnalyticsEvents(req);
        await insertStarted;
        const second = replicaB.ingestHostedAnalyticsEvents(req);
        // Yield briefly so replicaB hits the Redis lock while replicaA is still inserting.
        await new Promise(resolve => setTimeout(resolve, 40));
        releaseInsert();
        const [r1, r2] = await Promise.all([first, second]);
        expect(r1.status).toBe(200);
        expect(r2.status).toBe(200);
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        expect(lockMap.size).toBe(0);
    });

    it('fails closed with 503 on Redis lock contention timeout or Redis error without metering', async () => {
        const { createHostedAnalyticsService } = await import('./hostedAnalyticsService');
        const f = await fixture();
        const req = {
            key: f.key,
            origin,
            ip: '127.0.0.1',
            batchId: 'lock-fail-closed',
            body: { events: [{ name: 'purchase', actorId }] },
            privacyOptOut: false,
        };

        const contendedService = createHostedAnalyticsService(process.env, {
            redis: {
                async set() { return null; },
                async eval() { return 0; },
            },
        });
        const contended = await contendedService.ingestHostedAnalyticsEvents(req);
        expect(contended).toMatchObject({ status: 503, body: { ok: false, code: 'hosted_analytics_lock_unavailable' } });

        const erroredService = createHostedAnalyticsService(process.env, {
            redis: {
                async set() { throw new Error('redis_down'); },
                async eval() { return 0; },
            },
        });
        const errored = await erroredService.ingestHostedAnalyticsEvents(req);
        expect(errored).toMatchObject({ status: 503, body: { ok: false, code: 'hosted_analytics_lock_unavailable' } });
        expect(writes).toHaveLength(0);
        expect(await usage(f)).toBeNull();
    });

    it('uses owner-checked Redis EVAL release so an expired lock does not delete another replica lock', async () => {
        const { createHostedAnalyticsService } = await import('./hostedAnalyticsService');
        const { lockMap, client: sharedRedis } = createSharedRedisLock();
        const replicaA = createHostedAnalyticsService(process.env, { redis: sharedRedis });
        const f = await fixture();
        let releaseInsert!: () => void;
        const insertStarted = new Promise<void>(resolve => {
            onInsert = async () => {
                resolve();
                await new Promise<void>(done => { releaseInsert = done; });
            };
        });
        const pending = replicaA.ingestHostedAnalyticsEvents({
            key: f.key,
            origin,
            ip: '127.0.0.1',
            batchId: 'owner-checked-release',
            body: { events: [{ name: 'purchase', actorId }] },
            privacyOptOut: false,
        });
        await insertStarted;
        expect(lockMap.size).toBe(1);
        const [lockKey] = [...lockMap.keys()];
        // Simulate TTL expiry and another replica acquiring the same lock key with its own token.
        lockMap.set(lockKey, 'other-replica-owner-token');
        releaseInsert();
        const res = await pending;
        expect(res.status).toBe(200);
        expect(lockMap.get(lockKey)).toBe('other-replica-owner-token');
    });

    it('runs a funnel with caller-supplied steps without opening private Environment content', async () => {
        await start();
        const f = await fixture();
        expect((await ingest(f, { origin })).statusCode).toBe(200);
        const result = await app.inject({ method: 'POST', url: '/v1/hosted/analytics/query',
            headers: { authorization: `Bearer ${f.token}` }, payload: { operation: 'funnel', input: {
                serverId, environmentId: f.environmentId, since: 0, until: Date.now() + 10_000,
                steps: [{ event: 'pageview' }, { event: 'purchase' }],
            } } });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({ ok: true, result: { steps: [
            { event: 'pageview', actors: 1 }, { event: 'purchase', actors: 0 },
        ] } });
    });

    it('returns typed unavailable with no usage or ClickHouse writes when hosted is unset', async () => {
        delete process.env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL;
        await start();
        const f = await fixture();
        const result = await query(f);
        expect(result.statusCode).toBe(503);
        expect(result.json()).toEqual({ ok: false, code: 'hosted_analytics_not_configured' });
        expect(await usage(f)).toBeNull();
        expect(writes).toHaveLength(0);
    });

    it('sets the hosted ClickHouse TTL to the advertised Cloud analytics retention', async () => {
        await start();
        const f = await fixture();
        expect((await query(f)).statusCode).toBe(200);
        expect(ttlSql).toHaveLength(1);
        expect(ttlSql[0]).toContain(`INTERVAL ${HAPPIER_CLOUD_PLANS_CATALOG_V1.analytics.pro.retentionDays} DAY`);
    });

    it('refuses reads with a typed not-included code when the owner plan has no hosted analytics events', async () => {
        await start();
        const f = await fixture();
        await db.account.update({ where: { id: f.ownerId }, data: { plan: null } });
        const result = await query(f);
        expect(result.statusCode).toBe(403);
        expect(result.json()).toEqual({ ok: false, code: 'hosted_analytics_not_included' });
        expect(writes).toHaveLength(0);
    });

    it('serves the canonical browser analytics script at GET /v1/hosted/analytics/script.js and keeps visitor hashes stable across replicas', async () => {
        await start();
        const script = await app.inject({ method: 'GET', url: '/v1/hosted/analytics/script.js' });
        expect(script.statusCode).toBe(200);
        expect(script.headers['content-type']).toContain('application/javascript');
        expect(script.body).toContain('happierAnalytics');

        const { createHostedAnalyticsService } = await import('./hostedAnalyticsService');
        const envWithSecret = { ...process.env, HANDY_MASTER_SECRET: 'shared-cloud-visitor-secret' };
        const replicaA = createHostedAnalyticsService(envWithSecret);
        const replicaB = createHostedAnalyticsService(envWithSecret);
        const f = await fixture();
        const r1 = await replicaA.ingestHostedAnalyticsEvents({
            key: f.key,
            origin,
            ip: '198.51.100.42',
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0.0.0 Safari/537.36',
            body: { events: [{ name: '$pageview', path: '/' }] },
            privacyOptOut: false,
        });
        const r2 = await replicaB.ingestHostedAnalyticsEvents({
            key: f.key,
            origin,
            ip: '198.51.100.42',
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0.0.0 Safari/537.36',
            body: { events: [{ name: '$pageview', path: '/pricing' }] },
            privacyOptOut: false,
        });
        expect(r1.status).toBe(200);
        expect(r2.status).toBe(200);
        expect(writes).toHaveLength(2);
        expect(writes[0]?.[0]?.actor_id).toBeTruthy();
        expect(writes[1]?.[0]?.actor_id).toBe(writes[0]?.[0]?.actor_id);
    });
});

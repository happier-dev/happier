import { createHash, randomUUID } from 'node:crypto';
import type { VersionComparisonInputV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

import { createHostedAnalyticsService } from './hostedAnalyticsService';
import { createHostedDeploymentStoredContentInTx } from './deploymentStoredContent';

const serverId = `srv_${'a'.repeat(32)}`;

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('Counted close and Team Hosted Analytics writes on PostgreSQL', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) throw new Error('Run with the disposable PostgreSQL DB-contract runner');
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-counted-custody-', initEncrypt: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: serverId,
                HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: '100000',
                HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123',
                HAPPIER_PLANS__CONFIG: JSON.stringify({
                    v: 1, graceDays: 30, supporter: null, plans: [{ id: 'pro', name: 'Pro', limits: {
                        sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null,
                        pinnedSessions: 500, artifactStorageBytes: 60_000, voiceMinutesPerMonth: 60,
                        voiceConcurrentSessions: 2, hostedAnalyticsEventsPerMonth: 3,
                    }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
                    teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] },
                }),
            },
        });
    });
    afterEach(() => vi.unstubAllGlobals());
    afterAll(async () => { await harness?.close(); });

    it('defers a reading while an admitted pre-cutoff insert runs, then includes the completed write', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        const team = await db.team.create({ data: { name: 'Visitors Team', paidSeats: 1,
            memberships: { create: { accountId: owner.id, role: 'owner', status: 'active' } } } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Visitors', audience: [], owner: { kind: 'team', teamId: team.id },
        }));
        if (!source.ok) throw new Error(source.error);
        const projectSourceId = source.source.id;
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
        const key = `pub_${randomUUID()}`;
        const content = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, owner.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, {
            name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [],
        }, 'Production'));
        const environment = await db.deploymentEnvironment.create({ data: {
            ...content, projectSourceId, createdByAccountId: owner.id, controllerMachineId: machine.id,
            purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
            analyticsPublicKeyHash: createHash('sha256').update(key).digest('hex'),
        } });
        const now = Date.now();
        const comparison: VersionComparisonInputV1 = {
            testId: 'pricing', round: 1, allocationRevision: 2, mode: 'concurrent', state: 'running',
            enrollmentStartsAt: now - 60_000, enrollmentEndsAt: now + 60_000, evidenceEndsAt: now + 120_000,
            versions: [{ version: 'a', share: 5000, needed: 50 }, { version: 'b', share: 5000, needed: 50 }],
            goal: { id: 'purchase', kind: 'rate', unit: 'visitors', direction: 'higher', windowMs: 60_000,
                step: { event: 'purchase' } }, furtherGoals: [], limits: [], gaps: [],
        };
        const insertEntered = Promise.withResolvers<string>();
        const releaseInsert = Promise.withResolvers<void>();
        let stored = false;
        let failProbe = false;
        let comparisonReads = 0;
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body);
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE') || sql.startsWith('SELECT DISTINCT id')) {
                return new Response('');
            }
            if (sql.startsWith('INSERT INTO analytics_events')) {
                const queryId = url.searchParams.get('query_id');
                if (!queryId) throw new Error('Expected the admitted insert ID');
                insertEntered.resolve(queryId);
                await releaseInsert.promise;
                stored = true;
                return new Response('', { headers: { 'X-ClickHouse-Summary': '{"written_rows":1}' } });
            }
            if (sql.includes('FROM system.processes')) {
                if (failProbe) return new Response('', { status: 503 });
                const queryId = await insertEntered.promise;
                expect(url.searchParams.get('param_queryIds')).toContain(queryId);
                return Response.json({ observedAt: Math.floor(comparison.evidenceEndsAt / 1000), runningIds: [queryId] });
            }
            if (sql.includes('FROM system.query_log')) return new Response('');
            if (sql.includes('ARRAY JOIN JSONExtractArrayRaw(version_context)')) {
                comparisonReads++;
                return stored ? Response.json({ at: Math.floor(now / 86_400_000) * 86_400_000, version: 'a',
                    assigned: 1, displayed: 0, couldntShow: 0, waiting: 0, n0: 1, sum0: 0, sq0: 0, missing0: 0 }) : new Response('');
            }
            throw new Error(`Unexpected ClickHouse query: ${sql}`);
        });
        const analytics = createHostedAnalyticsService(process.env);
        const reading = () => analytics.readAdmittedVersionComparison(projectSourceId, environment.id, comparison,
            comparison.evidenceEndsAt, new AbortController().signal);
        const inserting = analytics.ingestHostedAnalyticsEvents({ key, ip: '192.0.2.1', privacyOptOut: false,
            body: { events: [{ id: 'assignment-one', name: '$version', actorId: 'visitor-one', versionContext: [{
                kind: 'test', testId: comparison.testId, round: 1, version: 'a', visitorId: 'visitor-one',
                allocationRevision: 2, outcome: 'assigned',
            }] }] },
        });
        try {
            await Promise.race([insertEntered.promise, inserting.then(result => { throw new Error(JSON.stringify(result)); })]);
            expect(await db.hostedUsageBucket.findFirst({ where: { ownerKind: 'team', ownerId: team.id, metric: 'analytics_events' } }))
                .toMatchObject({ settled: 1 });
            expect(await reading()).toEqual({ kind: 'pending', cause: 'hosted_analytics_writes_pending' });
            failProbe = true;
            expect(await reading()).toEqual({ kind: 'unavailable', cause: 'analytics_store_unavailable' });
            expect(comparisonReads).toBe(0);
        } finally {
            releaseInsert.resolve();
            expect(await inserting).toMatchObject({ status: 200, body: { accepted: 1 } });
        }
        expect(await reading()).toMatchObject({ kind: 'finished', result: { versions: [{ version: 'a', assigned: 1 }, { version: 'b', assigned: 0 }] } });
        expect(comparisonReads).toBe(1);
    });
});

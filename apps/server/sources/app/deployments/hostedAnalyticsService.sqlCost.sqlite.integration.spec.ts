import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createHostedAnalyticsService } from './hostedAnalyticsService';

const serverId = `srv_${'b'.repeat(32)}`;
const origin = 'https://analytics-cost.example.test';
const env = {
    HAPPIER_SQL_TELEMETRY: '1',
    HAPPIER_SERVER_IDENTITY_ID: serverId,
    HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1,
        graceDays: 30,
        supporter: null,
        plans: [{
            id: 'pro',
            name: 'Pro',
            limits: {
                sessionRetentionDays: 365,
                subagentRetentionDays: 30,
                toolOutputRetentionDays: null,
                pinnedSessions: 500,
                artifactStorageBytes: 60_000,
                voiceMinutesPerMonth: 60,
                voiceConcurrentSessions: 2,
                hostedAnalyticsEventsPerMonth: 1000,
            },
            prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
        }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] },
    }),
};

describe('Hosted analytics SQL transaction and cross-replica lock cost contracts', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-analytics-cost-', initAuth: true, initFiles: false });
    });

    beforeEach(() => {
        harness.resetEnv(env);
        vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
            const sql = String(input.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || (sql.startsWith('ALTER TABLE') && !sql.includes('DELETE WHERE'))) {
                return new Response();
            }
            if (sql.startsWith('INSERT INTO')) {
                const incoming = (init.body as FormData).get('incoming') as Blob;
                const count = (await incoming.text()).split('\n').filter(Boolean).length;
                return new Response('', { headers: { 'X-ClickHouse-Summary': JSON.stringify({ written_rows: count }) } });
            }
            if (sql.includes('SELECT DISTINCT id FROM analytics_events')) {
                return new Response('');
            }
            if (sql.includes('grouping(bucket)')) {
                return new Response(JSON.stringify({ isTotal: 1, bucket: 0, events: 0, actors: 0 }));
            }
            if (sql.includes('windowFunnel(')) {
                return new Response(JSON.stringify({ step: 1, actors: 0, median: null }));
            }
            throw new Error(`Unexpected ClickHouse query in cost test: ${sql}`);
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function createEnvironmentFixture() {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Hosted analytics cost',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
        const composeDocument = '{"services":{"web":{"image":"nginx:latest"}}}';
        const headerBytes = Buffer.from(encodePlainArtifactStoredContent({
            kind: 'deployment-environment.v1',
            title: 'Prod',
        }), 'base64');
        const bodyBytes = Buffer.from(encodePlainArtifactStoredContent({
            body: JSON.stringify(DeploymentEnvironmentContentV1Schema.parse({
                name: 'Prod',
                retainPreviousDeployments: 1,
                bindings: [],
                definition: {
                    kind: 'stored',
                    contentRevision: 1,
                    document: composeDocument,
                    profiles: [],
                    services: ['web'],
                    composeDigest: `sha256:${createHash('sha256').update(composeDocument).digest('hex')}`,
                },
                telemetryFunnel: {
                    revision: 1,
                    steps: [{ event: 'pageview' }, { event: 'purchase' }],
                },
            })),
        }), 'base64');
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                header: headerBytes,
                headerVersion: 1,
                body: bodyBytes,
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
            },
        });
        const reference = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const key = `pub_${randomUUID()}`;
        const environment = await db.deploymentEnvironment.create({
            data: {
                ...reference,
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                purpose: 'standard',
                protection: 'nonProduction',
                deployerMode: 'managers',
                telemetryEventsEnabled: true,
                analyticsPublicKeyHash: createHash('sha256').update(key).digest('hex'),
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                ...reference,
                environmentId: environment.id,
                role: 'runtime',
                sourceKind: 'plugin',
                pluginId: 'fixture',
                contributionLocalId: 'fixture',
                targetKind: 'service',
                state: 'configured',
                createdByAccountId: owner.id,
            },
        });
        const domainArtifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                kind: DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
                header: new Uint8Array(),
                body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array(),
            },
        });
        const domainReference = { contentArtifactId: domainArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const domainId = randomUUID();
        await db.deploymentDomain.create({
            data: {
                ...domainReference,
                id: domainId,
                environmentId: environment.id,
                targetLinkId: link.id,
                state: 'active',
                createdByAccountId: owner.id,
                capturedPlacements: {
                    kind: 'provider',
                    analyticsOrigin: origin,
                    content: domainReference,
                    environmentContent: reference,
                    targetLinkContent: reference,
                    installationPublicKey: 'fixture-key',
                    placement: {
                        serverId,
                        accountId: owner.id,
                        environmentId: environment.id,
                        targetLinkId: link.id,
                        domainId,
                        controller: { machineId: machine.id, installationId: 'fixture-installation' },
                        actionOperationId: 'fixture-operation',
                        requestId: 'fixture-request',
                    },
                },
            },
        });
        return { ownerId: owner.id, environmentId: environment.id, key };
    }

    it('admits environment, plan entitlement, and saved funnel content within one read snapshot transaction', async () => {
        const f = await createEnvironmentFixture();
        const service = createHostedAnalyticsService(process.env);
        const auth = { authenticationAuthority: 'present_user' as const };

        const trendRead = await captureSqlTelemetry(() => service.queryHostedAnalytics(
            f.ownerId,
            auth,
            'trend',
            { serverId, environmentId: f.environmentId, since: 0, until: Date.now() + 10_000, bucketMs: 60_000 },
        ));
        expect(trendRead.result.status).toBe(200);

        const funnelRead = await captureSqlTelemetry(() => service.queryHostedAnalytics(
            f.ownerId,
            auth,
            'funnel',
            { serverId, environmentId: f.environmentId, since: 0, until: Date.now() + 10_000 },
        ));
        expect(funnelRead.result.status).toBe(200);
        expect({ trendTx: trendRead.summary?.txCount, funnelTx: funnelRead.summary?.txCount })
            .toEqual({ trendTx: 1, funnelTx: 1 });
    });

    it('verifies public analytics origin in a single DeploymentDomain SQL query and ingests batches without per-event Redis locks', async () => {
        const f = await createEnvironmentFixture();
        const service = createHostedAnalyticsService(process.env);
        const events = Array.from({ length: 20 }, (_, i) => ({ id: `evt-${i}`, name: 'pageview', path: `/p/${i}` }));
        const preflight = await captureSqlTelemetry(() => service.preflightHostedAnalytics({
            key: f.key,
            origin,
        }));
        expect(preflight.result.status).toBe(204);
        expect({ txCount: preflight.summary?.txCount, ormCount: preflight.summary?.ormCount })
            .toEqual({ txCount: 1, ormCount: 2 });

        const response = await service.ingestHostedAnalyticsEvents({
            key: f.key,
            origin,
            ip: '127.0.0.1',
            body: { events },
            privacyOptOut: false,
        });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true, accepted: 20 });
    });
});

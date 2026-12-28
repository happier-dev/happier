import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import * as artifactStoredContent from '@/app/artifacts/artifactStoredContent';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import * as deploymentEnvironmentService from './deploymentEnvironmentService';
import { createHostedAnalyticsService, finishPendingHostedAnalyticsEnvironmentErasures } from './hostedAnalyticsService';

const serverId = `srv_${'b'.repeat(32)}`;
const origin = 'https://analytics-cost.example.test';
const env = {
    HAPPIER_SQL_TELEMETRY: '1',
    HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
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
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'hosted-analytics-cost-', initAuth: true, env });
    });

    beforeEach(() => {
        harness.resetEnv(env);
        vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
            const sql = String(input.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) {
                return new Response();
            }
            if (sql.startsWith('INSERT INTO')) {
                const incoming = (init.body as FormData).get('incoming') as Blob;
                const count = (await incoming.text()).split('\n').filter(Boolean).length;
                return new Response('', { headers: { 'X-ClickHouse-Summary': JSON.stringify({ written_rows: count }) } });
            }
            if (sql.includes('SELECT DISTINCT id FROM analytics_events') || sql.includes('ORDER BY analytics_events.at DESC LIMIT 1')) {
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

    it('reads the saved funnel for an Automation or API token like for the person', async () => {
        const f = await createEnvironmentFixture();
        const service = createHostedAnalyticsService(process.env);
        const auth = { authenticationAuthority: 'account_automation' as const };
        const window = { serverId, environmentId: f.environmentId, since: 0, until: Date.now() + 10_000 };

        expect(await service.queryHostedAnalytics(f.ownerId, auth, 'funnel', window)).toMatchObject({
            status: 200, body: { ok: true, result: { definition: { steps: [{ event: 'pageview' }, { event: 'purchase' }] } } },
        });
        expect(await service.queryHostedAnalytics(f.ownerId, auth, 'funnel', {
            ...window, steps: [{ event: 'signed_start' }, { event: 'signed_finish' }],
        })).toMatchObject({ status: 200, body: { ok: true, result: { definition: null } } });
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

    it('verifies plain domains and releases submitted claims without a separate transaction', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Hosted analytics plain domains cost',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
        const composeDocument = '{"services":{"web":{"image":"nginx:latest"}}}';
        const envArtifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Prod' }), 'base64'),
                headerVersion: 1,
                body: Buffer.from(encodePlainArtifactStoredContent({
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
                    })),
                }), 'base64'),
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
            },
        });
        const envRef = { contentArtifactId: envArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const key = `pub_${randomUUID()}`;
        const environment = await db.deploymentEnvironment.create({
            data: {
                ...envRef,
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
                ...envRef,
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

        const hostnames = ['d0.analytics-cost.example.test', 'd1.analytics-cost.example.test', 'd2.analytics-cost.example.test'];
        const domainRecords: Array<{ domainId: string; artifactId: string }> = [];
        for (const hostname of hostnames) {
            const domainArtifact = await db.artifact.create({
                data: {
                    id: randomUUID(),
                    accountId: owner.id,
                    kind: DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
                    header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'deployment-domain.v1', title: hostname }), 'base64'),
                    headerVersion: 1,
                    body: Buffer.from(encodePlainArtifactStoredContent({
                        body: JSON.stringify({
                            hostname,
                            target: { service: 'web', containerPort: 80 },
                            healthCheck: { path: '/', expectStatus: 200 },
                        }),
                    }), 'base64'),
                    bodyVersion: 1,
                    dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
                },
            });
            const domainRef = { contentArtifactId: domainArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            const domainId = randomUUID();
            await db.deploymentDomain.create({
                data: {
                    ...domainRef,
                    id: domainId,
                    environmentId: environment.id,
                    targetLinkId: link.id,
                    state: 'active',
                    createdByAccountId: owner.id,
                    capturedPlacements: {
                        kind: 'provider',
                        publicHttpsVerified: true,
                        content: domainRef,
                        environmentContent: envRef,
                        targetLinkContent: envRef,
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
            domainRecords.push({ domainId, artifactId: domainArtifact.id });
        }

        const service = createHostedAnalyticsService(process.env);
        const targetOrigin = `https://${hostnames[1]}`;
        // Cold preflight initializes the version-keyed plain domain origin cache.
        const coldPreflight = await service.preflightHostedAnalytics({ key, origin: targetOrigin });
        expect(coldPreflight.status).toBe(204);

        const openSpy = vi.spyOn(artifactStoredContent, 'openArtifactStoredContentBytes');
        try {
            const warmPreflight = await captureSqlTelemetry(() => service.preflightHostedAnalytics({
                key,
                origin: targetOrigin,
            }));
            expect(warmPreflight.result.status).toBe(204);
            const preflightBlobOpens = openSpy.mock.calls.length;
            openSpy.mockClear();

            const events = Array.from({ length: 20 }, (_, i) => ({ id: `plain-evt-${i}`, name: 'pageview', path: `/p/${i}` }));
            const warmIngest = await captureSqlTelemetry(() => service.ingestHostedAnalyticsEvents({
                key,
                origin: targetOrigin,
                ip: '127.0.0.1',
                body: { events },
                privacyOptOut: false,
            }));
            expect(warmIngest.result.status).toBe(200);
            expect(warmIngest.result.body).toEqual({ ok: true, accepted: 20 });
            const ingestBlobOpens = openSpy.mock.calls.length;

            expect({
                preflightBlobOpens,
                preflightTxCount: warmPreflight.summary?.txCount,
                preflightOrmCount: warmPreflight.summary?.ormCount,
                ingestBlobOpens,
                ingestTxCount: warmIngest.summary?.txCount,
                ingestClaimDeletes: warmIngest.summary?.sqlFingerprints
                    ?.filter(statement => statement.table === 'SimpleCache' && statement.verb === 'DELETE')
                    .reduce((count, statement) => count + statement.count, 0),
            }).toEqual({
                preflightBlobOpens: 0,
                preflightTxCount: 1,
                preflightOrmCount: 2,
                ingestBlobOpens: 0,
                // Public admission read snapshot + single atomic write transaction (claims, usage, batch quiescence).
                ingestTxCount: 2,
                ingestClaimDeletes: 1,
            });
        } finally {
            openSpy.mockRestore();
        }

        // Cache invalidation: incrementing artifact bodyVersion reflects updated hostname immediately.
        const updatedHostname = 'd1-updated.analytics-cost.example.test';
        await db.artifact.update({
            where: { id: domainRecords[1]!.artifactId },
            data: {
                bodyVersion: 2,
                body: Buffer.from(encodePlainArtifactStoredContent({
                    body: JSON.stringify({
                        hostname: updatedHostname,
                        target: { service: 'web', containerPort: 80 },
                        healthCheck: { path: '/', expectStatus: 200 },
                    }),
                }), 'base64'),
            },
        });
        await db.deploymentDomain.update({
            where: { id: domainRecords[1]!.domainId },
            data: { contentBodyVersion: 2 },
        });
        expect((await service.preflightHostedAnalytics({ key, origin: targetOrigin })).status).toBe(403);
        expect((await service.preflightHostedAnalytics({ key, origin: `https://${updatedHostname}` })).status).toBe(204);

        // Live DB state: deactivating the domain immediately revokes the origin.
        await db.deploymentDomain.update({
            where: { id: domainRecords[1]!.domainId },
            data: { state: 'warning' },
        });
        expect((await service.preflightHostedAnalytics({ key, origin: `https://${updatedHostname}` })).status).toBe(403);
    });

    it('batches hosted analytics ingest into one write transaction, one environment lock, and constant statements regardless of batch size', async () => {
        const f = await createEnvironmentFixture();
        const service = createHostedAnalyticsService(process.env);
        const lockSpy = vi.spyOn(deploymentEnvironmentService, 'lockDeploymentEnvironmentInTx');
        const countByTableVerb = (
            fingerprints: ReadonlyArray<{ table?: string | null; verb?: string; count: number }> | undefined,
            table: string,
            verb: string,
        ) => (fingerprints ?? [])
            .filter(statement => statement.table === table && statement.verb === verb)
            .reduce((total, statement) => total + statement.count, 0);

        try {
            // Warm up once so both N=5 and N=20 execute on an existing usage bucket.
            const warmup = await service.ingestHostedAnalyticsEvents({
                key: f.key,
                origin,
                ip: '127.0.0.1',
                body: { events: [{ id: 'batch-warmup', name: 'pageview', path: '/warmup' }] },
                privacyOptOut: false,
            });
            expect(warmup.status).toBe(200);
            lockSpy.mockClear();

            const smallEvents = Array.from({ length: 5 }, (_, i) => ({ id: `small-${i}`, name: 'pageview', path: `/s/${i}` }));
            const small = await captureSqlTelemetry(() => service.ingestHostedAnalyticsEvents({
                key: f.key,
                origin,
                ip: '127.0.0.1',
                body: { events: smallEvents },
                privacyOptOut: false,
            }));
            const smallLocks = lockSpy.mock.calls.length;
            lockSpy.mockClear();

            const largeEvents = Array.from({ length: 20 }, (_, i) => ({ id: `large-${i}`, name: 'pageview', path: `/l/${i}` }));
            const large = await captureSqlTelemetry(() => service.ingestHostedAnalyticsEvents({
                key: f.key,
                origin,
                ip: '127.0.0.1',
                body: { events: largeEvents },
                privacyOptOut: false,
            }));
            const largeLocks = lockSpy.mock.calls.length;

            expect(small.result).toMatchObject({ status: 200, body: { ok: true, accepted: 5 } });
            expect(large.result).toMatchObject({ status: 200, body: { ok: true, accepted: 20 } });

            const smallCounts = {
                txCount: small.summary?.txCount,
                sqlCount: small.summary?.sqlCount,
                envLocks: smallLocks,
                simpleCacheSelects: countByTableVerb(small.summary?.sqlFingerprints, 'SimpleCache', 'SELECT'),
                simpleCacheInserts: countByTableVerb(small.summary?.sqlFingerprints, 'SimpleCache', 'INSERT'),
                simpleCacheDeletes: countByTableVerb(small.summary?.sqlFingerprints, 'SimpleCache', 'DELETE'),
            };
            const largeCounts = {
                txCount: large.summary?.txCount,
                sqlCount: large.summary?.sqlCount,
                envLocks: largeLocks,
                simpleCacheSelects: countByTableVerb(large.summary?.sqlFingerprints, 'SimpleCache', 'SELECT'),
                simpleCacheInserts: countByTableVerb(large.summary?.sqlFingerprints, 'SimpleCache', 'INSERT'),
                simpleCacheDeletes: countByTableVerb(large.summary?.sqlFingerprints, 'SimpleCache', 'DELETE'),
            };

            // BEFORE F5: txCount=3 (1 read + 2 write Tx), envLocks=2, SimpleCache updateMany(N).
            // AFTER F5: txCount=2 (1 read + 1 write Tx), envLocks=1, constant statements across N=5 and N=20.
            expect(largeCounts).toEqual(smallCounts);
            expect(largeCounts).toMatchObject({
                txCount: 2,
                envLocks: 1,
                simpleCacheSelects: 1,
                simpleCacheInserts: 1,
                simpleCacheDeletes: 1,
            });
        } finally {
            lockSpy.mockRestore();
        }
    });

    it('uses the owner and claim ranges to recover a different event at the monthly cap', async () => {
        const f = await createEnvironmentFixture();
        const plans = JSON.parse(env.HAPPIER_PLANS__CONFIG);
        plans.plans[0].limits.hostedAnalyticsEventsPerMonth = 1;
        let fail = true;
        let terminal = false;
        let probes = 0;
        vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
            const sql = String(input.searchParams.get('query') ?? init.body).trim();
            if (/^(CREATE|ALTER) TABLE/u.test(sql) || sql.includes('SELECT DISTINCT id FROM analytics_events')) {
                return new Response('');
            }
            if (sql.startsWith('INSERT INTO')) {
                return fail ? new Response('', { status: 503 }) : new Response('', {
                    headers: { 'X-ClickHouse-Summary': '{"written_rows":1}' },
                });
            }
            if (sql.includes('FROM system.processes')) {
                probes++;
                return new Response(JSON.stringify({ observedAt: Math.floor(Date.now() / 1000), runningIds: [] }));
            }
            if (sql.includes('FROM system.query_log')) {
                probes++;
                const key = input.searchParams.get('param_queryIds');
                const queryId = key?.match(/[a-f0-9-]{36}/u)?.[0];
                return new Response(terminal && queryId ? JSON.stringify({ query_id: queryId }) : '');
            }
            throw new Error('Unexpected ClickHouse query in claim recovery test');
        });
        const service = createHostedAnalyticsService({ ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(plans) });
        const send = (id: string) => service.ingestHostedAnalyticsEvents({
            key: f.key, origin, ip: '127.0.0.1', body: { events: [{ id, name: 'pageview' }] }, privacyOptOut: false,
        });
        expect(await send('lost')).toMatchObject({ status: 503 });
        terminal = true;
        fail = false;
        expect(await send('replacement')).toMatchObject({ status: 200, body: { accepted: 1 } });
        const probesAfterSettlement = probes;
        expect(await send('refused')).toMatchObject({
            status: 429, body: { code: 'hosted_analytics_events_limit', current: 1 },
        });
        expect(probes).toBe(probesAfterSettlement);
    });

    it('sweeps K pending hosted analytics environment erasures with 1 marker read instead of 1 + K', async () => {
        const markerCount = 5;
        const markerKeys = Array.from({ length: markerCount }, (_, i) => `hosted-analytics.environment-erasure.v1:env-cost-${i}`);
        await db.simpleCache.createMany({
            data: markerKeys.map((key, i) => ({
                key,
                value: `hosted:source:src-cost-${i}:env-cost-${i}`,
            })),
        });

        const sweep = await captureSqlTelemetry(() => finishPendingHostedAnalyticsEnvironmentErasures(process.env));
        const countByTableVerb = (table: string, verb: string) => (sweep.summary?.sqlFingerprints ?? [])
            .filter(statement => statement.table === table && statement.verb === verb)
            .reduce((total, statement) => total + statement.count, 0);

        // BEFORE F5: txCount = 3*K (15), SimpleCache SELECT = 1 + 2*K (11), SimpleCache DELETE = 3*K (15).
        // AFTER F5: txCount = K (5), SimpleCache SELECT = 1 + K (6: 1 marker list + K quiescence reads), SimpleCache DELETE = K (5).
        expect({
            txCount: sweep.summary?.txCount,
            simpleCacheSelects: countByTableVerb('SimpleCache', 'SELECT'),
            simpleCacheDeletes: countByTableVerb('SimpleCache', 'DELETE'),
            remainingMarkers: await db.simpleCache.count({ where: { key: { in: markerKeys } } }),
        }).toEqual({
            txCount: markerCount,
            simpleCacheSelects: 1 + markerCount,
            simpleCacheDeletes: markerCount,
            remainingMarkers: 0,
        });
    });
});

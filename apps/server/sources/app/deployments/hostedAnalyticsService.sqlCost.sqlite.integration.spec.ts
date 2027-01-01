import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { ANALYTICS_INGEST_LIMITS_V1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import * as artifactStoredContent from '@/app/artifacts/artifactStoredContent';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests, pauseSqliteRequest } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import * as deploymentEnvironmentService from './deploymentEnvironmentService';
import { hostedAnalyticsInFlightPrefix, hostedAnalyticsPartition } from './hostedAnalyticsPartitionReads';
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

function meteredIngest(limit: number, publish?: (environmentId: string) => void) {
    const plans = JSON.parse(env.HAPPIER_PLANS__CONFIG);
    plans.plans[0].limits.hostedAnalyticsEventsPerMonth = limit;
    return createHostedAnalyticsService({ ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(plans) }, publish);
}

function ingestEvents(service: ReturnType<typeof createHostedAnalyticsService>, key: string, ids: readonly string[]) {
    return service.ingestHostedAnalyticsEvents({
        key, origin, ip: '127.0.0.1', body: { events: ids.map(id => ({ id, name: 'pageview' })) }, privacyOptOut: false,
    });
}

function installClaimRecoveryStore() {
    const state = {
        rejectInsert: true,
        lastInsert: null as string | null,
        terminalInsert: null as string | null,
        storedId: undefined as string | undefined,
        beforeStoredLookup: async () => {},
    };
    vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
        const query = String(input.searchParams.get('query') ?? init.body).trim();
        if (/^(CREATE|ALTER) TABLE/u.test(query)) return new Response('');
        if (query.startsWith('INSERT INTO')) {
            state.lastInsert = input.searchParams.get('query_id');
            if (state.rejectInsert) return new Response('', { status: 503 });
            const incoming = (init.body as FormData).get('incoming') as Blob;
            const count = (await incoming.text()).split('\n').filter(Boolean).length;
            return new Response('', { headers: { 'X-ClickHouse-Summary': JSON.stringify({ written_rows: count }) } });
        }
        if (query.includes('SELECT DISTINCT id FROM analytics_events')) {
            if (!state.storedId || !input.searchParams.get('param_ids')?.includes(state.storedId)) return new Response('');
            await state.beforeStoredLookup();
            return new Response(JSON.stringify({ id: state.storedId }));
        }
        if (query.includes('FROM system.processes')) {
            return new Response(JSON.stringify({ observedAt: Math.floor(Date.now() / 1000), runningIds: [] }));
        }
        if (query.includes('FROM system.query_log')) {
            const ids = input.searchParams.get('param_queryIds')?.match(/[a-f0-9-]{36}/gu) ?? [];
            return new Response(ids.filter(id => id === state.terminalInsert).map(query_id => JSON.stringify({ query_id })).join('\n'));
        }
        throw new Error('Unexpected ClickHouse query in claim recovery test');
    });
    return state;
}

describe('Hosted analytics SQL transaction and cross-replica lock cost contracts', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let claimRangeSql: DriverStatement[] | undefined;
    const recordRange = (statement: DriverStatement) => {
        if (claimRangeSql && /FROM "SimpleCache"\s+WHERE "key" >=/u.test(statement.query)) claimRangeSql.push(statement);
    };

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'hosted-analytics-cost-', initAuth: true, env,
            onPostgresStatement: recordRange,
            onSqliteStatementAttempt: query => recordRange({ query, params: [] }),
        });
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

    async function createEnvironmentFixture(ownerId?: string) {
        const owner = ownerId ? { id: ownerId }
            : await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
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
        return { ownerId: owner.id, projectSourceId: source.source.id, environmentId: environment.id, key };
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

    it('admits a Chart reader through the exact Hosted Analytics query without reading event data', async () => {
        const f = await createEnvironmentFixture();
        const service = createHostedAnalyticsService(process.env);
        const auth = { authenticationAuthority: 'present_user' as const };
        const window = { serverId, environmentId: f.environmentId, since: 0, until: Date.now() + 10_000 };

        const readStore = vi.fn(() => { throw new Error('Chart admission must not read the event store'); });
        vi.stubGlobal('fetch', readStore);
        expect(await service.queryHostedAnalytics(f.ownerId, auth, 'funnel', window, undefined, true)).toEqual({
            status: 200, body: { ok: true, result: { admitted: true } },
        });
        expect(await service.queryHostedAnalytics(f.ownerId, auth, 'funnel', { ...window, funnelId: 'absent' }, undefined, true))
            .toMatchObject({ status: 404, body: { ok: false, code: 'funnel_not_found' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        expect(await service.queryHostedAnalytics(other.id, auth, 'funnel', window, undefined, true))
            .toMatchObject({ status: 404, body: { ok: false, code: 'deployment_unavailable' } });
        expect(readStore).not.toHaveBeenCalled();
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
                ingestVersionReads: warmIngest.summary?.sqlFingerprints
                    ?.filter(statement => statement.table === 'DeploymentVersion' && statement.verb === 'SELECT')
                    .reduce((count, statement) => count + statement.count, 0),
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
                ingestVersionReads: 0,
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

    it('keeps ClickHouse requests and SQL statements constant for normal batches and duplicates followed by actor erasure', async () => {
        const measures = [];
        for (const size of [2, 20]) {
            const f = await createEnvironmentFixture();
            const actorId = 'visitor';
            let stored: { id: string; actor_id: string }[] = [];
            let requests = 0;
            let writes = 0;
            let afterLookup: (() => Promise<void>) | undefined;
            vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
                requests++;
                const sql = String(input.searchParams.get('query') ?? init.body).trim();
                const actor = input.searchParams.get('param_actorId');
                if (sql.includes('DELETE WHERE')) {
                    stored = stored.filter(row => row.actor_id !== actor);
                    return new Response('');
                }
                if (/^(CREATE|ALTER) TABLE/u.test(sql)) return new Response('');
                if (sql.startsWith('INSERT INTO')) {
                    const incoming = (init.body as FormData).get('incoming') as Blob;
                    const rows: { id: string; actor_id: string }[] = (await incoming.text()).split('\n').map(line => JSON.parse(line));
                    stored.push(...rows);
                    writes++;
                    return new Response('', { headers: { 'X-ClickHouse-Summary': JSON.stringify({ written_rows: rows.length }) } });
                }
                if (sql.includes('SELECT DISTINCT id FROM analytics_events')) {
                    const ids = input.searchParams.get('param_ids');
                    const found = stored.filter(row => (actor === null || row.actor_id === actor) && ids?.includes(`'${row.id}'`));
                    const after = afterLookup;
                    afterLookup = undefined;
                    await after?.();
                    return new Response(found.map(({ id }) => JSON.stringify({ id })).join('\n'));
                }
                if (sql.includes('SELECT count() AS deleted')) {
                    return new Response(JSON.stringify({ deleted: stored.filter(row => row.actor_id === actor).length }));
                }
                if (sql.includes('AS beforeNs')) return new Response(JSON.stringify({ beforeNs: '1' }));
                if (sql.includes('AS identity')) return new Response('');
                throw new Error(`Unexpected ClickHouse query: ${sql}`);
            });
            const service = meteredIngest(1000);
            const submit = (prefix: string, actorId: string) => service.ingestHostedAnalyticsEvents({
                key: f.key, origin, ip: '127.0.0.1', privacyOptOut: false,
                body: { events: Array.from({ length: size }, (_, i) => ({ id: `${prefix}-${i}`, name: 'pageview', actorId })) },
            });
            expect(await ingestEvents(service, f.key, ['warmup'])).toMatchObject({ status: 200, body: { accepted: 1 } });

            requests = 0;
            const normal = await captureSqlTelemetry(() => submit('normal', 'other'));
            expect(normal.result).toMatchObject({ status: 200, body: { accepted: size } });
            const normalRequests = requests;

            requests = 0;
            afterLookup = async () => {
                expect(await submit('duplicate', actorId)).toMatchObject({ status: 200, body: { accepted: size } });
            };
            const overlap = await captureSqlTelemetry(async () => {
                expect(await submit('duplicate', actorId)).toMatchObject({ status: 200, body: { accepted: 0 } });
                return service.queryHostedAnalytics(f.ownerId, { authenticationAuthority: 'present_user' }, 'deleteActor',
                    { serverId, environmentId: f.environmentId, actorId });
            });
            expect(overlap.result).toMatchObject({ status: 200, body: { result: { deleted: size } } });
            expect(writes).toBe(3);
            expect(stored.filter(row => row.actor_id === actorId)).toHaveLength(0);
            expect(await db.hostedUsageBucket.findFirstOrThrow({
                where: { ownerKind: 'account', ownerId: f.ownerId, metric: 'analytics_events' },
            })).toMatchObject({ reserved: 0, settled: 1 + 2 * size });
            expect(normal.summary?.txCount).toBe(2);
            expect(normal.summary?.sqlCount).toBeGreaterThan(0);
            expect(overlap.summary?.sqlCount).toBeGreaterThan(0);
            measures.push({
                normal: { sql: normal.summary?.sqlCount, requests: normalRequests },
                overlap: { sql: overlap.summary?.sqlCount, requests },
            });
        }
        expect(measures[0]?.normal.requests).toBe(3);
        expect(measures[1]).toEqual(measures[0]);
    });

    it('uses the charged owner to recover a different event at the monthly cap', async () => {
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

    it('returns only this payer’s current-period claim from the quota recovery read', async () => {
        const f = await createEnvironmentFixture();
        installClaimRecoveryStore();
        const service = meteredIngest(1);
        expect(await ingestEvents(service, f.key, ['lost'])).toMatchObject({ status: 503 });

        const prefix = `${hostedAnalyticsInFlightPrefix(hostedAnalyticsPartition(f.projectSourceId, f.environmentId))}event:`;
        const own = await db.simpleCache.findFirstOrThrow({ where: { key: { startsWith: prefix } } });
        const monthStart = new Date(Date.UTC(own.createdAt.getUTCFullYear(), own.createdAt.getUTCMonth(), 1));
        await db.simpleCache.update({ where: { key: own.key }, data: { createdAt: monthStart } });
        const foreignValue = own.value.replace(`:account:${f.ownerId}:`, `:account:${randomUUID()}:`);
        const rows = Array.from({ length: 96 }, (_, i) => ({
            key: prefix + createHash('sha256').update(`foreign-${i}`).digest('hex'),
            value: foreignValue,
            createdAt: monthStart,
        }));
        await db.simpleCache.createMany({ data: [...rows, {
            key: prefix + createHash('sha256').update('previous-month').digest('hex'),
            value: own.value,
            createdAt: new Date(monthStart.getTime() - 1),
        }] });

        const reads: unknown[] = [];
        const stop = observePrismaRequests(db, { after: (request, result) => {
            if (request.action === 'queryRaw' && /FROM ["`]SimpleCache["`]\s+WHERE ["`]key["`] >=/u.test(request.rawSql ?? '')) {
                reads.push(result);
            }
        } });
        try {
            expect(await ingestEvents(service, f.key, ['refused'])).toMatchObject({
                status: 429, body: { code: 'hosted_analytics_events_limit', current: 1 },
            });
        } finally {
            stop();
        }
        expect(reads.map(read => Array.isArray(read) ? read.length : read)).toEqual([1]);
        expect(reads).toEqual([[expect.objectContaining({ key: own.key })]]);
    });

    it('uses one indexed claim range and attempts admission once at a settled cap', async () => {
        const f = await createEnvironmentFixture();
        const service = meteredIngest(1);
        expect(await ingestEvents(service, f.key, ['stored'])).toMatchObject({ status: 200, body: { accepted: 1 } });

        const noise = Array.from({ length: 6000 }, (_, i) => ({ key: `unrelated-${i}`, value: 'noise' }));
        for (const chunk of portableQueryChunks({ values: noise, bindingsPerValue: 4 })) {
            await db.simpleCache.createMany({ data: [...chunk] });
        }
        const counts = [];
        const environmentIds = [f.environmentId];
        const provider = getDbProviderFromEnv(process.env, 'postgres');
        for (const size of [2, 20]) {
            const rows = Array.from({ length: size - environmentIds.length }, () => ({
                id: randomUUID(),
                projectSourceId: f.projectSourceId,
                createdByAccountId: f.ownerId,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            }));
            for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 8 })) {
                await db.deploymentEnvironment.createMany({ data: [...chunk] });
            }
            environmentIds.push(...rows.map(row => row.id));

            const captured: DriverStatement[] = [];
            claimRangeSql = captured;
            const { result, summary } = await captureSqlTelemetry(() => ingestEvents(service, f.key, [`refused-${size}`]))
                .finally(() => { claimRangeSql = undefined; });
            expect(result).toMatchObject({ status: 429, body: { code: 'hosted_analytics_events_limit', current: 1 } });
            const statements = summary?.sqlFingerprints ?? [];
            const count = (table: string, verb: string) => statements.reduce((total, entry) =>
                total + (entry.table === table && entry.verb === verb ? entry.count : 0), 0);
            counts.push({
                environments: size,
                claimReads: count('SimpleCache', 'SELECT'),
                bucketUpdates: count('HostedUsageBucket', 'UPDATE'),
                sql: summary?.sqlCount,
            });

            if (provider === 'sqlite' || provider === 'postgres') {
                expect(captured).toHaveLength(1);
                const { query, params } = captured[0]!;
                if (provider === 'sqlite') {
                    const plan = await db.$queryRawUnsafe<{ detail: string }[]>(
                        `EXPLAIN QUERY PLAN ${query}`, `account:${f.ownerId}`, 0, Date.UTC(3000, 0),
                    );
                    expect(plan.some(({ detail }) => /SCAN .*SimpleCache/u.test(detail))).toBe(false);
                    expect(plan.map(({ detail }) => detail).join(' ')).toContain('SimpleCache_hosted_analytics_payer_createdAt_idx');
                } else {
                    const plan = await db.$queryRawUnsafe<unknown[]>(`EXPLAIN (FORMAT JSON) ${query}`, ...params);
                    const json = JSON.stringify(plan);
                    expect(json).not.toContain('"Node Type":"Seq Scan"');
                    expect(json).toContain('SimpleCache_hosted_analytics_payer_createdAt_idx');
                }
            }
        }
        expect(counts).toEqual([
            { environments: 2, claimReads: 2, bucketUpdates: 1, sql: expect.any(Number) },
            { environments: 20, claimReads: 2, bucketUpdates: 1, sql: counts[0]?.sql },
        ]);
    });

    it('batches ClickHouse quota recovery by partition and settles each proven event', async () => {
        type Outcome = 'unknown' | 'absent' | 'stored' | 'storedWithoutTerminalProof';
        const counts: Record<string, number> = {};
        const measure = async (label: string, outcomes: readonly (readonly Outcome[])[], {
            failFirstLookup = false, eventsPerSubmission = 1, expire = false, idSuffix = '',
        } = {}) => {
            const first = await createEnvironmentFixture();
            const partitions = outcomes.length === 2 ? [first, await createEnvironmentFixture(first.ownerId)] : [first];
            const limit = outcomes.flat().length;
            const published: string[] = [];
            const terminal = new Set<string>();
            const stored = new Map<string, Set<string>>();
            let lastInsert: string | null = null;
            let writeBefore = 0;
            let measuring = false;
            let failedPartition: string | undefined;
            counts[label] = 0;
            vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
                const sql = String(input.searchParams.get('query') ?? init.body).trim();
                if (/^(CREATE|ALTER) TABLE/u.test(sql)) return new Response('');
                if (sql.startsWith('INSERT INTO')) {
                    lastInsert = input.searchParams.get('query_id');
                    writeBefore = Math.max(writeBefore, Number(input.searchParams.get('param_writeBefore')));
                    return new Response('', { status: 503 });
                }
                if (sql.includes('FROM system.processes')) {
                    if (measuring) counts[label]!++;
                    const observedAt = measuring && expire ? writeBefore : 0;
                    return new Response(JSON.stringify({ observedAt, runningIds: [] }));
                }
                if (sql.includes('FROM system.query_log')) {
                    if (measuring) counts[label]!++;
                    const ids = input.searchParams.get('param_queryIds')?.match(/[a-f0-9-]{36}/gu) ?? [];
                    return new Response(ids.filter(id => terminal.has(id)).map(query_id => JSON.stringify({ query_id })).join('\n'));
                }
                if (sql.includes('SELECT DISTINCT id FROM analytics_events')) {
                    const ids = input.searchParams.get('param_ids')?.match(/claim-\d+!*/gu) ?? [];
                    if (measuring && ids.length) {
                        counts[label]!++;
                        // ClickHouse 24.8 applies http_max_field_value_size before decoding URL parameters.
                        const encodedIds = input.search.match(/[?&]param_ids=([^&]*)/u)?.[1] ?? '';
                        if (encodedIds.length > 128 * 1024) return new Response('', { status: 400 });
                        const partition = input.searchParams.get('param_partition')!;
                        if (failFirstLookup && !failedPartition) failedPartition = partition;
                        if (failedPartition === partition) return new Response('', { status: 503 });
                        return new Response(ids.filter(id => stored.get(partition)?.has(id)).map(id => JSON.stringify({ id })).join('\n'));
                    }
                    return new Response('');
                }
                throw new Error('Unexpected ClickHouse query in claim recovery test');
            });

            const service = meteredIngest(limit, id => published.push(id));
            const groups = partitions.map((fixture, index) => {
                const partition = hostedAnalyticsPartition(fixture.projectSourceId, fixture.environmentId);
                const events = outcomes[index]!.map((outcome, i) => ({ id: `claim-${i}${idSuffix}`, outcome }));
                return { fixture, partition, events };
            });
            for (const { fixture, partition, events } of groups) {
                for (let offset = 0; offset < events.length; offset += eventsPerSubmission) {
                    const submission = events.slice(offset, offset + eventsPerSubmission);
                    lastInsert = null;
                    expect(await ingestEvents(service, fixture.key, submission.map(event => event.id))).toMatchObject({ status: 503 });
                    expect(lastInsert).toBeTruthy();
                    if (submission.every(event => event.outcome === 'absent' || event.outcome === 'stored')) terminal.add(lastInsert!);
                }
                stored.set(partition, new Set(events.filter(event =>
                    event.outcome === 'stored' || event.outcome === 'storedWithoutTerminalProof').map(event => event.id)));
            }

            measuring = true;
            const absent = outcomes.flat().filter(outcome => outcome === 'absent').length;
            const refused = await ingestEvents(service, first.key, Array.from({ length: absent + 1 }, (_, i) => `new-${i}`));
            if (failFirstLookup) {
                expect(failedPartition).toBeDefined();
                const survivingStoreLookup = groups.some(group => group.partition !== failedPartition
                    && group.events.some(event => event.outcome === 'stored'));
                expect(counts[label]).toBe(survivingStoreLookup ? 7 : 6);
            }
            const settled = groups.filter(group => group.partition !== failedPartition);
            const refunded = settled.flatMap(group => group.events).filter(event => event.outcome === 'absent').length;
            expect(refused).toMatchObject({
                status: 429, body: { code: 'hosted_analytics_events_limit', current: limit - refunded },
            });
            expect(published.sort()).toEqual(settled.filter(group => group.events.some(event => event.outcome === 'stored'))
                .map(group => group.fixture.environmentId).sort());
            for (const { partition, events } of groups) {
                const prefix = `${hostedAnalyticsInFlightPrefix(partition)}event:`;
                const remaining = await db.simpleCache.findMany({ where: { key: { startsWith: prefix } }, select: { key: true } });
                expect(remaining.map(row => row.key).sort()).toEqual(events
                    .filter(event => partition === failedPartition || event.outcome === 'unknown' || event.outcome === 'storedWithoutTerminalProof')
                    .map(event => prefix + createHash('sha256').update(event.id).digest('hex')).sort());
            }
        };

        for (const outcome of ['unknown', 'absent', 'stored'] as const) {
            for (const size of [2, 20]) {
                await measure(`${outcome} ${size}`, [Array.from({ length: size }, () => outcome)]);
            }
        }
        const mixed = [['stored', 'absent', 'unknown'], ['absent', 'absent', 'unknown']] as const;
        await measure('mixed', mixed);
        await measure('failed lookup', mixed, { failFirstLookup: true });
        await measure('expired duplicate', [['storedWithoutTerminalProof', 'stored', 'absent']], { expire: true });
        const batchEvents = ANALYTICS_INGEST_LIMITS_V1.batchEvents;
        await measure('beyond one batch', [Array.from({ length: batchEvents + 1 }, () => 'stored')], {
            eventsPerSubmission: batchEvents,
        });
        expect(counts).toEqual({
            'unknown 2': 2, 'unknown 20': 2,
            'absent 2': 3, 'absent 20': 3,
            'stored 2': 4, 'stored 20': 4,
            mixed: 7, 'failed lookup': expect.any(Number),
            'expired duplicate': 3, 'beyond one batch': 8,
        });
        // Six of these IDs fit in one ClickHouse query parameter.
        await measure('long IDs', [Array.from({ length: 12 }, () => 'stored')], {
            eventsPerSubmission: 2, idSuffix: '!'.repeat(7 * 1024),
        });
        expect(counts['long IDs']).toBe(8);
    });

    it('promotes a prepaid batch in one compare-and-update without changing its creation period', async () => {
        const f = await createEnvironmentFixture();
        const store = installClaimRecoveryStore();
        const service = meteredIngest(1000);
        const counts = [];
        for (const size of [2, 20, ANALYTICS_INGEST_LIMITS_V1.batchEvents]) {
            store.rejectInsert = true;
            store.terminalInsert = null;
            const ids = Array.from({ length: size }, (_, i) => `replay-${size}-${i}`);
            expect(await ingestEvents(service, f.key, ids)).toMatchObject({ status: 503 });

            const prefix = `${hostedAnalyticsInFlightPrefix(hostedAnalyticsPartition(f.projectSourceId, f.environmentId))}event:`;
            const originalPeriod = new Date(Date.UTC(2025, 0, 15));
            await db.simpleCache.updateMany({ where: { key: { startsWith: prefix } }, data: { createdAt: originalPeriod } });
            store.terminalInsert = store.lastInsert;
            const changes = await captureSqlTelemetry(() => ingestEvents(service, f.key, ids));
            expect(changes.result).toMatchObject({ status: 503 });
            counts.push(changes.summary?.sqlFingerprints?.reduce((total, entry) =>
                total + (entry.table === 'SimpleCache' && (entry.verb === 'UPDATE' || entry.verb === 'WITH') ? entry.count : 0), 0));
            const claims = await db.simpleCache.findMany({
                where: { key: { startsWith: prefix } },
                select: { createdAt: true },
            });
            expect(claims).toHaveLength(size);
            expect(claims.every(({ createdAt }) => createdAt.getTime() === originalPeriod.getTime())).toBe(true);
            await db.simpleCache.deleteMany({ where: { key: { startsWith: prefix } } });
        }
        expect(counts).toEqual([1, 1, 1]);
    });

    it('retries when another recovery frees a unit before the claim read', async () => {
        const f = await createEnvironmentFixture();
        const store = installClaimRecoveryStore();
        const service = meteredIngest(1);
        expect(await ingestEvents(service, f.key, ['lost'])).toMatchObject({ status: 503 });
        store.terminalInsert = store.lastInsert;
        store.rejectInsert = false;

        // Pause the first refusal just before it reads open claims.
        const pause = pauseSqliteRequest(request => request.action === 'queryRaw'
            && /FROM ["`]SimpleCache["`]\s+WHERE ["`]key["`] >=/u.test(request.rawSql ?? ''));
        const waiting = ingestEvents(service, f.key, ['replacement']);
        try {
            await Promise.race([pause.reached, waiting.then(() => {
                throw new Error('The capped request never reached recovery');
            })]);
            // This other request settles the claim, then refuses its own two-event batch.
            expect(await ingestEvents(service, f.key, ['large-a', 'large-b'])).toMatchObject({
                status: 429, body: { code: 'hosted_analytics_events_limit', current: 0 },
            });
        } finally {
            pause.restore();
        }
        expect(await waiting).toMatchObject({ status: 200, body: { accepted: 1 } });
    });

    it('publishes the observed Analytics change only from the recovery that removes the exact claim', async () => {
        const f = await createEnvironmentFixture();
        const store = installClaimRecoveryStore();
        const changes: string[] = [];
        const service = meteredIngest(1, environment => changes.push(environment));
        expect(await ingestEvents(service, f.key, ['lost'])).toMatchObject({ status: 503 });
        expect(changes).toEqual([]);

        store.terminalInsert = store.lastInsert;
        store.storedId = 'lost';
        const bothRead = Promise.withResolvers<void>();
        let lookups = 0;
        store.beforeStoredLookup = async () => {
            if (++lookups === 2) bothRead.resolve();
            await bothRead.promise;
        };

        const results = await Promise.all(['other-a', 'other-b'].map(id => ingestEvents(service, f.key, [id])));
        expect(results).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
            status: 429, body: expect.objectContaining({ code: 'hosted_analytics_events_limit', current: 1 }),
        })));
        expect(lookups).toBe(2);
        expect(changes).toEqual([f.environmentId]);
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

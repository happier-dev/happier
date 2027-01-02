import { createDeferred } from '@/testkit/createDeferred';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readArtifactKindsChangeHintV1 } from '@happier-dev/protocol/changes';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { prepareScheduledMediaKeyHandoff } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { openSessionDataKeyBundleV0, sealAesGcmPayloadWebCrypto, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { cloudCrawlRows, createCrawlRecord, projectHostedBingObservation } from '@happier-dev/plugins-seo/hosted';
import type { GrowthRow } from '@happier-dev/protocol/growth/growthPlacementV1';
import { SOCIAL_SCHEDULED_POST_BODY_PATH_V1, SocialScheduledPostActionInputSchemasV1 } from '@happier-dev/protocol/growth/socialScheduledPostActionsV1';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { WorkflowTriggerRunNowRequestV1Schema, WorkflowTriggerUpdateRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { openWorkflowFinalResultStoredEnvelopeV1, openWorkflowRunAcceptedContentStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { GSC_OAUTH_SCOPE, SEO_PLUGIN_ID } from '@happier-dev/plugins-seo/identity';
import { BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerScheduledJobV1Schema, type BrokerScheduledJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { enrollGscBrokerScheduleFixture, gscAppCallbackUrl, gscBrokerCallbackUrl, gscDailySchedule } from '@/app/deployments/privateBroker/privateBrokerGsc.composed.testFixture';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/plugin-sdk/actions';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as social from '@happier-dev/plugins-social/manifest';
import { SOCIAL_ACTIONS } from '@happier-dev/plugins-social/action-ids';
import { scheduledPosts, SOCIAL_BROKER_PUBLISH_ACTION_ID } from '@happier-dev/plugins-social/scheduled-posts';
import { registerCloudScheduledSocialPostRoutes } from '@/app/growth/cloudScheduledSocialPostRoutes';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { provisionHomeGscConsent } from '@/app/growth/homeGscConsent.testkit';
import { seoHistoryRowId } from '../../../../../packages/plugins/seo/src/crawlRepository';
import { cancelAutomationRun } from '@/app/automations/automationRunService';
import { reconcileAutomationDefinition } from '@/app/automations/automationCrudService';
import { readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { registerGrowthMediaDeliveryRoute } from '@/app/api/routes/growthMediaDelivery';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { growthPlacementRoutes } from '@/app/api/routes/growthPlacementRoutes';
import { GROWTH_MEDIA_DELIVERY_PATH } from '@/app/growth/growthMediaDelivery';
import { growthMediaGrantKey } from '@/app/growth/growthMediaGrantKey';
import { startHostedGrowthMediaDelivery } from '@/app/growth/hostedGrowthMediaDelivery';
import { readConfiguredGrowthWorkerRecipientPublic } from '@/app/growth/growthWorkerRecipient';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { isVerifiedCloudGrowthJobKind, selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import { runAutomationNow } from '@/app/automations/automationCrudService';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { CLOUD_AUTOMATION_LEASE_MS, claimNextCloudAutomationRun, settleCloudAutomationRun, startCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { reconcileStoppedCloudSeoCrawlPages, recordCloudSeoCrawlPageProgress,
    reserveCloudGrowthOccurrenceUsage } from '@/app/automations/automationCloudGrowthUsage';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { decryptString } from '@/modules/encrypt';

import * as execution from './growthWorker';

// A process keeps the first Home identity it reads, so every test here shares this one.
const serverId = `srv_${'a'.repeat(32)}`;
const env = {
    HAPPIER_SERVER_IDENTITY_ID: serverId,
    HAPPIER_PUBLIC_SERVER_URL: 'https://worker.example',
    HAPPIER_GSC_OAUTH_WEB_CLIENT: JSON.stringify({ clientId: 'gsc-client', clientSecret: 'gsc-secret' }),
    HAPPIER_HOSTED_SQL_CONCURRENCY: '1',
    HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES: '4096',
    HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES: '4096',
    HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES: '1',
    HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT: '8',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
    v: 1, graceDays: 30, supporter: null,
    plans: [{ id: 'pro', name: 'Pro', limits: {
        sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
        pinnedSessions: null, artifactStorageBytes: null, growthCrawlPagesPerMonth: 3, growthGscSyncsPerMonth: 2,
        growthSocialJobsPerMonth: 2,
        hostedAnalyticsEventsPerMonth: 3, hostedIngressEventsPerMonth: 3,
    }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
    teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
}) };

const account = (plan?: string) => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan } });
const signal = () => new AbortController().signal;
const usage = (ownerId: string, metric: string) => db.hostedUsageBucket.findFirst({ where: { ownerId, metric } });

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
    return { promise, resolve, reject };
}

async function cloudSite(accountId: string) {
    const siteId = randomUUID();
    const store = createHostedGrowthStore(accountId);
    await expect(store.createPlacement(siteId, { kind: 'cloud' })).resolves.toMatchObject({ ok: true });
    return { store, siteId };
}

/** An Environment whose Analytics the Account may read. */
async function analyticsEnvironment(accountId: string) {
    const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
        serverId, requestKey: randomUUID(), name: 'Analytics source', audience: [],
    }));
    if (!source.ok) throw new Error(source.error);
    const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture',
        header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), bodyVersion: 1 } });
    const { id } = await db.deploymentEnvironment.create({ data: {
        contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        projectSourceId: source.source.id, createdByAccountId: accountId,
        purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
    } });
    return id;
}

function seoTarget(siteId: string, baseUrl = 'http://93.184.216.34', maxPages = 3) {
    return { siteId, jobKind: 'seo_crawl' as const, baseUrl, maxPages };
}

async function savedSeoAutomation(accountId: string, target: Omit<ReturnType<typeof seoTarget>, 'maxPages'> & { maxPages?: number; noSitemapPageLimit?: number }) {
    return db.automation.create({ data: {
        accountId, name: 'Cloud SEO crawl', templateCiphertext: 'opaque-seo-definition',
        templateVersion: 1, cloudSiteId: target.siteId, cloudJobKind: target.jobKind, cloudGrowthTarget: target,
    } });
}

async function startSeoRun(accountId: string, automationId: string) {
    const run = await runAutomationNow({ accountId, automationId });
    if (!run) throw new Error('Expected the Cloud SEO Run to be admitted');
    return run;
}

async function waitSeoRun(id: string) {
    let run = await db.automationRun.findUniqueOrThrow({ where: { id } });
    await vi.waitFor(async () => {
        run = await db.automationRun.findUniqueOrThrow({ where: { id } });
        expect(run.finishedAt).not.toBeNull();
    }, { timeout: 5_000 });
    return run;
}

function siteNetwork(response: (path: string) => { status: number; body?: string; location?: string }) {
    // Replace the socket boundary while retaining the real DNS validation and pinned Node request options.
    return vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) => {
        const request = Object.assign(new EventEmitter(), { end() {
            const row = response(options.path!);
            receive(Object.assign(Readable.from(row.body ? [Buffer.from(row.body)] : []), {
                statusCode: row.status, headers: row.location ? { location: row.location } : {},
            }));
        } });
        return request;
    }) as typeof http.request);
}

describe('Growth worker SQLite execution', () => {
    let harness: LightSqliteHarness;
    let worker: ReturnType<typeof execution.startGrowthWorker>;
    let observedSql: string[] | null = null;
    let failSocialHistoryWrite = false;
    let failSocialRepair = false;
    let failSocialRunSettlement = false;
    let socialHistoryWrites = 0;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-growth-worker-', initAuth: true,
            initEncrypt: true, initFiles: true, env,
            onSqliteStatementAttempt(sql) {
                observedSql?.push(sql);
                if (failSocialRunSettlement && sql.includes('UPDATE') && sql.includes('AutomationRun') && sql.includes('finishedAt')) {
                    failSocialRunSettlement = false;
                    throw new Error('injected_social_run_settlement_failure');
                }
                if (failSocialHistoryWrite && sql.includes('UPDATE') && sql.includes('UserKVStore')) {
                    socialHistoryWrites++;
                    if (socialHistoryWrites === 2 || (failSocialRepair && socialHistoryWrites === 3)) {
                        throw new Error('injected_social_history_write_failure');
                    }
                }
            } });
    }, 120_000);
    beforeEach(() => {
        worker = execution.startGrowthWorker({ env });
    });
    afterEach(async () => {
        observedSql = null;
        failSocialHistoryWrite = false;
        failSocialRepair = false;
        failSocialRunSettlement = false;
        socialHistoryWrites = 0;
        await worker?.stop();
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });
    afterAll(async () => { await harness?.close(); });

    it('accepts only the deployed crawl kind and rejects caller-supplied entry points', () => {
        expect(isVerifiedCloudGrowthJobKind('gsc_sync')).toBe(true);
        expect(selectVerifiedCloudGrowthJob('gsc_sync')).not.toBeNull();
        expect(selectVerifiedCloudGrowthJob('account.entry')).toBeNull();
        expect(selectVerifiedCloudGrowthJob('__proto__')).toBeNull();
        const crawl = selectVerifiedCloudGrowthJob('seo_crawl');
        expect(crawl?.input.safeParse({ kind: 'seo_crawl', baseUrl: 'https://example.com', maxPages: 2 }).success).toBe(true);
        expect(crawl?.input.safeParse({
            kind: 'seo_crawl', baseUrl: 'https://example.com', maxPages: 2, entrypoint: '/tmp/plugin.js',
        }).success).toBe(false);
    });

    it('leaves due Cloud work unclaimed until a shared execution slot is free', async () => {
        await worker.stop();
        const held = deferred<void>();
        let entered = 0;
        vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) => {
            const request = Object.assign(new EventEmitter(), { end() {
                entered++;
                void held.promise.then(() => receive(Object.assign(Readable.from(
                    options.path === '/' ? [Buffer.from('<title>Hosted</title>')] : []), {
                    statusCode: options.path === '/' ? 200 : 404, headers: {},
                })));
            } });
            return request;
        }) as typeof http.request);
        const runs: string[] = [];
        for (let i = 0; i < 3; i++) {
            const owner = await account('pro');
            const { siteId } = await cloudSite(owner.id);
            const automation = await savedSeoAutomation(owner.id, seoTarget(siteId));
            runs.push((await startSeoRun(owner.id, automation.id)).id);
        }
        worker = execution.startGrowthWorker({ env: { ...env, HAPPIER_GROWTH_WORKER_CONCURRENCY: '2' } });
        try {
            await vi.waitFor(() => expect(entered).toBeGreaterThanOrEqual(2));
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(entered).toBe(2);
            expect(await db.automationRun.count({ where: { id: { in: runs }, state: 'queued' } })).toBe(1);
        } finally {
            held.resolve();
        }
        for (const id of runs) {
            const run = await waitSeoRun(id);
            expect(run.state, run.errorCode ?? 'none').toBe('succeeded');
        }
        expect(entered).toBeGreaterThanOrEqual(3);
    });

    it('reserves pages before its first socket and settles the pages visited', async () => {
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const automation = await savedSeoAutomation(owner.id, seoTarget(siteId));
        const pending = deferred<Awaited<ReturnType<typeof usage>>>();
        const network = siteNetwork(path => {
            if (path === '/robots.txt') void usage(owner.id, 'growth_crawl_pages').then(pending.resolve, pending.reject);
            return path === '/' ? { status: 200, body: '<title>Hosted</title><script>window.location="/external"</script>' }
                : { status: 404 };
        });
        const { id: crawlId } = await startSeoRun(owner.id, automation.id);
        const crawl = waitSeoRun(crawlId);
        expect(await Promise.race([pending.promise, crawl])).toMatchObject({ reserved: 3, settled: 0 });
        expect(await crawl).toMatchObject({ state: 'succeeded' });
        expect(await store.listSiteRows(siteId, 'crawl', { take: 1 })).toMatchObject([{
            id: crawlId, kind: 'crawl', value: {
                header: { trigger: 'manual', commitSha: null, startedAt: expect.any(Number), finishedAt: expect.any(Number) },
                summary: {
                    pagesTotal: 1, pages2xx: 1, pages3xx: 0, pages4xx: 0, pages5xx: 0,
                    pagesFetchError: 0, pagesNoindex: 0, graphObserved: true,
                },
            },
        }]);
        expect(await store.listSiteRows(siteId, 'crawlPage', { take: 10 })).toMatchObject([{
            kind: 'crawlPage', value: { crawlId, page: { title: 'Hosted' } },
        }]);
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 1 });
        for (let remaining = 2; remaining > 0; remaining--) {
            const repeated = await startSeoRun(owner.id, automation.id);
            expect(await waitSeoRun(repeated.id)).toMatchObject({ state: 'succeeded' });
        }
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 3 });
        const calls = network.mock.calls.length;
        const exhausted = await startSeoRun(owner.id, automation.id);
        expect(await waitSeoRun(exhausted.id)).toMatchObject({ state: 'failed', errorCode: 'bucket_limit_exceeded' });
        expect(network).toHaveBeenCalledTimes(calls);
    });

    it('settles a multi-page Cloud crawl without a usage write for each page', async () => {
        const expandedEnv = { ...env, HAPPIER_PLANS__CONFIG: env.HAPPIER_PLANS__CONFIG.replace(
            '"growthCrawlPagesPerMonth":3', '"growthCrawlPagesPerMonth":8') };
        expect(expandedEnv.HAPPIER_PLANS__CONFIG).not.toBe(env.HAPPIER_PLANS__CONFIG);
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: expandedEnv.HAPPIER_PLANS__CONFIG });
        await worker.stop();
        worker = execution.startGrowthWorker({ env: expandedEnv });
        try {
            const owner = await account('pro');
            const { siteId } = await cloudSite(owner.id);
            const automation = await savedSeoAutomation(owner.id, seoTarget(siteId, 'http://93.184.216.34', 8));
            siteNetwork(path => path === '/' ? { status: 200, body: '<title>Home</title>' }
                : path === '/sitemap.xml' ? { status: 200, body: '<urlset><url><loc>http://93.184.216.34/one</loc></url><url><loc>http://93.184.216.34/two</loc></url></urlset>' }
                : path === '/one' || path === '/two' ? { status: 200, body: '<title>Page</title>' }
                    : { status: 404 });
            observedSql = [];
            const { id } = await startSeoRun(owner.id, automation.id);
            expect(await waitSeoRun(id)).toMatchObject({ state: 'succeeded' });
            const statements = observedSql;
            observedSql = null;
            expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 3 });
            const usageWrites = statements.filter(sql => /^UPDATE\s/i.test(sql)
                && sql.includes('cloudGrowthUsageReservation'));
            expect(usageWrites.length).toBeGreaterThan(0);
            expect(usageWrites.length).toBeLessThanOrEqual(3);
        } finally { harness.restoreEnv(); }
    });

    it('charges pages fetched before a Cloud crawl is cancelled ahead of its first heartbeat', async () => {
        const expandedEnv = { ...env, HAPPIER_PLANS__CONFIG: env.HAPPIER_PLANS__CONFIG.replace(
            '"growthCrawlPagesPerMonth":3', '"growthCrawlPagesPerMonth":8') };
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: expandedEnv.HAPPIER_PLANS__CONFIG });
        await worker.stop();
        worker = execution.startGrowthWorker({ env: expandedEnv });
        try {
            const owner = await account('pro');
            const { siteId } = await cloudSite(owner.id);
            const automation = await savedSeoAutomation(owner.id, seoTarget(siteId, 'http://93.184.216.34', 8));
            const enteredSecondPage = deferred<void>();
            vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) => {
                const request = Object.assign(new EventEmitter(), { end() {
                    if (options.path === '/one') {
                        enteredSecondPage.resolve();
                        return;
                    }
                    const row = options.path === '/sitemap.xml'
                        ? { status: 200, body: '<urlset><url><loc>http://93.184.216.34/one</loc></url></urlset>' }
                        : options.path === '/' ? { status: 200, body: '<title>Home</title>' }
                            : { status: 404, body: '' };
                    receive(Object.assign(Readable.from([Buffer.from(row.body)]), {
                        statusCode: row.status, headers: {},
                    }));
                } });
                options.signal?.addEventListener('abort', () => request.emit('error', options.signal?.reason), { once: true });
                return request;
            }) as typeof http.request);
            const { id } = await startSeoRun(owner.id, automation.id);
            await enteredSecondPage.promise;
            expect(await cancelAutomationRun({ accountId: owner.id, runId: id })).toMatchObject({ state: 'cancelled' });
            await vi.waitFor(async () => {
                expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 1 });
            }, { timeout: 5_000 });
            expect(await waitSeoRun(id)).toMatchObject({ state: 'cancelled' });
            const run = await db.automationRun.findUniqueOrThrow({ where: { id },
                select: { claimedByWorkerId: true, attempt: true } });
            expect(await reconcileStoppedCloudSeoCrawlPages({ runId: id, accountId: owner.id,
                workerId: run.claimedByWorkerId!, attempt: run.attempt }, 1)).toBe(true);
            expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 1 });
        } finally { harness.restoreEnv(); }
    });

    it('publishes the queued Cloud Learning Run as failed when deleting its schedule', async () => {
        const owner = await account('pro');
        const now = new Date();
        const everyMs = 86_400_000;
        const automationId = randomUUID();
        const workflow = formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: {
            pluginId: 'happier.social', localId: 'social-weekly-learning',
        } });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            await worker.stop();
            const response = await app.inject({
                method: 'POST', url: '/v3/automations', headers: { 'x-test-user-id': owner.id },
                payload: {
                    automationId, name: 'Weekly Social', enabled: true, assignments: [], workflowDefinitionId: workflow,
                    cloudGrowth: { jobKind: 'workflow_template', siteId: null, workflow },
                    triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } } }],
                    executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: {
                        workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
                    } } },
                },
            });
            expect(response.statusCode, response.body).toBeLessThan(300);
            const due = new Date(response.json().triggers[0].nextRunAt);
            expect(due.getTime()).toBeGreaterThan(now.getTime());
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(due.getTime() + 1);
            await runAutomationScheduleWorkerPass({ now: new Date() });
            const first = await db.automationRun.findFirstOrThrow({ where: { automationId } });
            expect(first.state).toBe('queued');
            expect(first.workflowAcceptedSnapshotEnvelope).not.toBeNull();
            const readWake = () => db.accountChange.findFirstOrThrow({ where: {
                accountId: owner.id, kind: 'account', entityId: `workflow-run:${first.id}`,
            } });
            const before = await readWake();
            const removed = await app.inject({ method: 'DELETE', url: `/v3/automations/${automationId}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(removed.statusCode, removed.body).toBe(200);
            expect(await db.automationRun.findUnique({ where: { id: first.id } })).toMatchObject({ state: 'failed' });
            expect((await readWake()).cursor).toBeGreaterThan(before.cursor);
        });
    });

    it('does not admit the next Cloud Learning occurrence after the Account loses its plan', async () => {
        const owner = await account('pro');
        const now = new Date();
        const everyMs = 86_400_000;
        const automationId = randomUUID();
        const workflow = formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: {
            pluginId: 'happier.social', localId: 'social-weekly-learning',
        } });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            await worker.stop();
            const response = await app.inject({
                method: 'POST', url: '/v3/automations', headers: { 'x-test-user-id': owner.id },
                payload: {
                    automationId, name: 'Weekly Social', enabled: true, assignments: [], workflowDefinitionId: workflow,
                    cloudGrowth: { jobKind: 'workflow_template', siteId: null, workflow },
                    triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } } }],
                    executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: {
                        workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
                    } } },
                },
            });
            expect(response.statusCode, response.body).toBeLessThan(300);
            let due = new Date(response.json().triggers[0].nextRunAt);
            expect(due.getTime()).toBeGreaterThan(now.getTime());
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(due.getTime() + 1);
            await runAutomationScheduleWorkerPass({ now: new Date() });
            const first = await db.automationRun.findFirstOrThrow({ where: { automationId } });
            expect(first.state).toBe('queued');
            worker = execution.startGrowthWorker({ env });
            expect((await waitSeoRun(first.id)).state).toBe('succeeded');
            await worker.stop();

            await db.account.update({ where: { id: owner.id }, data: { plan: null } });
            due = new Date(due.getTime() + everyMs);
            vi.setSystemTime(due.getTime() + 1);
            await runAutomationScheduleWorkerPass({ now: new Date() });
            const runs = await db.automationRun.findMany({ where: { automationId, id: { not: first.id } } });
            expect(runs).toHaveLength(1);
            const occurrence = runs[0]!;
            worker = execution.startGrowthWorker({ env });
            const settled = await waitSeoRun(occurrence.id);
            expect({ state: settled.state, errorCode: settled.errorCode, attempt: settled.attempt }).toEqual({
                state: 'skipped', errorCode: 'growth_plan_required', attempt: 0,
            });
            expect(occurrence).toMatchObject({ state: 'skipped', errorCode: 'growth_plan_required' });
        });
    });

    it.each([
        ...[
            { pluginId: 'happier.social', localId: 'social-weekly-learning', needsSite: false },
            { pluginId: 'happier.seo', localId: 'seo-deploy-impact-learning', needsSite: true },
        ].flatMap(template => (['plain', 'e2ee'] as const).map(mode => ({ ...template, mode, hostedVisits: false }))),
        { pluginId: 'happier.social', localId: 'social-weekly-learning', needsSite: false, mode: 'plain', hostedVisits: true },
    ] as const)(
        'runs an opted-in $localId ($mode, hosted visits: $hostedVisits) offline, reopens editable output and reveals the admitted Site only on selected detail', async template => {
        const owner = await account('pro');
        const rotated = template.mode === 'e2ee' ? await createRotatedE2eeAccount({ existingAccountId: owner.id }) : null;
        const ownerEncryption = rotated ? {
            witness: { mode: 'e2ee' as const },
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                material: { type: 'contentRoot', contentRoot: rotated.rotatedRoot } }),
        } : null;
        const runCrypto = async (stored: { keyCensus: Parameters<typeof resolveWorkflowRunDataKeyV1>[0]['census'] }) => {
            if (!ownerEncryption) return { mode: 'plain' as const };
            const opened = await resolveWorkflowRunDataKeyV1({ census: stored.keyCensus, encryption: ownerEncryption });
            if (opened.kind !== 'available') throw new Error('The Account could not open the admitted Workflow Run key');
            return opened.encryption.runCrypto;
        };
        const other = await account('pro');
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const otherHeaders = { 'x-test-user-id': other.id };
        const site = template.needsSite ? await cloudSite(owner.id) : null;
        const alternateSite = template.needsSite ? await cloudSite(owner.id) : null;
        const now = new Date();
        const workflow = formatWorkflowDefinitionRefV1({
            kind: 'plugin', contribution: { pluginId: template.pluginId, localId: template.localId },
        });
        // Use the ordinary publisher to produce two Accounts' distinct retained receipts.
        // The due learning run may use only the requester's publication.
        const hasSearchEvidence = site !== null && template.mode === 'plain';
        const dayMs = 86_400_000;
        const deployedAt = now.getTime() + 60_000 - (hasSearchEvidence ? 9 : 21) * dayMs;
        const hasProviderEvidence = template.mode === 'plain' && !template.needsSite;
        const metricsReads: Array<{ post: string | null; authorization: string | null }> = [];
        const siteAnalytics: Array<{ siteId: string; environmentId: string; goalEvent: string }> = [];
        const attributionReads: string[] = [];
        const postKey = 'post.weekly-learning';
        if (hasProviderEvidence) {
            await db.machine.create({ data: { id: randomUUID(), accountId: other.id, metadata: '{}' } });
            vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
                const url = new URL(input instanceof Request ? input.url : input);
                if (url.pathname === '/xrpc/com.atproto.repo.createRecord') {
                    const { repo } = JSON.parse(String(init?.body));
                    return Response.json({ uri: `at://${repo}/app.bsky.feed.post/3laaaaaaaaaaa`, cid: 'fixture-cid' });
                }
                if (url.hostname === 'public.api.bsky.app' && url.pathname === '/xrpc/app.bsky.feed.getPosts') {
                    const post = url.searchParams.get('uris');
                    metricsReads.push({ post, authorization: new Headers(init?.headers).get('authorization') });
                    return Response.json({ posts: [{ uri: post, likeCount: 17, replyCount: 0 }] });
                }
                if (url.hostname === 'clickhouse.test') {
                    const requested = url.searchParams.get('param_postKeys');
                    if (requested === null) return new Response('');
                    attributionReads.push(requested);
                    return new Response([
                        { kind: 'channel', channel: 'social', entries: 13, actors: 10 },
                        { kind: 'post', postKey, event: '$pageview', entries: 7, actors: 5 },
                        { kind: 'post', postKey, event: 'signup', entries: 2, actors: 2 },
                    ].map(row => JSON.stringify({ ...row, lastEntryAt: now.getTime() })).join('\n'));
                }
                throw new Error('Unexpected provider request');
            });
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(now.getTime() - 60 * 3_600_000);
            try {
                for (const [publisher, did] of [[owner, 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'],
                    [other, 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb']] as const) {
                    const { store, siteId } = await cloudSite(publisher.id);
                    if (publisher === owner) siteAnalytics.push({ siteId, environmentId: await analyticsEnvironment(owner.id), goalEvent: 'signup' });
                    const publicToken = publisher === owner ? postKey : 'post.other-account';
                    const postId = randomUUID();
                    const resourceId = randomUUID();
                    const storedContent = encodeSensitiveContentForAtRestStorage({
                        contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                        content: { t: 'plain', v: { v: 1, name: 'Social publication', kind: 'token',
                            value: JSON.stringify({ serviceUrl: 'https://bsky.social', session: {
                                did, handle: 'fixture.bsky.social', accessJwt: 'fixture-access', refreshJwt: 'fixture-refresh',
                            } }),
                            hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_bluesky_publish' }] } },
                        contentSchema: SavedSecretResourceStoredContentV1Schema,
                    });
                    await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: publisher.id,
                        displayName: 'Social publication', kind: 'token', encryptionMode: 'plain', revision: 1,
                        storedContent } });
                    const due = new Date(Date.now() - 1_000);
                    const automation = await db.automation.create({ data: {
                        accountId: publisher.id, name: 'Publish retained evidence', templateCiphertext: 'opaque-social-definition',
                        templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: postId,
                        triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                            scheduledAt: due, nextRunAt: due } },
                    } });
                    expect(await store.createScheduledSocialPost({ id: postId, siteId,
                        account: { service: { pluginId: 'happier.social', localId: 'bluesky' }, accountId: did },
                        attributionSiteId: siteId, publicToken,
                        parts: [{ text: `Publication https://synthetic.example/?happier_post=${publicToken}` }], scheduledAt: due.getTime(),
                        automationId: automation.id, outcome: null, cloudCredential: { resourceId, revision: 1 },
                    })).toMatchObject({ ok: true });
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({
                        failed: false, progressed: true,
                    });
                    const published = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id } });
                    expect(await waitSeoRun(published.id)).toMatchObject({ state: 'succeeded' });
                    expect((await store.readScheduledSocialPost(postId))?.value.outcome).toMatchObject({
                        status: 'published',
                    });
                }
            } finally {
                vi.useRealTimers();
            }
        }
        if (site) {
            const origin = 'https://synthetic.example';
            const observedAt = deployedAt;
            const evidence = ['synthetic-prior', 'synthetic-release'].flatMap((deploymentId, index) => {
                const timestamp = observedAt - (index === 0 ? (hasSearchEvidence ? 24 : 14) * dayMs : 0);
                const pages = ['compared', 'sparse', 'unchanged'].map(path => ({
                    url: `${origin}/${path}`, title: path === 'unchanged' ? path : `${path} ${deploymentId}`,
                    statusCode: 200, fetchError: null, redirectUrl: null, metaDescription: null,
                    canonicalUrl: null, h1: null, robotsMeta: null, inSitemap: false, ogTitle: null,
                    ogDescription: null, ogImage: null, schemaTypes: [], jsonLd: 'absent' as const,
                    canonicalStatus: null, ttfbMs: null, fetchedAt: timestamp,
                }));
                const crawl = createCrawlRecord(randomUUID(), {
                    trigger: 'deployment', startedAt: timestamp, finishedAt: timestamp, servingUrl: origin,
                    environmentId: null, deploymentId, deploymentObservedAt: timestamp, receiptRevision: 1, commitSha: null,
                }, { state: 'succeeded', failureCode: null, discovery: 'links', sitemapStatus: 'absent',
                    truncated: false, robots: { status: 'absent', bots: [] },
                    llms: { experimental: true, status: 'absent', brokenLinks: [] }, pages, links: new Map() });
                const rows = cloudCrawlRows(crawl);
                const id = randomUUID();
                const url = `${origin}/compared`;
                const lab: GrowthRow = { kind: 'seoHistory', id: JSON.stringify([4, 'cwv_lab_runs', id]), value: {
                    table: 'cwv_lab_runs', row: { site_id: site.siteId, id, url, source: 'psi', strategy: 'mobile',
                        deploy_id: deploymentId, observed_at: timestamp, value: JSON.stringify({
                            id, url, source: 'psi', strategy: 'mobile', deployId: deploymentId, observedAt: timestamp,
                            metrics: { lcp: index === 0 ? 2000 : 1600, tbt: null, cls: null, fcp: null, si: null, ttfb: null, score: null },
                            lcpElement: null, diagnostics: [], payloadSummary: { auditCount: 1, version: null }, diff: null,
                        }) },
                } };
                return [...rows, lab];
            });
            expect(await site.store.writeSiteRows(site.siteId, 1, evidence)).toEqual({ ok: true });
        }
        const conversionGoal = site && template.mode === 'plain'
            ? { environmentId: await analyticsEnvironment(owner.id), event: 'signup' } : undefined;
        const reportEnv = conversionGoal || template.hostedVisits
            ? { ...env, HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123' } : env;
        const trendReads: number[] = [];
        const fieldReads: Array<{ since: number; until: number }> = [];
        const gscProperty = hasSearchEvidence ? 'sc-domain:synthetic.example' : undefined;
        const searchReads: Array<{ dimension: string; startDate: string; endDate: string }> = [];
        const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', dateStyle: 'short' });
        const dateAt = (days: number) => calendar.format(deployedAt + days * dayMs);
        const bingProperty = site ? 'https://synthetic.example/' : undefined;
        if (site && bingProperty) {
            const daily = Array.from({ length: 14 }, (_, index) => ({
                date: dateAt(index - 7),
                clicks: index < 7 ? 0 : 2,
                impressions: index < 7 ? 10 : 20,
                ctr: index < 7 ? 0 : 0.1,
                position: 3,
            }));
            const observation = projectHostedBingObservation(site.siteId, { property: bingProperty, daily, dimensions: [] }, now.getTime());
            expect(await site.store.writeSiteRows(site.siteId, 1, observation.rows)).toEqual({ ok: true });
        }
        if (conversionGoal) {
            // Provider HTTP boundary. GSC responses keep Google's keys and units.
            vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
                const url = new URL(input instanceof Request ? input.url : input);
                if (url.hostname === 'oauth2.googleapis.com') {
                    return Response.json({ access_token: 'fixture-access', token_type: 'Bearer', expires_in: 3600 });
                }
                if (url.pathname.endsWith('/searchAnalytics/query')) {
                    const { dimensions: [dimension, joined], startDate, endDate, dataState } =
                        JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
                    expect(dataState).toBe('final');
                    if (joined) return Response.json({ rows: [] });
                    searchReads.push({ dimension, startDate, endDate });
                    const row = (key: string, clicks: number, position: number) =>
                        ({ keys: [key], clicks, impressions: 100, ctr: clicks / 100, position });
                    if (dimension === 'date') {
                        const finalDay = Date.now() >= deployedAt + 10 * dayMs ? 7 : 6;
                        return Response.json({ rows: Array.from({ length: 15 }, (_, i) => dateAt(i - 7))
                            .filter(date => date >= startDate && date <= endDate && date <= dateAt(finalDay))
                            .map(date => row(date, 9, 6)) });
                    }
                    const key = dimension === 'query' ? 'search' : 'https://synthetic.example/compared';
                    if (dimension === 'page' && startDate === dateAt(-7) && endDate === dateAt(-1)) {
                        return Response.json({ rows: [row(key, 7, 11)] });
                    }
                    if (dimension === 'page' && startDate === dateAt(0) && endDate === dateAt(6)) {
                        return Response.json({ rows: [row(key, 17, 4)] });
                    }
                    return Response.json({ rows: [row(key, 41, 6)] });
                }
                expect(url.hostname).toBe('clickhouse.test');
                const since = url.searchParams.get('param_since');
                if (since === null) return new Response('');
                if (url.searchParams.has('param_metric')) {
                    fieldReads.push({ since: Number(since), until: Number(url.searchParams.get('param_until')) });
                    return new Response([
                        { at: Number(since), path: null, deploymentId: null, metric: 'LCP', p75: Number(since) < deployedAt ? 3000 : 2000, samples: 12 },
                        { at: Number(since), path: null, deploymentId: null, metric: 'CLS', p75: 0, samples: 9 },
                    ].map(row => JSON.stringify(row)).join('\n'));
                }
                trendReads.push(Number(since));
                return new Response(JSON.stringify({ bucket: 0, isTotal: 1, actors: 0,
                    events: Number(since) < deployedAt ? 3 : 11 }));
            });
        }
        if (site && gscProperty) {
            const resourceId = randomUUID();
            const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
            const storedContent = encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                content: { t: 'plain', v: { v: 1, name: 'Search Console', kind: 'token',
                    value: JSON.stringify({ client_email: 'search@example.test',
                        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }] } },
                contentSchema: SavedSecretResourceStoredContentV1Schema,
            });
            await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
                displayName: 'Search Console', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
            const firstDue = new Date(deployedAt + 9 * dayMs);
            const sync = await db.automation.create({ data: {
                accountId: owner.id, name: 'Daily Search Console sync', templateCiphertext: 'opaque-gsc-definition',
                templateVersion: 1, cloudSiteId: site.siteId, cloudJobKind: 'gsc_sync',
                cloudGrowthTarget: { siteId: site.siteId, jobKind: 'gsc_sync', gscProperty,
                    connectedAccountId: 'site-search', secret: { resourceId, revision: 1 } },
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'interval',
                    everyMs: dayMs, nextRunAt: firstDue } },
            }, include: { triggers: true } });
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                const runTick = async (due: Date) => {
                    vi.setSystemTime(due.getTime() + 1);
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                    const occurrence = await db.automationRun.findFirstOrThrow({ where: { automationId: sync.id, causeScheduledFor: due } });
                    expect(await waitSeoRun(occurrence.id)).toMatchObject({ state: 'succeeded' });
                };
                await runTick(firstDue);
                expect(searchReads).toHaveLength(5);
                const { nextRunAt } = await db.automationTrigger.findUniqueOrThrow({ where: { id: sync.triggers[0]!.id } });
                expect(nextRunAt!.getTime() - firstDue.getTime()).toBeGreaterThanOrEqual(dayMs);
                await runTick(nextRunAt!);
                expect(searchReads.slice(5)).toHaveLength(4);
                await db.automation.update({ where: { id: sync.id }, data: { enabled: false } });
            } finally {
                vi.useRealTimers();
            }
        }
        await withAuthenticatedTestApp(app => { automationRoutes(app); artifactsRoutes(app); }, async app => {
            await worker.stop();
            const scheduledAt = hasSearchEvidence ? deployedAt + 21 * dayMs : now.getTime() + 60_000;
            const workflowInputs = { workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' as const },
                ...(alternateSite ? { inputs: { siteId: alternateSite.siteId } } : {}) };
            const workflowContent = rotated ? { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: now.getTime() }),
                kind: 'automation_template_payload', material: { type: 'contentRoot', contentRoot: rotated.rotatedRoot },
                payload: workflowInputs, randomBytes,
            }) } : { t: 'plain' as const, v: workflowInputs };
            const create = async (enabled: boolean, scheduledFor = scheduledAt) => {
                const automationId = randomUUID();
                const saved = await app.inject({
                    method: 'POST', url: '/v3/automations', headers: ownerHeaders,
                    payload: {
                        automationId, name: template.localId, enabled, assignments: [], workflowDefinitionId: workflow,
                        cloudGrowth: { jobKind: 'workflow_template', siteId: site?.siteId ?? null, workflow, conversionGoal, gscProperty, bingProperty,
                            ...(siteAnalytics.length ? { siteAnalytics } : {}) },
                        triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                            schedule: { kind: 'once', scheduledAt: scheduledFor } } }],
                        executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: workflowContent },
                    },
                });
                expect(saved.statusCode, saved.body).toBeLessThan(300);
                expect(saved.json()).not.toHaveProperty('hostedWorkflowSiteId');
                const reopened = await app.inject({ method: 'GET', url: `/v3/automations/${automationId}`, headers: ownerHeaders });
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(reopened.json()).not.toHaveProperty('hostedWorkflowSiteId');
                const selected = await app.inject({ method: 'GET', url: `/v3/automations/${automationId}?hostedWorkflowSite=1`, headers: ownerHeaders });
                expect(selected.statusCode, selected.body).toBe(200);
                const detail = selected.json();
                expect(detail).toMatchObject({ hostedWorkflow: true });
                if (site) expect(detail).toMatchObject({ hostedWorkflowSiteId: site.siteId });
                else expect(detail).not.toHaveProperty('hostedWorkflowSiteId');
                return automationId;
            };
            const setEnabled = async (id: string, enabled: boolean) => {
                const read = await app.inject({ method: 'GET', url: `/v3/automations/${id}`, headers: ownerHeaders });
                expect(read.statusCode, read.body).toBe(200);
                const current = read.json();
                const saved = await app.inject({
                    method: 'PUT', url: `/v3/automations/${id}`, headers: ownerHeaders,
                    payload: {
                        expectedTemplateVersion: current.templateVersion, name: current.name,
                        description: current.description ?? null, enabled, assignments: [],
                        removedTriggers: [], triggers: current.triggers.map(({ id: triggerId, revision }: { id: string; revision: number }) =>
                            ({ kind: 'existing', triggerId, expectedRevision: revision })),
                    },
                });
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ id, enabled, assignments: [],
                    triggers: current.triggers.map(({ id }: { id: string }) => expect.objectContaining({ id })) });
            };
            // Keep reactivation in one case so a reactivation refusal does not mask
            // the encrypted settlement or the retained SEO evidence.
            const resumeSavedSchedule = template.mode === 'plain' && !template.needsSite;
            const enabled = await create(!resumeSavedSchedule);
            if (resumeSavedSchedule) await setEnabled(enabled, true);
            const disabled = await create(true);
            await setEnabled(disabled, false);
            const cancelled = await create(true);
            if (site) {
                const independent = randomUUID();
                const ordinary = await app.inject({ method: 'POST', url: '/v3/automations', headers: ownerHeaders,
                    payload: { automationId: independent, name: 'Independent schedule', enabled: false, assignments: [],
                        workflowDefinitionId: workflow, triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule',
                            enabled: false, schedule: { kind: 'once', scheduledAt } } }],
                        executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: workflowContent } } });
                expect(ordinary.statusCode, ordinary.body).toBeLessThan(300);
                const census = await app.inject({ method: 'GET', url: '/v3/automations', headers: ownerHeaders });
                expect(census.statusCode, census.body).toBe(200);
                expect(AutomationDefinitionListResponseSchema.parse(census.json()).automations).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: enabled, hostedWorkflow: true }), expect.objectContaining({ id: independent }),
                ]));
                const selected = await app.inject({ method: 'POST', url: '/v3/automations/query?hostedWorkflowSite=1',
                    headers: ownerHeaders, payload: { details: true, automationIds: [enabled, independent] } });
                expect(selected.statusCode, selected.body).toBe(200);
                const details = selected.json().automations as Array<{ id: string }>;
                expect(details.find(row => row.id === enabled)).toMatchObject({ hostedWorkflowSiteId: site.siteId });
                expect(details.find(row => row.id === independent)).not.toHaveProperty('hostedWorkflowSiteId');
            }
            expect(await db.machine.count({ where: { accountId: owner.id } })).toBe(0);
            await runAutomationScheduleWorkerPass({ now });
            expect(await db.automationRun.count({ where: {
                automationId: { in: [enabled, disabled, cancelled] },
            } })).toBe(0);
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(scheduledAt + 1);
            let run;
            let admittedEnvelope: string | undefined;
            try {
                await runAutomationScheduleWorkerPass({ now: new Date() });
                run = await db.automationRun.findFirstOrThrow({ where: { automationId: enabled } });
                const toCancel = await db.automationRun.findFirstOrThrow({ where: { automationId: cancelled } });
                const readStorage = (payload: Record<string, unknown>, headers = ownerHeaders) => app.inject({
                    method: 'POST', url: '/v3/automations/runs/workflow-storage', headers, payload,
                });
                if (rotated) {
                    const readRunStatus = (automationId: string, runId: string, headers = ownerHeaders) => app.inject({
                        method: 'GET', url: `/v3/automations/${automationId}/runs/${runId}`, headers,
                    });
                    const queued = await readRunStatus(enabled, run.id);
                    expect(queued.statusCode, queued.body).toBe(200);
                    expect(queued.json()).toMatchObject({ id: run.id, state: 'queued',
                        triggerEvidenceEnvelope: null, executionInputEnvelope: null, resultEnvelope: null });
                    expect(queued.json()).not.toHaveProperty('workflowRun');
                    expect((await readRunStatus(enabled, run.id, otherHeaders)).statusCode).toBe(404);
                    expect((await readStorage({ operation: 'get', runId: run.id })).statusCode).toBe(404);
                    const stop = await app.inject({ method: 'POST', url: `/v3/automations/runs/${toCancel.id}/cancel`,
                        headers: ownerHeaders });
                    expect(stop.statusCode, stop.body).toBe(200);
                    expect(stop.json().run).toMatchObject({ id: toCancel.id, state: 'cancelled' });
                    const stopped = await readRunStatus(cancelled, toCancel.id);
                    expect(stopped.statusCode, stopped.body).toBe(200);
                    expect(stopped.json()).toMatchObject({ id: toCancel.id, state: 'cancelled', resultEnvelope: null });
                } else {
                    const queued = await readStorage({ operation: 'get', runId: run.id });
                    expect(queued.statusCode, queued.body).toBe(200);
                    const admitted = queued.json();
                    expect(admitted.run).toMatchObject({ id: run.id, state: 'queued', machineId: null });
                    const acceptedEnvelope: string = admitted.acceptedEnvelope;
                    admittedEnvelope = acceptedEnvelope;
                    expect(openWorkflowRunAcceptedContentStoredEnvelopeV1({ ...await runCrypto(admitted),
                        binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner.id, runId: run.id },
                        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
                    })).toMatchObject({ kind: 'available', content: { machineId: null, source: { automationId: enabled } } });
                    const list = await readStorage({ operation: 'list', request: { runId: run.id }, pageByteLimit: 65536 });
                    expect(list.statusCode, list.body).toBe(200);
                    expect(list.json().runs).toEqual([expect.objectContaining({ id: run.id, state: 'queued' })]);
                    const stop = await readStorage({ operation: 'cancel', runId: toCancel.id, expectedRevision: toCancel.revision });
                    expect(stop.statusCode, stop.body).toBe(200);
                    expect(stop.json().run).toMatchObject({ id: toCancel.id, state: 'cancelled' });
                    const stopped = await readStorage({ operation: 'get', runId: toCancel.id });
                    expect(stopped.statusCode, stopped.body).toBe(200);
                    expect(stopped.json()).toMatchObject({ run: { id: toCancel.id, state: 'cancelled' }, resultEnvelope: null });
                    expect((await readStorage({ operation: 'get', runId: toCancel.id }, otherHeaders)).statusCode).toBe(404);
                }
                worker = execution.startGrowthWorker({ env: reportEnv });
                expect(await waitSeoRun(run.id)).toMatchObject({ state: 'succeeded' });
            } finally {
                vi.useRealTimers();
            }
            expect(await db.automationRun.count({ where: { automationId: disabled } })).toBe(0);
            const readRun = (headers = ownerHeaders) => app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                headers, payload: { operation: 'get', runId: run.id } });
            const runResponse = await readRun();
            expect(runResponse.statusCode, runResponse.body).toBe(200);
            expect((await readRun(otherHeaders)).statusCode).toBe(404);
            if (admittedEnvelope !== undefined) expect(runResponse.json().acceptedEnvelope).toBe(admittedEnvelope);
            expect(openWorkflowRunAcceptedContentStoredEnvelopeV1({ ...await runCrypto(runResponse.json()),
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner.id, runId: run.id },
                envelope: parseWorkflowStoredContentEnvelopeV1(runResponse.json().acceptedEnvelope),
            })).toMatchObject({ kind: 'available', content: { machineId: null, source: { automationId: enabled } } });
            const output = openWorkflowFinalResultStoredEnvelopeV1({ ...await runCrypto(runResponse.json()),
                binding: { v: 1, purpose: 'final_result', accountId: owner.id, runId: run.id },
                envelope: parseWorkflowStoredContentEnvelopeV1(runResponse.json().resultEnvelope),
            });
            if (output.kind !== 'available' || output.content.result.kind !== 'json') {
                throw new Error('The due Workflow did not return a readable result');
            }
            const result = output.content.result.value;
            expect(result).toHaveProperty('artifactId', expect.any(String));
            if (result === null || typeof result !== 'object' || !('artifactId' in result) || typeof result.artifactId !== 'string') {
                throw new Error('The Workflow result did not link its Artifact');
            }
            const artifactUrl = `/v1/artifacts/${result.artifactId}`;
            const requestArtifact = (headers = ownerHeaders) => app.inject({ method: 'GET', url: artifactUrl, headers });
            const first = await requestArtifact();
            expect(first.statusCode, first.body).toBe(200);
            const { body, headerVersion, bodyVersion, dataEncryptionKey } = first.json();
            const artifactKey = rotated ? await openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(dataEncryptionKey), recipient: rotated.currentRecipient, purpose: 'artifact', kem: await loadXWingDraft11(),
            }) : null;
            if (rotated && !artifactKey) throw new Error('The Account could not open the new Artifact');
            const openBody = async (stored: string) => {
                if (!artifactKey) return decodePlainArtifactStoredContent(stored);
                const opened = await openSessionDataKeyBundleV0(decodeBase64(stored), artifactKey);
                if (opened.status !== 'authenticated') throw new Error('The Artifact body did not authenticate');
                return opened.value;
            };
            expect(await openBody(body)).toMatchObject({
                body: expect.stringContaining(site ? 'synthetic-release' : 'Weekly Social takeaways'),
            });
            if (hasProviderEvidence) {
                expect(await openBody(body)).toMatchObject({ body: expect.stringContaining('likes 17') });
                expect(await openBody(body)).toMatchObject({ body: expect.stringContaining('replies 0') });
                expect(await openBody(body)).not.toMatchObject({
                    body: expect.stringContaining('did%3Aplc%3Abbbbbbbbbbbbbbbbbbbbbbbb'),
                });
                expect(metricsReads).toEqual([{
                    post: 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3laaaaaaaaaaa', authorization: null,
                }]);
                expect(result).toMatchObject({ posts: 1 });
                const report = await openBody(body);
                expect(report).toMatchObject({ body: expect.stringContaining(
                    `Site visits were measured for ${template.hostedVisits ? 1 : 0} of 1 eligible publications.`) });
                if (template.hostedVisits) {
                    expect(report).toMatchObject({ body: expect.stringContaining('7 site clicks, signup 2') });
                    expect(attributionReads).toEqual([expect.stringContaining(postKey)]);
                } else {
                    expect(report).not.toMatchObject({ body: expect.stringContaining('site clicks') });
                    expect(attributionReads).toEqual([]);
                }
            }
            if (site) {
                const saved = await openBody(body);
                expect(saved).toMatchObject({ body: expect.stringContaining('LCP 2,000 ms → 1,600 ms') });
                expect(saved).toMatchObject({ body: expect.stringContaining(conversionGoal
                    ? '- Conversions, 14 days before the deploy → 14 days after it: signup 3 → 11.' : 'no Analytics goal was set') });
                expect(trendReads).toHaveLength(conversionGoal ? 2 : 0);
                expect(saved).toMatchObject({ body: expect.stringContaining('clicks 0 → 14, impressions 70 → 140') });
                if (conversionGoal) {
                    expect(fieldReads.sort((left, right) => left.since - right.since)).toEqual([
                        { since: deployedAt - 14 * dayMs, until: deployedAt },
                        { since: deployedAt, until: deployedAt + 14 * dayMs },
                    ]);
                    expect(saved).toMatchObject({ body: expect.stringContaining('LCP p75: 3,000 ms (12 samples) → 2,000 ms (12 samples)') });
                    expect(saved).toMatchObject({ body: expect.stringContaining('CLS p75: 0 (9 samples) → 0 (9 samples)') });
                }
                expect(saved).toMatchObject({ body: expect.stringContaining('https://synthetic.example/sparse') });
                expect(saved).not.toMatchObject({ body: expect.stringContaining('https://synthetic.example/unchanged') });
                expect(result).toMatchObject({ changedPages: 2, insufficientSample: false, deploys: [{ observedAt: deployedAt }] });
                if (gscProperty) {
                    expect(saved).toMatchObject({ body: expect.stringContaining('clicks 7 → 17, average position 11 → 4') });
                    expect(saved).toMatchObject({ body: expect.stringContaining('1 changed page has too little data to compare yet') });
                    expect(searchReads.filter(read => read.dimension === 'page')).toEqual(expect.arrayContaining([
                        { dimension: 'page', startDate: dateAt(-7), endDate: dateAt(-1) },
                        { dimension: 'page', startDate: dateAt(0), endDate: dateAt(6) },
                    ]));
                }
            }
            expect((await requestArtifact(otherHeaders)).statusCode).toBe(404);
            const edit = 'Reviewed takeaways for the next draft.';
            const edited = await app.inject({ method: 'POST', url: artifactUrl, headers: ownerHeaders,
                payload: { expectedHeaderVersion: headerVersion, expectedBodyVersion: bodyVersion, body: artifactKey
                    ? encodeBase64(await sealSessionDataKeyBundleV0({ body: edit }, artifactKey))
                    : encodePlainArtifactStoredContent({ body: edit }) },
            });
            expect(edited.statusCode, edited.body).toBe(200);
            expect(await openBody((await requestArtifact()).json().body)).toEqual({ body: edit });
            expect((await readRun()).json().resultEnvelope).toBe(runResponse.json().resultEnvelope);
            if (site) {
                const quietAt = deployedAt + 35 * 86_400_000;
                vi.useFakeTimers({ toFake: ['Date'] });
                vi.setSystemTime(quietAt - 1);
                try {
                    const quietSchedule = await create(true, quietAt);
                    vi.setSystemTime(quietAt + 1);
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                    const quiet = await db.automationRun.findFirstOrThrow({ where: {
                        automationId: quietSchedule, causeScheduledFor: new Date(quietAt),
                    } });
                    expect(await waitSeoRun(quiet.id)).toMatchObject({ state: 'succeeded' });
                    const quietResponse = await app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                        headers: ownerHeaders, payload: { operation: 'get', runId: quiet.id } });
                    expect(quietResponse.statusCode, quietResponse.body).toBe(200);
                    const stored = quietResponse.json();
                    expect(openWorkflowFinalResultStoredEnvelopeV1({ ...await runCrypto(stored),
                        binding: { v: 1, purpose: 'final_result', accountId: owner.id, runId: quiet.id },
                        envelope: parseWorkflowStoredContentEnvelopeV1(stored.resultEnvelope),
                    })).toMatchObject({ kind: 'available', content: { result: { kind: 'json',
                        value: { status: 'no_eligible_deploys', artifactId: result.artifactId, artifactCreatedAt: expect.any(Number) } } } });
                    expect(await openBody((await requestArtifact()).json().body)).toEqual({ body: edit });
                } finally {
                    vi.useRealTimers();
                }
            }
        });
    });

    it.each([
        { sitemap: false, requestedMax: 3 },
        { sitemap: true, requestedMax: 3 },
        { sitemap: false, requestedMax: undefined },
        { sitemap: true, requestedMax: undefined },
    ])('runs a scheduled Cloud SEO Automation on demand (sitemap: $sitemap, maxPages: $requestedMax)', async ({ sitemap, requestedMax }) => {
        const owner = await account('pro');
        const other = await account('pro');
        const { siteId } = await cloudSite(owner.id);
        const network = siteNetwork(path => {
            if (path === '/') return { status: 200, body: '<title>Hosted route</title><a href="/two">Two</a>' };
            if (path === '/sitemap.xml' && sitemap) return { status: 200,
                body: '<urlset><url><loc>http://93.184.216.34/</loc></url><url><loc>http://93.184.216.34/two</loc></url></urlset>' };
            if (path === '/two') return { status: 200, body: '<title>Two</title>' };
            return { status: 404 };
        });
        await withAuthenticatedTestApp(app => { growthPlacementRoutes(app); automationRoutes(app); }, async app => {
            const automationId = randomUUID();
            const cloudGrowth = { ...seoTarget(siteId), maxPages: requestedMax, noSitemapPageLimit: 1 };
            const saved = await app.inject({
                method: 'POST', url: '/v3/automations', headers: { 'x-test-user-id': owner.id },
                payload: { automationId, name: 'Automation', enabled: true, assignments: [], cloudGrowth,
                    triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                        // Never due here: a later test moves the clock into the next year.
                        schedule: { kind: 'once', scheduledAt: Date.parse('2100-01-01T00:00:00Z') } } }],
                    executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
                        target: { kind: 'contributedAction', action: { pluginId: 'happier.seo', localId: 'crawls/run' } },
                        template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { siteId } },
                            display: { name: 'Crawl a site', description: null } } },
                    } },
            });
            expect(saved.statusCode, saved.body).toBeLessThan(300);
            const key = randomUUID();
            const { baseUrl, maxPages, noSitemapPageLimit } = cloudGrowth;
            const payload = { automationId, baseUrl, maxPages, noSitemapPageLimit };
            const start = (accountId: string, requestedSiteId = siteId,
                body: Omit<typeof payload, 'noSitemapPageLimit'> & { noSitemapPageLimit?: number } = payload,
                requestKey = key) => app.inject({
                method: 'POST', url: `/v1/growth/sites/${requestedSiteId}/seo-crawl`,
                headers: { 'x-test-user-id': accountId, 'idempotency-key': requestKey }, payload: body,
            });
            const otherSite = await cloudSite(owner.id);
            expect((await start(other.id)).statusCode).toBe(409);
            expect(await usage(other.id, 'growth_crawl_pages')).toBeNull();
            expect((await start(owner.id, otherSite.siteId)).statusCode).toBe(409);
            expect((await start(owner.id, siteId, { ...payload, noSitemapPageLimit: 2 }, randomUUID())).statusCode).toBe(409);
            expect(network).not.toHaveBeenCalled();
            const started = await start(owner.id, siteId, sitemap || requestedMax === undefined ? payload : { automationId, baseUrl, maxPages });
            expect(started.statusCode, started.body).toBe(202);
            const { runId: crawlId } = started.json();
            const repeat = await start(owner.id);
            expect(repeat.statusCode, repeat.body).toBe(202);
            expect(repeat.json().runId).toBe(crawlId);
            expect(await waitSeoRun(crawlId)).toMatchObject({ state: 'succeeded' });
            const detail = await app.inject({ method: 'GET', url: `/v3/automations/${automationId}/runs/${crawlId}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({ id: crawlId, state: 'succeeded', cause: { kind: 'manual' } });
            const stored = await app.inject({
                method: 'GET', url: `/v1/growth/sites/${siteId}/rows?kind=crawlPage&take=3`,
                headers: { 'x-test-user-id': owner.id },
            });
            expect(stored.json()).toMatchObject({
                rows: expect.arrayContaining([{ kind: 'crawlPage', id: expect.any(String),
                    value: expect.objectContaining({ crawlId, page: expect.objectContaining({ title: 'Hosted route' }) }) }]),
            });
            expect(stored.json().rows).toHaveLength(sitemap ? 2 : 1);
            expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: sitemap ? 2 : 1 });
            await db.automation.update({ where: { id: automationId },
                data: { cloudGrowthTarget: { ...cloudGrowth, maxPages: (requestedMax ?? 3) + 1 } } });
            const replayAfterEdit = await start(owner.id);
            expect(replayAfterEdit.statusCode, replayAfterEdit.body).toBe(202);
            expect(replayAfterEdit.json().runId).toBe(crawlId);
        });
    });

    it('admits a manual Cloud SEO run and rejoins it on repeated run-now', async () => {
        await worker.stop();
        const owner = await account('pro');
        const other = await account('pro');
        const { siteId } = await cloudSite(owner.id);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud SEO crawl', templateCiphertext: 'opaque-seo-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'seo_crawl',
            cloudGrowthTarget: { siteId, jobKind: 'seo_crawl', baseUrl: 'https://example.com', maxPages: 3 },
        } });
        const key = randomUUID();
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const start = (accountId: string) => app.inject({
                method: 'POST', url: `/v3/automations/${automation.id}/run-now`,
                headers: { 'x-test-user-id': accountId, 'idempotency-key': key },
            });
            expect((await start(other.id)).statusCode).toBe(404);
            const first = await start(owner.id);
            expect(first.statusCode, first.body).toBe(200);
            const runId = first.json().run.id;
            try {
                const repeat = await start(owner.id);
                expect(repeat.statusCode, repeat.body).toBe(200);
                expect(repeat.json().run.id).toBe(runId);
                expect(first.json().workflowRun).toBeUndefined();
                expect(await db.automationRun.findMany({ where: { automationId: automation.id }, select: {
                    id: true, accountId: true, causeKind: true, originKind: true, cloudSiteId: true, cloudJobKind: true,
                } })).toEqual([{
                    id: runId, accountId: owner.id, causeKind: 'manual', originKind: 'automation',
                    cloudSiteId: siteId, cloudJobKind: 'seo_crawl',
                }]);
            } finally {
                await cancelAutomationRun({ accountId: owner.id, runId });
            }
        });
    });

    it('settles each reclaimed Cloud SEO attempt in its original UTC period', async () => {
        await worker.stop();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-31T23:59:50Z'));
        const owner = await account();
        const second = await account();
        const team = await db.team.create({ data: { name: 'Crawl attempts', paidSeats: 2 } });
        await db.teamMembership.createMany({ data: [owner, second].map(({ id: accountId }) => ({
            teamId: team.id, accountId, role: 'member', status: 'active',
        })) });
        const { siteId } = await cloudSite(owner.id);
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Scheduled Cloud SEO crawl', templateCiphertext: 'opaque-seo-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'seo_crawl',
            cloudGrowthTarget: { siteId, jobKind: 'seo_crawl', baseUrl: 'https://example.com', maxPages: 2, noSitemapPageLimit: 3 },
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const before = await claimNextCloudAutomationRun({ workerId: 'original' });
        expect(before).toMatchObject({ automationId: automation.id, jobKind: 'seo_crawl', attempt: 1,
            seoTarget: { maxPages: 2, noSitemapPageLimit: 3 } });
        if (!before) throw new Error('Expected scheduled Cloud SEO claim');
        const identity = { runId: before.runId, accountId: owner.id };
        const firstAttempt = { ...identity, workerId: 'original', attempt: before.attempt };
        expect(await startCloudAutomationRun(firstAttempt)).toBe(true);
        expect(await reserveCloudGrowthOccurrenceUsage(firstAttempt, env)).toMatchObject({ ok: true });
        const periodUsage = (period: string) => db.hostedUsageBucket.findUniqueOrThrow({ where: {
            ownerKind_ownerId_period_metric: { ownerKind: 'team', ownerId: team.id, period, metric: 'growth_crawl_pages' },
        } });
        expect(await periodUsage('2026-12')).toMatchObject({ reserved: 3, settled: 0 });
        expect(await recordCloudSeoCrawlPageProgress(firstAttempt, 1, signal())).toBe(true);
        const row = await db.automationRun.findUniqueOrThrow({ where: { id: before.runId },
            select: { cloudGrowthUsageReservation: true, causeKind: true } });
        expect(row.causeKind).toBe('trigger');

        await db.automationRun.update({ where: { id: before.runId }, data: { leaseExpiresAt: new Date(0) } });
        vi.setSystemTime(new Date('2027-01-01T00:00:10Z'));
        const replacement = await claimNextCloudAutomationRun({ workerId: 'replacement' });
        expect(replacement).toMatchObject({ runId: before.runId, attempt: 2 });
        expect(await periodUsage('2026-12')).toMatchObject({ reserved: 0, settled: 1 });
        const retry = { ...identity, workerId: 'replacement', attempt: 2 };
        expect(await startCloudAutomationRun(retry)).toBe(true);
        expect(await reserveCloudGrowthOccurrenceUsage(firstAttempt, env)).toMatchObject({ ok: false });
        expect(await reserveCloudGrowthOccurrenceUsage(retry, env)).toMatchObject({ ok: true });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: before.runId },
            select: { cloudGrowthUsageReservation: true } })).toMatchObject({
            cloudGrowthUsageReservation: { period: '2027-01', reservedPages: 3, usedPages: 0 },
        });
        expect(await periodUsage('2027-01')).toMatchObject({ reserved: 3, settled: 0 });
        expect(await recordCloudSeoCrawlPageProgress(firstAttempt, 3, signal())).toBe(false);
        expect(await recordCloudSeoCrawlPageProgress(retry, 2, signal())).toBe(true);
        expect(await settleCloudAutomationRun({ ...retry, outcome: { kind: 'failed' } })).toBe(true);
        expect(await periodUsage('2026-12')).toMatchObject({ reserved: 0, settled: 1 });
        expect(await periodUsage('2027-01')).toMatchObject({ reserved: 0, settled: 2 });
        const { siteId: secondSiteId } = await cloudSite(second.id);
        const secondAutomation = await savedSeoAutomation(second.id, seoTarget(secondSiteId, undefined, 1));
        const secondRun = await startSeoRun(second.id, secondAutomation.id);
        const secondClaim = await claimNextCloudAutomationRun({ workerId: 'second-member' });
        expect(secondClaim).toMatchObject({ runId: secondRun.id, requesterAccountId: second.id });
        const secondAttempt = { runId: secondRun.id, accountId: second.id, workerId: 'second-member', attempt: 1 };
        expect(await startCloudAutomationRun(secondAttempt)).toBe(true);
        expect(await reserveCloudGrowthOccurrenceUsage(secondAttempt, env)).toMatchObject({ ok: true });
        expect(await recordCloudSeoCrawlPageProgress(secondAttempt, 1, signal())).toBe(true);
        expect(await settleCloudAutomationRun({ ...secondAttempt, outcome: { kind: 'failed' } })).toBe(true);
        expect(await periodUsage('2027-01')).toMatchObject({ reserved: 0, settled: 3 });
    });

    it('shares the Team crawl cap across members on Team-funded entitlement', async () => {
        const first = await account();
        const second = await account();
        const team = await db.team.create({ data: { name: 'Growth', paidSeats: 2 } });
        await db.teamMembership.createMany({ data: [first, second].map(({ id: accountId }) => ({
            teamId: team.id, accountId, role: 'member', status: 'active',
        })) });
        siteNetwork(path => ({ status: path === '/' ? 200 : 404 }));
        const firstSite = await cloudSite(first.id);
        const secondSite = await cloudSite(second.id);
        const firstAutomation = await savedSeoAutomation(first.id, seoTarget(firstSite.siteId));
        expect(await waitSeoRun((await startSeoRun(first.id, firstAutomation.id)).id)).toMatchObject({ state: 'succeeded' });
        expect(await usage(team.id, 'growth_crawl_pages')).toMatchObject({ ownerKind: 'team', reserved: 0, settled: 1 });
        const secondAutomation = await savedSeoAutomation(second.id, seoTarget(secondSite.siteId));
        expect(await waitSeoRun((await startSeoRun(second.id, secondAutomation.id)).id)).toMatchObject({ state: 'succeeded' });
        expect(await waitSeoRun((await startSeoRun(first.id, firstAutomation.id)).id)).toMatchObject({ state: 'succeeded' });
        expect(await usage(team.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 3 });
        expect(await waitSeoRun((await startSeoRun(second.id, secondAutomation.id)).id))
            .toMatchObject({ state: 'failed', errorCode: 'bucket_limit_exceeded' });
    });

    it('crawls a sitemap past the fallback limit until the plan has no pages left', async () => {
        const owner = await account('pro');
        const { siteId } = await cloudSite(owner.id);
        const paths = ['/', '/two', '/three', '/four'];
        siteNetwork(path => path === '/sitemap.xml'
            ? { status: 200, body: `<urlset>${paths.map(item => `<url><loc>http://93.184.216.34${item}</loc></url>`).join('')}</urlset>` }
            : { status: paths.includes(path) ? 200 : 404 });
        const { maxPages: _maxPages, ...target } = seoTarget(siteId);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud SEO crawl', templateCiphertext: 'opaque-seo-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'seo_crawl',
            cloudGrowthTarget: { ...target, noSitemapPageLimit: 1 },
        } });
        const { id } = await waitSeoRun((await startSeoRun(owner.id, automation.id)).id);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id } })).toMatchObject({ state: 'succeeded' });
        const [crawl] = await createHostedGrowthStore(owner.id).listSiteRows(siteId, 'crawl', { take: 1, idPrefix: id });
        expect(crawl).toMatchObject({ value: { summary: { pagesTotal: 3, truncated: true } } });
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 3 });
    });

    it('releases the unspent crawl reservation, refuses private addresses and keeps the first checked address after a rebind', async () => {
        const owner = await account('pro');
        const { siteId } = await cloudSite(owner.id);
        const dnsAll: { lookup: (host: string, options: { all: true }) => Promise<LookupAddress[]> } = dns;
        const lookup = vi.spyOn(dnsAll, 'lookup').mockImplementation(async () => [{ address: '127.0.0.1', family: 4 }]);
        const network = siteNetwork(() => ({ status: 404 }));
        const crawl = async (baseUrl: string) => {
            const automation = await savedSeoAutomation(owner.id, seoTarget(siteId, baseUrl, 2));
            return waitSeoRun((await startSeoRun(owner.id, automation.id)).id);
        };
        for (const baseUrl of ['http://10.0.0.1', 'http://[::1]', 'http://private.example']) {
            expect(await crawl(baseUrl)).toMatchObject({ state: 'failed', errorCode: 'site_address_disallowed' });
            expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 0 });
        }
        expect(network).not.toHaveBeenCalled();
        lookup.mockClear();
        lookup.mockImplementationOnce(async () => [{ address: '93.184.216.34', family: 4 }]);
        expect(await crawl('http://growth.example')).toMatchObject({ state: 'succeeded' });
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(network.mock.calls.length).toBeGreaterThan(1);
        for (const call of network.mock.calls) {
            const [requestOptions] = call as unknown as [http.RequestOptions];
            const connected = vi.fn();
            requestOptions.lookup?.('growth.example', { all: false }, connected);
            expect(connected).toHaveBeenCalledWith(null, '93.184.216.34', 4);
        }
    });

    it('aborts in-flight crawl IO on shutdown and retains the Run reservation for replacement', async () => {
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const automation = await savedSeoAutomation(owner.id, seoTarget(siteId));
        const entered = deferred<AbortSignal>();
        vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions) => {
            const request = Object.assign(new EventEmitter(), { end() {
                const requestSignal = options.signal!;
                requestSignal.addEventListener('abort', () => request.emit('error', requestSignal.reason), { once: true });
                entered.resolve(requestSignal);
            } });
            return request;
        }) as typeof http.request);
        const run = await startSeoRun(owner.id, automation.id);
        const requestSignal = await entered.promise;
        expect(requestSignal).toBeInstanceOf(AbortSignal);
        await worker.stop();
        expect(requestSignal).toMatchObject({ aborted: true });
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 3, settled: 0 });
        expect(await store.listSiteRows(siteId, 'crawl', { take: 1 })).toEqual([]);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
            state: 'running', cloudGrowthUsageReservation: { reservedPages: 3, usedPages: 0 },
        });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const cancelled = await app.inject({ method: 'POST', url: `/v3/automations/runs/${run.id}/cancel`,
                headers: { 'x-test-user-id': owner.id } });
            expect(cancelled.statusCode, cancelled.body).toBe(200);
            expect(cancelled.json()).toMatchObject({ run: { state: 'cancelled', leaseExpiresAt: null } });
        });
        // The departed attempt cannot report back. Its original deadline releases the remaining allowance.
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 3, settled: 0 });
    });

    it.each(['current', 'cancelled', 'replaced', 'refusal before commit reply', 'refusal after notice commit',
      'shutdown after commit'] as const)(
      'settles only the current Cloud GSC attempt (%s)', async scenario => {
        const staleAttempt = scenario === 'cancelled' || scenario === 'replaced';
        const refusesRenewal = scenario === 'refusal before commit reply' || scenario === 'refusal after notice commit';
        const holdCommitReply = refusesRenewal || scenario === 'shutdown after commit';
        if (staleAttempt) {
            await worker.stop();
            worker = execution.startGrowthWorker({ env: { ...env, HAPPIER_GROWTH_WORKER_CONCURRENCY: '1' } });
        }
        const reachedProvider = deferred<void>();
        const releaseProvider = deferred<void>();
        const requester = await account('pro');
        const otherAccount = await account('pro');
        const { store, siteId } = await cloudSite(requester.id);
        const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const credential = JSON.stringify({ client_email: 'gsc@example.com',
            private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
        const secret = async (ownerAccountId: string, value = credential) => {
            const resourceId = randomUUID();
            const storedContent = encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                content: { t: 'plain', v: { v: 1, name: 'Search Console', kind: 'token', value,
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }] } },
                contentSchema: SavedSecretResourceStoredContentV1Schema,
            });
            await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId,
                displayName: 'Search Console', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
            return { resourceId, revision: 1 };
        };
        const ownedSecret = await secret(requester.id);
        const foreignSecret = await secret(otherAccount.id);
        const californiaParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles',
            year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(Date.now());
        const today = ['year', 'month', 'day'].map(type => californiaParts.find(part => part.type === type)?.value).join('-');
        const previousFinalDate = new Date(Date.parse(today) - 7 * 86_400_000).toISOString().slice(0, 10);
        const date = (days: number) => new Date(Date.parse(previousFinalDate) + days * 86_400_000).toISOString().slice(0, 10);
        const nextFinalDate = date(1);
        expect(await store.writeSiteRows(siteId, 1, [{ kind: 'site',
            id: 'gsc-sync-state:sc-domain:example.com',
            value: { property: 'sc-domain:example.com', latestFinalDate: previousFinalDate },
        }])).toEqual({ ok: true });
        // Placing and seeding the site signal too; count only what the sync itself signals.
        await db.accountChange.deleteMany({ where: { accountId: requester.id, kind: 'pluginDomain' } });
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
            const url = String(request);
            if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'gsc-token',
                refresh_token: 'rotated-refresh', token_type: 'Bearer', expires_in: 3600 }), { status: 200 });
            expect(url).toContain('/searchAnalytics/query');
            const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as {
                dimensions: string[]; startDate: string; endDate: string;
            };
            if (body.dimensions[0] === 'date' && body.startDate === date(-55)) {
                if (staleAttempt) {
                    reachedProvider.resolve();
                    await releaseProvider.promise;
                }
                expect(body.endDate).toBe(nextFinalDate);
                return new Response(JSON.stringify({ rows: [[-54, 50], [-27, 10], [0, 33], [1, 2]].map(([days, clicks]) =>
                    ({ keys: [date(days!)], clicks, impressions: 100, ctr: clicks! / 100, position: 3 })) }), { status: 200 });
            }
            if (body.dimensions[0] === 'date') {
                expect(body.startDate >= nextFinalDate).toBe(true);
                expect(body.endDate >= body.startDate).toBe(true);
                if (body.startDate > nextFinalDate) return new Response(JSON.stringify({ rows: [] }), { status: 200 });
            }
            const keys = body.dimensions.map(dimension => dimension === 'date' ? body.startDate
                : dimension === 'query' ? 'happier' : 'https://example.com/');
            return new Response(JSON.stringify({ rows: [{ keys, clicks: 2, impressions: 10,
                ctr: 0.2, position: 3 }] }), { status: 200 });
        });
        const due = new Date(Date.now() - 1_000);
        const create = (name: string, selected: { resourceId: string; revision: number }) =>
            db.automation.create({ data: { accountId: requester.id, name,
                templateCiphertext: 'opaque-gsc-definition', templateVersion: 1,
                cloudSiteId: siteId, cloudJobKind: 'gsc_sync',
                cloudGrowthTarget: { siteId, jobKind: 'gsc_sync', gscProperty: 'sc-domain:example.com',
                    connectedAccountId: 'gsc-one', secret: selected },
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                    scheduledAt: due, nextRunAt: due } },
            } });
        const admitted = await create('Requester GSC', ownedSecret);
        const committed = deferred<void>();
        const releaseCommitReply = deferred<void>();
        const heartbeatReply = deferred<number>();
        const notices = () => db.artifact.findMany({ where: { accountId: { in: [requester.id, otherAccount.id] } },
            select: { accountId: true, kind: true } }).then(rows => rows.filter(row =>
                decodeArtifactKindV1(row.kind).kindHint === ACCOUNT_NOTICE_ARTIFACT_KIND_V1).map(row => row.accountId));
        if (holdCommitReply) {
            // Hold the real SQLite reply while the worker renews through the ordinary database client.
            const transaction = db.$transaction;
            let growthCommitted = false;
            db.$transaction = (async (input: Parameters<typeof transaction>[0], options?: Parameters<typeof transaction>[1]) => {
                const result = await transaction(input, options);
                const reply = typeof result === 'object' && result !== null && 'result' in result ? result.result : undefined;
                const holdReply = scenario === 'refusal after notice commit'
                    ? growthCommitted && typeof reply === 'string' && reply !== 'growth_committed'
                    : reply === 'growth_committed';
                if (reply === 'growth_committed') growthCommitted = true;
                if (holdReply) {
                    committed.resolve();
                    await releaseCommitReply.promise;
                }
                return result;
            }) as typeof transaction;
            onTestFinished(() => { db.$transaction = transaction; });
        }
        if (refusesRenewal) {
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            const updateMany = db.automationRun.updateMany.bind(db.automationRun);
            vi.spyOn(db.automationRun, 'updateMany').mockImplementation(input => {
                const operation = updateMany(input);
                if (Object.keys(input.data).length === 1 && input.data.leaseExpiresAt instanceof Date) {
                    void operation.then(result => { heartbeatReply.resolve(result.count); }, heartbeatReply.reject);
                }
                return operation;
            });
        }
        expect(requester.id).not.toBe(otherAccount.id);
        expect(await db.machine.count({ where: { accountId: requester.id } })).toBe(0);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: admitted.id },
            select: { id: true, cloudGrowthTarget: true, assignments: { select: { machineId: true } } } });
        expect(run.assignments).toEqual([]);
        expect(run.cloudGrowthTarget).toMatchObject({ secret: ownedSecret });
        if (staleAttempt) {
            try {
                await reachedProvider.promise;
                if (scenario === 'cancelled') {
                    // Simulate cancellation committed by another Home whose wake has not arrived.
                    await db.automationRun.update({ where: { id: run.id }, data: {
                        state: 'cancelled', finishedAt: new Date(), claimedByWorkerId: null,
                        leaseExpiresAt: null, revision: { increment: 1 },
                    } });
                } else {
                    await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
                    const replacement = await claimNextCloudAutomationRun({ workerId: 'replacement-gsc' });
                    expect(replacement).toMatchObject({ runId: run.id, attempt: 2 });
                    expect(await startCloudAutomationRun({ runId: run.id, workerId: 'replacement-gsc', attempt: 2 })).toBe(true);
                }
                const next = await create('Next GSC occurrence', foreignSecret);
                await runAutomationScheduleWorkerPass({ now: new Date() });
                const nextRun = await db.automationRun.findFirstOrThrow({ where: { automationId: next.id } });
                releaseProvider.resolve();
                // The worker has one slot. Finishing the next occurrence proves the stale attempt returned.
                expect(await waitSeoRun(nextRun.id)).toMatchObject({ state: 'failed', errorCode: 'binding_not_found' });

                expect(await store.listSiteRows(siteId, 'site', { take: 10 })).toMatchObject([{
                    value: { latestFinalDate: previousFinalDate },
                }]);
                expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toEqual([]);
                expect(await store.listSiteRows(siteId, 'gscDimension', { take: 10 })).toEqual([]);
                expect(await db.accountChange.count({ where: { accountId: requester.id, kind: 'pluginDomain' } })).toBe(0);
                expect(await db.artifact.count({ where: { accountId: requester.id } })).toBe(0);
            } finally {
                releaseProvider.resolve();
                if (scenario === 'replaced') await cancelAutomationRun({ accountId: requester.id, runId: run.id });
            }
            return;
        }
        if (holdCommitReply) {
            let shutdown: Promise<void> | undefined;
            try {
                await committed.promise;
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ state: 'succeeded' });
                expect(await notices()).toEqual(scenario === 'refusal after notice commit' ? [requester.id] : []);
                if (refusesRenewal) {
                    await vi.advanceTimersByTimeAsync(CLOUD_AUTOMATION_LEASE_MS / 2);
                    expect(await heartbeatReply.promise).toBe(0);
                    await new Promise<void>(resolve => setImmediate(resolve));
                } else {
                    shutdown = worker.stop();
                }
            } finally {
                releaseCommitReply.resolve();
            }
            if (shutdown) {
                await shutdown;
                expect(await notices()).toEqual([]);
                return;
            }
        }
        await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'succeeded', errorCode: null }), { timeout: 3_000 });
        expect((await store.readSiteRow(siteId, 'site', 'gsc-sync-state:sc-domain:example.com'))?.value)
            .toMatchObject({ latestFinalDate: nextFinalDate, windowStart: date(-26), windowEnd: nextFinalDate,
                syncedAt: expect.any(Number) });
        await expect(store.listPlacedSiteRows(siteId, 'gscDimension', { take: 10 })).resolves.toEqual(expect.arrayContaining([
            expect.objectContaining({ value: expect.objectContaining({ dimension: 'query', key: 'happier', windowEnd: nextFinalDate }) }),
            expect.objectContaining({ value: expect.objectContaining({ dimension: 'page', key: 'https://example.com/', windowEnd: nextFinalDate }) }),
        ]));
        expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toMatchObject([{
            value: { syncedAt: expect.any(Number) },
        }]);
        expect(await db.accountChange.count({ where: { accountId: requester.id, kind: 'pluginDomain' } })).toBe(1);
        await vi.waitFor(async () => expect(await notices()).toEqual([requester.id]));
        expect(fetch).toHaveBeenCalledTimes(6);
        if (holdCommitReply) return;
        const refused = await create('Foreign GSC', foreignSecret);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => expect(await db.automationRun.findFirstOrThrow({ where: { automationId: refused.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'binding_not_found' }), { timeout: 3_000 });
        expect(fetch).toHaveBeenCalledTimes(6);
        const legacyOAuth = await secret(requester.id, JSON.stringify({ type: 'oauth',
            clientId: 'gsc-client', refreshToken: 'legacy-refresh' }));
        const legacyRun = await create('Legacy standalone OAuth', legacyOAuth);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => expect(await db.automationRun.findFirstOrThrow({ where: { automationId: legacyRun.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'reauth_required' }), { timeout: 3_000 });
        expect(fetch).toHaveBeenCalledTimes(6);
        const { ref, secret: homeConsent } = await provisionHomeGscConsent(requester.id);
        const oauthRun = await create('Qualified GSC OAuth', homeConsent);
        await worker.stop();
        worker = execution.startGrowthWorker({ env: {
            ...env, HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://private-broker.example.test',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'broker-test-submit-token',
        } });
        const tokenRequestsBeforeOauth = fetch.mock.calls.filter(([request]) =>
            String(request).includes('oauth2.googleapis.com/token')).length;
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => expect(await db.automationRun.findFirstOrThrow({ where: { automationId: oauthRun.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'succeeded', errorCode: null }), { timeout: 3_000 });
        expect(await notices()).toEqual([requester.id]);
        const rotated = await readQualifiedConnectedServiceCredential({ accountId: requester.id, ref });
        expect(rotated.status).toBe('resolved');
        if (rotated.status === 'resolved') expect(JSON.stringify(rotated.credential.content)).toContain('rotated-refresh');
        expect(fetch.mock.calls.filter(([request]) =>
            String(request).includes('oauth2.googleapis.com/token'))).toHaveLength(tokenRequestsBeforeOauth + 1);
    });

    it.each(['initial sync', 'finalized decline after a move'] as const)('settles a Broker-bound Search Console occurrence for %s without opening its Home credential', async scenario => {
        const requester = await account('pro');
        const store = createHostedGrowthStore(requester.id);
        const siteId = randomUUID();
        const property = 'sc-domain:example.com';
        const previousFinalDate = '2025-01-07';
        const currentFinalDate = '2025-01-08';
        const day = (offset: number) => new Date(Date.parse(previousFinalDate) + offset * 86_400_000).toISOString().slice(0, 10);
        if (scenario === 'finalized decline after a move') {
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: requester.id, metadata: 'test' } });
            await store.createPlacement(siteId, { kind: 'machine', machineId: machine.id });
            await expect(store.beginMove(siteId, 1, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 2 });
            const movedDay = (observedProperty: string, date: string): GrowthRow => ({
                kind: 'seoHistory', id: seoHistoryRowId('search_daily', siteId, 'gsc', observedProperty, date),
                value: { table: 'search_daily', row: { site_id: siteId, source: 'gsc', property: observedProperty, date,
                    synced_at: 100, clicks: 33, impressions: 100, ctr: 0.33, position: 9 } },
            });
            await expect(store.importCloudPage(siteId, 2, [
                movedDay(property, previousFinalDate), movedDay('sc-domain:other.example', currentFinalDate),
            ])).resolves.toEqual({ ok: true });
            await expect(store.finishCloudImport(siteId, 2)).resolves.toMatchObject({ ok: true });
            await expect(store.finishMove(siteId, 2)).resolves.toMatchObject({ ok: true });
        } else {
            await store.createPlacement(siteId, { kind: 'cloud' });
        }
        const resourceId = `broker:${randomUUID()}`;
        const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: requester.id,
            displayName: 'Matching Home credential', kind: 'token', encryptionMode: 'plain', revision: 1,
            storedContent: encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                content: { t: 'plain', v: { v: 1, name: 'Matching Home credential', kind: 'token',
                    value: JSON.stringify({ client_email: 'gsc@example.com',
                        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }] } },
                contentSchema: SavedSecretResourceStoredContentV1Schema,
            }),
        } });
        const origin = 'https://private-broker.example';
        const token = randomBytes(32).toString('base64url');
        const brokerId = 'private-broker';
        await worker.stop();
        worker = execution.startGrowthWorker({ env: { ...env,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: token,
        } });
        const requests: BrokerScheduledJobV1[] = [];
        const grants: string[] = [];
        const queries: string[] = [];
        const deployPageStarts: string[] = [];
        let emptyDeployPageStart: string | undefined;
        const now = new Date();
        // Exercise three occurrences under the fixture's two-sync monthly allowance.
        const firstPassAt = scenario === 'initial sync'
            ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, -1, 12)
            : now.getTime();
        if (scenario === 'initial sync') {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(firstPassAt);
        }
        const schedule = gscDailySchedule;
        const connectedAccountId = 'private-gsc';
        const legacy = { siteId, jobKind: 'gsc_sync', gscProperty: property, connectedAccountId,
            secret: { resourceId, revision: 1, issuer: 'private_broker' } };
        const create = (id: string, triggerId: string, name: string, due: Date, target: typeof legacy | (Omit<typeof legacy, 'secret'> & {
            broker: Awaited<ReturnType<typeof enrollGscBrokerScheduleFixture>>['broker'];
        })) => db.automation.create({ data: { id, accountId: requester.id, name,
            templateCiphertext: 'opaque-gsc-definition', templateVersion: 1,
            cloudSiteId: siteId, cloudJobKind: 'gsc_sync', cloudGrowthTarget: target,
            triggers: { create: { id: triggerId, kind: 'schedule', enabled: true, scheduleKind: 'interval', everyMs: schedule.everyMs, nextRunAt: due } },
        }, include: { triggers: true } });
        const storage = await createBrokerTestDatabase();
        const { publicKey, secretKey: brokerPrivateKey } = await createXWingDraft11Recipient(randomBytes(32));
        let latestFinalDate: string | undefined;
        let closeBroker: (() => Promise<void>) | undefined;
        try {
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId, submissionTokens: [{ homeId: serverId, token }],
                key: { keyId: 'test-gsc-key', publicKey, privateKey: brokerPrivateKey },
                proofLifetimeMs: 55_000, oauthCallbackUrl: gscBrokerCallbackUrl, oauthAppCallbackUrl: gscAppCallbackUrl,
                operatorApps: { [SEO_PLUGIN_ID]: { clientId: 'fixture-client', clientSecret: 'fixture-secret' } },
                resolveProviderAddresses: async () => ['1.1.1.1'],
                async fetchProvider(input, init) {
                    const url = new URL(String(input));
                    if (url.href === 'https://oauth2.googleapis.com/token') {
                        const grant = new URLSearchParams(await new Response(init?.body).text()).get('grant_type')!;
                        grants.push(grant);
                        return Response.json({ access_token: 'fixture-bearer', refresh_token: 'fixture-refresh',
                            expires_in: 3600, token_type: 'Bearer', scope: GSC_OAUTH_SCOPE });
                    }
                    expect(decodeURIComponent(url.pathname)).toContain('/sites/sc-domain:example.com/searchAnalytics/query');
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-bearer');
                    expect(init?.body).toBeInstanceOf(Uint8Array);
                    const { dimensions: [dimension, joined], startDate, endDate } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as {
                        dimensions: [string, string?]; startDate: string; endDate: string;
                    };
                    if (joined) {
                        return Response.json({ rows: [{ keys: ['guide', 'https://example.com/guide'],
                            clicks: 1, impressions: 10, ctr: 0.1, position: 7 }] });
                    }
                    queries.push(dimension);
                    if (dimension === 'page' && Date.parse(endDate) - Date.parse(startDate) === 6 * 86_400_000) {
                        deployPageStarts.push(startDate);
                        if (startDate === emptyDeployPageStart) return Response.json({ rows: [] });
                        return Response.json({ rows: [{ keys: ['https://example.com/guide'],
                            clicks: 1, impressions: 10, ctr: 0.1, position: 7 }] });
                    }
                    if (dimension !== 'date') return Response.json({ rows: [] });
                    const row = (date: string, clicks: number) => ({ keys: [date], clicks, impressions: 100, ctr: clicks / 100, position: 9 });
                    if (scenario === 'finalized decline after a move' && startDate === day(-55)) {
                        expect(endDate).toBe(currentFinalDate);
                        return Response.json({ rows: [row(day(-54), 50), row(day(-27), 10),
                            row(previousFinalDate, 33), row(currentFinalDate, 2)] });
                    }
                    latestFinalDate ??= scenario === 'finalized decline after a move' ? currentFinalDate : endDate;
                    return Response.json({ rows: latestFinalDate >= startDate ? [row(latestFinalDate, 2)] : [] });
                },
            });
            closeBroker = broker.close;
            const automationId = randomUUID();
            const triggerId = randomUUID();
            const { broker: permissionPin, due } = await enrollGscBrokerScheduleFixture({
                broker, brokerId, homeId: serverId, accountId: requester.id, submitToken: token,
                keyId: 'test-gsc-key', publicKey, property, connectedAccountId, automationId, triggerId,
            });
            const accepted = await create(automationId, triggerId, 'Private GSC', due,
                { broker: permissionPin, siteId, jobKind: 'gsc_sync', gscProperty: property, connectedAccountId });

            const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
                const url = new URL(String(request));
                expect(url.origin).toBe(origin);
                expect(url.pathname).toBe(BROKER_JOBS_PATH_V1);
                const body = BrokerScheduledJobV1Schema.parse(JSON.parse(String(init?.body)));
                requests.push(body);
                const result = await broker.app.inject({ method: 'POST', url: url.pathname + url.search, payload: JSON.stringify(body),
                    headers: Object.fromEntries(new Headers(init?.headers)) });
                return new Response(result.body, { status: result.statusCode });
            });
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            const read = (automationId: string) => db.automationRun.findFirstOrThrow({ where: { automationId },
                select: { state: true, errorCode: true } });
            await vi.waitFor(async () => {
                expect(await read(accepted.id)).toEqual({ state: 'succeeded', errorCode: null });
            }, { timeout: 10_000 });
            const refused = await create(randomUUID(), randomUUID(), 'Retired Search Console grant', due, legacy);
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            await vi.waitFor(async () => {
                expect(await read(refused.id)).toEqual({ state: 'failed', errorCode: 'gsc_rearm_required' });
            }, { timeout: 10_000 });
            expect(requests).toHaveLength(1);
            expect(requests[0]).toMatchObject({
                occurrence: { ownerAccountId: requester.id, permission: permissionPin.permission, scheduledFor: due.getTime() },
                input: { property, accountId: connectedAccountId },
            });
            if (scenario === 'finalized decline after a move') expect(requests[0]?.runtime).toMatchObject({ latestFinalDate: previousFinalDate });
            else expect(requests[0]?.runtime).not.toHaveProperty('latestFinalDate');
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(grants).toEqual(['authorization_code']);
            expect(queries.sort()).toEqual(scenario === 'finalized decline after a move' ? ['date', 'date', 'page', 'query'] : ['date', 'page', 'query']);
            expect(latestFinalDate).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
            expect((await store.readSiteRow(siteId, 'site', `gsc-sync-state:${property}`))?.value)
                .toMatchObject({ latestFinalDate });
            const artifacts = await db.artifact.findMany({ where: { accountId: requester.id }, select: { kind: true } });
            const notices = artifacts.filter(row => decodeArtifactKindV1(row.kind).kindHint === ACCOUNT_NOTICE_ARTIFACT_KIND_V1);
            expect(notices).toHaveLength(scenario === 'finalized decline after a move' ? 1 : 0);

            if (scenario === 'initial sync') {
                const dayMs = 86_400_000;
                const observedAt = firstPassAt - 14 * dayMs;
                const pacificDay = (at: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(at);
                const expectedWindows = [pacificDay(observedAt - 7 * dayMs), pacificDay(observedAt)];
                emptyDeployPageStart = expectedWindows[0];
                expect(deployPageStarts).toEqual([]);
                await expect(store.writeSiteRows(siteId, 1, [{ kind: 'crawl', id: 'late-deploy', value: {
                    header: { trigger: 'manual', deploymentId: 'late-deploy', servingUrl: 'https://example.com',
                        startedAt: firstPassAt, deploymentObservedAt: observedAt, finishedAt: firstPassAt },
                    summary: { state: 'succeeded', truncated: false, pagesTotal: 0 },
                } }])).resolves.toEqual({ ok: true });

                // The daily watermark stays fixed across both signed occurrences.
                const nextTicks = [1, 2].map(n => due.getTime() + n * schedule.everyMs);
                for (const scheduledFor of nextTicks) {
                    vi.setSystemTime(scheduledFor + 5_000);
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                    await vi.waitFor(async () => {
                        const run = await db.automationRun.findFirst({ where: { automationId: accepted.id,
                            causeScheduledFor: new Date(scheduledFor) }, select: { state: true, errorCode: true } });
                        expect(run).toEqual({ state: 'succeeded', errorCode: null });
                    }, { timeout: 10_000 });
                    expect(deployPageStarts.toSorted()).toEqual(expectedWindows);
                }
                expect(requests).toMatchObject([
                    { occurrence: { scheduledFor: due.getTime() } },
                    { occurrence: { scheduledFor: nextTicks[0] }, runtime: { latestFinalDate, deployDays: [expectedWindows[1]], coveredDeployPageStarts: [] } },
                    { occurrence: { scheduledFor: nextTicks[1] }, runtime: { latestFinalDate, deployDays: [expectedWindows[1]], coveredDeployPageStarts: expectedWindows } },
                ]);
            }
        } finally {
            if (scenario === 'initial sync') vi.useRealTimers();
            await closeBroker?.();
            await storage.close();
        }
    }, 60_000);

    it.each([
        { failure: 'final row write', manual: false },
        { failure: 'activation', manual: false },
        { failure: 'final row write', manual: true },
        { failure: 'activation', manual: true },
        { failure: 'edit before admission', manual: true },
        { failure: 'second staged press', manual: true },
        { failure: 'second unchanged press', manual: true },
        { failure: 'group moved without this post', manual: true },
    ] as const)(
        'checks the Cloud Social copy across $failure (manual: $manual)', async ({ failure, manual }) => {
            const owner = await account('pro');
            const { siteId, store } = await cloudSite(owner.id);
            const ref = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' };
            const id = randomUUID();
            const resourceId = randomUUID();
            const credential = { resourceId, revision: 1 };
            const grant = JSON.stringify({ token: 'test-token', scopes: ['tweet.write'],
                identity: { id: 'pub-1', handle: 'pub', displayName: 'Pub', profileUrl: 'https://x.com/pub' } });
            await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
                displayName: 'Social', kind: 'token', encryptionMode: 'plain', revision: 1,
                storedContent: encodeSensitiveContentForAtRestStorage({
                    contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                    content: { t: 'plain', v: { v: 1, name: 'Social', kind: 'token', value: grant,
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } },
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                }),
            } });
            const startingTime = Date.now() + 60_000;
            const firstEditTime = startingTime + 60_000;
            const lastEditTime = firstEditTime + 60_000;
            const automation = await db.automation.create({ data: {
                accountId: owner.id, name: 'Cloud Social edit', templateVersion: 1,
                templateCiphertext: JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
                    v: 2, templateVersion: 1, triggerEvidence: null,
                    workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
                        inlineDefinition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'action', id: 'notice',
                            actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Social post' } } }] }) } },
                })),
                cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: id,
                triggers: { create: { enabled: true, kind: 'schedule', scheduleKind: 'once',
                    scheduledAt: new Date(startingTime), nextRunAt: new Date(startingTime) } },
            }, include: { triggers: true } });
            expect(await store.createScheduledSocialPost({ id, siteId, account: ref, parts: [{ text: 'Original copy' }],
                cloudCredential: credential, automationId: automation.id, scheduledAt: startingTime, outcome: null })).toMatchObject({ ok: true });

            let refuseActivation = failure === 'activation';
            let firstManualRequest: ReturnType<typeof WorkflowTriggerRunNowRequestV1Schema.parse> | undefined;
            let beforeManualAdmission: (() => Promise<unknown>) | undefined;
            let beforeEditActivation: (() => Promise<unknown>) | undefined;
            const local = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id }).collection;
            const readAutomation = () => db.automation.findUniqueOrThrow({ where: { id: automation.id }, include: { triggers: true } });
            // The requester port connects the real Action host to Home's SQLite owners in-process.
            const services = {
                storage: { account: { collection: () => local } },
                connectedAccounts: { async getBinding() {
                    return { purpose: 'social', service: ref.service, account: ref, target: { kind: 'account', displayName: 'Pub' } };
                }, async materialize() { return { kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: grant } }; } },
                http: { async request(request: { url: string }) {
                    expect(new URL(request.url).pathname).toBe('/2/tweets/search/recent');
                    const body = new TextEncoder().encode(JSON.stringify({ data: [{ id: '102', author_id: 'reader', text: 'Nice post' }] }));
                    return { status: 200, headers: {}, url: request.url, body };
                } },
                actions: { async execute(action: string, raw: unknown, options?: import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions) {
                    if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.get) {
                        const post = await store.readScheduledSocialPost(id);
                        options?.cloudSocialPost?.opened?.(post);
                        return post ? { found: true, revision: post.revision } : { found: false };
                    }
                    if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.list) {
                        const page = await store.listScheduledSocialPosts({ take: 10 });
                        options?.cloudSocialPost?.openedPage?.(page);
                        return { count: page.rows.length };
                    }
                    if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.put) {
                        const { expectedRevision } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.put].parse(raw);
                        const value = scheduledPosts.schema.parse(options?.cloudSocialPost?.value);
                        const result = await store.putAuthoringScheduledSocialPost(value, expectedRevision);
                        if (!result.ok) throw new PluginError({ code: result.error });
                        return { scheduledPostId: id, revision: result.revision };
                    }
                    const current = await readAutomation();
                    const trigger = current.triggers[0]!;
                    if (action === 'workflow.trigger.list') return { sets: [{
                        automationId: current.id, revision: current.templateVersion, enabled: current.enabled,
                        triggers: [{ id: trigger.id, revision: trigger.revision, enabled: trigger.enabled, kind: 'schedule',
                            schedule: { kind: 'once', scheduledAt: trigger.scheduledAt!.getTime() } }],
                    }] };
                    if (action === 'workflow.trigger.run_now') {
                        const request = WorkflowTriggerRunNowRequestV1Schema.parse(raw);
                        firstManualRequest ??= request;
                        const beforeAdmission = beforeManualAdmission;
                        beforeManualAdmission = undefined;
                        await beforeAdmission?.();
                        const { automationId, idempotencyKey, ...payload } = request;
                        let receipt: unknown;
                        await withAuthenticatedTestApp(automationRoutes, async app => {
                            const result = await app.inject({
                                method: 'POST', url: '/v3/automations/' + automationId + '/run-now',
                                headers: { 'x-test-user-id': owner.id, 'idempotency-key': idempotencyKey },
                                payload,
                            });
                            if (result.statusCode === 409) throw new PluginError({ code: result.json().error });
                            expect(result.statusCode, result.body).toBe(200);
                            receipt = result.json();
                        });
                        return receipt;
                    }
                    if (action === 'workflow.trigger.update') {
                        const { expectedRevision, patch, triggerId } = WorkflowTriggerUpdateRequestV1Schema.parse(raw);
                        await beforeEditActivation?.();
                        const invalidated = refuseActivation;
                        refuseActivation = false;
                        try {
                            const result = await reconcileAutomationDefinition({ accountId: owner.id, automationId: current.id, input: {
                                expectedTemplateVersion: expectedRevision ?? current.templateVersion, name: current.name, description: current.description,
                                enabled: patch.enabled ?? current.enabled, assignments: [], cloudGrowth: patch.cloudGrowth,
                                triggers: [{ kind: 'existing', triggerId: AutomationTriggerIdSchema.parse(triggerId),
                                    expectedRevision: trigger.revision + (invalidated ? 1 : 0), trigger: patch.trigger }],
                                removedTriggers: [],
                            } });
                            return { triggerRevision: result?.triggers[0]?.revision };
                        } catch (error) {
                            if (!invalidated) throw error;
                            throw new PluginError({ code: 'automation_revision_conflict' });
                        }
                    }
                    throw new Error('Unexpected Social Action ' + action);
                } },
            } as unknown as PluginInvocationContext['services'];
            const host = await createPluginTestkit({ manifest: social.manifest, module: social.plugin, services });
            const context = { surface: 'ui' as const, requesterAccount: { accountId: owner.id } };
            const computer = { ...context, surface: 'plugin' as const };
            const update = (patch: Record<string, import('@happier-dev/plugin-sdk').JsonValue>) =>
                host.invokeAction(SOCIAL_ACTIONS.scheduledUpdateOnComputer, { scheduledPostId: id, account: ref, ...patch }, computer);
            try {
                if (failure === 'edit before admission' || failure === 'group moved without this post'
                    || failure === 'second staged press' || failure === 'second unchanged press') {
                    await worker.stop();
                    const sent: string[] = [];
                    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_request, init) => {
                        sent.push(JSON.parse(String(init?.body)).text);
                        return Response.json({ data: { id: '101' } }, { status: 201 });
                    });
                    const publish = (text: string) => host.invokeAction(SOCIAL_ACTIONS.publishOnComputer, {
                        account: ref, scheduledPostId: id, parts: [{ text }],
                    }, computer) as Promise<{ runId: string }>;
                    const waitForSend = async (runId: string) => {
                        worker = execution.startGrowthWorker({ env });
                        await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({
                            where: { id: runId }, select: { state: true, errorCode: true },
                        })).toEqual({ state: 'succeeded', errorCode: null }), { timeout: 3_000 });
                    };
                    if (failure === 'second staged press' || failure === 'second unchanged press') {
                        let firstRunId: string | undefined;
                        if (failure === 'second staged press') {
                            beforeEditActivation = async () => { firstRunId = (await publish('Original copy')).runId; };
                            await expect(update({ parts: [{ text: 'New copy' }], scheduledAt: firstEditTime })).rejects.toBeDefined();
                            expect((await readAutomation()).triggers[0]?.scheduledAt?.getTime()).toBe(firstEditTime);
                        } else {
                            firstRunId = (await publish('Original copy')).runId;
                        }
                        expect(firstRunId).toBeDefined();
                        await withAuthenticatedTestApp(automationRoutes, async app => {
                            if (failure === 'second unchanged press') {
                                const { automationId, idempotencyKey, ...payload } = firstManualRequest!;
                                const submit = (key: string | undefined) => app.inject({
                                    method: 'POST', url: '/v3/automations/' + automationId + '/run-now',
                                    headers: { 'x-test-user-id': owner.id, 'idempotency-key': key },
                                    payload,
                                });
                                const replay = await submit(idempotencyKey);
                                expect(replay.statusCode, replay.body).toBe(200);
                                expect(replay.json()).toMatchObject({ run: { id: firstRunId } });
                                const reviewedPress = await submit(randomUUID());
                                expect.soft(reviewedPress.statusCode, reviewedPress.body).toBe(409);
                                expect.soft(reviewedPress.json()).toMatchObject({ error: 'currentness_conflict' });
                            }
                            const result = await app.inject({
                                method: 'POST', url: '/v3/automations/' + automation.id + '/run-now',
                                headers: { 'x-test-user-id': owner.id, 'idempotency-key': randomUUID() },
                                payload: { scheduledSocialPostId: id },
                            });
                            expect.soft(result.statusCode, result.body).toBe(409);
                            expect.soft(result.json()).toMatchObject({ error: 'currentness_conflict' });
                        });
                        expect.soft(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
                        await waitForSend(firstRunId!);
                        expect(sent).toEqual(['Original copy']);
                        return;
                    }
                    if (failure === 'group moved without this post') {
                        await update({ parts: [{ text: 'New copy' }], scheduledAt: firstEditTime });
                        await db.automationTrigger.updateMany({ where: { automationId: automation.id }, data: { revision: { increment: 1 } } });
                        await waitForSend((await publish('New copy')).runId);
                        expect(sent).toEqual(['New copy']);
                        return;
                    }
                    beforeManualAdmission = () => update({ parts: [{ text: 'New copy' }], scheduledAt: firstEditTime });
                    const stale = await publish('Original copy').then(receipt => ({ receipt }), error => ({ error }));
                    if ('receipt' in stale) await waitForSend(stale.receipt.runId);
                    expect.soft(sent).toEqual([]);
                    expect(stale).toMatchObject({ error: { code: 'currentness_conflict' } });
                    expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);
                    const { runId } = await publish('New copy');
                    await expect(update({ parts: [{ text: 'Edit while queued' }], scheduledAt: lastEditTime }))
                        .rejects.toMatchObject({ code: 'scheduled_post_active' });
                    await waitForSend(runId);
                    expect(sent).toEqual(['New copy']);
                    await expect(host.invokeAction('scheduled-list', { cursor: 'cloud:' }, context))
                        .resolves.toMatchObject({ items: [{ parts: [{ text: 'New copy' }], outcome: { status: 'published' } }] });
                    return;
                }
                const before = (await store.readScheduledSocialPost(id))!;
                const patch = { parts: [{ text: 'Approved edit' }], scheduledAt: firstEditTime };
                if (failure === 'final row write') {
                    failSocialHistoryWrite = true;
                    await expect(update(patch)).rejects.toBeDefined();
                    failSocialHistoryWrite = false;
                    expect(socialHistoryWrites).toBe(2);
                } else {
                    await expect(update(patch)).rejects.toMatchObject({ code: 'automation_revision_conflict' });
                }
                const current = (await readAutomation()).triggers[0]!;
                expect(current.scheduledAt?.getTime()).toBe(failure === 'activation' ? startingTime : firstEditTime);
                const expected = failure === 'activation' ? 'Original copy' : 'Approved edit';
                await expect(update({ parts: [{ text: 'Stale device copy' }], expectedRevision: before.revision }))
                    .rejects.toMatchObject({ code: 'scheduled_post_revision_conflict' });
                await expect(update({ scheduledAt: lastEditTime, expectedRevision: before.revision }))
                    .rejects.toMatchObject({ code: 'scheduled_post_revision_conflict' });
                expect((await readAutomation()).triggers[0]!.revision).toBe(current.revision);

                const reopened = await host.invokeAction('scheduled-list', { cursor: 'cloud:' }, context);
                expect.soft(reopened).toMatchObject({ items: [{ parts: [{ text: expected }],
                    scheduledAt: current.scheduledAt?.getTime() }] });
                if (!manual) await update({ scheduledAt: lastEditTime });
                const sent: string[] = [];
                vi.spyOn(globalThis, 'fetch').mockImplementation(async (_request, init) => {
                    sent.push(JSON.parse(String(init?.body)).text);
                    return Response.json({ data: { id: '101' } }, { status: 201 });
                });
                vi.useFakeTimers({ toFake: ['Date'] });
                if (manual) {
                    await worker.stop();
                    const { runId } = await host.invokeAction(SOCIAL_ACTIONS.publishOnComputer, {
                        account: ref, scheduledPostId: id, parts: [{ text: expected }],
                    }, computer) as { runId: string };
                    vi.setSystemTime(current.scheduledAt!.getTime() + 1);
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                    const dueRun = await db.automationRun.findFirstOrThrow({
                        where: { automationId: automation.id, causeKind: 'trigger', state: 'queued' }, select: { id: true },
                    });
                    worker = execution.startGrowthWorker({ env });
                    await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({
                        where: { id: runId }, select: { state: true, errorCode: true },
                    })).toEqual({ state: 'succeeded', errorCode: null }), { timeout: 3_000 });
                    await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({
                        where: { id: dueRun.id }, select: { state: true, errorCode: true },
                    })).toEqual({ state: 'failed', errorCode: 'already_settled' }), { timeout: 3_000 });
                } else {
                    vi.setSystemTime(lastEditTime + 1);
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                }
                await vi.waitFor(async () => {
                    const row = await store.readScheduledSocialPost(id);
                    expect(row?.value.outcome).toMatchObject({ status: 'published' });
                });
                expect(sent).toEqual([expected]);
                await expect(host.invokeAction('scheduled-list', { cursor: 'cloud:' }, context))
                    .resolves.toMatchObject({ items: [{ parts: [{ text: expected }], outcome: { status: 'published' } }] });
                await expect(host.invokeAction('replies/inbox', { cursor: 'cloud:', account: ref }, context))
                    .resolves.toMatchObject({ publications: [{ parts: [{ text: expected }] }],
                        items: [{ postId: '101', status: 'available', replies: [{ text: 'Nice post' }] }] });
            } finally { await host.dispose(); }
        });

    it.each([
        'due', 'due_saved_history_recovery', 'due_staged', 'due_history_write_failure', 'due_history_recovery',
        'manual', 'manual_partial', 'manual_partial_stop', 'manual_partial_history_write_failure', 'manual_partial_history_recovery',
        'manual_partial_stop_after_receipt', 'manual_edited_history_write_failure', 'manual_edited_history_recovery',
    ] as const)('publishes a %s Cloud Social post from one sealed row with zero Machine assignments', async mode => {
        const scheduled = mode.startsWith('due');
        const partial = mode.startsWith('manual_partial');
        const stopWithReceipt = mode === 'manual_partial_stop_after_receipt';
        const recoverContinuation = mode === 'manual_partial_history_recovery' || stopWithReceipt;
        const manualEdited = mode === 'manual_edited_history_write_failure' || mode === 'manual_edited_history_recovery';
        const recoverReceipt = mode === 'due_history_recovery' || mode === 'manual_edited_history_recovery';
        const owner = await account('pro');
        const selectedTeam = await db.team.create({ data: { name: `Selected ${randomUUID()}`, paidSeats: 1 } });
        await db.teamMembership.create({ data: { teamId: selectedTeam.id, accountId: owner.id,
            role: 'owner', status: 'active' } });
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const resourceId = randomUUID();
        const grant = JSON.stringify({ token: 'test-token', identity: { id: 'pub-1', handle: 'pub',
            displayName: 'Pub', profileUrl: 'https://social.example/pub' }, scopes: ['tweet.write'] });
        const storedContent = encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Social', kind: 'token', value: grant,
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Social', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
        await db.savedSecretTeamGrant.create({ data: { resourceId, teamId: selectedTeam.id,
            createdByAccountId: owner.id } });
        const due = new Date(Date.now() + (scheduled ? -1_000 : 60_000));
        const definition = JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
            v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                executionTarget: { kind: 'detached_run' }, inlineDefinition: WorkflowDefinitionV1Schema.parse({
                    version: 1, blocks: [{ kind: 'action', id: 'notice',
                        actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Social post' } } }],
                }) } },
        }));
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud Social', templateCiphertext: definition,
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            cloudTeamId: selectedTeam.id,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        if (mode === 'due_staged' || manualEdited) {
            await db.automationTrigger.updateMany({ where: { automationId: automation.id }, data: { revision: 1 } });
        }
        const editedDraft = { triggerRevision: 1, parts: [{ text: 'Approved edit' }], scheduledAt: due.getTime(),
            cloudCredential: { resourceId, revision: 1 }, outcome: null };
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId, teamId: selectedTeam.id,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: manualEdited ? editedDraft.parts
                : partial ? [{ text: 'First post' }, { text: 'Remaining post' }]
                    : [{ text: 'Hello from hosted growth worker' }], scheduledAt: due.getTime(),
            ...(manualEdited ? { activeDraftRevision: 1, approvedDrafts: [editedDraft] } : {}),
            ...(mode === 'due_staged' ? { activeDraftRevision: 0, approvedDrafts: [
                { triggerRevision: 0, parts: [{ text: 'Hello from hosted growth worker' }], scheduledAt: due.getTime(),
                    cloudCredential: { resourceId, revision: 1 } },
                { triggerRevision: 1, parts: [{ text: 'Approved edit' }], scheduledAt: due.getTime(),
                    cloudCredential: { resourceId, revision: 1 } },
            ] } : {}),
            automationId: automation.id, outcome: null, cloudCredential: { resourceId, revision: 1 },
        })).toMatchObject({ ok: true });
        let providerCalls = 0;
        const continuation = deferred<AbortSignal>();
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_request, init) => {
            providerCalls += 1;
            if (mode === 'manual_partial_stop' && providerCalls === 3) {
                const signal = init?.signal;
                if (!signal) throw new Error('Missing continuation signal');
                continuation.resolve(signal);
                return await new Promise<Response>((_, reject) => {
                    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
                });
            }
            return partial && providerCalls === 2
                ? new Response(JSON.stringify({ error: 'rate_limited' }),
                    { status: 429, headers: { 'content-type': 'application/json' } })
                : new Response(JSON.stringify({ data: { id: `tweet-${providerCalls}` } }),
                    { status: 201, headers: { 'content-type': 'application/json' } });
        });
        failSocialHistoryWrite = mode === 'due_history_write_failure' || manualEdited || recoverReceipt;
        failSocialRepair = recoverReceipt;
        failSocialRunSettlement = mode === 'due_saved_history_recovery';
        if (scheduled) {
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        } else {
            expect(await runAutomationNow({ accountId: owner.id, automationId: automation.id,
                idempotencyKey: randomUUID() })).toMatchObject({ state: 'queued' });
        }
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id },
            select: { id: true, assignments: { select: { machineId: true } } } });
        expect(run.assignments).toEqual([]);
        if (recoverReceipt || mode === 'due_saved_history_recovery') {
            if (recoverReceipt) {
                await vi.waitFor(async () => expect(await db.automationRunEvent.findFirst({ where: {
                    runId: run.id, type: 'social_publication_receipt',
                } })).not.toBeNull(), { timeout: 3_000 });
            } else {
                await vi.waitFor(() => expect(failSocialRunSettlement).toBe(false), { timeout: 3_000 });
            }
            await worker.stop();
            const beforeRecovery = await store.readScheduledSocialPost(scheduledPostId);
            expect(beforeRecovery).toMatchObject(recoverReceipt
                ? { revision: 2, value: { outcome: { code: 'publish_in_progress' } } }
                : { revision: 3, value: { outcome: { status: 'published', posts: [{ id: 'tweet-1' }] } } });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } }))
                .toEqual({ state: 'running' });
            await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
            expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
            expect(await store.readScheduledSocialPost(scheduledPostId)).toMatchObject({
                revision: 3, value: { outcome: { status: 'published', posts: [{ id: 'tweet-1' }] } },
            });
            if (!recoverReceipt) expect(await store.readScheduledSocialPost(scheduledPostId)).toEqual(beforeRecovery);
        }
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                select: { state: true, errorCode: true } })).toEqual(partial
                ? { state: 'outcome_uncertain', errorCode: 'social_partial' }
                : { state: 'succeeded', errorCode: null });
        }, { timeout: 3_000 });
        if (partial) {
            await worker.stop();
            const firstPublication = (await store.readScheduledSocialPost(scheduledPostId))?.value.outcome;
            expect(firstPublication).toMatchObject({ status: 'partial', publishedAt: expect.any(Number) });
            const publishedAt = (firstPublication as { publishedAt: number }).publishedAt;
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(publishedAt + 5_000);
            failSocialHistoryWrite = recoverContinuation || mode === 'manual_partial_history_write_failure';
            failSocialRepair = recoverContinuation;
            expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id }, select: { enabled: true } }))
                .toEqual({ enabled: true });
            worker = execution.startGrowthWorker({ env });
            const continued = await runAutomationNow({ accountId: owner.id, automationId: automation.id,
                idempotencyKey: randomUUID() });
            expect(continued).toMatchObject({ state: 'queued' });
            if (mode === 'manual_partial_stop') {
                const signal = await continuation.promise;
                expect.soft((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome)
                    .toMatchObject({ code: 'publish_in_progress', publishedAt, posts: [{ id: 'tweet-1' }] });
                await withAuthenticatedTestApp(automationRoutes, async app => {
                    const stop = await app.inject({ method: 'POST', url: `/v3/automations/runs/${continued!.id}/cancel`,
                        headers: { 'x-test-user-id': owner.id } });
                    expect(stop.statusCode, stop.body).toBe(200);
                });
                await vi.waitFor(() => expect(signal.aborted).toBe(true), { timeout: 3_000 });
                expect(await waitSeoRun(continued!.id)).toMatchObject({ state: 'outcome_uncertain' });
                expect(await usage(selectedTeam.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 1 });
                expect(fetch).toHaveBeenCalledTimes(3);
                return;
            }
            if (recoverContinuation) {
                await vi.waitFor(async () => expect(await db.automationRunEvent.findFirst({ where: {
                    runId: continued!.id, type: 'social_publication_receipt',
                } })).not.toBeNull(), { timeout: 3_000 });
                await worker.stop();
                if (stopWithReceipt) {
                    failSocialHistoryWrite = false;
                    expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome)
                        .toMatchObject({ code: 'publish_in_progress', publishedAt, posts: [{ id: 'tweet-1' }] });
                    await withAuthenticatedTestApp(automationRoutes, async app => {
                        const stop = await app.inject({ method: 'POST', url: `/v3/automations/runs/${continued!.id}/cancel`,
                            headers: { 'x-test-user-id': owner.id } });
                        expect(stop.statusCode, stop.body).toBe(200);
                    });
                } else {
                    await db.automationRun.update({ where: { id: continued!.id }, data: { leaseExpiresAt: new Date(0) } });
                    expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
                }
            }
            await vi.waitFor(async () => expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome)
                .toMatchObject({ status: 'published', publishedAt, posts: [{ id: 'tweet-1' }, { id: 'tweet-3' }] }),
            { timeout: 3_000 });
            expect(fetch).toHaveBeenCalledTimes(3);
            return;
        }
        if (mode === 'due_history_write_failure') {
            expect(socialHistoryWrites).toBeGreaterThanOrEqual(2);
            expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome)
                .toMatchObject({ status: 'published', posts: [{ id: 'tweet-1' }] });
            const receiptEvent = await db.automationRunEvent.findFirst({ where: {
                runId: run.id, type: 'social_publication_receipt',
            } });
            expect(receiptEvent?.payload).toMatchObject({ sealed: expect.any(String) });
            const sealed = (receiptEvent?.payload as { sealed: string }).sealed;
            expect(JSON.parse(decryptString(['storage', 'growth', owner.id,
                'social-publication-receipt', run.id], decodeBase64(sealed))))
                .toMatchObject({ outcome: { status: 'published', posts: [{ id: 'tweet-1' }] },
                    historyError: { code: 'social_storage_unavailable' } });
        }
        if (mode === 'due_staged') {
            const result = (await store.readScheduledSocialPost(scheduledPostId))!.value;
            // Only an activated draft is sent, so the sent one is the post's current draft.
            expect(result).toMatchObject({ activeDraftRevision: 1, outcome: { status: 'published' } });
            expect(result.approvedDrafts?.find(draft => draft.triggerRevision === 1)?.outcome)
                .toMatchObject({ status: 'published' });
            expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({ text: 'Approved edit' });
            // Reclaim the persisted crash window after the receipt but before Run settlement.
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'running',
                leaseExpiresAt: new Date(0), claimedByWorkerId: 'stopped-worker' } });
            expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } }))
                .toEqual({ state: 'succeeded' });
        } else {
            expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
        }
        expect(fetch).toHaveBeenCalledTimes(1);
        if (manualEdited) {
            expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ text: 'Approved edit' });
            const history = await store.readScheduledSocialPost(scheduledPostId);
            expect(history).toMatchObject({ revision: 3,
                value: { activeDraftRevision: 1, outcome: { status: 'published', posts: [{ id: 'tweet-1' }] } } });
            expect(history?.value.approvedDrafts).toMatchObject([{ ...editedDraft,
                outcome: { status: 'published', posts: [{ id: 'tweet-1' }] } }]);
        }
        if (mode === 'manual' || manualEdited) {
            await vi.waitFor(async () => expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id },
                select: { enabled: true } })).toEqual({ enabled: false }), { timeout: 3_000 });
            await runAutomationScheduleWorkerPass({ now: new Date(due.getTime() + 1) });
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
            expect(fetch).toHaveBeenCalledTimes(1);
        }
        expect(await usage(selectedTeam.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 1 });
        expect(await usage(owner.id, 'growth_social_jobs')).toBeNull();
    });

    it.each(['due', 'early', 'withdrawn', 'recover-before-reservation'])('settles a permission-backed occurrence and writes both History receipts (%s)', async (mode) => {
        const tryEarly = mode === 'early';
        const recover = mode === 'recover-before-reservation';
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const due = new Date(Date.now() - 1_000);
        const brokerId = `srv_${'b'.repeat(32)}`;
        const permission = { permissionId: randomUUID(), permissionDigest: randomBytes(32).toString('base64url') };
        const destinations = (recover ? ['alice'] : ['alice', 'bob']).map(accountId => ({
            id: randomUUID(), entryDigest: createHash('sha256').update(accountId).digest('base64url'),
            destination: { service: { pluginId: 'happier.social', localId: 'x' }, accountId },
            parts: [{ text: `Approved ${accountId}` }],
        }));
        const [first, second] = destinations;
        const rule = await db.automation.create({ data: {
            accountId: owner.id, name: 'Broker cross-post', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: first.id,
            ...(second ? { cloudGrowthTarget: { additionalScheduledPostIds: [second.id] } } : {}),
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt: due, nextRunAt: due } },
        } });
        for (const { id, entryDigest, destination, parts } of destinations) {
            expect(await store.createScheduledSocialPost({ id, siteId, automationId: rule.id,
                account: destination, parts, scheduledAt: due.getTime(), outcome: null,
                brokerPublication: { brokerId, permission, entryDigest },
            })).toMatchObject({ ok: true });
        }
        await worker.stop();
        const brokerEnv = { ...env, HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://broker.example',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'test-submit-token' };
        if (!recover) worker = execution.startGrowthWorker({ env: brokerEnv });
        let brokerReady = !tryEarly;
        const broker = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
            expect(String(request)).toBe('https://broker.example/v1/private/broker/jobs');
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-submit-token');
            expect(JSON.parse(String(init?.body))).toEqual({
                occurrence: { v: 1, homeId: serverId, brokerId, kind: 'schedule', permission,
                    ownerAccountId: owner.id, actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID, scheduledFor: due.getTime() },
                input: { targets: destinations.map(({ id: _id, ...target }) => target) },
            });
            if (mode === 'withdrawn') return Response.json({ ok: false, error: 'broker_credential_withdrawn',
                errorCode: 'broker_credential_withdrawn' }, { status: 403 });
            if (!brokerReady) return Response.json({ ok: false, error: 'not_due', errorCode: 'not_due' }, { status: 403 });
            return Response.json({ ok: true, result: { operationId: randomUUID(),
                targets: destinations.map(({ entryDigest, id }) => ({ entryDigest,
                    outcome: { status: 'published', publishedAt: Date.now(),
                        posts: [{ id, url: `https://social.example/${id}` }] } })),
            } });
        });
        await runAutomationScheduleWorkerPass({ now: new Date() });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: rule.id }, select: { id: true } });
        if (recover) {
            const workerId = 'before-usage-reservation';
            const claim = await claimNextCloudAutomationRun({ workerId });
            expect(claim).toMatchObject({ runId: run.id, attempt: 1 });
            expect(await startCloudAutomationRun({ runId: run.id, workerId, attempt: 1 })).toBe(true);
            expect(await usage(owner.id, 'growth_social_jobs')).toBeNull();
            await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
            worker = execution.startGrowthWorker({ env: brokerEnv });
        }
        if (tryEarly) {
            await vi.waitFor(async () => {
                const deferred = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                expect(deferred).toMatchObject({ attempt: 1, state: 'queued', errorCode: null });
                expect(deferred.dueAt.getTime()).toBeGreaterThan(Date.now());
            });
            expect((await store.readScheduledSocialPost(first.id))?.value.outcome).toBeNull();
            brokerReady = true;
            await worker.stop();
            await db.automationRun.update({ where: { id: run.id }, data: { dueAt: new Date() } });
            worker = execution.startGrowthWorker({ env: brokerEnv });
        }
        if (mode === 'withdrawn') {
            expect(await waitSeoRun(run.id)).toMatchObject({ state: 'failed', errorCode: 'broker_credential_withdrawn' });
            for (const { id } of destinations) {
                expect((await store.readScheduledSocialPost(id))?.value.outcome)
                    .toMatchObject({ status: 'failed', code: 'broker_credential_withdrawn' });
            }
            return;
        }
        expect(await waitSeoRun(run.id)).toMatchObject({ state: 'succeeded' });
        expect(broker).toHaveBeenCalledTimes(tryEarly ? 2 : 1);
        if (recover) {
            expect(await waitSeoRun(run.id)).toMatchObject({ attempt: 2 });
            expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 1 });
        }
        for (const { id } of destinations) {
            expect((await store.readScheduledSocialPost(id))?.value.outcome)
                .toMatchObject({ status: 'published', posts: [{ id }] });
        }
    });

    it.each([
        { mode: 'stop', behavior: 'charges only the confirmed job when stopped during the next send' },
        { mode: 'stop-after-receipt', behavior: 'keeps the confirmed post when its history repair is pending at Stop' },
        { mode: 'stop-after-manual', behavior: 'does not charge a stopped due Run for a destination sent in an earlier Run' },
        { mode: 'due-after-manual-confirmed', behavior: 'charges the new send after a manual publication' },
        { mode: 'due-after-manual-refused', behavior: 'releases the new reservation when its only send is refused' },
        { mode: 'due-after-partial-refused', behavior: 'releases the reservation after an earlier partial and a definite refusal', reverse: false },
        { mode: 'due-after-partial-refused', behavior: 'releases the reservation when the earlier partial is first', reverse: true },
        { mode: 'due-after-partial-confirmed', behavior: 'charges the new send after an earlier partial', reverse: false },
        { mode: 'due-after-partial-confirmed', behavior: 'charges the new send when the earlier partial is first', reverse: true },
        { mode: 'due', behavior: 'repairs its first provider receipt' },
        { mode: 'manual', behavior: 'publishes only the chosen target early' },
        { mode: 'cancel-one', behavior: 'cancels only the selected destination' },
        { mode: 'cancel-last', behavior: 'cancels its last destination with no send' },
    ] as const)('settles an entitled two-target Cloud Social occurrence once and $behavior', async (scenario) => {
        const { mode } = scenario;
        const reverse = 'reverse' in scenario && scenario.reverse;
        const earlierPartial = mode === 'due-after-partial-refused' || mode === 'due-after-partial-confirmed';
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const dueAfterManual = earlierPartial || mode === 'due-after-manual-confirmed' || mode === 'due-after-manual-refused';
        const manualFirst = mode === 'manual' || mode === 'stop-after-manual' || dueAfterManual;
        const stopDuringSend = mode === 'stop' || mode === 'stop-after-receipt' || mode === 'stop-after-manual';
        const due = new Date(Date.now() + (mode === 'manual' ? 60_000 : -1_000));
        const firstId = randomUUID();
        const secondId = randomUUID();
        const rule = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud Social cross-post', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: reverse ? secondId : firstId,
            cloudGrowthTarget: { additionalScheduledPostIds: [reverse ? firstId : secondId] },
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt: due, nextRunAt: due } },
        }, include: { triggers: true } });
        for (const [id, identity, text] of [[firstId, 'alice', 'Approved Alice'], [secondId, 'bob', 'Approved Bob']] as const) {
            const resourceId = randomUUID();
            await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
                displayName: identity, kind: 'token', encryptionMode: 'plain', revision: 1,
                storedContent: encodeSensitiveContentForAtRestStorage({
                    contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                    content: { t: 'plain', v: { v: 1, name: identity, kind: 'token', value: JSON.stringify({
                        token: 'test-token', identity: { id: identity, handle: identity, displayName: identity,
                            profileUrl: `https://social.example/${identity}` }, scopes: ['tweet.write'],
                    }), hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } },
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                }),
            } });
            expect(await store.createScheduledSocialPost({ id, siteId, automationId: rule.id,
                account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: identity },
                parts: [{ text }, ...(earlierPartial && id === secondId ? [{ text: 'Remaining Bob' }] : [])],
                scheduledAt: due.getTime(), outcome: null,
                cloudCredential: { resourceId, revision: 1 },
            })).toMatchObject({ ok: true });
        }
        const entered = deferred<AbortSignal>();
        const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_request, init) => {
            const { text } = JSON.parse(String(init?.body));
            if (stopDuringSend && text === (manualFirst ? 'Approved Alice' : 'Approved Bob')) {
                const signal = init?.signal;
                if (!signal) throw new Error('Missing signal');
                entered.resolve(signal);
                return await new Promise<Response>((_, reject) => {
                    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
                });
            }
            const ok = text !== 'Remaining Bob' && (mode !== 'due' || text === 'Approved Alice')
                && ((mode !== 'due-after-manual-refused' && mode !== 'due-after-partial-refused') || text === 'Approved Bob');
            return new Response(JSON.stringify(ok ? { data: { id: text === 'Approved Bob' ? 'bob-post' : 'alice-post' } } : { title: 'Bad Request' }),
                { status: ok ? 201 : 400 });
        });
        if (manualFirst) {
            await withAuthenticatedTestApp(automationRoutes, async app => {
                const key = randomUUID();
                const start = (scheduledSocialPostId: string) => app.inject({
                    method: 'POST', url: `/v3/automations/${rule.id}/run-now`,
                    headers: { 'x-test-user-id': owner.id, 'idempotency-key': key },
                    payload: { scheduledSocialPostId },
                });
                const outside = await start(randomUUID());
                expect(outside.statusCode).toBe(409);
                expect(outside.json()).toMatchObject({ error: 'target_unavailable' });
                const result = await start(secondId);
                expect(result.statusCode, result.body).toBe(200);
                const runId = result.json().run.id;
                expect((await start(secondId)).json().run.id).toBe(runId);
                expect((await start(firstId)).statusCode).toBe(409);
                expect(await waitSeoRun(runId)).toMatchObject(earlierPartial
                    ? { state: 'outcome_uncertain', errorCode: 'social_partial' } : { state: 'succeeded' });
            });
            expect(provider.mock.calls.map(([, request]) => JSON.parse(String(request?.body))))
                .toEqual(earlierPartial ? [{ text: 'Approved Bob' }, { text: 'Remaining Bob', reply: { in_reply_to_tweet_id: 'bob-post' } }]
                    : [{ text: 'Approved Bob' }]);
            expect((await store.readScheduledSocialPost(firstId))?.value.outcome).toBeNull();
            expect(await db.automation.findUniqueOrThrow({ where: { id: rule.id }, select: { enabled: true } }))
                .toEqual({ enabled: true });
            if (mode === 'manual') return;
        }
        if (dueAfterManual) {
            const previousPublication = (await store.readScheduledSocialPost(secondId))?.value.outcome;
            expect(previousPublication).toMatchObject({ status: earlierPartial ? 'partial' : 'published', posts: [{ id: 'bob-post' }] });
            expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 1 });

            await runAutomationScheduleWorkerPass({ now: new Date() });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: rule.id, causeKind: 'trigger' } });
            const confirmed = mode === 'due-after-manual-confirmed' || mode === 'due-after-partial-confirmed';
            expect(await waitSeoRun(run.id)).toMatchObject(confirmed && !earlierPartial
                ? { state: 'succeeded' }
                : { state: 'outcome_uncertain', errorCode: 'social_partial' });
            expect((await store.readScheduledSocialPost(firstId))?.value.outcome).toMatchObject(confirmed
                ? { status: 'published', posts: [{ id: 'alice-post' }] }
                : { status: 'failed', code: 'provider_rejected' });
            expect((await store.readScheduledSocialPost(secondId))?.value.outcome).toEqual(previousPublication);
            expect(provider.mock.calls.map(([, request]) => JSON.parse(String(request?.body)).text))
                .toEqual(earlierPartial ? ['Approved Bob', 'Remaining Bob', 'Approved Alice'] : ['Approved Bob', 'Approved Alice']);
            expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: confirmed ? 2 : 1 });
            return;
        }
        if (stopDuringSend) {
            failSocialHistoryWrite = mode === 'stop-after-receipt';
            await runAutomationScheduleWorkerPass({ now: new Date() });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: rule.id, causeKind: 'trigger' } });
            const signal = await entered.promise;
            const confirmedId = manualFirst ? secondId : firstId;
            const pendingId = manualFirst ? firstId : secondId;
            const receipt = { status: 'published', posts: [{ id: manualFirst ? 'bob-post' : 'alice-post' }] };
            const before = (await store.readScheduledSocialPost(confirmedId))?.value.outcome;
            if (failSocialHistoryWrite) {
                expect(before).toMatchObject({ status: 'outcome_unknown', code: 'publish_in_progress' });
            } else {
                expect(before).toMatchObject(receipt);
            }
            await withAuthenticatedTestApp(automationRoutes, async app => {
                const stop = await app.inject({ method: 'POST', url: `/v3/automations/runs/${run.id}/cancel`,
                    headers: { 'x-test-user-id': owner.id } });
                expect(stop.statusCode, stop.body).toBe(200);
            });
            await vi.waitFor(() => expect(signal.aborted).toBe(true), { timeout: 3_000 });
            expect(await waitSeoRun(run.id)).toMatchObject({
                state: 'outcome_uncertain', errorCode: 'cloud_effect_outcome_unknown',
            });
            expect((await store.readScheduledSocialPost(confirmedId))?.value.outcome).toMatchObject(receipt);
            expect((await store.readScheduledSocialPost(pendingId))?.value.outcome)
                .toMatchObject({ status: 'outcome_unknown' });
            expect(provider.mock.calls.map(([, request]) => JSON.parse(String(request?.body)).text))
                .toEqual(manualFirst ? ['Approved Bob', 'Approved Alice'] : ['Approved Alice', 'Approved Bob']);
            expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 1 });
            return;
        }
        if (mode === 'cancel-one' || mode === 'cancel-last') {
            const cancel = async (id: string) => {
                const saved = await store.readScheduledSocialPost(id);
                expect(saved).not.toBeNull();
                expect(await store.putAuthoringScheduledSocialPost({ ...saved!.value, outcome: { status: 'cancelled' } },
                    saved!.revision)).toMatchObject({ ok: true });
            };
            const postOutcomes = async () => (await Promise.all([firstId, secondId].map(id =>
                store.readScheduledSocialPost(id)))).map(row => row?.value.outcome);
            await cancel(firstId);
            expect(await postOutcomes()).toEqual([{ status: 'cancelled' }, null]);
            expect(await db.automation.count({ where: { id: rule.id, enabled: true } })).toBe(1);
            await runAutomationScheduleWorkerPass({ now: new Date(due.getTime() - 1) });
            expect(await db.automationRun.count({ where: { automationId: rule.id } })).toBe(0);
            expect(provider).toHaveBeenCalledTimes(0);

            if (mode === 'cancel-last') {
                const trigger = rule.triggers[0]!;
                await reconcileAutomationDefinition({ accountId: owner.id, automationId: rule.id, input: {
                    expectedTemplateVersion: 1, name: rule.name, description: null, enabled: false,
                    assignments: [], cloudGrowth: { siteId, teamId: null, jobKind: 'social_publish',
                        scheduledPostId: firstId, additionalScheduledPostIds: [secondId], mediaHandoffs: [] },
                    triggers: [{ kind: 'existing', triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                        expectedRevision: trigger.revision,
                        trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: due.getTime() } } }],
                    removedTriggers: [],
                } });
                await cancel(secondId);
                expect(await postOutcomes()).toEqual([{ status: 'cancelled' }, { status: 'cancelled' }]);
                expect(await db.automation.count({ where: { id: rule.id, enabled: true } })).toBe(0);
                await runAutomationScheduleWorkerPass({ now: new Date(due.getTime() + 1) });
                expect(await db.automationRun.count({ where: { automationId: rule.id } })).toBe(0);
                expect(provider).toHaveBeenCalledTimes(0);
                return;
            }

            await runAutomationScheduleWorkerPass({ now: new Date(due.getTime() + 1) });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: rule.id }, select: { id: true } });
            expect(await waitSeoRun(run.id)).toMatchObject({ state: 'succeeded' });
            await runAutomationScheduleWorkerPass({ now: new Date(due.getTime() + 1) });
            expect(await db.automationRun.count({ where: { automationId: rule.id } })).toBe(1);
            expect(await postOutcomes()).toMatchObject([{ status: 'cancelled' }, { status: 'published' }]);
            expect(provider.mock.calls.map(([, request]) => JSON.parse(String(request?.body))))
                .toEqual([{ text: 'Approved Bob' }]);
            return;
        }

        await runAutomationScheduleWorkerPass({ now: new Date(due.getTime() - 1) });
        expect(await db.automationRun.count({ where: { automationId: rule.id } })).toBe(0);
        expect(provider).not.toHaveBeenCalled();
        failSocialHistoryWrite = true;
        await runAutomationScheduleWorkerPass({ now: new Date() });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: rule.id },
            select: { id: true, assignments: { select: { machineId: true } } } });
        expect(run.assignments).toEqual([]);
        const settled = await waitSeoRun(run.id);
        expect(settled).toMatchObject({ state: 'outcome_uncertain', errorCode: 'social_partial' });
        expect((await store.readScheduledSocialPost(firstId))?.value.outcome)
            .toMatchObject({ status: 'published', posts: [{ id: 'alice-post' }] });
        expect((await store.readScheduledSocialPost(secondId))?.value.outcome)
            .toMatchObject({ status: 'failed', code: 'provider_rejected' });
        expect(await db.automationRunEvent.findFirst({ where: { runId: run.id, type: `social_publication_receipt:${firstId}` } }))
            .toMatchObject({ payload: { sealed: expect.any(String) } });
        await runAutomationScheduleWorkerPass({ now: new Date() });
        expect(await db.automationRun.count({ where: { automationId: rule.id } })).toBe(1);
        expect(provider.mock.calls.map(([, request]) => JSON.parse(String(request?.body))))
            .toEqual([{ text: 'Approved Alice' }, { text: 'Approved Bob' }]);
        expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 1 });
    });

    it('aborts an in-flight Cloud provider request when its Run is cancelled through Automation', async () => {
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const resourceId = randomUUID();
        const storedContent = encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Social', kind: 'token', value: JSON.stringify({
                token: 'test-token', identity: { id: 'pub-1', handle: 'pub', displayName: 'Pub',
                    profileUrl: 'https://social.example/pub' }, scopes: ['tweet.write'],
            }), hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Social', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cancel Cloud Social', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Cancelled before send' }], scheduledAt: due.getTime(),
            automationId: automation.id, outcome: null, cloudCredential: { resourceId, revision: 1 },
        })).toMatchObject({ ok: true });
        const entered = deferred<AbortSignal>();
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
            const requestSignal = init?.signal;
            if (!requestSignal) throw new Error('Missing provider cancellation signal');
            entered.resolve(requestSignal);
            return await new Promise<Response>((_, reject) => {
                requestSignal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            });
        });
        const app = createAuthenticatedTestApp();
        automationRoutes(app);
        try {
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
            const requestSignal = await entered.promise;
            expect(requestSignal.aborted).toBe(false);
            const cancelled = await app.inject({ method: 'POST', url: `/v3/automations/runs/${run.id}/cancel`,
                headers: { 'x-test-user-id': owner.id } });
            expect(cancelled.statusCode, cancelled.body).toBe(200);
            await vi.waitFor(() => expect(requestSignal.aborted).toBe(true), { timeout: 3_000 });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } }))
                .toMatchObject({ state: 'outcome_uncertain' });
            expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).not.toMatchObject({ status: 'published' });
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 0 });
        } finally { await app.close(); }
    });

    it('settles an expired Cloud Social credential as reauth_required before a provider effect', async () => {
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const resourceId = randomUUID();
        const storedContent = encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Expired Social', kind: 'token',
                value: JSON.stringify({ token: 'expired', expiresAtMs: Date.now() - 1_000,
                    identity: { id: 'pub-1', handle: 'pub', displayName: 'Pub',
                        profileUrl: 'https://social.example/pub' } }),
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Expired Social', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Expired Cloud Social', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Never sent' }], scheduledAt: due.getTime(),
            automationId: automation.id, outcome: null, cloudCredential: { resourceId, revision: 1 },
        })).toMatchObject({ ok: true });
        const fetch = vi.spyOn(globalThis, 'fetch');
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'reauth_required' });
        }, { timeout: 3_000 });
        expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).toMatchObject({
            status: 'failed', code: 'reauth_required',
        });
        expect(fetch).not.toHaveBeenCalled();
        expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 0 });
    });

    it.each([
        { encryptionMode: 'e2ee', teamScoped: false, grouped: false, start: 'due' },
        { encryptionMode: 'plain', teamScoped: false, grouped: false, start: 'due' },
        { encryptionMode: 'plain', teamScoped: false, grouped: false, start: 'post now' },
        { encryptionMode: 'e2ee', teamScoped: true, grouped: false, start: 'due' },
        { encryptionMode: 'plain', teamScoped: false, grouped: true, start: 'due' },
        { encryptionMode: 'plain', teamScoped: false, grouped: true, start: 'post the rest after a move' },
    ] as const)('publishes admitted $encryptionMode Artifact media (Team scope $teamScoped, grouped $grouped, $start)', async ({ encryptionMode, teamScoped, grouped, start }) => {
        await worker.stop();
        const moving = start === 'post the rest after a move';
        const providerId = moving ? 'x' : 'instagram';
        const seed = tweetnacl.randomBytes(32);
        const xWingWorker = await createXWingDraft11Recipient(seed);
        const workerEnv = encryptionMode === 'plain' ? {} : {
            HAPPIER_GROWTH_WORKER_XWING_PUBLIC_KEY: encodeBase64(xWingWorker.publicKey),
            HAPPIER_GROWTH_WORKER_XWING_SEED: encodeBase64(seed),
        };
        if (encryptionMode === 'e2ee') {
            vi.stubEnv('HAPPIER_GROWTH_WORKER_XWING_PUBLIC_KEY', encodeBase64(xWingWorker.publicKey));
        }
        const recipient = encryptionMode === 'e2ee' ? readConfiguredGrowthWorkerRecipientPublic()! : undefined;
        const owner = await db.account.create({ data: { plan: 'pro', encryptionMode,
            ...createSignedAccountContentBinding() } });
        const rotated = encryptionMode === 'e2ee' ? await createRotatedE2eeAccount({ existingAccountId: owner.id }) : null;
        const currentRecipient = rotated && (await inReadSnapshot(tx =>
            readCurrentAccountResourceRecipientsInTx(tx, [owner.id]))).get(owner.id);
        if (rotated && !currentRecipient) throw new Error('Expected the enrolled Artifact owner recipient');
        const team = teamScoped ? await db.team.create({ data: { name: 'Artifact publishing', paidSeats: 2 } }) : null;
        const requester = team ? await db.account.create({ data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding() } }) : owner;
        if (team) await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner', status: 'active' },
            { teamId: team.id, accountId: requester.id, role: 'member', status: 'active' },
        ] });
        const authorContent = team ? await createRotatedE2eeAccount({ existingAccountId: requester.id }) : rotated;
        const { siteId } = await cloudSite(requester.id);
        const automationId = randomUUID();
        const scheduledPostId = randomUUID();
        const artifactId = randomUUID();
        const blobId = randomUUID();

        const image = Buffer.from([255, 216, 255, 217]);
        const sha256 = createHash('sha256').update(image).digest('hex');
        const key = tweetnacl.randomBytes(32);
        const encrypted = frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(image, key));
        expect(await createArtifact({ actorUserId: owner.id, artifactId,
            header: encryptionMode === 'plain'
                ? Buffer.from(encodePlainArtifactStoredContent({ title: 'Image from Home' }), 'base64') : Uint8Array.of(2, 0, 3),
            body: encryptionMode === 'plain'
                ? Buffer.from(encodePlainArtifactStoredContent({ body: { blobId, mime: 'image/jpeg',
                    sizeBytes: image.length, sha256 } }), 'base64') : Uint8Array.of(2, 0, 4),
            ...(currentRecipient ? { expectedOwnerContentPublicKeyFingerprint: currentRecipient.recipient.bindingFingerprint } : {}),
            dataEncryptionKey: rotated
                ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'self', dataKey: key,
                    contentRoot: rotated.rotatedRoot, randomBytes: tweetnacl.randomBytes })
                : Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
            blob: { blobId, content: encryptionMode === 'plain'
                ? { t: 'plain', v: encodeBase64(image) } : { t: 'encrypted', c: encodeBase64(encrypted) } },
        })).toMatchObject({ ok: true });
        if (team) await db.artifactGrant.create({ data: {
            principalKind: 'team', teamId: team.id, artifactId, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const firstImage = { artifactId, blobId, sha256, bytes: image };
        const secondImage = moving ? {
            artifactId: randomUUID(), blobId: randomUUID(), bytes: Buffer.from([255, 216, 255, 224, 255, 217]),
        } : null;
        const remainderImage = secondImage
            ? { ...secondImage, sha256: createHash('sha256').update(secondImage.bytes).digest('hex') }
            : firstImage;
        if (secondImage) {
            expect(await createArtifact({ actorUserId: owner.id, artifactId: remainderImage.artifactId,
                header: Buffer.from(encodePlainArtifactStoredContent({ title: 'Image for the reply' }), 'base64'),
                body: Buffer.from(encodePlainArtifactStoredContent({ body: { blobId: remainderImage.blobId,
                    mime: 'image/jpeg', sizeBytes: remainderImage.bytes.length, sha256: remainderImage.sha256 } }), 'base64'),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
                blob: { blobId: remainderImage.blobId, content: { t: 'plain', v: encodeBase64(remainderImage.bytes) } },
            })).toMatchObject({ ok: true });
        }
        const due = new Date(Date.now() + 60_000);
        const prepareHandoff = (scheduledPostId: string, scheduledAt: number, media: typeof firstImage) =>
            prepareScheduledMediaKeyHandoff({
                handoff: { request: { requesterAccountId: requester.id, teamId: team?.id ?? null, scheduledPostId,
                    scheduledAt, artifactId: media.artifactId, revision, provider: providerId }, prepared: () => {} },
                accountId: requester.id, recipient, randomBytes: tweetnacl.randomBytes,
                artifact: { artifactId: media.artifactId, revision, encryptionMode, dataKey: encryptionMode === 'plain' ? null : key,
                    body: { blobId: media.blobId, mime: 'image/jpeg', sizeBytes: media.bytes.length, sha256: media.sha256 } },
            });
        const targets = [{ scheduledPostId, accountId: 'ig-1' },
            ...(grouped ? [{ scheduledPostId: randomUUID(), accountId: 'ig-2' }] : [])];
        const posts: ReturnType<typeof scheduledPosts.schema.parse>[] = [];
        for (const target of targets) {
            const resourceId = randomUUID();
            const credential = JSON.stringify({ token: 'test-token', identity: { id: target.accountId, handle: 'pub',
                displayName: 'Pub', profileUrl: 'https://instagram.com/pub' }, scopes: moving ? ['tweet.write'] : [] });
            const storedContent = encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                content: { t: 'plain', v: { v: 1, name: 'Instagram', kind: 'token', value: credential,
                    hostedWorkerConsents: [{ service: 'always_on', purpose: moving ? 'growth_x_publish' : 'growth_instagram_publish' }] } },
                contentSchema: SavedSecretResourceStoredContentV1Schema,
            });
            await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
                displayName: 'Instagram', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
            if (team) await db.savedSecretTeamGrant.create({ data: {
                resourceId, teamId: team.id, createdByAccountId: owner.id, allowTeamAutomations: true,
            } });
            const media = [{ path: 'image.jpg', sha256, size: image.length, mimeType: 'image/jpeg' as const, artifactId, artifactRevision: revision }];
            posts.push({ id: target.scheduledPostId, siteId, ...(team ? { teamId: team.id } : {}),
                account: { service: { pluginId: 'happier.social', localId: providerId }, accountId: target.accountId },
                parts: moving ? target === targets[0] ? [{ text: 'Waiting post', media }]
                    : [{ text: 'First post', media }, { text: 'Remaining post', media: [{
                        ...media[0]!, path: 'reply.jpg', artifactId: remainderImage.artifactId,
                        sha256: remainderImage.sha256, size: remainderImage.bytes.length,
                    }] }]
                    : [{ text: 'Image from Home', media }],
                scheduledAt: due.getTime(), automationId: null, outcome: null,
                cloudCredential: { resourceId, revision: 1 },
            });
        }
        const api = createAuthenticatedTestApp({ authentication: 'real' });
        registerGrowthMediaDeliveryRoute(api, startHostedGrowthMediaDelivery(env).delivery);
        registerCloudScheduledSocialPostRoutes(api);
        automationRoutes(api);
        const signedAccount = async (accountId: string) => {
            // Sign-in Inbox Artifacts are written asynchronously after the sign-in commits.
            // Wait for that write to commit so its reads stay outside the media measurement.
            const noticeCommitted = createDeferred<void>();
            const unsubscribe = eventRouter.onAccountChangeDelivery(accountId, ({ payload: { body } }) => {
                if (readArtifactKindsChangeHintV1(body)?.some(
                    kind => decodeArtifactKindV1(kind).kindHint === ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
                )) noticeCommitted.resolve();
            });
            onTestFinished(unsubscribe);
            try {
                const token = await createAccountTokenForTests(
                    accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                await noticeCommitted.promise;
                return { authorization: `Bearer ${token}` };
            } finally {
                unsubscribe();
            }
        };
        let mediaUrl: URL | undefined;
        let preDeliveryArtifactQueries: string[] = [];
        const mediaReads: string[] = [];
        const providerPublications: string[] = [];
        const readArtifactQueries = () => observedSql?.filter(sql =>
            /\bFROM\s+(?:[`"]?main[`"]?\.)?[`"]?Artifact(?:Blob|Revision)?[`"]?(?=\s|$)/i.test(sql)) ?? [];
        const tweets: { text: string; reply?: { in_reply_to_tweet_id: string } }[] = [];
        const uploads: string[] = [];
        let acceptRemainder = false;
        const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (moving) {
                const body = JSON.parse(init?.body instanceof Uint8Array
                    ? new TextDecoder().decode(init.body) : String(init?.body));
                if (url.pathname.endsWith('/media/upload')) {
                    uploads.push(body.media);
                    return Response.json({ data: { id: 'media-id' } });
                }
                expect(url.pathname).toBe('/2/tweets');
                tweets.push(body);
                return body.text === 'Remaining post' && !acceptRemainder
                    ? Response.json({}, { status: 400 })
                    : Response.json({ data: { id: body.text === 'First post' ? 'first-post' : 'remaining-post' } }, { status: 201 });
            }
            if (url.pathname.endsWith('/content_publishing_limit')) return new Response(JSON.stringify({
                data: [{ quota_usage: 0, config: { quota_total: 25 } }],
            }), { status: 200 });
            const [, , targetId] = url.pathname.split('/');
            if (url.pathname.endsWith('/media')) {
                if (mediaReads.length === 0) preDeliveryArtifactQueries = readArtifactQueries();
                const values = new URLSearchParams(String(init?.body));
                const offeredUrl = new URL(values.get('image_url')!);
                if (mediaUrl) expect(offeredUrl.href === mediaUrl.href).toBe(true);
                mediaUrl = offeredUrl;
                expect(mediaUrl.pathname).toBe(GROWTH_MEDIA_DELIVERY_PATH);
                const fetched = await api.inject({ method: 'GET', url: mediaUrl.pathname + mediaUrl.search });
                expect(fetched.statusCode).toBe(200);
                expect(fetched.rawPayload).toEqual(image);
                mediaReads.push(targetId!);
                return new Response(JSON.stringify({ id: `container-${targetId}` }), { status: 200 });
            }
            if (url.pathname.endsWith('/media_publish')) {
                providerPublications.push(targetId!);
                return new Response(JSON.stringify({ id: `post-${targetId}` }), { status: 200 });
            }
            if (targetId?.startsWith('container-')) return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
            return new Response(JSON.stringify({ permalink: `https://instagram.com/p/${targetId}` }), { status: 200 });
        });
        try {
            const author = await signedAccount(requester.id);
            for (const value of posts) {
                const created = await api.inject({ method: 'POST', url: SOCIAL_SCHEDULED_POST_BODY_PATH_V1,
                    headers: author, payload: { value, serverReadableApproved: true } });
                expect(created.statusCode, created.body).toBe(201);
                expect(created.json()).toMatchObject({ value: { id: value.id, outcome: null }, revision: 1 });
            }
            const [primary, ...additional] = posts;
            const workflowDefinitionId = formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: {
                pluginId: primary!.account.service.pluginId, localId: 'publish-scheduled',
            } });
            const workflow = { workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
                inputs: { scheduledPostId, account: primary!.account } };
            const workflowContent = authorContent ? { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: Date.now() }),
                kind: 'automation_template_payload', material: { type: 'contentRoot', contentRoot: authorContent.rotatedRoot },
                payload: workflow, randomBytes,
            }) } : { t: 'plain' as const, v: workflow };
            const mediaHandoffs = await Promise.all(posts.flatMap(post => post.parts.flatMap(part =>
                (part.media ?? []).map(media => prepareHandoff(post.id, due.getTime(),
                    media.artifactId === remainderImage.artifactId ? remainderImage : firstImage)))));
            const create = { method: 'POST' as const, url: '/v3/automations', headers: author, payload: {
                automationId, name: 'Artifact Social', enabled: true, assignments: [], workflowDefinitionId,
                cloudGrowth: { jobKind: 'social_publish', siteId, teamId: team?.id ?? null,
                    scheduledPostId,
                    ...(grouped ? { additionalScheduledPostIds: additional.map(post => post.id) } : {}),
                    mediaHandoffs },
                triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'once', scheduledAt: due.getTime() } } }],
                executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: workflowContent },
            } };
            observedSql = [];
            const armed = await api.inject(create);
            expect(armed.statusCode, armed.body).toBeLessThan(300);
            expect(readArtifactQueries().length).toBeGreaterThan(0);
            // Measure re-reads after admission and before the first provider media fetch.
            observedSql = [];
            if (start === 'due') {
                const exactRetry = await api.inject(create);
                expect(exactRetry.statusCode, exactRetry.body).toBe(200);
                expect(exactRetry.json()).toEqual(armed.json());

                // Keep the grouped request's handoff count while leaving its second post without media custody.
                const changedHandoffs = grouped ? mediaHandoffs.map(() => mediaHandoffs[0]!) : [];
                const conflict = await api.inject({ ...create, payload: {
                    ...create.payload, cloudGrowth: { ...create.payload.cloudGrowth, mediaHandoffs: changedHandoffs },
                } });
                expect(conflict.statusCode, conflict.body).toBe(409);
                expect(conflict.json()).toEqual({ error: 'automation_create_conflict' });
            }
            for (const value of posts) {
                const linked = await api.inject({ method: 'PUT', url: `${SOCIAL_SCHEDULED_POST_BODY_PATH_V1}/${value.id}`,
                    headers: author, payload: { value: { ...value, automationId }, expectedRevision: 1 } });
                expect(linked.statusCode, linked.body).toBe(200);
                expect(linked.json()).toMatchObject({ value: { automationId, outcome: null }, revision: 2 });
            }
            if (start === 'due') {
                vi.useFakeTimers({ toFake: ['Date'] });
                vi.setSystemTime(due.getTime() + 1);
            }
            worker = execution.startGrowthWorker({ env: { ...env, ...workerEnv } });
            if (moving) {
                const [waiting, continuing] = posts;
                const postId = continuing!.id;
                const runUrl = '/v3/automations/' + automationId;
                const first = await api.inject({ method: 'POST', url: runUrl + '/run-now',
                    headers: { ...author, 'idempotency-key': randomUUID() }, payload: { scheduledSocialPostId: postId } });
                expect(first.statusCode, first.body).toBe(200);
                expect(await waitSeoRun(first.json().run.id)).toMatchObject({ state: 'outcome_uncertain', errorCode: 'social_partial' });
                const reader = await signedAccount(requester.id);
                const readPost = async (id: string) => {
                    const reply = await api.inject({ method: 'GET', url: SOCIAL_SCHEDULED_POST_BODY_PATH_V1 + '/' + id, headers: reader });
                    expect(reply.statusCode, reply.body).toBe(200);
                    return reply.json();
                };
                const partial = await readPost(postId);
                expect(partial.value.outcome).toMatchObject({ status: 'partial', posts: [{ id: 'first-post' }] });
                let selectedAccount = waiting!.account;
                const services = {
                    connectedAccounts: { getBinding: async () => ({ account: selectedAccount }) },
                    storage: { account: { collection: () => ({ get: async () => null }) } },
                    actions: { async execute(action: string, raw: unknown, options?: import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions) {
                        if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.get) {
                            const { scheduledPostId: id } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.get].parse(raw);
                            const post = await readPost(id);
                            options?.cloudSocialPost?.opened?.(post);
                            return { found: true, revision: post.revision };
                        }
                        if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.put) {
                            const { expectedRevision } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.put].parse(raw);
                            const value = scheduledPosts.schema.parse(options?.cloudSocialPost?.value);
                            const reply = await api.inject({ method: 'PUT', url: SOCIAL_SCHEDULED_POST_BODY_PATH_V1 + '/' + value.id,
                                headers: reader, payload: { value, expectedRevision } });
                            expect(reply.statusCode, reply.body).toBe(200);
                            return { scheduledPostId: value.id, revision: reply.json().revision };
                        }
                        if (action === 'artifact.get') {
                            const transfer = options?.artifactBinaryTransfer?.scheduledMediaHandoff;
                            if (!transfer) throw new Error('Expected the media request');
                            const { artifactId: requestedArtifactId, scheduledPostId, scheduledAt } = transfer.request;
                            expect(requestedArtifactId).toBe(firstImage.artifactId);
                            transfer.prepared(await prepareHandoff(scheduledPostId, scheduledAt, firstImage));
                            return { found: true };
                        }
                        const rule = await db.automation.findUniqueOrThrow({ where: { id: automationId }, include: { triggers: true } });
                        const trigger = rule.triggers[0]!;
                        if (action === 'workflow.trigger.list') return { sets: [{
                            automationId, revision: rule.templateVersion, enabled: rule.enabled,
                            triggers: [{ id: trigger.id, revision: trigger.revision, enabled: trigger.enabled, kind: 'schedule',
                                schedule: { kind: 'once', scheduledAt: trigger.scheduledAt!.getTime() } }],
                            context: { inputs: { targets: posts.map(post => ({ scheduledPostId: post.id, account: post.account })) } },
                        }] };
                        if (action === 'workflow.trigger.update') {
                            const { expectedRevision, patch, triggerId } = WorkflowTriggerUpdateRequestV1Schema.parse(raw);
                            const result = await reconcileAutomationDefinition({ accountId: requester.id, automationId, input: {
                                expectedTemplateVersion: expectedRevision ?? rule.templateVersion, name: rule.name, description: rule.description,
                                enabled: patch.enabled ?? rule.enabled, assignments: [], cloudGrowth: patch.cloudGrowth,
                                triggers: [{ kind: 'existing', triggerId: AutomationTriggerIdSchema.parse(triggerId),
                                    expectedRevision: trigger.revision, trigger: patch.trigger }], removedTriggers: [],
                            } });
                            return { triggerRevision: result?.triggers[0]?.revision };
                        }
                        if (action === 'workflow.trigger.run_now') {
                            const { automationId: id, idempotencyKey, ...payload } = WorkflowTriggerRunNowRequestV1Schema.parse(raw);
                            const reply = await api.inject({ method: 'POST', url: '/v3/automations/' + id + '/run-now',
                                headers: { ...reader, 'idempotency-key': idempotencyKey }, payload });
                            expect(reply.statusCode, reply.body).toBe(200);
                            return reply.json();
                        }
                        throw new Error('Unexpected Social Action ' + action);
                    } },
                } as unknown as PluginInvocationContext['services'];
                const host = await createPluginTestkit({ manifest: social.manifest, module: social.plugin, services });
                const context = { surface: 'plugin' as const, requesterAccount: { accountId: requester.id } };
                const movedAt = due.getTime() + 60_000;
                await host.invokeAction(SOCIAL_ACTIONS.scheduledUpdateOnComputer,
                    { scheduledPostId: waiting!.id, account: waiting!.account, scheduledAt: movedAt }, context).catch(error => {
                    throw new Error(error instanceof PluginError ? error.code : String(error), { cause: error });
                });
                expect((await readPost(waiting!.id)).value.scheduledAt).toBe(movedAt);
                expect((await readPost(postId)).value.outcome).toEqual(partial.value.outcome);
                expect(await db.automation.findUniqueOrThrow({ where: { id: automationId } })).toMatchObject({
                    cloudMediaHandoffs: [{ handoff: { binding: {
                        artifactId, scheduledPostId: waiting!.id, scheduledAt: movedAt,
                    } } }],
                });
                expect(tweets).toHaveLength(2);
                acceptRemainder = true;
                selectedAccount = continuing!.account;
                const continued = await host.invokeAction(SOCIAL_ACTIONS.publishOnComputer, {
                    scheduledPostId: postId, account: continuing!.account, startIndex: 1, parts: continuing!.parts.slice(1),
                }, context).catch(error => {
                    throw new Error(error instanceof PluginError ? error.code : String(error), { cause: error });
                }) as { runId: string };
                expect(await waitSeoRun(continued.runId)).toMatchObject({ state: 'succeeded', errorCode: null });
                expect((await readPost(postId)).value.outcome).toMatchObject({
                    status: 'published', publishedAt: partial.value.outcome.publishedAt,
                    posts: [{ id: 'first-post' }, { id: 'remaining-post' }],
                });
                expect(tweets.map(tweet => tweet.text)).toEqual(['First post', 'Remaining post', 'Remaining post']);
                expect(tweets[2]).toMatchObject({ reply: { in_reply_to_tweet_id: 'first-post' } });
                expect(uploads).toEqual([image, remainderImage.bytes, remainderImage.bytes].map(bytes => bytes.toString('base64')));
                expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 2 });
                return;
            }
            if (start === 'due') {
                expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            } else {
                const started = await api.inject({ method: 'POST', url: `/v3/automations/${automationId}/run-now`,
                    headers: { ...author, 'idempotency-key': randomUUID() }, payload: { scheduledSocialPostId: scheduledPostId } });
                expect(started.statusCode, started.body).toBe(200);
            }
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId }, select: { id: true } });
            const terminal = await vi.waitFor(async () => {
                const state = await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                    select: { state: true, errorCode: true } });
                expect(['queued', 'claimed', 'running']).not.toContain(state.state);
                return state;
            }, { timeout: 3_000 });
            expect(terminal).toEqual({ state: 'succeeded', errorCode: null });
            const reader = await signedAccount(requester.id);
            expect(reader.authorization !== author.authorization).toBe(true);
            for (const value of posts) {
                const receiptPath = `${SOCIAL_SCHEDULED_POST_BODY_PATH_V1}/${value.id}`;
                const reopened = await api.inject({ method: 'GET', url: receiptPath, headers: reader });
                expect(reopened.statusCode, reopened.body).toBe(200);
                const receipt = reopened.json();
                expect(receipt).toMatchObject({ value: { id: value.id, ...(team ? { teamId: team.id } : {}),
                    outcome: { status: 'published', posts: [{ id: `post-${value.account.accountId}` }] } } });
                expect(receipt.revision).toBeGreaterThan(2);
                if (team) {
                    const differentAccount = await api.inject({ method: 'GET', url: receiptPath, headers: await signedAccount(owner.id) });
                    expect(differentAccount.statusCode).toBe(404);
                    expect(differentAccount.json()).toEqual({ error: 'scheduled_post_not_found' });
                }
            }
            expect(mediaReads).toEqual(targets.map(target => target.accountId));
            expect(providerPublications).toEqual(targets.map(target => target.accountId));
            expect(mediaUrl).toBeDefined();
            const grantKey = growthMediaGrantKey(createHash('sha256').update(mediaUrl!.searchParams.get('capability')!).digest('hex'));
            const withdrawn = await db.repeatKey.findUnique({ where: { key: grantKey }, select: { value: true } });
            expect(withdrawn?.value === '').toBe(true);
            expect(preDeliveryArtifactQueries).toEqual([]);
            expect((await api.inject({ method: 'GET', url: mediaUrl!.pathname + mediaUrl!.search })).statusCode).toBe(404);
        } finally {
            await api.close();
        }
    });

    it('keeps an admitted Cloud Social occurrence claimable after future scheduling is disabled', async () => {
        await worker.stop();
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud Social', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt: due, nextRunAt: due } },
        }, include: { triggers: true } });
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Approved before cancellation' }], scheduledAt: due.getTime(),
            automationId: automation.id, outcome: null, activeDraftRevision: automation.triggers[0]!.revision,
            approvedDrafts: [{ triggerRevision: automation.triggers[0]!.revision,
                parts: [{ text: 'Approved before cancellation' }], scheduledAt: due.getTime(), outcome: null }],
            cloudCredential: { resourceId: 'unneeded', revision: 1 },
        })).toMatchObject({ ok: true });
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id },
            select: { id: true, causeTriggerRevision: true } });
        await reconcileAutomationDefinition({ accountId: owner.id, automationId: automation.id, input: {
            expectedTemplateVersion: 1, name: automation.name, description: null, enabled: false,
            assignments: [], cloudGrowth: { siteId, jobKind: 'social_publish', teamId: null,
                scheduledPostId, mediaHandoffs: [] },
            triggers: [{ kind: 'existing', triggerId: AutomationTriggerIdSchema.parse(automation.triggers[0]!.id),
                expectedRevision: automation.triggers[0]!.revision,
                trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: due.getTime() } } }],
            removedTriggers: [],
        } });
        const saved = await store.readScheduledSocialPost(scheduledPostId);
        expect(saved).not.toBeNull();
        expect(await store.putAuthoringScheduledSocialPost({ ...saved!.value,
            outcome: { status: 'cancelled' } }, saved!.revision)).toEqual({ ok: false, error: 'scheduled_post_active' });
        expect(await store.readScheduledSocialPost(scheduledPostId)).toEqual(saved);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } }))
            .toMatchObject({ state: 'queued' });
        expect(await claimNextCloudAutomationRun({ workerId: 'post-cancel-worker' }))
            .toMatchObject({ runId: run.id, triggerRevision: run.causeTriggerRevision });
        await runAutomationScheduleWorkerPass({ now: new Date(due.getTime() + 1_000) });
        expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
    });

    it('wakes growth_worker for a due zero-Machine Cloud Social occurrence and settles a missing saved row', async () => {
        const owner = await account('pro');
        const { siteId } = await cloudSite(owner.id);
        const now = new Date();
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud scheduled post', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish',
            cloudScheduledPostId: randomUUID(),
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        } });

        expect(await runAutomationScheduleWorkerPass({ now })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id },
            select: { id: true, assignments: { select: { machineId: true } } } });
        expect(run.assignments).toEqual([]);
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                select: { state: true, errorCode: true } }))
                .toEqual({ state: 'failed', errorCode: 'scheduled_post_not_found' });
        }, { timeout: 3_000 });
        expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 0 });
    });
});

import { randomUUID } from 'node:crypto';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND } from '@happier-dev/protocol/automations/automationApiV3';
import { DeploymentVersionListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { claimNextCloudAutomationRun, startCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { acquireAccountEncryptionTransitionFenceInTx, applyAccountEncryptionTransitionInTx } from '@/app/encryption/accountEncryptionTransition';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';

import { createHostedDeploymentStoredContentInTx } from './deploymentStoredContent';
import { createHostedDeploymentVersionCloser } from './deploymentVersionCloseService';
import { hostedAnalyticsPartition } from './hostedAnalyticsPartitionReads';

const provider = process.env.HAPPIER_DB_PROVIDER;
const serverId = `srv_${'a'.repeat(32)}`;

describe.skipIf(provider !== 'postgres' && provider !== 'mysql')('Hosted counted close on a native database', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) throw new Error('Run with the disposable native DB-contract runner');
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-counted-close-', initAuth: true, initEncrypt: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: serverId,
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
                HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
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
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });
    afterAll(async () => { await harness?.close(); });

    it.each(['publish', 'quota', 'unavailable', 'keep-while-pending', 'mode-transition'] as const)('settles the held close: %s', async mode => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro',
            ...(mode === 'mode-transition' ? createSignedAccountContentBinding() : {}) } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, reader.id);
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Visitors',
        }));
        if (!source.ok) throw new Error(source.error);
        const projectSourceId = source.source.id;
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
        const content = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, owner.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, {
            name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [],
        }, 'Production'));
        const environment = await db.deploymentEnvironment.create({ data: {
            ...content, projectSourceId, createdByAccountId: owner.id, controllerMachineId: machine.id,
            purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
        } });
        const key = 'counted-pricing';
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const version = { environmentId_key: { environmentId: environment.id, key } };
        const notices = { accountId: owner.id, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const write = (leaf: 'save' | 'start' | 'keep', change: object) => app.inject({
                method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/${leaf}`,
                headers, payload: { serverId, environmentId: environment.id, key, ...change },
            });
            const saved = await write('save', { expectedRevision: null, serving: {
                versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                    { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
                originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
                allowedOrigins: [],
            }, draft: { title: 'Private experiment description', sentence: '', choices: [] } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(await db.deploymentVersion.findUniqueOrThrow({ where: version })).toMatchObject({ countedPlan: null, countedResults: null });
            const newVisitorsUntilMs = Date.now() + 60_000;
            const resultOnMs = newVisitorsUntilMs + 60_000;
            const share = async () => {
                const shared = await inTx(tx => updateProjectSourceInTx(tx, owner.id, {
                    serverId, sourceId: projectSourceId, expectedRevision: source.source.revision,
                    patch: { audience: [{ principal: { kind: 'account', accountId: reader.id }, level: 'view' }] },
                }));
                expect(shared.ok).toBe(true);
            };

            if (mode === 'mode-transition') await share();
            const start = { expectedRevision: 1, ruleId: 'rollout',
                shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }], newVisitorsUntilMs, resultOnMs,
                counted: { kind: 'hosted', decision: 'manual', comparison: {
                    versions: [{ version: 'a', share: 5000, needed: 50 }, { version: 'b', share: 5000, needed: 50 }],
                    goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000,
                        step: { event: 'purchase', ...(mode === 'mode-transition'
                            ? { propertyFilter: { key: 'plan', value: 'Private customer name' } } : {}) } }, furtherGoals: [], limits: [],
                } },
            };
            const started = await write('start', start);
            expect(started.statusCode, started.body).toBe(200);
            expect(await db.artifact.count({ where: notices })).toBe(0);
            if (mode !== 'mode-transition') await share();

            const reopen = async () => {
                const response = await app.inject({ method: 'POST', url: '/v1/deployments/versions/list', headers,
                    payload: { serverId, projectSourceId, includeCountedDetails: true } });
                expect(response.statusCode, response.body).toBe(200);
                const item = DeploymentVersionListResultV1Schema.parse(response.json()).items
                    .find(candidate => candidate.mayChange && candidate.key === key);
                if (!item?.mayChange) throw new Error('Expected to reopen the test as its manager');
                return item;
            };
            if (mode === 'mode-transition') {
                const before = await db.deploymentVersion.findUniqueOrThrow({ where: version });
                expect(before.countedPlan).toMatchObject({ comparison: { goal: {
                    step: { propertyFilter: { key: 'plan', value: 'Private customer name' } },
                } } });
                await inTx(async tx => {
                    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, owner.id, 'exclusive');
                    if (fence.status !== 'ready') throw new Error(fence.status);
                    await applyAccountEncryptionTransitionInTx(tx, {
                        accountId: owner.id, expectedVersion: fence.account.version, toMode: 'e2ee', contentKey: { kind: 'preserve' },
                    });
                    expect(await tx.deploymentVersion.findUniqueOrThrow({ where: version }))
                        .toMatchObject({ revision: 2, countedPlan: null, countedResults: null, serving: { test: { state: 'running' } } });
                });
                expect(await reopen()).toMatchObject({ revision: 2, countedCloseUnavailable: true, countedCloseRefusal: 'analytics_store_unavailable' });
                const kept = await write('keep', { expectedRevision: 2, versionId: 'b' });
                expect(kept.statusCode, kept.body).toBe(200);
                const refused = await write('start', { ...start, expectedRevision: 3 });
                expect(refused.body).toContain('counted_filter_requires_plaintext');
                return;
            }

            // Use the real analytics reader and comparison. Its external store has no events for the enrolled variants.
            const requestedPartitions: string[] = [];
            const comparisonSent = Promise.withResolvers<void>();
            const releaseComparison = Promise.withResolvers<void>();
            vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
                const sql = String(url.searchParams.get('query') ?? init.body);
                if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
                if (!sql.includes('ARRAY JOIN JSONExtractArrayRaw(version_context)')) throw new Error(`Unexpected ClickHouse query: ${sql}`);
                requestedPartitions.push(url.searchParams.get('param_partition') ?? '');
                if (mode === 'keep-while-pending') {
                    comparisonSent.resolve();
                    await releaseComparison.promise;
                }
                if (mode === 'unavailable') return new Response('', { status: 503 });
                return new Response('');
            });
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(resultOnMs);
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            const workerId = randomUUID();
            const claim = await claimNextCloudAutomationRun({ workerId });
            if (claim?.jobKind !== DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND) throw new Error('Expected the counted close');
            expect(claim).toMatchObject({ requesterAccountId: owner.id, target: { environmentId: environment.id, key } });
            expect(await startCloudAutomationRun({ workerId, runId: claim.runId, attempt: claim.attempt })).toBe(true);
            const worker = { workerId, signal: new AbortController().signal };
            if (mode === 'keep-while-pending') {
                const closing = createHostedDeploymentVersionCloser(process.env)(claim, worker);
                try {
                    await Promise.race([comparisonSent.promise, closing.then(() => {
                        throw new Error('The close finished before querying the comparison');
                    })]);
                    expect(await reopen()).toMatchObject({ revision: 2, countedClosePending: true });
                    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(ms => {
                        expect(ms).toBe(30_000);
                        const controller = new AbortController();
                        setImmediate(() => controller.abort());
                        return controller.signal;
                    });
                    try {
                        const kept = await write('keep', { expectedRevision: 2, versionId: 'b' });
                        expect(kept.statusCode, kept.body).toBe(200);
                        expect(deadline).toHaveBeenCalled();
                    } finally {
                        deadline.mockRestore();
                    }
                } finally {
                    releaseComparison.resolve();
                    await closing;
                }
                const row = await db.deploymentVersion.findUniqueOrThrow({
                    where: version, include: { history: { orderBy: { revision: 'asc' }, select: { revision: true, kind: true } } },
                });
                expect(row).toMatchObject({
                    revision: 3, countedPlan: null, countedResults: null,
                    serving: { test: { state: 'kept', keptVersionId: 'b' } },
                    history: [{ revision: 1, kind: 'created' }, { revision: 2, kind: 'started' }, { revision: 3, kind: 'kept' }],
                });
                expect(await db.artifact.count({ where: notices })).toBe(0);
                return;
            }
            const plans = process.env.HAPPIER_PLANS__CONFIG;
            // This paid Account uses the plan limit. Lower it after admission, before the Inbox write.
            if (mode === 'quota') vi.stubEnv('HAPPIER_PLANS__CONFIG', plans?.replace('"artifactStorageBytes":60000', '"artifactStorageBytes":1'));
            try {
                await createHostedDeploymentVersionCloser(process.env)(claim, worker);
            } finally {
                if (mode === 'quota') vi.stubEnv('HAPPIER_PLANS__CONFIG', plans);
            }

            const item = await reopen();
            if (mode === 'unavailable') {
                expect(item).toMatchObject({ countedClosePending: true, countedCloseRefusal: 'analytics_store_unavailable' });
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim.runId }, select: { state: true, errorCode: true } }))
                    .toEqual({ state: 'queued', errorCode: 'analytics_store_unavailable' });
                expect(item.countedResults).toBeUndefined();
                const kept = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/keep`,
                    headers, payload: { serverId, environmentId: environment.id, key, expectedRevision: 2, versionId: 'b' } });
                expect(kept.statusCode, kept.body).toBe(200);
                return;
            }
            expect(item).toMatchObject({ revision: 3, serving: { test: { state: 'finished' } }, countedResults: [
                { choice: { kind: 'ask' }, result: { case: 'too-few', round: 1, allocationRevision: 2 } },
            ] });
            expect(await db.deploymentVersion.findUniqueOrThrow({ where: version })).toMatchObject({ countedPlan: null, countedResults: item.countedResults });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim.runId }, select: { state: true } })).toEqual({ state: 'succeeded' });
            expect(requestedPartitions).toEqual([hostedAnalyticsPartition(projectSourceId, environment.id)]);
            const notice = await db.artifact.findMany({ where: notices, select: { id: true } });
            expect(notice).toHaveLength(mode === 'quota' ? 0 : 1);
            const publication = buildDeploymentAccountChangeV1({ projectSourceId, environmentId: environment.id, revision: 3 });
            for (const accountId of [owner.id, reader.id]) {
                expect(await db.accountChange.findFirst({ where: { accountId, entityId: publication.entityId } }))
                    .toMatchObject({ hint: publication.hint });
            }
            await createHostedDeploymentVersionCloser(process.env)(claim, worker);
            expect(await db.artifact.findMany({ where: notices, select: { id: true } })).toEqual(notice);
            expect(await db.deploymentVersion.findUniqueOrThrow({ where: version })).toMatchObject({ revision: 3, countedResults: item.countedResults });
        }, { authentication: 'real' });
    });
});

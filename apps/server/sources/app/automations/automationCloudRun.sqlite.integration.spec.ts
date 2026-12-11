import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol';
import { computeSavedDatabaseQueryContentDigestV1 } from '@happier-dev/database-protocol/v1';

import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { reserveCloudGrowthOccurrenceUsage } from './automationCloudGrowthUsage';
import { reserveHostedGrowthUsageInTx } from '@/app/plans/accountPlanEntitlement';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { deleteArtifact, updateArtifactTx } from '@/app/artifacts/artifactWriteService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { encryptString } from '@/modules/encrypt';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { mintDataViewSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { createSavedSecretResourceInTx, readHostedWorkerSavedSecretInTx, updateSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { auth } from '@/app/auth/auth';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { MCP_PROTOCOL_VERSION_2026_07_28 } from '@happier-dev/protocol/mcp/protocol2026V1';

import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { CLOUD_AUTOMATION_LEASE_MS, claimNextCloudAutomationRun, heartbeatCloudAutomationRun, startCloudAutomationRun,
    retainCloudSocialPublicationReceipt, settleCloudAutomationRun } from './automationCloudClaimService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsResponseSchema,
    createWorkflowTriggerActions, WorkflowDefinitionV1Schema } from '@happier-dev/protocol';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { createAutomationInTx, reconcileAutomationDefinition, runAutomationNow } from './automationCrudService';

describe('Cloud Automation occurrence', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-automation-',
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', AUTH_REQUIRED_LOGIN_PROVIDERS: '' }, initEncrypt: true, initAuth: true });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.dataView.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it.each(['edit', 'rotation'] as const)('uses the renewed View on the next Cloud occurrence after %s', async mode => {
        harness.resetEnv({ HAPPIER_HOSTED_SQL_CONCURRENCY: '1' });
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const id = randomUUID();
        const title = 'Scheduled database view';
        const interval = 15 * 60_000;
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id,
            kind: 'fixture', headerVersion: 1, bodyVersion: 1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'data-view.v1', title })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'original' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const resourceId = randomUUID();
        const displayName = 'Database login';
        const storedContent = (value: string) => ({ t: 'plain' as const, v: { v: 1 as const, name: displayName,
            kind: 'password' as const, value,
            hostedWorkerConsents: [{ service: 'always_on' as const, purpose: 'data_view_query' as const }] } });
        const secret = { accountId: account.id, resourceId, displayName, kind: 'password' as const };
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            ...secret, encryptionMode: 'plain', storedContent: storedContent('fixture-old-login'),
        }))).toMatchObject({ ok: true, value: { revision: 1 } });

        const connectionRef = { ownerAccountId: account.id, connectionId: 'connection' };
        const savedQuery = { ownerAccountId: account.id, rowId: 'query', revision: 1 };
        const publishBody = (viewRevision: number, credentialRevision: number, sql: string) => ({
            id, viewArtifactId: artifact.id, viewRevision,
            consent: { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true },
            sourceJson: JSON.stringify({ kind: 'database_query', savedQuery: { ...savedQuery,
                revision: mode === 'edit' ? viewRevision : 1 },
                contentDigest: computeSavedDatabaseQueryContentDigestV1({ connectionRef, sql, parameters: [] }),
                engine: 'postgresql', credentialResourceId: resourceId, credentialRevision,
                definition: { statement: { sql, parameters: [] }, connectionRef, parameters: [] } }),
        });
        const workerId = randomUUID();
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const foreign = mode === 'rotation'
            ? await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })
            : null;
        const presentUserHeaders = async (accountId: string) => ({
            authorization: `Bearer ${await auth.createToken(accountId, undefined, {
                signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
            })}`,
        });
        const headers = await presentUserHeaders(account.id);
        const foreignHeaders = foreign ? await presentUserHeaders(foreign.id) : null;
        const tick = async () => {
            const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
            expect(trigger.nextRunAt).not.toBeNull();
            vi.setSystemTime(new Date(trigger.nextRunAt!.getTime() + 1));
            await runAutomationScheduleWorkerPass({ now: new Date() });
            const claim = await claimNextCloudAutomationRun({ workerId });
            expect(claim).toMatchObject({ automationId, dataViewId: id });
            const { runId, attempt, leaseExpiresAt } = claim!;
            const worker = { runId, attempt, workerId };
            expect(await startCloudAutomationRun(worker)).toBe(true);
            const login = await inTx(async tx => {
                const minted = await mintDataViewSecretUseInTx(tx, { runId, requesterAccountId: account.id,
                    workerIdentity: workerId, expiresAt: leaseExpiresAt });
                return minted.ok ? readHostedWorkerSavedSecretInTx(tx, minted.value) : minted;
            });
            // Replace the external database response with a fixture and use the real Home settlement.
            const ciphertext = encryptString(['storage', 'dataViews', account.id, id, 'result'], JSON.stringify({ rows: [{}] }));
            expect(await settleCloudAutomationRun({ ...worker, ...(login.ok
                ? { outcome: { kind: 'succeeded' as const }, projection: { ciphertext, rowCount: 1 } }
                : { outcome: { kind: 'failed' as const, errorCode: login.error } }) })).toBe(true);
            return { claim: claim!, login };
        };
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            await withAuthenticatedTestApp(app => {
                registerHostedDataViewRoutes(app);
                registerAutomationV3Routes(app);
            }, async app => {
                const publish = (payload: ReturnType<typeof publishBody>) => app.inject({ method: 'POST',
                    url: '/v3/data-views/hosted', headers, payload });
                const initial = await publish(publishBody(1, 1, 'select 1'));
                expect(initial.statusCode, initial.body).toBe(200);
                const created = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                    automationId, name: title, enabled: true, cloudDataView: { dataViewId: id, revision: 1 },
                    observationOnly: { kind: 'observationOnly', templateVersion: 1 }, assignments: [],
                    triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'interval', everyMs: interval, scheduleExpr: null, timezone: null } } }],
                } });
                expect(created.statusCode, created.body).toBe(200);
                const first = await tick();
                expect(first).toMatchObject({ claim: { dataViewRevision: 1 }, login: { ok: true, value: { revision: 1 } } });

                if (foreignHeaders) {
                    expect(await inTx(tx => updateSavedSecretResourceInTx(tx, { ...secret, expectedRevision: 1,
                        storedContent: storedContent('fixture-current-login') }))).toMatchObject({ ok: true, value: { revision: 2 } });
                    const stale = await tick();
                    expect(stale.login).toEqual({ ok: false, error: 'resource_changed' });
                    expect(await db.automationRun.findUnique({ where: { id: stale.claim.runId } }))
                        .toMatchObject({ state: 'failed', errorCode: 'resource_changed', cloudDataViewRevision: 1 });
                    const staleDetailUrl = `/v3/automations/${automationId}/runs/${stale.claim.runId}`;
                    const refused = await app.inject({ method: 'GET', headers: foreignHeaders, url: staleDetailUrl });
                    expect(refused.statusCode, refused.body).toBe(404);
                    expect(refused.json()).toEqual({ error: 'automation_run_not_found' });
                    const detail = await app.inject({ method: 'GET', headers, url: staleDetailUrl });
                    expect(detail.statusCode, detail.body).toBe(200);
                    expect(detail.json()).toMatchObject({ errorCode: 'resource_changed',
                        hostedDataViewRun: true, hostedDataViewArtifactId: artifact.id });
                    const lastGood = await app.inject({ method: 'GET', headers,
                        url: `/v3/data-views/hosted/runs/${first.claim.runId}/result` });
                    expect(lastGood.statusCode, lastGood.body).toBe(200);
                }

                const editor = mode === 'edit'
                    ? await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })
                    : account;
                if (editor !== account) {
                    const team = await db.team.create({ data: { name: 'View editors' } });
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: editor.id, role: 'member' } });
                    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id,
                        teamId: team.id, accessLevel: 'edit', createdByAccountId: account.id } });
                }
                expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: editor.id, artifactId: artifact.id,
                    body: { expectedVersion: 1, bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                        value: mode === 'rotation' ? 'original' : 'edited query',
                    })) } }))).toMatchObject({ ok: true });
                let revision = 2;
                if (mode === 'edit') {
                    expect(await db.dataView.findUnique({ where: { id }, select: { revision: true, invalidatedAt: true } }))
                        .toEqual({ revision: 1, invalidatedAt: expect.any(Date) });
                    const lastGood = await app.inject({ method: 'GET', headers,
                        url: `/v3/data-views/hosted/runs/${first.claim.runId}/result` });
                    expect.soft(lastGood.statusCode, lastGood.body).toBe(200);
                    const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
                    vi.setSystemTime(new Date(trigger.nextRunAt!.getTime() + 1));
                    await runAutomationScheduleWorkerPass({ now: new Date() });
                    const refused = await db.automationRun.findFirst({ where: { automationId, state: 'failed' } });
                    expect(refused).toMatchObject({ errorCode: 'data_view_revision_invalidated', cloudDataViewRevision: 1 });
                    const detail = await app.inject({ method: 'GET', headers,
                        url: `/v3/automations/${automationId}/runs/${refused!.id}` });
                    expect(detail.statusCode, detail.body).toBe(200);
                    expect(detail.json()).toMatchObject({ errorCode: 'data_view_revision_invalidated',
                        hostedDataViewRun: true, hostedDataViewArtifactId: artifact.id });
                    expect(await claimNextCloudAutomationRun({ workerId })).toBeNull();
                    expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: account.id, artifactId: artifact.id,
                        body: { expectedVersion: 2, bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                            value: 'edited query',
                        })) } }))).toMatchObject({ ok: true });
                    revision = 3;
                }
                const renewed = await publish(publishBody(revision, mode === 'rotation' ? 2 : 1, mode === 'edit' ? 'select 2' : 'select 1'));
                expect(renewed.statusCode, renewed.body).toBe(200);
                const pin = renewed.json();
                expect(pin).toEqual({ ok: true, id, revision });
                const automation = await db.automation.findUniqueOrThrow({ where: { id: automationId }, include: { triggers: true } });
                const rearmed = await app.inject({ method: 'PUT', url: `/v3/automations/${automationId}`, headers, payload: {
                    expectedTemplateVersion: automation.templateVersion, name: automation.name,
                    description: automation.description, enabled: automation.enabled,
                    cloudDataView: { dataViewId: pin.id, revision: pin.revision }, assignments: [], removedTriggers: [],
                    triggers: [{ kind: 'existing', triggerId, expectedRevision: automation.triggers[0]!.revision }],
                } });
                expect(rearmed.statusCode, rearmed.body).toBe(200);
                expect(await tick()).toMatchObject({ claim: { dataViewRevision: revision },
                    login: { ok: true, value: { revision: mode === 'rotation' ? 2 : 1 } } });
                expect(await db.automationRun.findUnique({ where: { id: first.claim.runId } }))
                    .toMatchObject({ state: 'succeeded', cloudDataViewRevision: 1 });
            }, { authentication: 'real' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('refuses Cloud Social scheduling immediately for a Free Account while admitting Pro', async () => {
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) });
        const free = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const pro = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain',
            plan: 'pro', planSource: 'manual' } });
        const requestFor = async (accountId: string): Promise<Parameters<typeof createAutomationInTx>[1]['input']> => {
            const siteId = randomUUID();
            await createHostedGrowthStore(accountId).createPlacement(siteId, { kind: 'cloud' });
            return {
                automationId: randomUUID(), name: 'Cloud Social post', enabled: true, assignments: [],
                cloudGrowth: { siteId, teamId: null, jobKind: 'social_publish',
                    scheduledPostId: randomUUID(), mediaHandoffs: [] },
                executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                    workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                        executionTarget: { kind: 'detached_run' }, inlineDefinition: WorkflowDefinitionV1Schema.parse({
                            version: 1, blocks: [{ kind: 'action', id: 'notice',
                                actionId: 'notifications.notify_me', input: {
                                    message: { kind: 'literal', value: 'Social post' },
                                } }],
                        }) } } },
                triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: {
                    kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 },
                } }],
            };
        };
        const freeRequest = await requestFor(free.id);
        await expect(inTx(tx => createAutomationInTx(tx, { accountId: free.id, input: freeRequest })))
            .rejects.toThrow('growth_social_plan_required');
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': free.id }, payload: freeRequest });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: 'growth_social_plan_required' });
        });
        expect(await db.automation.count({ where: { accountId: free.id } })).toBe(0);
        const proRequest = await requestFor(pro.id);
        await expect(inTx(tx => createAutomationInTx(tx, { accountId: pro.id,
            input: { ...proRequest, cloudGrowth: { ...proRequest.cloudGrowth!, teamId: randomUUID() } } })))
            .rejects.toThrow('Selected Team is unavailable');
        await expect(inTx(tx => createAutomationInTx(tx, { accountId: pro.id, input: proRequest })))
            .resolves.toMatchObject({ accountId: pro.id });
    });

    it('creates a Cloud GSC interval from the canonical writer with no Machine assignment', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const secret = { resourceId: randomUUID(), revision: 1 };
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        const created = await inTx(tx => createAutomationInTx(tx, { accountId: account.id, input: {
            automationId: randomUUID(), name: 'Search Console daily', enabled: true, assignments: [],
            cloudGrowth: { siteId, jobKind: 'gsc_sync', gscProperty: 'sc-domain:example.com',
                connectedAccountId: 'gsc-one', secret },
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                    executionTarget: { kind: 'detached_run' }, inlineDefinition: WorkflowDefinitionV1Schema.parse({
                        version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me', input: {
                            message: { kind: 'literal', value: 'Search Console' },
                        } }],
                    }) } } },
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: {
                kind: 'schedule', enabled: true, schedule: { kind: 'interval', scheduleExpr: null,
                    timezone: null, everyMs: 86_400_000 },
            } }],
        } }));
        expect(await db.automation.findUniqueOrThrow({ where: { id: created.id }, select: {
            cloudGrowthTarget: true, assignments: { select: { machineId: true } },
        } })).toMatchObject({ cloudGrowthTarget: { siteId, secret }, assignments: [] });
    });

    it('refuses a stale Cloud GSC occurrence when its saved target changes before claim', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        const target = { siteId, jobKind: 'gsc_sync', gscProperty: 'sc-domain:example.com',
            connectedAccountId: 'gsc-one', secret: { resourceId: randomUUID(), revision: 1 } };
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: { accountId: account.id, name: 'Cloud GSC',
            templateCiphertext: 'opaque-gsc-definition', templateVersion: 1,
            cloudSiteId: siteId, cloudJobKind: 'gsc_sync', cloudGrowthTarget: target,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        await runAutomationScheduleWorkerPass({ now: new Date() });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id },
            select: { id: true, cloudGrowthTarget: true } });
        expect(run.cloudGrowthTarget).toMatchObject(target);
        await db.automation.update({ where: { id: automation.id }, data: {
            cloudGrowthTarget: { ...target, secret: { ...target.secret, revision: 2 } },
        } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'cloud_occurrence_superseded' });
    });

    it('reclaims only the expired Cloud Growth attempt reservation', async () => {
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        harness.resetEnv(env);
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain',
            plan: 'pro', planSource: 'manual' } });
        const siteId = randomUUID();
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        const due = new Date(Date.now() - 1_000);
        await db.automation.create({ data: { accountId: account.id, name: 'Cloud GSC',
            templateCiphertext: 'opaque-gsc-definition', templateVersion: 1,
            cloudSiteId: siteId, cloudJobKind: 'gsc_sync',
            cloudGrowthTarget: { siteId, jobKind: 'gsc_sync', gscProperty: 'sc-domain:example.com',
                connectedAccountId: 'gsc-one', secret: { resourceId: randomUUID(), revision: 1 } },
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        await runAutomationScheduleWorkerPass({ now: new Date() });
        const claim = await claimNextCloudAutomationRun({ workerId: 'interrupted-growth' });
        expect(claim).toMatchObject({ jobKind: 'gsc_sync' });
        const attempt = { runId: claim!.runId, attempt: claim!.attempt, workerId: 'interrupted-growth' };
        expect(await startCloudAutomationRun(attempt)).toBe(true);
        const reserve = () => inTx(tx => reserveHostedGrowthUsageInTx(tx, {
            accountId: account.id, env, now: new Date(), metric: 'growth_gsc_syncs', units: 1,
        }));
        expect(await reserveCloudGrowthOccurrenceUsage({ ...attempt, accountId: account.id }, env))
            .toMatchObject({ ok: true });
        expect(await reserve()).toMatchObject({ ok: true });
        const usage = () => db.hostedUsageBucket.findFirstOrThrow({ where: {
            ownerId: account.id, metric: 'growth_gsc_syncs',
        } });
        expect(await usage()).toMatchObject({ reserved: 2, settled: 0 });
        await db.automationRun.update({ where: { id: claim!.runId }, data: { leaseExpiresAt: new Date(0) } });
        const replacement = await claimNextCloudAutomationRun({ workerId: 'replacement-growth' });
        expect(replacement).toMatchObject({ runId: claim!.runId, attempt: attempt.attempt + 1 });
        expect(await usage()).toMatchObject({ reserved: 1, settled: 0 });
        expect(await settleCloudAutomationRun({ ...attempt, outcome: { kind: 'succeeded' } })).toBe(false);
        const replacementAttempt = { ...attempt, attempt: attempt.attempt + 1, workerId: 'replacement-growth' };
        expect(await startCloudAutomationRun(replacementAttempt)).toBe(true);
        expect(await reserveCloudGrowthOccurrenceUsage({ ...replacementAttempt, accountId: account.id }, env))
            .toMatchObject({ ok: true });
        expect(await settleCloudAutomationRun({ ...replacementAttempt, outcome: { kind: 'succeeded' } })).toBe(true);
        expect(await usage()).toMatchObject({ reserved: 1, settled: 1 });
    });

    async function createViewArtifact(accountId: string, bodyVersion: number) {
        return db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture',
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), bodyVersion } });
    }

    it('disables future Cloud Social scheduling through the partial Workflow update while preserving the admitted Run', async () => {
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) });
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        const workflowContext = { workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
            inlineDefinition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'action', id: 'notice',
                actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Social post' } } }] }) } as const;
        const definition = JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
            v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: { t: 'plain', v: workflowContext },
        }));
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Cloud social post', description: null,
            templateCiphertext: definition, templateVersion: 1,
            cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        } });
        await runAutomationScheduleWorkerPass({ now });

        await withAuthenticatedTestApp(registerAutomationV3Routes, async (app) => {
            const headers = { 'x-test-user-id': account.id };
            const read = async () => {
                const response = await app.inject({ method: 'GET', url: `/v3/automations/${automation.id}`, headers });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionDetailSchema.parse(response.json());
            };
            const unexpected = (): never => { throw new Error('Unexpected Automation operation'); };
            const actions = createWorkflowTriggerActions({
                automations: {
                    get: read,
                    list: async () => ({ automations: [await read()], nextCursor: null }),
                    listDetails: async input => {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers,
                            payload: { ...input, details: true } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    reconcile: async (id, input) => {
                        const response = await app.inject({ method: 'PUT', url: `/v3/automations/${id}`, headers, payload: input });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    create: unexpected, delete: unexpected,
                },
                newId: unexpected, openContext: async () => workflowContext,
                sealContext: unexpected, resolveWorkflow: unexpected,
            });
            const listed = await actions.list({ automationId: automation.id });
            expect(listed.sets).toHaveLength(1);
            await actions.update({ automationId: automation.id, expectedRevision: listed.sets[0]!.revision,
                patch: { enabled: false } });
        });

        expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id }, select: {
            enabled: true, cloudSiteId: true, cloudScheduledPostId: true,
        } })).toEqual({ enabled: false, cloudSiteId: siteId, cloudScheduledPostId: scheduledPostId });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true, state: true } });
        expect(run.state).toBe('queued');
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toMatchObject({
            runId: run.id, jobKind: 'social_publish', siteId, scheduledPostId, attempt: 1,
        });
    });

    it.each(['now', 'rest', 'unknown', 'no_receipt', 'partial'] as const)('settles a manual Cloud Social Post %s Run before its scheduled time without a Machine', async mode => {
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) });
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain',
            plan: 'pro', planSource: 'manual' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        const scheduledAt = Date.now() + 60_000;
        const store = createHostedGrowthStore(account.id);
        await store.createPlacement(siteId, { kind: 'cloud' });
        const definition = JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
            v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                executionTarget: { kind: 'detached_run' }, inlineDefinition: WorkflowDefinitionV1Schema.parse({
                    version: 1, blocks: [{ kind: 'action', id: 'notice',
                        actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Social post' } } }],
                }) } },
        }));
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Cloud social post', templateCiphertext: definition,
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish',
            cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(scheduledAt), nextRunAt: new Date(scheduledAt) } },
        } });
        const saved = { id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Post now' }, { text: 'Post rest' }], scheduledAt, automationId: automation.id,
            outcome: null,
            cloudCredential: { resourceId: 'secret-1', revision: 1 } };
        expect(await store.createScheduledSocialPost(saved)).toMatchObject({ ok: true });
        if (mode === 'rest' || mode === 'partial') {
            expect(await store.putScheduledSocialPost({ ...saved, outcome: { status: 'partial',
                posts: [{ id: 'published-1', url: 'https://x.com/alice/status/published-1' }],
                failedIndex: 1, cause: { code: 'provider_rejected' } } }, 1)).toMatchObject({ ok: true });
        }
        const run = await runAutomationNow({ accountId: account.id, automationId: automation.id });
        expect(run).toMatchObject({ state: 'queued', cloudJobKind: 'social_publish',
            cloudScheduledPostId: scheduledPostId });
        const workerId = randomUUID();
        const claim = await claimNextCloudAutomationRun({ workerId });
        expect(claim).toMatchObject({ runId: run?.id, jobKind: 'social_publish',
            scheduledPostId, siteId, causeScheduledFor: scheduledAt, manual: true });
        expect(await store.readScheduledSocialPost(scheduledPostId)).toMatchObject({ value: {
            outcome: mode === 'rest' || mode === 'partial' ? expect.objectContaining({ status: 'partial' }) : null,
        } });
        expect(await startCloudAutomationRun({ runId: claim!.runId, workerId,
            attempt: claim!.attempt })).toBe(true);
        if (mode === 'now' || mode === 'unknown') {
            expect(await settleCloudAutomationRun({ runId: claim!.runId, workerId,
                attempt: claim!.attempt, outcome: mode === 'unknown'
                    ? { kind: 'outcome_uncertain', errorCode: 'social_outcome_unknown' }
                    : { kind: 'succeeded' } })).toBe(true);
        } else {
            if (mode === 'rest') {
                const published = { ...saved, outcome: { status: 'published',
                    posts: [{ id: 'published-1', url: 'https://x.com/alice/status/published-1' },
                        { id: 'published-2', url: 'https://x.com/alice/status/published-2' }] } };
                expect(await store.putScheduledSocialPost(published, 2)).toMatchObject({ ok: true });
            }
            await db.automationRun.update({ where: { id: claim!.runId }, data: {
                leaseExpiresAt: new Date(0), claimedByWorkerId: 'stopped-worker',
            } });
            expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        }
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim!.runId },
            select: { state: true, errorCode: true } })).toEqual(mode === 'partial'
                ? { state: 'outcome_uncertain', errorCode: 'social_partial' }
                : expect.objectContaining({ state: mode === 'unknown' || mode === 'no_receipt'
                    ? 'outcome_uncertain' : 'succeeded' }));
        expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id },
            select: { enabled: true } })).toEqual({ enabled: mode === 'partial' });
    });

    it('admits a due Cloud site with zero Machines and freezes the exact job target on the Run', async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Cloud social post',
                templateCiphertext: 'opaque-site-definition',
                templateVersion: 1,
                cloudSiteId: siteId,
                cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
                triggers: { create: {
                    kind: 'schedule', enabled: true, scheduleKind: 'once',
                    scheduledAt: new Date(now.getTime() - 1_000),
                    nextRunAt: new Date(now.getTime() - 1_000),
                } },
            },
        });

        const pass = await runAutomationScheduleWorkerPass({ now });

        expect(pass.failed).toBe(false);
        expect(pass.progressed).toBe(true);
        const runs = await db.automationRun.findMany({
            where: { automationId: automation.id },
            select: { state: true, cloudSiteId: true, cloudJobKind: true, cloudScheduledPostId: true,
                assignments: { select: { machineId: true } } },
        });
        expect(runs).toEqual([{ state: 'queued', cloudSiteId: siteId, cloudJobKind: 'social_publish',
            cloudScheduledPostId: scheduledPostId, assignments: [] }]);
    });

    it.each(['creation', 'run admission'] as const)('refuses hosted SQL at %s before consuming an event when the cap is absent', async boundary => {
        const now = new Date();
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
            HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: '1' };
        harness.resetEnv({ ...env, HAPPIER_HOSTED_SQL_CONCURRENCY: boundary === 'creation' ? '' : '1' });
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain',
            plan: 'pro', planSource: 'manual' } });
        const artifact = await createViewArtifact(account.id, 1);
        const view = await db.dataView.create({ data: {
            accountId: account.id, viewArtifactId: artifact.id, sourceKind: 'database_query',
            sourceRef: { kind: 'saved_database_query' }, revision: 1,
            hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const payload = {
            automationId: randomUUID(), name: 'Hosted SQL view', enabled: true, assignments: [],
            cloudDataView: { dataViewId: view.id, revision: view.revision },
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                    executionTarget: { kind: 'detached_run' }, inlineDefinition: {
                        version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
                            input: { message: { kind: 'literal', value: 'Hosted SQL view' } } }],
                    } } } },
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: {
                kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: now.getTime() + 60_000 },
            } }],
        };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const create = () => app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': account.id }, payload });
            if (boundary === 'creation') {
                const refused = await create();
                expect(refused.statusCode).toBe(400);
                expect(refused.json()).toEqual({ error: 'hosted_sql_concurrency_unavailable' });
                return;
            }
            const accepted = await create();
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.safeParse(accepted.json()).success).toBe(true);
        });

        harness.resetEnv({ ...env, HAPPIER_HOSTED_SQL_CONCURRENCY: '' });
        const due = new Date(now.getTime() + 61_000);
        if (boundary === 'run admission') await runAutomationScheduleWorkerPass({ now: due });
        expect(await db.automationRun.count({ where: { automationId: payload.automationId } })).toBe(0);
        expect(await db.hostedUsageBucket.findMany({ where: { ownerId: account.id, metric: 'hosted_ingress_events' } }))
            .toEqual([]);
    });

    it('admits a due hosted Data View with zero Machines and freezes its consented revision', async () => {
        const now = new Date();
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
            HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: '1' });
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await createViewArtifact(account.id, 3);
        const view = await db.dataView.create({ data: {
            accountId: account.id, viewArtifactId: artifact.id, sourceKind: 'analytics_view', sourceRef: { kind: 'analytics_view', id: 'checkout' },
            revision: 3, hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Hosted analytics view', templateCiphertext: 'opaque-view-definition',
            templateVersion: 1, cloudJobKind: 'data_view_run',
            cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        } });

        expect(await runAutomationScheduleWorkerPass({ now })).toMatchObject({ failed: false, progressed: true });
        expect(await db.automationRun.findMany({ where: { automationId: automation.id }, select: {
            state: true, cloudJobKind: true, cloudDataViewId: true, cloudDataViewRevision: true,
            assignments: { select: { machineId: true } },
        } })).toEqual([{ state: 'queued', cloudJobKind: 'data_view_run', cloudDataViewId: view.id,
            cloudDataViewRevision: view.revision, assignments: [] }]);
        expect(await db.hostedUsageBucket.findMany({ where: { ownerId: account.id, metric: 'hosted_ingress_events' },
            select: { settled: true } })).toEqual([expect.objectContaining({ settled: 1 })]);
        const second = await db.automation.create({ data: {
            accountId: account.id, name: 'Another hosted view', templateCiphertext: 'opaque-view-definition',
            templateVersion: 1, cloudJobKind: 'data_view_run',
            cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 500), nextRunAt: new Date(now.getTime() - 500) } },
        } });
        await runAutomationScheduleWorkerPass({ now });
        expect(await db.automationRun.count({ where: { automationId: second.id } })).toBe(0);
        expect(await db.hostedUsageBucket.findMany({ where: { ownerId: account.id, metric: 'hosted_ingress_events' },
            select: { settled: true } })).toEqual([expect.objectContaining({ settled: 1 })]);
    });

    it('claims and settles the same Cloud Run with a worker lease', async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Cloud social post', templateCiphertext: 'opaque-site-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        } });
        await runAutomationScheduleWorkerPass({ now });
        const workerId = randomUUID();
        const claimed = await claimNextCloudAutomationRun({ workerId });
        expect(claimed).toMatchObject({ automationId: automation.id, requesterAccountId: account.id,
            siteId, jobKind: 'social_publish', scheduledPostId, mediaHandoffs: [], attempt: 1 });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await heartbeatCloudAutomationRun({ runId: claimed!.runId, workerId, attempt: 1 })).toBe(true);
        await db.automationRun.update({ where: { id: claimed!.runId },
            data: { leaseExpiresAt: new Date(Date.now() + 2_000) } });
        expect(await startCloudAutomationRun({ runId: claimed!.runId, workerId, attempt: 1 })).toBe(true);
        const startedLease = await db.automationRun.findUniqueOrThrow({ where: { id: claimed!.runId },
            select: { leaseExpiresAt: true } });
        expect(startedLease.leaseExpiresAt!.getTime()).toBeGreaterThan(Date.now() + CLOUD_AUTOMATION_LEASE_MS / 2);
        expect(await settleCloudAutomationRun({ runId: claimed!.runId, workerId, attempt: 1,
            outcome: { kind: 'succeeded' } })).toBe(true);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: claimed!.runId }, select: { state: true } }))
            .toEqual({ state: 'succeeded' });
    });

    it('claims a due hosted Data View through the existing Cloud occurrence', async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await createViewArtifact(account.id, 3);
        const view = await db.dataView.create({ data: {
            accountId: account.id, viewArtifactId: artifact.id, sourceKind: 'analytics_view', sourceRef: { kind: 'analytics_view', id: 'checkout' },
            revision: 3, hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Hosted analytics view', templateCiphertext: 'opaque-view-definition',
            templateVersion: 1, cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        }, include: { triggers: true } });
        const trigger = automation.triggers[0]!;
        const run = await db.automationRun.create({ data: {
            accountId: account.id, automationId: automation.id, cloudJobKind: 'data_view_run',
            cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: trigger.revision,
            causeOccurredAt: now, causeScheduledFor: new Date(now.getTime() - 1_000),
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                evidence: { v: 1, kind: 'schedule', scheduledFor: now.getTime() - 1_000 } }),
            scheduledAt: new Date(now.getTime() - 1_000), dueAt: new Date(now.getTime() - 1_000),
        } });

        const workerId = randomUUID();
        const claim = await claimNextCloudAutomationRun({ workerId });
        expect(claim).toMatchObject({ runId: run.id, requesterAccountId: account.id,
            jobKind: 'data_view_run', dataViewId: view.id, dataViewRevision: view.revision });
        expect(await startCloudAutomationRun({ runId: run.id, workerId, attempt: claim!.attempt })).toBe(true);
        const projection = { values: [{ date: '2026-12-01', value: 42 }] };
        const projectionCiphertext = encryptString(
            ['storage', 'dataViews', account.id, view.id, 'result'], JSON.stringify(projection),
        );
        expect(await settleCloudAutomationRun({ runId: run.id, workerId, attempt: claim!.attempt,
            outcome: { kind: 'succeeded' }, projection: { ciphertext: projectionCiphertext, rowCount: 1 } })).toBe(true);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: {
            state: true, dataViewResultCiphertext: true, dataViewResultRowCount: true,
        } })).toEqual({ state: 'succeeded', dataViewResultCiphertext: new Uint8Array(projectionCiphertext), dataViewResultRowCount: 1 });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();

        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerHostedDataViewRoutes, async app => {
            const read = (actorAccountId: string) => app.inject({
                method: 'GET', url: `/v3/data-views/hosted/runs/${run.id}/result`,
                headers: { 'x-test-user-id': actorAccountId },
            });
            const result = await read(account.id);
            expect(result.statusCode, result.body).toBe(200);
            expect(result.headers['cache-control']).toBe('no-store');
            expect(result.json()).toMatchObject({
                ok: true, runId: run.id, viewId: view.id, viewRevision: view.revision,
                sourceKind: 'analytics_view', rowCount: 1, projection,
            });
            const foreign = await read(other.id);
            expect(foreign.statusCode).toBe(404);
            expect(foreign.json()).toEqual({ ok: false, code: 'data_view_result_not_found' });
        });

        const issueToken = async (accountId: string, label: string, scopedAction?: string) => {
            const result = await auth.createApiToken({ accountId, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(accountId, label),
                ...(scopedAction ? { grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [scopedAction] }, targets: null }) } : {}),
            });
            return result.token;
        };
        const full = await issueToken(account.id, 'Full');
        const scoped = await issueToken(account.id, 'Data View results', HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1);
        const unrelated = await issueToken(account.id, 'Unrelated read', 'projects.list');
        const stranger = await issueToken(other.id, 'Other Account');
        await withAuthenticatedTestApp(app => {
            registerHostedDataViewRoutes(app);
            registerRemoteMcpRoutes(app);
            registerAutomationV3Routes(app);
        }, async app => {
            const read = (token: string) => app.inject({
                method: 'GET', url: `/v3/data-views/hosted/runs/${run.id}/result`,
                headers: { authorization: `Bearer ${token}` },
            });
            const mcpRead = (token: string) => app.inject({
                method: 'POST', url: '/mcp',
                headers: { authorization: `Bearer ${token}`, 'mcp-protocol-version': MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                    name: 'data_views_hosted_result_read', arguments: { runId: run.id },
                } },
            });
            for (const token of [full, scoped]) {
                const direct = await read(token);
                expect(direct.statusCode, direct.body).toBe(200);
                expect(direct.json().projection).toEqual(projection);
                const tool = await mcpRead(token);
                expect(tool.statusCode, tool.body).toBe(200);
                expect(tool.json(), tool.body).toHaveProperty('result.content');
                expect(JSON.parse(tool.json().result.content[0].text)).toMatchObject({ ok: true, projection });
            }
            const refusedScope = await read(unrelated);
            expect(refusedScope.statusCode).toBe(403);
            expect(refusedScope.json()).toMatchObject({ error: 'credential_scope_denied' });
            const refusedToolScope = await mcpRead(unrelated);
            expect(refusedToolScope.json(), refusedToolScope.body).toHaveProperty('result.isError', true);
            expect(JSON.parse(refusedToolScope.json().result.content[0].text))
                .toMatchObject({ errorCode: 'credential_scope_denied' });
            const refusedAccount = await mcpRead(stranger);
            expect(refusedAccount.json().result.isError).toBe(true);
            expect(JSON.parse(refusedAccount.json().result.content[0].text))
                .toMatchObject({ errorCode: 'data_view_result_not_found' });
            const present = await auth.createToken(account.id, undefined, {
                signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
            });
            const withdrawn = await app.inject({ method: 'POST', url: '/v3/data-views/hosted/remove',
                headers: { authorization: `Bearer ${present}` }, payload: { viewArtifactId: artifact.id } });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            const revoked = await read(full);
            expect(revoked.statusCode).toBe(409);
            expect(revoked.json()).toEqual({ ok: false, code: 'data_view_result_unavailable' });
        }, { authentication: 'real' });
    });

    it('admits database queries under the configured Home and tenant limits while analytics remains available', async () => {
        harness.resetEnv({ HAPPIER_HOSTED_SQL_CONCURRENCY: '2' });
        const now = new Date();
        const createRun = async (accountId: string, sourceKind: 'database_query' | 'analytics_view') => {
            const artifact = await createViewArtifact(accountId, 1);
            const view = await db.dataView.create({ data: {
                accountId, viewArtifactId: artifact.id, sourceKind,
                sourceRef: { kind: sourceKind, id: randomUUID() }, revision: 1,
                hostedSourceCiphertext: Buffer.from('sealed'), rowLimit: 1000, outputBytesLimit: 65536,
            } });
            const automation = await db.automation.create({ data: {
                accountId, name: 'Hosted view', templateCiphertext: 'opaque', templateVersion: 1,
                cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: 1,
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                    scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
            }, include: { triggers: true } });
            const trigger = automation.triggers[0]!;
            return db.automationRun.create({ data: {
                accountId, automationId: automation.id, cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id, cloudDataViewRevision: 1,
                triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule',
                causeTriggerRevision: trigger.revision, causeOccurredAt: now,
                causeScheduledFor: new Date(now.getTime() - 1_000),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: now.getTime() - 1_000 } }),
                scheduledAt: new Date(now.getTime() - 1_000), dueAt: new Date(now.getTime() - 1_000),
            } });
        };
        const first = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const second = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const firstSql = await createRun(first.id, 'database_query');
        const sameTenantSql = await createRun(first.id, 'database_query');
        const otherTenantSql = await createRun(second.id, 'database_query');
        const overflowSql = await createRun(second.id, 'database_query');
        const analytics = await createRun(first.id, 'analytics_view');
        const claimed = await Promise.all([claimNextCloudAutomationRun({ workerId: randomUUID() }),
            claimNextCloudAutomationRun({ workerId: randomUUID() })]);
        expect(new Set(claimed.map(run => run?.runId))).toEqual(new Set([firstSql.id, otherTenantSql.id]));
        expect((await claimNextCloudAutomationRun({ workerId: randomUUID() }))?.runId).toBe(analytics.id);
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        const held = await db.automationRun.findMany({ where: { id: { in: [sameTenantSql.id, overflowSql.id] } },
            select: { state: true } });
        expect(held).toHaveLength(2);
        expect(held.every(run => run.state === 'queued')).toBe(true);
        harness.resetEnv();
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        const unavailable = await db.automationRun.findMany({ where: { id: { in: [sameTenantSql.id, overflowSql.id] } },
            select: { state: true, errorCode: true } });
        expect(unavailable).toHaveLength(2);
        expect(unavailable.every(run => run.state === 'failed' && run.errorCode === 'hosted_sql_concurrency_unavailable')).toBe(true);
    });

    it('does not claim a hosted Data View after its consented revision is invalidated', async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await createViewArtifact(account.id, 3);
        const view = await db.dataView.create({ data: {
            accountId: account.id, viewArtifactId: artifact.id, sourceKind: 'analytics_view', sourceRef: { kind: 'analytics_view', id: 'checkout' },
            revision: 3, hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Hosted analytics view', templateCiphertext: 'opaque-view-definition',
            templateVersion: 1, cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        }, include: { triggers: true } });
        const trigger = automation.triggers[0]!;
        const run = await db.automationRun.create({ data: {
            accountId: account.id, automationId: automation.id, cloudJobKind: 'data_view_run',
            cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: trigger.revision,
            causeOccurredAt: now, causeScheduledFor: new Date(now.getTime() - 1_000),
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                evidence: { v: 1, kind: 'schedule', scheduledFor: now.getTime() - 1_000 } }),
            scheduledAt: new Date(now.getTime() - 1_000), dueAt: new Date(now.getTime() - 1_000),
        } });
        await db.dataView.update({ where: { id: view.id }, data: { invalidatedAt: now } });

        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true, errorCode: true } }))
            .toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });
    });

    it('refuses a hosted copy after a generic Artifact body edit or delete while allowing a header rename', async () => {
        const now = new Date();
        const createRun = async () => {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id,
                kind: 'fixture', headerVersion: 1, bodyVersion: 1,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'data-view.v1' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'original' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
            const view = await db.dataView.create({ data: {
                accountId: account.id, viewArtifactId: artifact.id, sourceKind: 'analytics_view',
                sourceRef: { kind: 'analytics_view', id: 'checkout' }, revision: artifact.bodyVersion,
                hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
            } });
            const automation = await db.automation.create({ data: {
                accountId: account.id, name: 'Hosted view', templateCiphertext: 'opaque-view-definition',
                templateVersion: 1, cloudJobKind: 'data_view_run', cloudDataViewId: view.id,
                cloudDataViewRevision: view.revision,
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                    scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
            }, include: { triggers: true } });
            const trigger = automation.triggers[0]!;
            const run = await db.automationRun.create({ data: {
                accountId: account.id, automationId: automation.id, cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
                triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: trigger.revision,
                causeOccurredAt: now, causeScheduledFor: new Date(now.getTime() - 1_000),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: now.getTime() - 1_000 } }),
                scheduledAt: new Date(now.getTime() - 1_000), dueAt: new Date(now.getTime() - 1_000),
            } });
            return { artifact, run };
        };

        const renamed = await createRun();
        expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: renamed.artifact.accountId,
            artifactId: renamed.artifact.id, header: {
                bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'data-view.v1', title: 'Renamed' })),
                expectedVersion: 1 } }))).toMatchObject({ ok: true });
        expect((await claimNextCloudAutomationRun({ workerId: randomUUID() }))?.runId).toBe(renamed.run.id);

        const edited = await createRun();
        expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: edited.artifact.accountId,
            artifactId: edited.artifact.id, body: {
                bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'Edited query' })),
                expectedVersion: 1 } }))).toMatchObject({ ok: true });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: edited.run.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });

        const deleted = await createRun();
        const completed = await db.automationRun.create({ data: {
            accountId: deleted.run.accountId, automationId: deleted.run.automationId,
            cloudJobKind: 'data_view_run', cloudDataViewId: deleted.run.cloudDataViewId,
            cloudDataViewRevision: deleted.run.cloudDataViewRevision,
            triggerId: deleted.run.triggerId, causeKind: 'trigger', causeTriggerKind: 'schedule',
            causeTriggerRevision: deleted.run.causeTriggerRevision, causeOccurredAt: now, causeScheduledFor: now,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: deleted.run.triggerId!,
                evidence: { v: 1, kind: 'schedule', scheduledFor: now.getTime() } }),
            scheduledAt: now, dueAt: now, state: 'succeeded',
            dataViewResultCiphertext: Buffer.from('retained-projection'), dataViewResultRowCount: 1,
        } });
        expect(await deleteArtifact({ actorUserId: deleted.artifact.accountId,
            artifactId: deleted.artifact.id })).toMatchObject({ ok: true });
        expect(await db.dataView.count({ where: { viewArtifactId: deleted.artifact.id } })).toBe(0);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: completed.id }, select: {
            dataViewResultCiphertext: true, dataViewResultRowCount: true,
        } })).toEqual({ dataViewResultCiphertext: null, dataViewResultRowCount: null });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: deleted.run.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });

        const withdrawn = await createRun();
        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const remove = (accountId: string) => app.inject({ method: 'POST', url: '/v3/data-views/hosted/remove',
                headers: { 'x-test-user-id': accountId }, payload: { viewArtifactId: withdrawn.artifact.id } });
            const denied = await remove(stranger.id);
            expect(denied.statusCode).toBe(404);
            expect(denied.json()).toEqual({ ok: false, code: 'data_view_not_found' });

            for (const _ of [1, 2]) {
                const response = await remove(withdrawn.artifact.accountId);
                expect(response.statusCode).toBe(200);
                expect(response.json()).toEqual({ ok: true });
            }
        });
        expect(await db.artifact.findUnique({ where: { id: withdrawn.artifact.id }, select: { deletedAt: true } }))
            .toEqual({ deletedAt: null });
        expect(await db.dataView.count({ where: { viewArtifactId: withdrawn.artifact.id } })).toBe(0);
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();

        const running = await createRun();
        const workerId = randomUUID();
        const claim = await claimNextCloudAutomationRun({ workerId });
        expect(claim?.runId).toBe(running.run.id);
        expect(await startCloudAutomationRun({ runId: running.run.id, workerId, attempt: claim!.attempt })).toBe(true);
        expect(await deleteArtifact({ actorUserId: running.artifact.accountId,
            artifactId: running.artifact.id })).toMatchObject({ ok: true });
        expect(await settleCloudAutomationRun({ runId: running.run.id, workerId, attempt: claim!.attempt,
            outcome: { kind: 'succeeded' }, projection: { ciphertext: Buffer.from('late-projection'), rowCount: 1 } })).toBe(true);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: running.run.id }, select: {
            state: true, dataViewResultCiphertext: true,
        } })).toEqual({ state: 'succeeded', dataViewResultCiphertext: null });
    });

    it('releases the reserved Social quota without retrying a provider effect after worker death', async () => {
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        harness.resetEnv(env);
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain',
            plan: 'pro', planSource: 'manual' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        await db.automation.create({ data: {
            accountId: account.id, name: 'Cloud social post', templateCiphertext: 'opaque-site-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish',
            cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        } });
        await runAutomationScheduleWorkerPass({ now });
        const workerId = randomUUID();
        const claim = await claimNextCloudAutomationRun({ workerId });
        if (claim?.jobKind !== 'social_publish') throw new Error('Expected Social claim');
        expect(claim.scheduledPostId).toBe(scheduledPostId);
        expect(await startCloudAutomationRun({ runId: claim!.runId, workerId, attempt: claim!.attempt })).toBe(true);
        expect(await reserveCloudGrowthOccurrenceUsage({ runId: claim.runId, accountId: account.id,
            workerId, attempt: claim.attempt }, env)).toMatchObject({ ok: true });
        const usage = () => db.hostedUsageBucket.findFirstOrThrow({ where: {
            ownerId: account.id, metric: 'growth_social_jobs',
        } });
        expect(await usage()).toMatchObject({ reserved: 1, settled: 0 });
        await db.automationRun.update({ where: { id: claim!.runId },
            data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await usage()).toMatchObject({ reserved: 0, settled: 0 });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim!.runId },
            select: { state: true, errorCode: true } }))
            .toEqual({ state: 'outcome_uncertain', errorCode: 'cloud_effect_outcome_unknown' });
    });

    it('recovers a final sealed Social receipt after a worker stops before Run settlement', async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        const store = createHostedGrowthStore(account.id);
        await store.createPlacement(siteId, { kind: 'cloud' });
        const due = new Date(now.getTime() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Cloud social post', templateCiphertext: 'opaque-site-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        const saved = { id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Sent already' }], scheduledAt: due.getTime(), automationId: automation.id,
            outcome: null, cloudCredential: { resourceId: 'secret-1', revision: 1 } };
        expect(await store.createScheduledSocialPost(saved)).toMatchObject({ ok: true, revision: 1 });
        await runAutomationScheduleWorkerPass({ now });
        const workerId = randomUUID();
        const claim = await claimNextCloudAutomationRun({ workerId });
        if (claim?.jobKind !== 'social_publish') throw new Error('Expected Social claim');
        expect(claim.scheduledPostId).toBe(scheduledPostId);
        expect(await startCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt })).toBe(true);
        expect(await store.putScheduledSocialPost({ ...saved,
            outcome: { status: 'outcome_unknown', code: 'publish_in_progress' } }, 1)).toMatchObject({ ok: true });
        const publication = { status: 'published', posts: [{ id: 'tweet-1', url: 'https://x.com/pub-1/status/tweet-1' }] };
        expect(await retainCloudSocialPublicationReceipt({ runId: claim.runId, workerId, attempt: claim.attempt,
            publication: { ...publication, historyError: { code: 'social_storage_unavailable' } },
        })).toBe(true);
        await db.automationRun.update({ where: { id: claim!.runId },
            data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim!.runId },
            select: { state: true, errorCode: true, attempt: true } }))
            .toEqual({ state: 'succeeded', errorCode: null, attempt: 1 });
        expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).toMatchObject(publication);
    });

    it('reclaims a checkpointed Social effect for one provider lookup without readmitting a send', async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        const store = createHostedGrowthStore(account.id);
        await store.createPlacement(siteId, { kind: 'cloud' });
        const due = new Date(now.getTime() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Cloud social post', templateCiphertext: 'opaque-site-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        const saved = { id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'facebook-pages' }, accountId: 'pub-1' },
            parts: [{ text: 'A checkpointed video' }], scheduledAt: due.getTime(), automationId: automation.id,
            outcome: null, cloudCredential: { resourceId: 'secret-1', revision: 1 } };
        expect(await store.createScheduledSocialPost(saved)).toMatchObject({ ok: true, revision: 1 });
        await runAutomationScheduleWorkerPass({ now });
        const workerId = randomUUID();
        const claim = await claimNextCloudAutomationRun({ workerId });
        if (claim?.jobKind !== 'social_publish' || claim.triggerRevision === undefined) throw new Error('Expected scheduled Social claim');
        expect(claim.scheduledPostId).toBe(scheduledPostId);
        expect(await startCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt })).toBe(true);
        expect(await store.putScheduledSocialPost({ ...saved, activeDraftRevision: claim.triggerRevision,
            outcome: { status: 'outcome_unknown', code: 'publish_in_progress',
                container: { id: 'video-1', createdAt: now.getTime() } } }, 1)).toMatchObject({ ok: true });
        await db.automationRun.update({ where: { id: claim!.runId },
            data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        const recoveryWorker = randomUUID();
        const recovered = await claimNextCloudAutomationRun({ workerId: recoveryWorker });
        expect(recovered).toMatchObject({ runId: claim.runId, scheduledPostId, attempt: 2, recoveryOnly: true });
        expect(await startCloudAutomationRun({ runId: claim.runId, workerId, attempt: 1 })).toBe(false);
        expect(await startCloudAutomationRun({ runId: claim.runId, workerId: recoveryWorker, attempt: 2 })).toBe(true);
    });


    for (const jobKind of ['social_publish', 'gsc_sync'] as const) it(`refuses a stale ${jobKind} worker start after requester cancellation`, async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        await db.automation.create({ data: {
            accountId: account.id, name: 'Cloud social post', templateCiphertext: 'opaque-site-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: jobKind,
            ...(jobKind === 'social_publish' ? { cloudScheduledPostId: scheduledPostId }
                : { cloudGrowthTarget: { siteId, jobKind, gscProperty: 'sc-domain:example.com',
                    connectedAccountId: 'gsc-one', secret: { resourceId: randomUUID(), revision: 1 } } }),
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        } });
        await runAutomationScheduleWorkerPass({ now });
        const workerId = randomUUID();
        const claim = await claimNextCloudAutomationRun({ workerId });
        expect(claim).not.toBeNull();
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const response = await app.inject({ method: 'POST',
                url: `/v3/automations/runs/${claim!.runId}/cancel`,
                headers: { 'x-test-user-id': account.id } });
            expect(response.statusCode, response.body).toBe(200);
        });
        expect(await startCloudAutomationRun({ runId: claim!.runId, workerId, attempt: claim!.attempt })).toBe(false);
        expect(await heartbeatCloudAutomationRun({ runId: claim!.runId, workerId, attempt: claim!.attempt })).toBe(false);
    });

    it('uses indexed due and lease scans for Cloud workers', async () => {
        const due = await db.$queryRawUnsafe<Array<{ detail: string }>>(
            "EXPLAIN QUERY PLAN SELECT id FROM AutomationRun WHERE cloudJobKind IN ('social_publish','gsc_sync') AND state = 'queued' ORDER BY dueAt, id LIMIT 1",
        );
        const lease = await db.$queryRawUnsafe<Array<{ detail: string }>>(
            "EXPLAIN QUERY PLAN SELECT id FROM AutomationRun WHERE cloudJobKind IN ('social_publish','gsc_sync') AND state IN ('claimed','running') AND leaseExpiresAt <= CURRENT_TIMESTAMP ORDER BY leaseExpiresAt, id LIMIT 1",
        );
        expect(due.map(row => row.detail).join(' ')).toMatch(/USING (COVERING )?INDEX/);
        expect(lease.map(row => row.detail).join(' ')).toMatch(/USING (COVERING )?INDEX/);
    });

    it('preserves a claimed Cloud Social target when the future schedule and target are edited', async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const firstPostId = randomUUID();
        const nextPostId = randomUUID();
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        const definition = JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
            v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                executionTarget: { kind: 'detached_run' } } },
        }));
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: 'Cloud social post', description: null,
            templateCiphertext: definition, templateVersion: 1,
            cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: firstPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        }, include: { triggers: true } });
        await runAutomationScheduleWorkerPass({ now });
        const workerId = randomUUID();
        const claim = await claimNextCloudAutomationRun({ workerId });
        if (claim?.jobKind !== 'social_publish') throw new Error('Expected Social claim');
        expect(claim.scheduledPostId).toBe(firstPostId);
        const nextScheduledAt = Date.now() + 60_000;
        const trigger = automation.triggers[0]!;
        await reconcileAutomationDefinition({ accountId: account.id, automationId: automation.id, input: {
            expectedTemplateVersion: 1, name: automation.name, description: null, enabled: true,
            assignments: [], cloudGrowth: { siteId, jobKind: 'social_publish', teamId: null,
                scheduledPostId: nextPostId, mediaHandoffs: [] },
            triggers: [{ kind: 'existing', triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                expectedRevision: trigger.revision, trigger: { kind: 'schedule',
                    schedule: { kind: 'once', scheduledAt: nextScheduledAt } } }],
            removedTriggers: [],
        } });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim!.runId },
            select: { state: true, cloudScheduledPostId: true } }))
            .toEqual({ state: 'claimed', cloudScheduledPostId: firstPostId });
        expect(await startCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt })).toBe(true);
        expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id },
            select: { cloudScheduledPostId: true } })).toEqual({ cloudScheduledPostId: nextPostId });
    });
});

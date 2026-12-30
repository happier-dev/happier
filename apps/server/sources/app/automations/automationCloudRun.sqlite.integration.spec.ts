import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol';
import { computeSavedDatabaseQueryContentDigestV1 } from '@happier-dev/database-protocol/v1';

import { sealHostedDataViewRunProjection } from '@/app/dataViews/hostedDataViewRunProjection';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { reserveCloudGrowthOccurrenceUsage } from './automationCloudGrowthUsage';
import { reserveHostedGrowthUsageInTx } from '@/app/plans/accountPlanEntitlement';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { deleteArtifact, updateArtifactTx } from '@/app/artifacts/artifactWriteService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { executeClaimedScheduledSocial } from '@/app/workers/hostedScheduledSocialExecution';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { WorkflowRunListResultV1Schema, type WorkflowRunListRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { auth } from '@/app/auth/auth';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { prepareE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';

import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { CLOUD_AUTOMATION_LEASE_MS, claimNextCloudAutomationRun, heartbeatCloudAutomationRun, startCloudAutomationRun,
    retainCloudSocialPublicationReceipt, settleCloudAutomationRun } from './automationCloudClaimService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { AutomationCurrentDefinitionInput } from './automationTypes';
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

    it('lists a settled Cloud SQL View in Runs and trigger History and uses the republished revision on the next occurrence', async () => {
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
        const resourceId = `broker:${randomUUID()}`;
        const connectionRef = { ownerAccountId: account.id, connectionId: 'connection' };
        const savedQuery = { ownerAccountId: account.id, rowId: 'query', revision: 1 };
        const publishBody = (viewRevision: number, credentialRevision: number, sql: string) => ({
            id, viewArtifactId: artifact.id, viewRevision,
            consent: { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true },
            sourceJson: JSON.stringify({ kind: 'database_query', savedQuery: { ...savedQuery,
                revision: viewRevision },
                contentDigest: computeSavedDatabaseQueryContentDigestV1({ connectionRef, sql, parameters: [] }),
                engine: 'postgresql', credentialResourceId: resourceId, credentialRevision,
                definition: { statement: { sql, parameters: [] }, connectionRef, parameters: [] } }),
        });
        const workerId = randomUUID();
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const presentUserHeaders = async (accountId: string) => ({
            authorization: `Bearer ${await auth.createToken(accountId, undefined, {
                signIn: 'new', kind: 'account', authority: 'present_user',
            })}`,
        });
        const headers = await presentUserHeaders(account.id);
        const tick = async () => {
            const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
            expect(trigger.nextRunAt).not.toBeNull();
            vi.setSystemTime(new Date(trigger.nextRunAt!.getTime() + 1));
            await runAutomationScheduleWorkerPass({ now: new Date() });
            const claim = await claimNextCloudAutomationRun({ workerId });
            expect(claim).toMatchObject({ automationId, dataViewId: id });
            const { runId, attempt } = claim!;
            const worker = { runId, attempt, workerId };
            expect(await startCloudAutomationRun(worker)).toBe(true);
            // Settle a fixture result at the external effect boundary.
            const ciphertext = sealHostedDataViewRunProjection({ accountId: account.id, viewId: id }, {
                sourceKind: 'database_query', projection: { rows: [{}] },
            });
            expect(await settleCloudAutomationRun({ ...worker, outcome: { kind: 'succeeded' },
                projection: { ciphertext, rowCount: 1 } })).toBe(true);
            return claim!;
        };
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            await withAuthenticatedTestApp(app => {
                registerHostedDataViewRoutes(app);
                registerAutomationV3Routes(app);
                registerWorkflowRunStorageRoutes(app);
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
                const listRuns = (request: WorkflowRunListRequestV1, caller = headers) => app.inject({
                    method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers: caller,
                    payload: { operation: 'list', request, pageByteLimit: 32768 },
                });
                const history = { triggerId, includeTriggerDispositions: true } as const;
                const beforeDue = await listRuns(history);
                expect(beforeDue.statusCode).toBe(200);
                expect(beforeDue.json().runs).toEqual([]);

                const first = await tick();
                expect(first).toMatchObject({ dataViewRevision: 1 });
                const lists = await Promise.all([listRuns({}), listRuns(history), listRuns({ runId: first.runId })]);
                for (const list of lists) {
                    expect.soft(list.statusCode).toBe(200);
                    expect.soft(list.json()).toMatchObject({
                        runs: [expect.objectContaining({ id: first.runId, state: 'succeeded',
                            origin: expect.objectContaining({ kind: 'automation', automationId }),
                            ownerAccountId: account.id, visibleTeamId: null, machineId: null, workflowCustodyState: null })],
                    });
                    const page = list.json();
                    expect.soft(page.acceptedEnvelopesByRunId).toEqual({});
                    expect.soft(page.keyCensusByRunId).toEqual({});
                    expect.soft(page.rootProgressByRunId).toEqual({});
                }

                const actions = createWorkflowAccountRunActionOwner({
                    resolveAccountId: async () => account.id,
                    storage: { execute: async operation => {
                        if (operation.operation !== 'list') throw new Error('Expected Workflow Run list storage');
                        const response = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                            headers, payload: operation });
                        expect(response.statusCode).toBe(200);
                        return response.json();
                    } },
                    definitions: { get: async () => { throw new Error('View History has no Workflow definition'); } },
                    resolveEncryption: async () => { throw new Error('View History has no private Workflow content'); },
                    resolveRunReportPolicy: async () => ({ preset: 'important' }),
                    normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
                    randomBytes: () => { throw new Error('View History does not prepare keys'); },
                });
                const actionHistory = WorkflowRunListResultV1Schema.parse(await actions.execute({
                    actionId: 'workflow.run.list', input: history, context: {},
                }));
                expect.soft(actionHistory.runs).toMatchObject([{ id: first.runId, state: 'succeeded',
                    origin: { kind: 'automation', automationId }, machineId: null, workflowCustodyState: null }]);
                expect.soft(actionHistory.metadataByRunId).toEqual({});

                const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
                const team = await db.team.create({ data: { name: 'View editors' } });
                await db.teamMembership.create({ data: { teamId: team.id, accountId: editor.id, role: 'member' } });
                await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id,
                    teamId: team.id, accessLevel: 'edit', createdByAccountId: account.id } });
                const editorList = await listRuns({ runId: first.runId }, await presentUserHeaders(editor.id));
                expect.soft(editorList.statusCode).toBe(200);
                expect.soft(editorList.json().runs).toEqual([]);
                expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: editor.id, artifactId: artifact.id,
                    body: { expectedVersion: 1, bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                        value: 'edited query',
                    })) } }))).toMatchObject({ ok: true });
                expect(await db.dataView.findUnique({ where: { id }, select: { revision: true, invalidatedAt: true } }))
                    .toEqual({ revision: 1, invalidatedAt: expect.any(Date) });
                const lastGood = await app.inject({ method: 'GET', headers,
                    url: `/v3/data-views/hosted/runs/${first.runId}/result` });
                expect.soft(lastGood.statusCode, lastGood.body).toBe(200);
                expect.soft(lastGood.json()).toMatchObject({ ok: true, runId: first.runId, viewId: id,
                    viewRevision: 1, rowCount: 1, projection: { rows: [{}] } });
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
                const revision = 3;
                const renewed = await publish(publishBody(revision, 1, 'select 2'));
                expect(renewed.statusCode, renewed.body).toBe(200);
                const pin = renewed.json();
                expect(pin).toEqual({ ok: true, id, revision });
                // A renewal that stops here, or one for another schedule, leaves this Run's way back to its View.
                const halfway = await app.inject({ method: 'GET', headers,
                    url: `/v3/automations/${automationId}/runs/${refused!.id}` });
                expect(halfway.json()).toMatchObject({ hostedDataViewArtifactId: artifact.id });
                const automation = await db.automation.findUniqueOrThrow({ where: { id: automationId }, include: { triggers: true } });
                const rearmed = await app.inject({ method: 'PUT', url: `/v3/automations/${automationId}`, headers, payload: {
                    expectedTemplateVersion: automation.templateVersion, name: automation.name,
                    description: automation.description, enabled: automation.enabled,
                    cloudDataView: { dataViewId: pin.id, revision: pin.revision }, assignments: [], removedTriggers: [],
                    triggers: [{ kind: 'existing', triggerId, expectedRevision: automation.triggers[0]!.revision }],
                } });
                expect(rearmed.statusCode, rearmed.body).toBe(200);
                expect(await tick()).toMatchObject({ dataViewRevision: revision });
                // Another schedule of the View joins the same version, and both keep running.
                const joined = await publish(publishBody(revision, 1, 'select 2'));
                expect(joined.json()).toEqual(pin);
                const otherAutomationId = randomUUID();
                const other = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                    automationId: otherAutomationId, name: title, enabled: true, cloudDataView: { dataViewId: id, revision },
                    observationOnly: { kind: 'observationOnly', templateVersion: 1 }, assignments: [],
                    triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'interval', everyMs: interval, scheduleExpr: null, timezone: null } } }],
                } });
                expect(other.statusCode, other.body).toBe(200);
                expect(await tick()).toMatchObject({ dataViewRevision: revision });
                const otherTrigger = await db.automationTrigger.findFirstOrThrow({ where: { automationId: otherAutomationId } });
                vi.setSystemTime(new Date(otherTrigger.nextRunAt!.getTime() + 1));
                await runAutomationScheduleWorkerPass({ now: new Date() });
                expect(await claimNextCloudAutomationRun({ workerId })).toMatchObject({
                    automationId: otherAutomationId, dataViewRevision: revision });
                expect(await db.automationRun.findUnique({ where: { id: first.runId } }))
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
        const requestFor = async (accountId: string): Promise<AutomationCurrentDefinitionInput> => {
            const siteId = randomUUID();
            await createHostedGrowthStore(accountId).createPlacement(siteId, { kind: 'cloud' });
            return {
                automationId: randomUUID(), name: 'Cloud Social post', enabled: true, assignments: [],
                cloudGrowth: { siteId, teamId: null, jobKind: 'social_publish',
                    scheduledPostId: randomUUID(), mediaHandoffs: [] },
                executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1, triggerEvidence: null,
                    workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                        executionTarget: { kind: 'detached_run' }, inlineDefinition: WorkflowDefinitionV1Schema.parse({
                            version: 1, blocks: [{ kind: 'action', id: 'notice',
                                actionId: 'notifications.notify_me', input: {
                                    message: { kind: 'literal', value: 'Social post' },
                                } }],
                        }) } } }),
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
        const socialPost = proRequest.cloudGrowth;
        if (socialPost?.jobKind !== 'social_publish') throw new Error('Expected the Social post');
        await expect(inTx(tx => createAutomationInTx(tx, { accountId: pro.id,
            input: { ...proRequest, cloudGrowth: { ...socialPost, teamId: randomUUID() } } })))
            .rejects.toThrow('Selected Team is unavailable');
        await expect(inTx(tx => createAutomationInTx(tx, { accountId: pro.id, input: proRequest })))
            .resolves.toMatchObject({ accountId: pro.id });
    });

    it.each(['home', 'private_broker'] as const)('creates a %s Cloud GSC interval without a Machine and resumes private custody after pause', async issuer => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const siteId = randomUUID();
        const isPrivate = issuer === 'private_broker';
        const credential = isPrivate ? { broker: { brokerId: 'broker', permission: {
            permissionId: randomUUID(), permissionDigest: 'A'.repeat(43),
        } } } : { secret: { resourceId: randomUUID(), revision: 1 } };
        const cloudGrowth = { siteId, jobKind: 'gsc_sync', gscProperty: 'sc-domain:example.com',
            connectedAccountId: 'gsc-one', ...credential } as const;
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const schedule = { kind: 'interval', scheduleExpr: null, timezone: null, everyMs: 86_400_000 } as const;
        const startsAt = Date.now() + schedule.everyMs;
        await createHostedGrowthStore(account.id).createPlacement(siteId, { kind: 'cloud' });
        const created = await inTx(tx => createAutomationInTx(tx, { accountId: account.id, input: {
            automationId: randomUUID(), name: 'Search Console daily', enabled: true, assignments: [],
            cloudGrowth,
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                    executionTarget: { kind: 'detached_run' }, inlineDefinition: WorkflowDefinitionV1Schema.parse({
                        version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me', input: {
                            message: { kind: 'literal', value: 'Search Console' },
                        } }],
                    }) } } }),
            triggers: [{ triggerId, ...(isPrivate ? { intervalStartsAt: startsAt } : {}),
                trigger: { kind: 'schedule', enabled: true, schedule } }],
        } }));
        expect(await db.automation.findUniqueOrThrow({ where: { id: created.id }, select: {
            cloudGrowthTarget: true, assignments: { select: { machineId: true } },
        } })).toMatchObject({ cloudGrowthTarget: { siteId, ...credential }, assignments: [] });
        if (!isPrivate) return;

        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const url = `/v3/automations/${created.id}`;
            const headers = { 'x-test-user-id': account.id };
            const read = await app.inject({ method: 'GET', url, headers });
            expect(read.statusCode, read.body).toBe(200);
            const active = AutomationDefinitionDetailSchema.parse(read.json());
            const reconcile = { name: active.name, description: active.description, assignments: [], removedTriggers: [] };
            const pausedResponse = await app.inject({ method: 'PUT', url, headers, payload: {
                ...reconcile, expectedTemplateVersion: active.templateVersion, enabled: false,
                triggers: [{ kind: 'existing', triggerId, expectedRevision: active.triggers[0]!.revision, enabled: false }],
            } });
            expect(pausedResponse.statusCode, pausedResponse.body).toBe(200);
            const paused = AutomationDefinitionDetailSchema.parse(pausedResponse.json());
            expect(paused).toMatchObject({ enabled: false, cloudGscSchedule: { siteId, issuer },
                triggers: [{ id: triggerId, enabled: false }] });
            const resumedAt = startsAt + schedule.everyMs;
            const resume = (target: object) => app.inject({ method: 'PUT', url, headers, payload: {
                ...reconcile, expectedTemplateVersion: paused.templateVersion, enabled: true, cloudGrowth: target,
                triggers: [{ kind: 'existing', triggerId, expectedRevision: paused.triggers[0]!.revision,
                    enabled: true, intervalStartsAt: resumedAt, trigger: { kind: 'schedule', advanceRevision: true, schedule } }],
            } });
            // The retired form names a private account without the person's signed permission.
            const { broker: _broker, ...unsigned } = { broker: undefined, ...cloudGrowth };
            const retired = await resume({ ...unsigned,
                secret: { issuer: 'private_broker', resourceId: 'broker:test-gsc', revision: 1 } });
            expect(retired.statusCode, retired.body).toBe(400);
            const resumeResponse = await resume(cloudGrowth);
            expect(resumeResponse.statusCode, resumeResponse.body).toBe(200);
            const resumed = AutomationDefinitionDetailSchema.parse(resumeResponse.json());
            expect(resumed).toMatchObject({ id: created.id, enabled: true, cloudGscSchedule: { siteId, issuer },
                triggers: [{ id: triggerId, enabled: true, revision: paused.triggers[0]!.revision + 1 }] });
            expect(await db.automationTrigger.findUnique({ where: { id: triggerId } }))
                .toMatchObject({ nextRunAt: new Date(resumedAt) });
        });
    });

    it('runs an admitted Cloud GSC occurrence with its own target after the schedule is changed and paused', async () => {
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
        }, include: { triggers: true } });
        await runAutomationScheduleWorkerPass({ now: new Date() });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
        const [trigger] = automation.triggers;
        await reconcileAutomationDefinition({ accountId: account.id, automationId: automation.id, input: {
            expectedTemplateVersion: 1, name: automation.name, description: null, enabled: false, assignments: [],
            cloudGrowth: { ...target, jobKind: 'gsc_sync', gscProperty: 'sc-domain:changed.example' },
            triggers: [{ kind: 'existing', triggerId: AutomationTriggerIdSchema.parse(trigger!.id),
                expectedRevision: trigger!.revision,
                trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: due.getTime() } } }],
            removedTriggers: [],
        } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() }))
            .toMatchObject({ runId: run.id, siteId, gscTarget: { gscProperty: 'sc-domain:example.com' } });
        await runAutomationScheduleWorkerPass({ now: new Date() });
        expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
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
            const initial = await read();
            const initialTrigger = initial.triggers[0]!;
            const retained = { expectedTemplateVersion: initial.templateVersion, name: initial.name,
                description: initial.description, enabled: initial.enabled, assignments: [],
                triggers: [{ kind: 'existing', triggerId: initialTrigger.id, expectedRevision: initialTrigger.revision }],
                removedTriggers: [] };
            const refusedEdit = await app.inject({ method: 'PUT', url: `/v3/automations/${automation.id}`, headers,
                payload: { ...retained, triggers: [{ ...retained.triggers[0], trigger: {
                    kind: 'schedule', schedule: { kind: 'once', scheduledAt: now.getTime() + 60_000 },
                } }] } });
            expect(refusedEdit.statusCode, refusedEdit.body).toBe(400);
            expect(refusedEdit.json()).toEqual({ error: 'Cloud target replacement is required' });
            expect(await read()).toMatchObject({ templateVersion: initial.templateVersion, triggers: initial.triggers });
            const unchanged = await app.inject({ method: 'PUT', url: `/v3/automations/${automation.id}`, headers, payload: retained });
            expect(unchanged.statusCode, unchanged.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.parse(unchanged.json())).toMatchObject({
                executionPlacement: 'cloud', assignments: [], enabled: true, triggers: initial.triggers,
            });
            expect(await read()).toMatchObject({ executionPlacement: 'cloud', assignments: [], triggers: initial.triggers });
            const listed = WorkflowTriggerListResultV1Schema.parse(await actions.list({ automationId: automation.id }));
            expect(listed.sets).toHaveLength(1);
            expect(listed.sets[0]).toMatchObject({ executionPlacement: 'cloud', placements: [] });
            expect(listed.sets[0]!.project).toBeUndefined();
            const updated = WorkflowTriggerWriteResultV1Schema.parse(await actions.update({ automationId: automation.id,
                expectedRevision: listed.sets[0]!.revision, patch: { enabled: false } }));
            expect(updated.set).toMatchObject({ executionPlacement: 'cloud', enabled: false });
            const reopened = WorkflowTriggerListResultV1Schema.parse(await actions.list({ automationId: automation.id }));
            expect(reopened.sets[0]).toMatchObject({ executionPlacement: 'cloud', placements: [], enabled: false });
            expect(reopened.sets[0]!.triggers).toEqual(updated.set.triggers);
            expect(await read()).toMatchObject({ executionPlacement: 'cloud', assignments: [] });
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
            accountId: account.id, linkedAccountId: account.id, automationId: automation.id, cloudJobKind: 'data_view_run',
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
        const projection = { totalEvents: 42, uniqueActors: null, buckets: [] };
        const projectionCiphertext = sealHostedDataViewRunProjection({ accountId: account.id, viewId: view.id },
            { sourceKind: 'analytics_view', projection });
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
            const mcpRead = async (token: string) => {
                const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
                    headers: { authorization: `Bearer ${token}` },
                    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                        name: 'data_views_hosted_result_read', arguments: { runId: run.id },
                    } },
                }));
                expect(response.statusCode, response.body).toBe(200);
                const { result } = readRemoteMcpTestResponse(response) as {
                    result: { isError?: boolean; content: Array<{ text: string }> } };
                return { isError: result.isError ?? false, value: JSON.parse(result.content[0]!.text) as unknown };
            };
            for (const token of [full, scoped]) {
                const direct = await read(token);
                expect(direct.statusCode, direct.body).toBe(200);
                expect(direct.json().projection).toEqual(projection);
                const tool = await mcpRead(token);
                expect(tool.value).toMatchObject({ ok: true, projection });
            }
            const refusedScope = await read(unrelated);
            expect(refusedScope.statusCode).toBe(403);
            expect(refusedScope.json()).toMatchObject({ error: 'credential_scope_denied' });
            expect(await mcpRead(unrelated)).toMatchObject({ isError: true, value: { errorCode: 'credential_scope_denied' } });
            expect(await mcpRead(stranger)).toMatchObject({ isError: true, value: { errorCode: 'data_view_result_not_found' } });
            const present = await auth.createToken(account.id, undefined, {
                signIn: 'new', kind: 'account', authority: 'present_user',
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
                accountId, linkedAccountId: accountId, automationId: automation.id, cloudJobKind: 'data_view_run',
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
            accountId: account.id, linkedAccountId: account.id, automationId: automation.id, cloudJobKind: 'data_view_run',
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
                accountId: account.id, linkedAccountId: account.id, automationId: automation.id, cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
                triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: trigger.revision,
                causeOccurredAt: now, causeScheduledFor: new Date(now.getTime() - 1_000),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: now.getTime() - 1_000 } }),
                scheduledAt: new Date(now.getTime() - 1_000), dueAt: new Date(now.getTime() - 1_000),
            } });
            return { artifact, run, accountId: account.id };
        };

        const renamed = await createRun();
        expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: renamed.accountId,
            artifactId: renamed.artifact.id, header: {
                bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'data-view.v1', title: 'Renamed' })),
                expectedVersion: 1 } }))).toMatchObject({ ok: true });
        expect((await claimNextCloudAutomationRun({ workerId: randomUUID() }))?.runId).toBe(renamed.run.id);

        const edited = await createRun();
        expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: edited.accountId,
            artifactId: edited.artifact.id, body: {
                bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'Edited query' })),
                expectedVersion: 1 } }))).toMatchObject({ ok: true });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: edited.run.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });

        const deleted = await createRun();
        const completed = await db.automationRun.create({ data: {
            accountId: deleted.run.accountId, linkedAccountId: deleted.run.accountId, automationId: deleted.run.automationId,
            cloudJobKind: 'data_view_run', cloudDataViewId: deleted.run.cloudDataViewId,
            cloudDataViewRevision: deleted.run.cloudDataViewRevision,
            triggerId: deleted.run.triggerId, causeKind: 'trigger', causeTriggerKind: 'schedule',
            causeTriggerRevision: deleted.run.causeTriggerRevision, causeOccurredAt: now, causeScheduledFor: now,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: deleted.run.triggerId!,
                evidence: { v: 1, kind: 'schedule', scheduledFor: now.getTime() } }),
            scheduledAt: now, dueAt: now, state: 'succeeded',
            dataViewResultCiphertext: Buffer.from('retained-projection'), dataViewResultRowCount: 1,
        } });
        expect(await deleteArtifact({ actorUserId: deleted.accountId,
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
                const response = await remove(withdrawn.accountId);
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
        expect(await deleteArtifact({ actorUserId: running.accountId,
            artifactId: running.artifact.id })).toMatchObject({ ok: true });
        expect(await settleCloudAutomationRun({ runId: running.run.id, workerId, attempt: claim!.attempt,
            outcome: { kind: 'succeeded' }, projection: { ciphertext: Buffer.from('late-projection'), rowCount: 1 } })).toBe(true);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: running.run.id }, select: {
            state: true, dataViewResultCiphertext: true,
        } })).toEqual({ state: 'succeeded', dataViewResultCiphertext: null });
    });

    it('closes a Social run as uncertain and releases quota when the worker dies without a checkpoint', async () => {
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
        const receipt = { runId: claim.runId, requesterAccountId: claim.requesterAccountId, workerId, attempt: claim.attempt,
            publication: { ...publication, historyError: { code: 'social_storage_unavailable' } },
        };
        let runChecks = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'AutomationRun') runChecks++;
        } });
        expect(await retainCloudSocialPublicationReceipt(receipt).finally(stop)).toBe(true);
        expect(runChecks).toBe(1);
        const sibling = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const foreignReceipt = { ...receipt, requesterAccountId: sibling.id };
        expect(await retainCloudSocialPublicationReceipt(foreignReceipt)).toBe(false);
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
                container: { id: 'video-1', createdAt: now.getTime(), finalizing: true } } }, 1)).toMatchObject({ ok: true });
        await db.automationRun.update({ where: { id: claim!.runId },
            data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        const recoveryWorker = randomUUID();
        const recovered = await claimNextCloudAutomationRun({ workerId: recoveryWorker });
        expect(recovered).toMatchObject({ runId: claim.runId, scheduledPostId, attempt: 2, recoveryOnly: true });
        expect(await startCloudAutomationRun({ runId: claim.runId, workerId, attempt: 1 })).toBe(false);
        expect(await startCloudAutomationRun({ runId: claim.runId, workerId: recoveryWorker, attempt: 2 })).toBe(true);
        if (recovered?.jobKind !== 'social_publish') throw new Error('Expected recovered Social claim');
        const url = 'https://www.facebook.com/watch/?v=video-1';
        const provider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
            published: true, status: { video_status: 'ready' }, permalink_url: url,
        }));
        try {
            const { signal } = new AbortController();
            const publication = { status: 'published', posts: [{ id: 'video-1', url }] };
            expect(await executeClaimedScheduledSocial({
                claim: recovered, env: {}, signal, occurrenceSignal: signal,
                issueGrowthMediaDeliveryGrant: async () => null,
                acquireMediaBody: async () => null,
                acquireGrant: async () => JSON.stringify({
                    token: 'fixture-token', identity: { id: 'pub-1', handle: 'publisher', displayName: 'Publisher' },
                }),
            })).toMatchObject(publication);
            expect(provider).toHaveBeenCalledExactlyOnceWith(
                expect.stringMatching(/^https:\/\/graph\.facebook\.com\/[^/]+\/video-1\?/),
                expect.objectContaining({ method: 'GET' }),
            );
            expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).toMatchObject(publication);
        } finally {
            provider.mockRestore();
        }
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

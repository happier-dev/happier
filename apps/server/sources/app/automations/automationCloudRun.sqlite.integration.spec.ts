import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol';

import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { deleteArtifact, updateArtifactTx } from '@/app/artifacts/artifactWriteService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { CLOUD_AUTOMATION_LEASE_MS, claimNextCloudAutomationRun, heartbeatCloudAutomationRun, startCloudAutomationRun,
    settleCloudAutomationRun } from './automationCloudClaimService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsResponseSchema,
    createWorkflowTriggerActions, WorkflowDefinitionV1Schema } from '@happier-dev/protocol';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { createAutomationInTx, reconcileAutomationDefinition } from './automationCrudService';

describe('Cloud Automation occurrence', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-automation-',
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' }, initEncrypt: true });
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
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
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
            cloudGscTarget: true, assignments: { select: { machineId: true } },
        } })).toMatchObject({ cloudGscTarget: { siteId, secret }, assignments: [] });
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
            cloudSiteId: siteId, cloudJobKind: 'gsc_sync', cloudGscTarget: target,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        await runAutomationScheduleWorkerPass({ now: new Date() });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id },
            select: { id: true, cloudGscTarget: true } });
        expect(run.cloudGscTarget).toMatchObject(target);
        await db.automation.update({ where: { id: automation.id }, data: {
            cloudGscTarget: { ...target, secret: { ...target.secret, revision: 2 } },
        } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'cloud_occurrence_superseded' });
    });
    async function createViewArtifact(accountId: string, bodyVersion: number) {
        return db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture',
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), bodyVersion } });
    }

    it('disables a queued Cloud Social occurrence through the partial Workflow update without losing its target', async () => {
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
        expect(await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { state: true } }))
            .toEqual({ state: 'failed' });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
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
        const projectionCiphertext = Buffer.from('sealed-bounded-projection');
        expect(await settleCloudAutomationRun({ runId: run.id, workerId, attempt: claim!.attempt,
            outcome: { kind: 'succeeded' }, projection: { ciphertext: projectionCiphertext, rowCount: 1 } })).toBe(true);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: {
            state: true, dataViewResultCiphertext: true, dataViewResultRowCount: true,
        } })).toEqual({ state: 'succeeded', dataViewResultCiphertext: new Uint8Array(projectionCiphertext), dataViewResultRowCount: 1 });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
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
        expect(await deleteArtifact({ actorUserId: deleted.artifact.accountId,
            artifactId: deleted.artifact.id })).toMatchObject({ ok: true });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: deleted.run.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });
    });

    it('never retries a Social provider effect after the running lease expires', async () => {
        const now = new Date();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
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
        await db.automationRun.update({ where: { id: claim!.runId },
            data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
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
        expect(await startCloudAutomationRun({ runId: claim!.runId, workerId, attempt: claim!.attempt })).toBe(true);
        expect(await store.putScheduledSocialPost({ ...saved,
            outcome: { status: 'published', posts: [], publishedAt: Date.now() } }, 1)).toMatchObject({ ok: true });
        await db.automationRun.update({ where: { id: claim!.runId },
            data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim!.runId },
            select: { state: true, errorCode: true, attempt: true } }))
            .toEqual({ state: 'succeeded', errorCode: null, attempt: 1 });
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
        if (claim?.jobKind !== 'social_publish') throw new Error('Expected Social claim');
        expect(claim.scheduledPostId).toBe(scheduledPostId);
        expect(await startCloudAutomationRun({ runId: claim!.runId, workerId, attempt: claim!.attempt })).toBe(true);
        expect(await store.putScheduledSocialPost({ ...saved,
            outcome: { status: 'outcome_unknown', code: 'publish_in_progress', container: { id: 'video-1', createdAt: now.getTime() } } }, 1)).toMatchObject({ ok: true });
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
                : { cloudGscTarget: { siteId, jobKind, gscProperty: 'sc-domain:example.com',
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

    it('atomically invalidates a claimed occurrence when the Cloud schedule and target are edited', async () => {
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
            .toEqual({ state: 'failed', cloudScheduledPostId: firstPostId });
        expect(await startCloudAutomationRun({ runId: claim!.runId, workerId, attempt: claim!.attempt })).toBe(false);
        expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id },
            select: { cloudScheduledPostId: true } })).toEqual({ cloudScheduledPostId: nextPostId });
    });
});

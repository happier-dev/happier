import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { CLOUD_AUTOMATION_LEASE_MS, claimNextCloudAutomationRun, heartbeatCloudAutomationRun, startCloudAutomationRun,
    settleCloudAutomationRun } from './automationCloudClaimService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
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
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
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
        expect(claim?.scheduledPostId).toBe(scheduledPostId);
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
        expect(claim?.scheduledPostId).toBe(scheduledPostId);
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
        expect(claim?.scheduledPostId).toBe(firstPostId);
        const nextScheduledAt = Date.now() + 60_000;
        const trigger = automation.triggers[0]!;
        await reconcileAutomationDefinition({ accountId: account.id, automationId: automation.id, input: {
            expectedTemplateVersion: 1, name: automation.name, description: null, enabled: true,
            assignments: [], cloudGrowth: { siteId, jobKind: 'social_publish', teamId: null,
                scheduledPostId: nextPostId, mediaHandoffs: [] },
            triggers: [{ kind: 'existing', triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                expectedRevision: trigger.revision, trigger: { kind: 'schedule', enabled: true,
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

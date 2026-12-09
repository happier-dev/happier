import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { createAutomation, getAutomation, reconcileAutomationDefinition } from './automationCrudService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { AutomationValidationError } from './automationValidation';

describe('hosted Data View Automation definition', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-view-definition-',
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
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => { await harness.close(); });

    it('requires at least fifteen minutes between hosted interval runs on create and reconciliation', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const view = await db.dataView.create({ data: {
            accountId: owner.id, viewArtifactId: randomUUID(), sourceKind: 'analytics_view',
            sourceRef: { kind: 'analytics_view', id: 'checkout' }, revision: 1,
            hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const interval = (everyMs: number) => ({ kind: 'schedule' as const, enabled: true,
            schedule: { kind: 'interval' as const, scheduleExpr: null, everyMs, timezone: null } });
        const input = AutomationDefinitionCreateRequestSchema.parse({
            automationId: randomUUID(), name: 'Hosted interval', enabled: true,
            executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Summarize' }),
            cloudDataView: { dataViewId: view.id, revision: 1 }, assignments: [],
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: interval(15 * 60_000) }],
        });
        await expect(createAutomation({ accountId: owner.id, input: { ...input, automationId: randomUUID(),
            triggers: [{ ...input.triggers[0]!, trigger: interval(14 * 60_000) }] } }))
            .rejects.toBeInstanceOf(AutomationValidationError);
        const created = await createAutomation({ accountId: owner.id, input });
        const trigger = created.triggers[0]!;
        const reconcile = (everyMs: number) => reconcileAutomationDefinition({ accountId: owner.id,
            automationId: created.id, input: { expectedTemplateVersion: created.templateVersion,
                name: created.name, description: created.description, enabled: true,
                cloudDataView: { dataViewId: view.id, revision: 1 }, assignments: [], removedTriggers: [],
                triggers: [{ kind: 'existing' as const, triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                    expectedRevision: trigger.revision, trigger: interval(everyMs) }],
            } });
        await expect(reconcile(14 * 60_000)).rejects.toBeInstanceOf(AutomationValidationError);
        expect((await reconcile(15 * 60_000))?.cloudDataViewId).toBe(view.id);
    });

    it('admits fifteen-minute hosted cron and refuses shorter cron on create and reconciliation', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const view = await db.dataView.create({ data: {
            accountId: owner.id, viewArtifactId: randomUUID(), sourceKind: 'analytics_view',
            sourceRef: { kind: 'analytics_view', id: 'checkout' }, revision: 1,
            hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const cron = (scheduleExpr: string, timezone: string | null = null) => ({ kind: 'schedule' as const, enabled: true,
            schedule: { kind: 'cron' as const, scheduleExpr, everyMs: null, timezone } });
        const input = AutomationDefinitionCreateRequestSchema.parse({
            automationId: randomUUID(), name: 'Hosted cron', enabled: true,
            executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Summarize' }),
            cloudDataView: { dataViewId: view.id, revision: 1 }, assignments: [],
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: cron('*/15 * * * *') }],
        });
        await expect(createAutomation({ accountId: owner.id, input: { ...input, automationId: randomUUID(),
            triggers: [{ ...input.triggers[0]!, trigger: cron('*/14 * * * *') }] } }))
            .rejects.toBeInstanceOf(AutomationValidationError);
        await expect(createAutomation({ accountId: owner.id, input: { ...input, automationId: randomUUID(),
            triggers: [{ ...input.triggers[0]!, trigger: cron('0,59 * * * *') }] } }))
            .rejects.toBeInstanceOf(AutomationValidationError);
        await expect(createAutomation({ accountId: owner.id, input: { ...input, automationId: randomUUID(),
            triggers: [{ ...input.triggers[0]!, trigger: cron('0,1 */15 * * * *') }] } }))
            .rejects.toBeInstanceOf(AutomationValidationError);
        await expect(createAutomation({ accountId: owner.id, input: { ...input, automationId: randomUUID(),
            triggers: [{ ...input.triggers[0]!, trigger: cron('*/15 * * * *', 'Europe/Amsterdam') }] } }))
            .rejects.toBeInstanceOf(AutomationValidationError);
        const utc = await createAutomation({ accountId: owner.id, input: { ...input, automationId: randomUUID(),
            triggers: [{ ...input.triggers[0]!, triggerId: AutomationTriggerIdSchema.parse(randomUUID()),
                trigger: cron('*/15 * * * *', 'UTC') }] } });
        expect(utc.cloudDataViewId).toBe(view.id);
        const created = await createAutomation({ accountId: owner.id, input });
        const trigger = created.triggers[0]!;
        const reconcile = (scheduleExpr: string) => reconcileAutomationDefinition({ accountId: owner.id,
            automationId: created.id, input: { expectedTemplateVersion: created.templateVersion,
                name: created.name, description: created.description, enabled: true,
                cloudDataView: { dataViewId: view.id, revision: 1 }, assignments: [], removedTriggers: [],
                triggers: [{ kind: 'existing' as const, triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                    expectedRevision: trigger.revision, trigger: cron(scheduleExpr) }],
            } });
        await expect(reconcile('*/14 * * * *')).rejects.toBeInstanceOf(AutomationValidationError);
        expect((await reconcile('*/15 * * * *'))?.cloudDataViewId).toBe(view.id);
    });

    it('pins a current consented view for its Account and rejects a stale or cross-Account target', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const view = await db.dataView.create({ data: {
            accountId: owner.id, viewArtifactId: randomUUID(),
            sourceKind: 'analytics_view', sourceRef: { kind: 'analytics_view', id: 'checkout' },
            revision: 3, hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const input = AutomationDefinitionCreateRequestSchema.parse({
            automationId: randomUUID(), name: 'Checkout digest', enabled: true,
            executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Summarize' }),
            cloudDataView: { dataViewId: view.id, revision: 3 }, assignments: [],
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: {
                kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 1_000_000 },
            } }],
        });

        await expect(createAutomation({ accountId: outsider.id, input })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(createAutomation({ accountId: owner.id, input: { ...input,
            cloudDataView: { dataViewId: view.id, revision: 2 } } })).rejects.toBeInstanceOf(AutomationValidationError);
        const { executionRecipe: _recipe, ...sourceSchedule } = input;
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': owner.id }, payload: {
                    ...sourceSchedule, observationOnly: { kind: 'observationOnly', templateVersion: 1 },
                } });
            expect(response.statusCode, response.body).toBe(200);
        });
        const created = (await getAutomation({ accountId: owner.id, automationId: input.automationId }))!;
        expect(created).toMatchObject({
            cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: 3, workflowDefinitionId: null,
            assignments: [], triggers: [{ kind: 'schedule' }],
        });
        const due = new Date(Date.now() + 1_100_000);
        await runAutomationScheduleWorkerPass({ now: due });
        expect(await db.automationRun.count({ where: { automationId: created.id, state: 'queued' } })).toBe(1);
        await db.dataView.update({ where: { id: view.id }, data: { revision: 4 } });
        await expect(reconcileAutomationDefinition({ accountId: owner.id, automationId: created.id,
            input: { expectedTemplateVersion: created.templateVersion, name: created.name, description: created.description,
                enabled: true, cloudDataView: { dataViewId: view.id, revision: 3 }, assignments: [],
                triggers: created.triggers.map(trigger => ({ kind: 'existing' as const,
                    triggerId: AutomationTriggerIdSchema.parse(trigger.id), expectedRevision: trigger.revision })),
                removedTriggers: [],
            } })).rejects.toBeInstanceOf(AutomationValidationError);
        const reconciled = await reconcileAutomationDefinition({ accountId: owner.id, automationId: created.id,
            input: { expectedTemplateVersion: created.templateVersion, name: created.name, description: created.description,
                enabled: true, cloudDataView: { dataViewId: view.id, revision: 4 }, assignments: [],
                triggers: created.triggers.map(trigger => ({ kind: 'existing' as const,
                    triggerId: AutomationTriggerIdSchema.parse(trigger.id), expectedRevision: trigger.revision })),
                removedTriggers: [],
            } });
        expect(reconciled).toMatchObject({ cloudDataViewId: view.id, cloudDataViewRevision: 4 });
        expect(await db.automationRun.findFirstOrThrow({ where: { automationId: created.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'cloud_occurrence_superseded' });
        await db.dataView.update({ where: { id: view.id }, data: { invalidatedAt: new Date() } });
        await expect(createAutomation({ accountId: owner.id, input: { ...input,
            automationId: randomUUID() } })).rejects.toBeInstanceOf(AutomationValidationError);
    });
});

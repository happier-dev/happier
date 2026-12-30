import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { createCliActionExecutor } from '../../../../cli/scripts/testkit/actionExecutor';
import { createAutomation, getAutomation, reconcileAutomationDefinition } from './automationCrudService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { AutomationValidationError } from './automationValidation';

describe('hosted Data View Automation definition', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-view-definition-',
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' }, initAuth: true, initEncrypt: true });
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

    it('creates and renews a consented View schedule through the signed Account CLI Actions', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const view = await db.dataView.create({ data: {
            accountId: owner.id, viewArtifactId: randomUUID(), sourceKind: 'analytics_view',
            sourceRef: { kind: 'analytics_view', id: 'checkout' }, revision: 1,
            hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const token = await auth.createToken(owner.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => {
            registerAutomationV3Routes(app);
            accountRoutes(app);
        }, async app => {
            const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
            const credentials = { token, encryption: null };
            const executor = createCliActionExecutor({ token, credentials, serverHttpBaseUrl, sessionId: 'cli-global',
                getCurrentSessionMetadata: () => ({}), mode: 'plain', ctx: null,
                resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
                    features: { features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {} } }),
            });
            const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true } as const;
            const addInput = {
                name: 'Checkout', observationOnly: { kind: 'observationOnly' },
                cloudDataView: { dataViewId: view.id, revision: 1 },
                trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 1_000_000 } },
            };
            const requestId = randomUUID();
            const create = () => executor.execute('workflow.trigger.add', addInput, { ...context, actionRequestId: requestId });
            const created = await create();
            expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
            if (!created.ok) throw new Error(created.errorCode);
            const { set, triggerId } = WorkflowTriggerWriteResultV1Schema.parse(created.result);
            const replay = await create();
            expect(replay, JSON.stringify(replay)).toMatchObject({ ok: true, result: { set: { automationId: set.automationId }, triggerId } });
            expect(await db.automation.count({ where: { accountId: owner.id } })).toBe(1);
            const read = () => getAutomation({ accountId: owner.id, automationId: set.automationId });
            expect(await read()).toMatchObject({
                name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1,
                cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: 1,
                assignments: [], triggers: [{ id: triggerId, kind: 'schedule' }],
            });
            expect(await db.automationRun.count({ where: { automationId: set.automationId } })).toBe(0);
            const list = await app.inject({ method: 'GET', url: '/v3/automations', headers: { authorization: `Bearer ${token}` } });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json()).toMatchObject({ automations: [{ id: set.automationId, hostedDataViewArtifactId: view.viewArtifactId }] });
            const selectArtifact = (hostedDataViewArtifactId: string) => app.inject({
                method: 'POST', url: '/v3/automations/query', headers: { authorization: `Bearer ${token}` },
                payload: { hostedDataViewArtifactId, limit: 1 },
            });
            const selected = await selectArtifact(view.viewArtifactId);
            expect(selected.statusCode, selected.body).toBe(200);
            expect(selected.json()).toMatchObject({
                automations: [{ id: set.automationId, hostedDataViewArtifactId: view.viewArtifactId }], nextCursor: null,
            });
            const unrelated = await selectArtifact(randomUUID());
            expect(unrelated.statusCode, unrelated.body).toBe(200);
            expect(unrelated.json()).toMatchObject({ automations: [], nextCursor: null });
            const exact = await executor.execute('workflow.trigger.list', { automationId: set.automationId }, context);
            expect(exact).toMatchObject({ ok: true, result: { sets: [{ automationId: set.automationId, hostedDataViewArtifactId: view.viewArtifactId }] } });

            await db.dataView.update({ where: { id: view.id }, data: { revision: 2 } });
            const update = (revision: number, expectedRevision = set.revision) => executor.execute('workflow.trigger.update', {
                automationId: set.automationId, expectedRevision,
                patch: { cloudDataView: { dataViewId: view.id, revision } },
            }, context);
            expect(await update(1)).toMatchObject({ ok: false, errorCode: 'workflow_http_error', details: { status: 400 } });
            const renewed = await update(2);
            expect(renewed, JSON.stringify(renewed)).toMatchObject({ ok: true });
            if (!renewed.ok) throw new Error(renewed.errorCode);
            const current = WorkflowTriggerWriteResultV1Schema.parse(renewed.result).set;
            expect(current.automationId).toBe(set.automationId);
            expect(await read()).toMatchObject({ cloudDataViewRevision: 2, triggers: [{ id: triggerId, kind: 'schedule' }] });
            expect(await update(2)).toMatchObject({ ok: false, errorCode: 'currentness_conflict', details: { revision: current.revision } });
        }, { authentication: 'real' });
    });

    it('sets and edits a Broker delivery schedule from the present Account sign-in', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const view = await db.dataView.create({ data: {
            accountId: owner.id, viewArtifactId: randomUUID(), sourceKind: 'broker_delivery',
            sourceRef: { kind: 'broker_delivery' }, revision: 1,
            hostedSourceCiphertext: new Uint8Array(), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const [agentToken, personToken] = await Promise.all([
            auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation' }),
            auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' }),
        ]);
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const automationId = randomUUID();
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const payload = {
                automationId, name: 'Checkout', enabled: true, assignments: [],
                cloudDataView: { dataViewId: view.id, revision: 1 },
                observationOnly: { kind: 'observationOnly', templateVersion: 1, brokerDelivery: {
                    brokerId: 'schedule-broker',
                    permission: { permissionId: randomUUID(), permissionDigest: Buffer.alloc(32, 0xaa).toString('base64url') },
                    input: { sealedOperand: { keyId: 'broker-key', ciphertext: 'YQ' } },
                } },
                triggers: [{ triggerId, trigger: {
                    kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null },
                } }],
            };
            const save = (credential: string) => app.inject({ method: 'POST', url: '/v3/automations',
                headers: { authorization: `Bearer ${credential}` }, payload });
            const refused = await save(agentToken);
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: 'present_user_required' });
            expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();

            const created = await save(personToken);
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json()).toMatchObject({ id: automationId, observationOnly: payload.observationOnly });
            const current = AutomationDefinitionDetailSchema.parse(created.json());
            const headers = { authorization: `Bearer ${personToken}` };
            const schedule = { kind: 'interval', everyMs: 1_800_000, scheduleExpr: null, timezone: null };
            const preview = await app.inject({ method: 'POST', url: '/v3/automations/query', headers, payload: { proposedSchedule: schedule } });
            expect(preview.statusCode, preview.body).toBe(200);
            const nextRunAt = preview.json().nextRunAt;
            const update = (intervalStartsAt: number) => app.inject({
                method: 'PUT', url: `/v3/automations/${automationId}`, headers, payload: {
                    expectedTemplateVersion: current.templateVersion,
                    name: payload.name, description: null, enabled: true, cloudDataView: payload.cloudDataView,
                    observationOnly: { ...payload.observationOnly, templateVersion: current.templateVersion + 1,
                        brokerDeliveryReview: 'YQ', brokerDelivery: { ...payload.observationOnly.brokerDelivery,
                            permission: { ...payload.observationOnly.brokerDelivery.permission, permissionId: randomUUID() } } },
                    assignments: [], removedTriggers: [],
                    triggers: [{ kind: 'existing', triggerId, expectedRevision: current.triggers[0]?.revision,
                        enabled: true, intervalStartsAt, trigger: { kind: 'schedule', schedule, advanceRevision: true } }],
                },
            });
            const refusedStart = await update(Date.now() - 1);
            expect(refusedStart.statusCode, refusedStart.body).toBe(400);
            const saved = await update(nextRunAt);
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toMatchObject({ id: automationId, triggers: [{ id: triggerId, nextRunAt, schedule }] });
            const superseded = await update(nextRunAt);
            expect(superseded.statusCode, superseded.body).toBe(409);
        }, { authentication: 'real' });
    });

    it('keeps the reviewed recurring start on Home create and re-enable', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const view = await db.dataView.create({ data: {
            accountId: owner.id, viewArtifactId: randomUUID(), sourceKind: 'analytics_view',
            sourceRef: { kind: 'analytics_view', id: 'checkout' }, revision: 1,
            hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            const automationId = randomUUID();
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const cloudDataView = { dataViewId: view.id, revision: 1 };
            const name = 'Checkout';
            const futureMinute = (new Date().getUTCMinutes() + 30) % 60;
            const schedule = { kind: 'cron', scheduleExpr: `${futureMinute} * * * *`, everyMs: null, timezone: 'UTC' };
            const preview = await app.inject({ method: 'POST', url: '/v3/automations/query', headers, payload: { proposedSchedule: schedule } });
            expect(preview.statusCode, preview.body).toBe(200);
            const first = preview.json().nextRunAt;
            expect(first).toBeGreaterThan(Date.now());
            expect(preview.json()).toEqual({ status: 'ready', nextRunAt: first });
            const upcoming = await app.inject({ method: 'POST', url: '/v3/automations/query?schedulePreviewV2=1',
                headers, payload: { proposedSchedule: schedule } });
            expect(upcoming.statusCode, upcoming.body).toBe(200);
            expect(upcoming.json()).toEqual({ status: 'ready', nextRunAt: first,
                nextRunAts: [first, first + 3_600_000, first + 7_200_000] });
            const create = (intervalStartsAt: number) => app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                automationId, name, enabled: true, observationOnly: { kind: 'observationOnly', templateVersion: 1 }, cloudDataView,
                assignments: [], triggers: [{ triggerId, intervalStartsAt, trigger: { kind: 'schedule', enabled: true, schedule } }],
            } });
            const offCadence = await create(first + 1);
            expect(offCadence.statusCode, offCadence.body).toBe(400);
            const created = await create(first);
            expect(created.statusCode, created.body).toBe(200);
            const createdDefinition = AutomationDefinitionDetailSchema.parse(created.json());
            expect(createdDefinition.triggers[0]?.nextRunAt).toBe(first);
            const reconcile = (previous: typeof createdDefinition, enabled: boolean, intervalStartsAt?: number) => app.inject({
                method: 'PUT', url: `/v3/automations/${automationId}`, headers, payload: {
                    expectedTemplateVersion: previous.templateVersion, name, description: null, enabled, cloudDataView,
                    assignments: [], removedTriggers: [],
                    triggers: [{ kind: 'existing', triggerId, expectedRevision: previous.triggers[0]?.revision,
                        enabled, intervalStartsAt, trigger: { kind: 'schedule', schedule, advanceRevision: true } }],
                },
            });
            const paused = await reconcile(createdDefinition, false);
            expect(paused.statusCode, paused.body).toBe(200);
            const pausedDefinition = AutomationDefinitionDetailSchema.parse(paused.json());
            expect(pausedDefinition.triggers[0]?.nextRunAt).toBeNull();
            const resumed = await reconcile(pausedDefinition, true, first);
            expect(resumed.statusCode, resumed.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.parse(resumed.json()).triggers[0]?.nextRunAt).toBe(first);
        });
    });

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

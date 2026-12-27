import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    AutomationTriggerIdSchema,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    decodeBase64,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { observePrismaRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { createAutomation } from '@/app/automations/automationCrudService';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { projectAdmittedAutomationPresetPlacement } from '@/app/automations/automationRunPresetPlacement';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { registerPluginWebhookEndpointRoutes } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes';
import { registerPluginWebhookIngressRoute } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute';
import {
    bindPresetAcquiredMachineToAutomationRunInTx,
    readManagedWakeTargets,
} from './managedWake';
import { storeOpaquePresetLaunch } from './managedRows';

function createPresetWorkflowRecipe(params: Readonly<{
    homeId: string;
    presetId: string;
    controllerMachineId: string;
}>, templateVersion: number) {
    return AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
        v: 2,
        templateVersion,
        triggerEvidence: null,
        workflow: {
            t: 'plain',
            v: {
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: 'action',
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal', value: 'Preset sandbox run' } },
                    }],
                },
            },
        },
        presetTarget: {
            homeId: params.homeId,
            presetId: params.presetId,
            controllerMachineId: params.controllerMachineId,
        },
    });
}

function createPresetWorkflowTemplate(params: Parameters<typeof createPresetWorkflowRecipe>[0]): string {
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2(createPresetWorkflowRecipe(params, 2));
    if (serialized.kind !== 'available') {
        throw new Error('Failed to serialize preset workflow recipe fixture');
    }
    return serialized.serialized;
}

describe('managed preset acquisition for unattended automation runs (real storage)', () => {
    let harness: LightSqliteHarness | undefined;
    const homeId = `srv_${'c'.repeat(32)}`;
    const initialEnv = snapshotEnv();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-preset-acquire-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
    }, 120_000);

    afterAll(async () => {
        try {
            if (harness) await harness.close();
        } finally {
            restoreEnv(initialEnv);
        }
    });

    async function createControllerAccount() {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = tweetnacl.sign.keyPair();
        const controller = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId: randomUUID(),
                active: true,
                installationPublicKey: new Uint8Array(keys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'preset-controller',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/controller',
                    happyHomeDir: '/home/controller/.happier',
                }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: {
                    externalActionExecutionAuthorization: { protocolVersions: [1] },
                    projectFiniteExecution: { protocolVersions: [1] },
                    requesterExecutionIsolation: { protocolVersions: [1] },
                    pluginWebhookClaim: { protocolVersions: [1] },
                },
            },
        });
        return { account, controller, keys };
    }

    async function createStoredPreset(accountId: string, controller: { id: string; installationId: string | null }, id: string) {
        return db.managedMachinePreset.create({ data: {
            id, homeId, custodianAccountId: accountId, name: '',
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
                content: { t: 'plain', v: { v: 1, name: 'Unattended preset', launch: {
                    name: 'Unattended sandbox', provider: { pluginId: 'fixture.compute', localId: 'vm' },
                    schemaVersion: 1, choices: {},
                } } },
            }),
        } });
    }

    async function createEnrolledSandbox(params: Readonly<{
        custodianAccountId: string;
        enrolledAccountId?: string;
        controllerMachineId: string;
        controllerInstallationId: string;
        presetId: string;
        runId: string;
        stopped?: boolean;
    }>) {
        const guestKeys = tweetnacl.sign.keyPair();
        const guest = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: params.enrolledAccountId ?? params.custodianAccountId,
                installationId: randomUUID(),
                active: !params.stopped,
                installationPublicKey: new Uint8Array(guestKeys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'preset-sandbox',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/sandbox',
                    happyHomeDir: '/home/sandbox/.happier',
                }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        });
        const managed = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: params.custodianAccountId,
                controllerMachineId: params.controllerMachineId,
                controllerInstallationId: params.controllerInstallationId,
                presetId: params.presetId,
                presetRevision: 1,
                admittedActionRequestId: params.runId,
                admittedInput: {},
                allocation: 'bound',
                creationState: 'active',
                enrolledMachineId: guest.id,
                launch: {
                    contentEncryptionMode: 'plain',
                    content: {
                        t: 'plain',
                        v: {
                            provider: { pluginId: 'fixture.compute', localId: 'vm' },
                            schemaVersion: 1,
                            name: 'Sandbox',
                            choices: {},
                        },
                    },
                    recipients: [],
                },
                resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
                retention: params.stopped ? { kind: 'until-delete' } : { kind: 'unused', afterMs: 60_000, effect: 'delete' },
                wakeOnAcceptedMessage: true,
                ...(params.stopped ? {
                    desired: 'stop',
                    observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
                } as const : {}),
            },
        });
        return { guest, managed };
    }

    async function createCronRequester() {
        const { account: custodian, controller } = await createControllerAccount();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            machineId: controller.id,
            actorAccountId: custodian.id,
            principal: { kind: 'account', accountId: requester.id },
            level: 'admin',
        }));
        return { custodian, controller, requester };
    }

    async function createCronAutomation(input: Readonly<{
        accountId: string;
        executionRecipe: ReturnType<typeof createPresetWorkflowRecipe>;
        assignments: readonly { machineId: string; enabled: boolean; priority: number }[];
    }>) {
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const automation = await createAutomation({
            accountId: input.accountId,
            input: {
                automationId: randomUUID(),
                name: 'Unattended cron',
                enabled: true,
                executionRecipe: input.executionRecipe,
                assignments: [...input.assignments],
                triggers: [{
                    triggerId,
                    trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } },
                }],
            },
        });
        const { nextRunAt: dueAt } = await db.automationTrigger.findUniqueOrThrow({
            where: { id: triggerId }, select: { nextRunAt: true },
        });
        if (dueAt === null) throw new Error('Expected the cron cursor to be armed');
        expect(dueAt.toISOString()).toMatch(/T09:00:00\.000Z$/);
        return { automation, triggerId, dueAt };
    }

    function readWakeChanges(entityId: string) {
        return db.accountChange.findMany({
            where: { kind: 'account', entityId },
            select: { accountId: true, cursor: true, hint: true },
        });
    }

    it('fires cron once with no user Machines and wakes the admitted preset controller without a second grant read', async () => {
        const { custodian, controller, requester } = await createCronRequester();
        const presetId = `preset_${randomUUID()}`;
        await createStoredPreset(requester.id, controller, presetId);
        const { automation, triggerId, dueAt } = await createCronAutomation({
            accountId: requester.id,
            executionRecipe: createPresetWorkflowRecipe({ homeId, presetId, controllerMachineId: controller.id }, 1),
            assignments: [],
        });
        await expect(db.machine.count({ where: { accountId: requester.id } })).resolves.toBe(0);

        let controllerGrantReads = 0;
        const stopObserving = observePrismaRequests(db, { before: request => {
            if (request.model !== 'Machine' || request.action !== 'findMany') return;
            const args = request.args as { where?: { id?: { in?: readonly string[] } }; select?: { grants?: unknown } };
            if (args.where?.id?.in?.includes(controller.id) && args.select?.grants) controllerGrantReads += 1;
        } });
        try {
            await expect(runAutomationScheduleWorkerPass({ now: dueAt })).resolves.toMatchObject({ progressed: true, failed: false });
            const wakeChanges = await readWakeChanges(presetId);
            expect(wakeChanges).toMatchObject([{ accountId: custodian.id, hint: { managedMachinePolicy: true, machineId: controller.id } }]);
            await expect(runAutomationScheduleWorkerPass({ now: dueAt })).resolves.toMatchObject({ progressed: false, failed: false });
            await expect(readWakeChanges(presetId)).resolves.toEqual(wakeChanges);
        } finally {
            stopObserving();
        }
        const runs = await db.automationRun.findMany({ where: { automationId: automation.id }, include: { assignments: true } });
        expect(runs).toMatchObject([{
            accountId: requester.id, triggerId, state: 'queued',
            causeKind: 'trigger', causeTriggerKind: 'schedule', causeScheduledFor: dueAt, assignments: [],
        }]);
        await expect(readManagedWakeTargets({
            actorAccountId: custodian.id,
            request: { homeId, controller: { machineId: controller.id, installationId: controller.installationId! } },
        })).resolves.toEqual({ targets: [] });
        expect(controllerGrantReads).toBe(1);
    });

    it('loads bodies only for the controller Account and placement, retaining the legacy preset lookup', async () => {
        const { custodian, controller, requester } = await createCronRequester();
        const controllerTarget = { machineId: controller.id, installationId: controller.installationId! };
        const presetId = `preset_${randomUUID()}`;
        const now = new Date();
        const stored = { kind: 'controller', homeId, presetId, controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId! };
        async function createRun(accountId: string, placement?: typeof stored) {
            const template = createPresetWorkflowTemplate({ homeId, presetId, controllerMachineId: controller.id });
            const automation = await db.automation.create({ data: {
                accountId, name: 'Preset census', enabled: true, templateVersion: 2, templateCiphertext: template,
            } });
            return db.automationRun.create({ data: {
                accountId, automationId: automation.id, originKind: 'automation', scheduledAt: now, dueAt: now,
                ...encodeAutomationRunCause({ kind: 'manual', invokedAt: now.getTime() }), occurrenceKey: randomUUID(),
                executionInputEnvelope: template, ...(placement ? { admittedPresetPlacement: placement } : {}),
            } });
        }
        const matching = await createRun(custodian.id, stored);
        const legacy = await createRun(custodian.id);
        await createRun(requester.id, stored);
        for (const otherPlacement of [
            { ...stored, homeId: `srv_${'d'.repeat(32)}` },
            { ...stored, controllerMachineId: randomUUID() },
            { ...stored, controllerInstallationId: randomUUID() },
            { ...stored, kind: 'hosted' },
        ]) await createRun(custodian.id, otherPlacement);

        const loaded = { envelopes: 0, templates: 0 };
        const stopObserving = observePrismaRequests(db, { after: (request, result) => {
            if (request.model !== 'AutomationRun' || request.action !== 'findMany' || !Array.isArray(result)) return;
            if (selectsField(request, 'executionInputEnvelope')) loaded.envelopes += result.length;
            if (selectsField(request, 'automation')) loaded.templates += result.length;
        } });
        try {
            const census = await readManagedWakeTargets({ actorAccountId: custodian.id, request: { homeId, controller: controllerTarget } });
            expect(loaded).toEqual({ envelopes: 2, templates: 1 });
            expect(census.presetAcquisitions?.map(wake => wake.runId).sort()).toEqual([matching.id, legacy.id].sort());
        } finally {
            stopObserving();
        }
    });

    it('fires cron once for an offline assignment and publishes the stopped managed Machine wake', async () => {
        const { custodian, controller, requester } = await createCronRequester();
        const controllerTarget = { machineId: controller.id, installationId: controller.installationId! };
        const { guest, managed } = await createEnrolledSandbox({
            custodianAccountId: custodian.id,
            enrolledAccountId: requester.id,
            controllerMachineId: controllerTarget.machineId,
            controllerInstallationId: controllerTarget.installationId,
            presetId: `preset_${randomUUID()}`,
            runId: randomUUID(),
            stopped: true,
        });
        const { automation, triggerId, dueAt } = await createCronAutomation({
            accountId: requester.id,
            executionRecipe: createAutomationWorkflowRecipeFixture({
                templateVersion: 1, directory: '/repo', prompt: 'Run unattended cron',
            }),
            assignments: [{ machineId: guest.id, enabled: true, priority: 1 }],
        });
        await expect(db.machine.findMany({
            where: { accountId: requester.id }, select: { id: true, active: true },
        })).resolves.toEqual([{ id: guest.id, active: false }]);

        await expect(runAutomationScheduleWorkerPass({ now: dueAt })).resolves.toMatchObject({ progressed: true, failed: false });
        const wakeChanges = await readWakeChanges(managed.id);
        expect(wakeChanges).toMatchObject([{ accountId: custodian.id, hint: { managedMachinePolicy: true, machineId: controller.id } }]);
        await expect(runAutomationScheduleWorkerPass({ now: dueAt })).resolves.toMatchObject({ progressed: false, failed: false });
        await expect(readWakeChanges(managed.id)).resolves.toEqual(wakeChanges);
        const runs = await db.automationRun.findMany({ where: { automationId: automation.id }, include: { assignments: true } });
        expect(runs).toMatchObject([{
            accountId: requester.id, triggerId, state: 'queued', causeScheduledFor: dueAt,
            assignments: [{ machineId: guest.id, admittedMachineInstallationId: guest.installationId }],
        }]);
        const [run] = runs;
        await expect(readManagedWakeTargets({
            actorAccountId: custodian.id, request: { homeId, controller: controllerTarget },
        })).resolves.toMatchObject({ targets: [{
            managedId: managed.id, enrolledMachineId: guest.id, expectedIntentRevision: managed.intentRevision,
            origin: { kind: 'workflow-assignment', runId: run!.id, revision: run!.revision, assignment: { machineId: guest.id } },
        }] });
    });

    it.each(['healthy', 'provider absent', 'member access ended', 'wake off'] as const)(
        'settles a one-time schedule on a sleeping managed Machine (%s)', async (scenario) => {
            const { account: custodian, controller } = await createControllerAccount();
            await db.machine.update({ where: { id: controller.id }, data: { active: false } });
            const member = scenario === 'member access ended' ? await db.account.create({ data: { encryptionMode: 'plain' } }) : null;
            const requester = member ?? custodian;
            const presetId = `preset_${randomUUID()}`;
            const { guest, managed } = await createEnrolledSandbox({
                custodianAccountId: custodian.id, enrolledAccountId: requester.id,
                controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
                presetId, runId: randomUUID(), stopped: true,
            });
            const dueAt = new Date(Date.now() + 10_000);
            const automation = await createAutomation({ accountId: requester.id, input: {
                automationId: randomUUID(), name: 'One-time managed run', enabled: true,
                executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Run once' }),
                assignments: [{ machineId: guest.id, enabled: true, priority: 1 }],
                triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: {
                    kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: dueAt.getTime() },
                } }],
            } });
            if (member) {
                const team = await db.team.create({ data: { name: 'One-time run team' } });
                await db.teamMembership.createMany({ data: [
                    { teamId: team.id, accountId: custodian.id, role: 'owner' },
                    { teamId: team.id, accountId: member.id, role: 'member' },
                ] });
                await createStoredPreset(custodian.id, controller, presetId);
                await db.managedMachinePreset.update({ where: { id: presetId }, data: {
                    custodianAccountId: null, teamId: team.id, teamAcquireDelegated: true,
                } });
                await db.managedMachine.update({ where: { id: managed.id }, data: { admittedInput: { enrollmentAccountId: member.id } } });
                await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: member.id } });
            }
            if (scenario === 'provider absent') await db.managedMachine.update({ where: { id: managed.id }, data: {
                observation: { observedAt: 2, availability: 'absent', power: 'unknown', storage: 'unknown' },
            } });
            if (scenario === 'wake off') await db.managedMachine.update({ where: { id: managed.id }, data: { wakeOnAcceptedMessage: false } });

            await expect(runAutomationScheduleWorkerPass({ now: dueAt })).resolves.toMatchObject({ progressed: true, failed: false });
            const readRuns = () => db.automationRun.findMany({ where: { automationId: automation.id } });
            const runs = await readRuns();
            const wakes = await readWakeChanges(managed.id);
            if (scenario === 'healthy') {
                expect(runs).toMatchObject([{ state: 'queued', causeScheduledFor: dueAt }]);
                expect(wakes).toMatchObject([{ accountId: custodian.id, hint: { managedMachinePolicy: true, machineId: controller.id } }]);
            } else {
                expect(runs).toMatchObject([{ state: 'missed', errorCode: 'machine_offline', causeScheduledFor: dueAt }]);
                expect(wakes).toEqual([]);
            }
            await runAutomationScheduleWorkerPass({ now: dueAt });
            await expect(readRuns()).resolves.toEqual(runs);
            await expect(readWakeChanges(managed.id)).resolves.toEqual(wakes);
        },
    );

    it('admits a preset-targeted run, wakes the controller, deduplicates retries, and binds the enrolled sandbox idempotently', async () => {
        const { account, controller } = await createControllerAccount();
        const presetId = `preset_${randomUUID()}`;
        await createStoredPreset(account.id, controller, presetId);
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Unattended Preset Run',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: createPresetWorkflowTemplate({
                    homeId,
                    presetId,
                    controllerMachineId: controller.id,
                }),
            },
        });

        const now = new Date();
        const idempotencyKey = `webhook-event-${randomUUID()}`;
        const first = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: idempotencyKey,
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(first.kind).toBe('admitted');
        if (first.kind !== 'admitted') throw new Error('Expected admitted run');
        expect(first.run.state).toBe('queued');

        // Duplicate trigger/webhook admission rejoins the exact same runId before sandbox creation.
        const duplicate = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: idempotencyKey,
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(duplicate.kind).toBe('rejoined');
        if (duplicate.kind !== 'rejoined') throw new Error('Expected rejoined run');
        expect(duplicate.run.id).toBe(first.run.id);

        // Controller census sees exactly one presetAcquisition for this run.
        const beforeBind = await readManagedWakeTargets({
            actorAccountId: account.id,
            request: {
                homeId,
                controller: { machineId: controller.id, installationId: controller.installationId! },
            },
        });
        expect(beforeBind.presetAcquisitions).toEqual([
            {
                homeId,
                presetId,
                runId: first.run.id,
                runAccountId: account.id,
                revision: first.run.revision,
                controller: { machineId: controller.id, installationId: controller.installationId! },
                reason: 'admitted-work',
                // The controller confirms the chosen Preset from the Run's own frozen Trigger context.
                definitionEnvelope: (await db.automationRun.findUniqueOrThrow({ where: { id: first.run.id } })).executionInputEnvelope,
            },
        ]);

        // Controller creates & enrolls sandbox with requestId === runId, then binds it to the run.
        const { guest, managed } = await createEnrolledSandbox({
            custodianAccountId: account.id,
            controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId!,
            presetId,
            runId: first.run.id,
        });
        const bound = await inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
            custodianAccountId: account.id,
            homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            runId: first.run.id,
            managedId: managed.id,
            enrolledMachineId: guest.id,
        }));
        expect(bound).toEqual({ bound: true });

        // Replaying the bind call with the same managedId + enrolledMachineId is idempotent.
        const replayed = await inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
            custodianAccountId: account.id,
            homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            runId: first.run.id,
            managedId: managed.id,
            enrolledMachineId: guest.id,
        }));
        expect(replayed).toEqual({ bound: true, alreadyBound: true });

        // Run now has the sandbox assignment and managedCreationId, and disappears from presetAcquisitions.
        const updatedRun = await db.automationRun.findUniqueOrThrow({
            where: { id: first.run.id },
            include: { assignments: true },
        });
        expect(updatedRun.managedCreationId).toBe(managed.id);
        expect(updatedRun.assignments.map(a => a.machineId)).toEqual([guest.id]);

        const afterBind = await readManagedWakeTargets({
            actorAccountId: account.id,
            request: {
                homeId,
                controller: { machineId: controller.id, installationId: controller.installationId! },
            },
        });
        expect(afterBind.presetAcquisitions).toBeUndefined();
    });

    it('binds an admitted delegated preset only to the requester-owned sandbox', async () => {
        const { account: custodian, controller } = await createControllerAccount();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = `preset_${randomUUID()}`;
        const now = new Date();
        const automation = await db.automation.create({ data: {
            accountId: requester.id, name: 'Delegated preset bind', enabled: true, templateVersion: 2,
            templateCiphertext: createPresetWorkflowTemplate({ homeId, presetId, controllerMachineId: controller.id }),
        } });
        const run = await db.automationRun.create({ data: {
            accountId: requester.id, automationId: automation.id, originKind: 'automation',
            scheduledAt: now, dueAt: now, ...encodeAutomationRunCause({ kind: 'manual', invokedAt: now.getTime() }),
            occurrenceKey: `delegated-bind-${randomUUID()}`,
            admittedPresetPlacement: projectAdmittedAutomationPresetPlacement({ homeId, presetId,
                controller: { machineId: controller.id, installationId: controller.installationId!, custodianAccountId: custodian.id } }, automation.templateVersion),
        } });
        const wrongGuest = await createEnrolledSandbox({
            custodianAccountId: custodian.id, enrolledAccountId: custodian.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            presetId, runId: run.id,
        });
        await expect(inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
            custodianAccountId: custodian.id, homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            runId: run.id, managedId: wrongGuest.managed.id, enrolledMachineId: wrongGuest.guest.id,
        }))).rejects.toMatchObject({ code: 'permission_denied' });
        await db.managedMachine.delete({ where: { id: wrongGuest.managed.id } });

        const target = await createEnrolledSandbox({
            custodianAccountId: custodian.id, enrolledAccountId: requester.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            presetId, runId: run.id,
        });
        expect(await inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
            custodianAccountId: custodian.id, homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            runId: run.id, managedId: target.managed.id, enrolledMachineId: target.guest.id,
        }))).toEqual({ bound: true });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, include: { assignments: true } }))
            .toMatchObject({ accountId: requester.id, managedCreationId: target.managed.id,
                admittedPresetPlacement: { kind: 'controller', homeId, presetId, controllerMachineId: controller.id,
                    controllerInstallationId: controller.installationId, templateVersion: 2 },
                assignments: [{ machineId: target.guest.id }] });
    });

    it('enforces cross-Account manage authority and homeId boundaries at admission, census, and bind', async () => {
        const { account: custodian, controller } = await createControllerAccount();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = `preset_${randomUUID()}`;
        await createStoredPreset(requester.id, controller, presetId);
        const now = new Date();

        // 1. Wrong homeId is refused fail-closed even for the controller custodian.
        const wrongHomeAutomation = await db.automation.create({
            data: {
                accountId: custodian.id,
                name: 'Wrong Home Preset',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: createPresetWorkflowTemplate({
                    homeId: `srv_${'0'.repeat(32)}`,
                    presetId,
                    controllerMachineId: controller.id,
                }),
            },
        });
        const wrongHomeResult = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: custodian.id,
            automationId: wrongHomeAutomation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(wrongHomeResult).toEqual({ kind: 'ineligible', reason: 'permission_denied' });

        // 2. Cross-Account requester with NO grant on controller is refused at admission.
        const requesterAutomation = await db.automation.create({
            data: {
                accountId: requester.id,
                name: 'Cross-Account Preset',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: createPresetWorkflowTemplate({
                    homeId,
                    presetId,
                    controllerMachineId: controller.id,
                }),
            },
        });
        const noGrantResult = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: requester.id,
            automationId: requesterAutomation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(noGrantResult).toEqual({ kind: 'ineligible', reason: 'permission_denied' });

        // 3. Cross-Account requester with `view` (use-only) grant is still refused (manage required).
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            machineId: controller.id,
            actorAccountId: custodian.id,
            principal: { kind: 'account', accountId: requester.id },
            level: 'view',
        }));
        const useOnlyResult = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: requester.id,
            automationId: requesterAutomation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(useOnlyResult).toEqual({ kind: 'ineligible', reason: 'permission_denied' });

        // 4. Upgrading the grant to `admin` admits the run and allows binding to the requester's sandbox.
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            machineId: controller.id,
            actorAccountId: custodian.id,
            principal: { kind: 'account', accountId: requester.id },
            level: 'admin',
        }));
        const managedResult = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: requester.id,
            automationId: requesterAutomation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(managedResult.kind).toBe('admitted');
        if (managedResult.kind !== 'admitted') throw new Error('Expected admitted cross-account run');

        const wakeTargets = await readManagedWakeTargets({
            actorAccountId: custodian.id,
            request: {
                homeId,
                controller: { machineId: controller.id, installationId: controller.installationId! },
            },
        });
        expect(wakeTargets.presetAcquisitions).toBeUndefined();

        // 5. Binding a custodian-owned sandbox (no grant to requester) is refused fail-closed (no custodian fallback).
        const custodianOnly = await createEnrolledSandbox({
            custodianAccountId: custodian.id,
            enrolledAccountId: custodian.id,
            controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId!,
            presetId,
            runId: managedResult.run.id,
        });
        await expect(inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
            custodianAccountId: custodian.id,
            homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            runId: managedResult.run.id,
            managedId: custodianOnly.managed.id,
            enrolledMachineId: custodianOnly.guest.id,
        }))).rejects.toMatchObject({ code: 'permission_denied' });
        await db.managedMachine.delete({ where: { id: custodianOnly.managed.id } });

        // 6. Binding a sandbox with a mismatched presetId is refused fail-closed.
        const wrongPreset = await createEnrolledSandbox({
            custodianAccountId: custodian.id,
            enrolledAccountId: requester.id,
            controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId!,
            presetId: `preset_wrong_${randomUUID()}`,
            runId: managedResult.run.id,
        });
        await expect(inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
            custodianAccountId: custodian.id,
            homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            runId: managedResult.run.id,
            managedId: wrongPreset.managed.id,
            enrolledMachineId: wrongPreset.guest.id,
        }))).rejects.toMatchObject({ code: 'admission_unavailable' });
        await db.managedMachine.delete({ where: { id: wrongPreset.managed.id } });

        // 7. Binding a sandbox enrolled for the requester with matching presetId succeeds.
        const { guest, managed } = await createEnrolledSandbox({
            custodianAccountId: custodian.id,
            enrolledAccountId: requester.id,
            controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId!,
            presetId,
            runId: managedResult.run.id,
        });
        const bound = await inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
            custodianAccountId: custodian.id,
            homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            runId: managedResult.run.id,
            managedId: managed.id,
            enrolledMachineId: guest.id,
        }));
        expect(bound).toEqual({ bound: true });
    });
});

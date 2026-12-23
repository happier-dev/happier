import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    AutomationTriggerIdSchema,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    decodeBase64,
    encodePlainMachineStoredContent,
    normalizePluginReleaseFactsV1,
} from '@happier-dev/protocol';
import { PLUGIN_MANIFEST as TELEGRAM_MANIFEST } from '@happier-dev/plugins-channel-telegram/manifest';
import { TELEGRAM_UPDATES_WEBHOOK_ID } from '@happier-dev/plugins-channel-telegram/hosted';
import { readDeclaredPackageAssetsV1 } from '@happier-dev/protocol/plugins/availability/packageAssetV1';
import { PLUGIN_WEBHOOK_DELIVERY_DISCARD_HTTP_PATH_V1, PluginWebhookActionHttpPathsV1, PluginWebhookEndpointEnsureResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createAutomation } from '@/app/automations/automationCrudService';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { projectAdmittedAutomationPresetPlacement } from '@/app/automations/automationRunPresetPlacement';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { claimPluginWebhookDeliveryV1 } from '@/app/plugins/webhooks/claimStore';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerPluginWebhookEndpointRoutes } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes';
import { registerPluginWebhookIngressRoute } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute';
import {
    bindPresetAcquiredMachineToAutomationRunInTx,
    readManagedWakeTargets,
} from './managedWake';
import { registerManagedMachineRoutes } from './managedRoutes';
import { storeOpaquePresetLaunch } from './managedRows';
import { ExecutionTargetV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import {
    createManagedPolicyCensusProofV1,
    createManagedPresetAcquisitionFailureProofV1,
    MANAGED_PRESET_ACQUISITION_FAILURE_PATH_V1,
} from '@happier-dev/protocol/machines/managed/managedPolicyV1';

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
        const [run] = runs;
        await expect(readManagedWakeTargets({
            actorAccountId: custodian.id,
            request: { homeId, controller: { machineId: controller.id, installationId: controller.installationId! } },
        })).resolves.toMatchObject({
            presetAcquisitions: [{ runId: run!.id, revision: run!.revision, runAccountId: requester.id, presetId }],
        });
        expect(controllerGrantReads).toBe(1);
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

        // 4. Upgrading grant to `admin` (manage role) admits the run, surfaces runAccountId = requester.id, and allows binding.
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
        expect(wakeTargets.presetAcquisitions).toEqual([
            expect.objectContaining({
                runId: managedResult.run.id,
                runAccountId: requester.id,
                presetId,
            }),
        ]);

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

    it.each([
        { online: true, privateChat: true, foreignController: false },
        { online: false, privateChat: true, foreignController: false },
        { online: true, privateChat: false, foreignController: false },
        { online: true, privateChat: true, foreignController: true },
    ])('keeps Telegram preset work and only announces a reachable controller ($online, private=$privateChat, foreign=$foreignController)', async ({ online, privateChat, foreignController }) => {
        const owner = await createControllerAccount();
        const account = owner.account;
        const custodian = foreignController ? await createControllerAccount() : owner;
        const { controller, keys } = custodian;
        if (foreignController) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.account.id, machineId: controller.id,
            principal: { kind: 'account', accountId: account.id }, level: 'admin',
        }))).toMatchObject({ kind: 'saved' });
        const presetId = `preset_webhook_${randomUUID()}`;
        const executionTarget = ExecutionTargetV1Schema.parse({
            kind: 'managedPreset', homeId, presetId, controllerMachineId: controller.id,
        });
        const pluginId = TELEGRAM_MANIFEST.id;
        const version = TELEGRAM_MANIFEST.version;
        const assets = readDeclaredPackageAssetsV1(TELEGRAM_MANIFEST);
        if (!assets) throw new Error('Expected the Telegram package asset declaration');
        const release = normalizePluginReleaseFactsV1({
            ref: { pluginId, version },
            normalizedManifest: TELEGRAM_MANIFEST,
            archiveDigestSha256: `sha256:${'c'.repeat(64)}`,
            collectionContracts: [], uiSlots: [],
            packageAssetArchive: {
                archiveDigestSha256: `sha256:${'d'.repeat(64)}`,
                resources: assets.map(asset => ({ ...asset, byteSize: 0, digestSha256: `sha256:${'0'.repeat(64)}` })),
            },
        });
        await db.accountPluginIntent.create({ data: {
            accountId: account.id, pluginId, desiredVersion: version, enabled: true, writableCollections: [],
        } });
        await db.accountPluginRelease.create({ data: {
            accountId: account.id, pluginId, version, archiveDigestSha256: release.archiveDigestSha256,
            normalizedManifest: release.normalizedManifest, collectionContracts: [], uiSlots: [],
            packageAssetArchive: release.packageAssetArchive,
        } });
        const materialize = async (machineId: string, materializationId: string) => {
            await db.machine.update({ where: { id: machineId }, data: {
                pluginMaterializationRevision: 1n, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            } });
            await db.pluginMachineMaterialization.create({ data: {
                accountId: account.id, serverIdentityId: homeId, machineId, materializationId, pluginId, version,
                sourceClass: 'registryPackage', portableRelease: true, archiveDigestSha256: release.archiveDigestSha256,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date(),
            } });
        };
        const authoringMaterialization = `mat_${randomUUID()}`;
        await materialize(owner.controller.id, authoringMaterialization);
        const app = createAuthenticatedTestApp();
        onTestFinished(() => app.close());
        const features = { HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1' };
        process.env.HAPPIER_PUBLIC_SERVER_URL = 'https://wake.example';
        onTestFinished(() => { delete process.env.HAPPIER_PUBLIC_SERVER_URL; });
        registerPluginWebhookEndpointRoutes(app, undefined, features);
        registerManagedMachineRoutes(app);
        registerPluginWebhookIngressRoute(app, {
            env: features, distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const routingPolicy = { kind: 'telegramSenderAllowListV1', chatId: privateChat ? '81' : '-100123',
            messageThreadId: privateChat ? null : '41', allowedSenderIds: ['81'] };
        const ensure = async (includePolicy: boolean) => await app.inject({
            method: 'POST', url: PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.ensure'],
            headers: { 'x-test-user-id': account.id }, payload: {
                webhookContribution: { pluginId, localId: TELEGRAM_UPDATES_WEBHOOK_ID },
                targetMaterialization: { pluginId, machineId: owner.controller.id, materializationId: authoringMaterialization },
                executionTarget, sourceInstanceId: randomUUID(), idempotencyKey: randomUUID(),
                setup: { kind: 'accountEndpointV1', credential: 'serverGenerated', ...(includePolicy ? { routingPolicy } : {}) },
            },
        });
        const missingPolicy = await ensure(false);
        expect(missingPolicy.statusCode, missingPolicy.body).toBeGreaterThanOrEqual(400);
        const ensured = await ensure(true);
        expect(ensured.statusCode, ensured.body).toBe(200);
        const endpoint = PluginWebhookEndpointEnsureResultV1Schema.parse(ensured.json());
        if (!endpoint.oneTimeGeneratedSecret) throw new Error('Expected the Telegram webhook token');
        const resourceId = randomUUID();
        await db.savedSecretResource.create({ data: {
            id: resourceId, ownerAccountId: account.id, displayName: 'Preset Telegram', kind: 'token', revision: 1,
            encryptionMode: 'plain', storedContent: encodeSensitiveContentForAtRestStorage({
                keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'], contentMode: 'plain',
                contentSchema: SavedSecretResourceStoredContentV1Schema,
                content: { t: 'plain', v: { v: 1, name: 'Preset Telegram', kind: 'token', value: '123456:hosted-test',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'channel_status_notice' }],
                } },
            }),
        } });
        await db.pluginWebhookEndpoint.update({ where: { id: endpoint.webhookEndpointId }, data: {
            telegramStatusNoticeBinding: { resourceId, resourceRevision: 1, botId: '123456' },
        } });
        if (!online) await db.machine.update({ where: { id: controller.id }, data: { active: false } });
        const address = await app.listen({ host: '127.0.0.1', port: 0 });
        const nativeFetch = globalThis.fetch;
        const telegram = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
            expect(String(url)).toBe('https://api.telegram.org/bot123456:hosted-test/sendMessage');
            return Response.json({ ok: true, result: { message_id: 23 } });
        });
        onTestFinished(() => telegram.mockRestore());
        const post = (senderId: number, updateId = 2001) => nativeFetch(address + new URL(endpoint.publicUrl).pathname, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': endpoint.oneTimeGeneratedSecret! },
            body: JSON.stringify({ update_id: updateId, message: {
                message_id: 320, date: 1767225600,
                chat: privateChat ? { id: 81, type: 'private' } : { id: -100123, type: 'supergroup', title: 'Test group' },
                from: { id: senderId, is_bot: false, first_name: 'Sender' },
                ...(privateChat ? {} : { message_thread_id: 41, is_topic_message: true }),
                text: 'request for the guest daemon',
            } }),
        });
        const request = { homeId, controller: { machineId: controller.id, installationId: controller.installationId! } };
        const readWakes = () => readManagedWakeTargets({ actorAccountId: custodian.account.id, request });
        const readWakeHint = () => db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId: custodian.account.id, kind: 'account', entityId: presetId,
        } }, select: { cursor: true, hint: true } });
        expect((await post(82)).status).toBe(401);
        const where = { endpointId: endpoint.webhookEndpointId };
        expect(await db.pluginWebhookDelivery.count({ where })).toBe(0);
        expect(await readWakeHint()).toBeNull();
        expect(telegram).not.toHaveBeenCalled();
        expect((await readWakes()).presetAcquisitions).toBeUndefined();
        expect(await db.managedMachine.count({ where: { presetId } })).toBe(0);

        expect((await post(81)).status).toBe(202);
        const delivery = await db.pluginWebhookDelivery.findFirstOrThrow({ where });
        expect(delivery).toMatchObject({
            executionTarget, targetMachineId: null, targetMachineInstallationId: null, targetMaterializationId: null,
        });
        const hint = await readWakeHint();
        expect(hint?.hint).toMatchObject({ managedMachinePolicy: true, machineId: controller.id, presetAcquisition: true });
        expect((await post(81)).status).toBe(202);
        expect(await db.pluginWebhookDelivery.count({ where })).toBe(1);
        expect(await readWakeHint()).toEqual(hint);
        const readDelivery = () => db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
        if (online && privateChat && !foreignController) {
            await vi.waitFor(async () => expect(await readDelivery()).toMatchObject({ statusNoticeOutcome: 'delivered' }));
        }
        expect((await readWakes()).presetAcquisitions).toEqual([
            { ...request, presetId, accountId: account.id, requestId: delivery.id, revision: 0,
                origin: { kind: 'webhook-delivery', deliveryId: delivery.id, endpointId: endpoint.webhookEndpointId }, reason: 'admitted-work' },
        ]);
        if (!online || foreignController) {
            expect(await readDelivery()).toMatchObject({ statusNoticeOutcome: null, statusNoticeSentAt: null });
            expect(telegram).not.toHaveBeenCalled();
            return;
        }
        expect(await db.automationRun.count({ where: { accountId: account.id } })).toBe(0);
        expect(await claimPluginWebhookDeliveryV1({ accountId: account.id, machine: {
            machineId: controller.id, machineInstallationId: controller.installationId!,
        } })).toMatchObject({ kind: 'none' });

        {
            const failureApp = createAuthenticatedTestApp({ authentication: 'real' });
            onTestFinished(() => failureApp.close());
            registerManagedMachineRoutes(failureApp);
            const other = await db.account.create({ data: { encryptionMode: 'plain' } });
            const terminalToken = (accountId: string) => auth.createToken(accountId, undefined, {
                kind: 'terminal', authority: 'account_automation', signIn: { none: 'readiness' },
            });
            const [ownerToken, otherToken] = await Promise.all([terminalToken(account.id), terminalToken(other.id)]);
            const failure = { ...request, deliveryId: delivery.id, endpointId: endpoint.webhookEndpointId, presetId,
                providerError: '5xx' as const };
            const failureProof = createManagedPresetAcquisitionFailureProofV1(failure, account.id, keys.secretKey);
            const reportFailure = (token = ownerToken, body = failure, proof = failureProof) => failureApp.inject({
                method: 'POST', url: MANAGED_PRESET_ACQUISITION_FAILURE_PATH_V1,
                headers: { authorization: `Bearer ${token}` }, payload: { ...body, proof },
            });
            expect((await reportFailure(otherToken)).statusCode).toBe(403);
            expect((await reportFailure(ownerToken, { ...failure, deliveryId: 'other-delivery' })).statusCode).toBe(403);
            const wrongPreset = { ...failure, presetId: 'other-preset' };
            expect((await reportFailure(ownerToken, wrongPreset,
                createManagedPresetAcquisitionFailureProofV1(wrongPreset, account.id, keys.secretKey))).statusCode).toBe(200);
            const initialNoticeCount = privateChat ? 1 : 0;
            expect(telegram).toHaveBeenCalledTimes(initialNoticeCount);
            const failed = await reportFailure();
            expect(failed.statusCode, failed.body).toBe(200);
            await vi.waitFor(async () => expect(await readDelivery()).toMatchObject({
                state: 'queued', statusNoticeOutcome: 'wakeFailed:delivered:5xx', statusNoticeSentAt: expect.any(Date),
            }));
            const [, failureOptions] = telegram.mock.calls[initialNoticeCount]!;
            expect(JSON.parse(new TextDecoder().decode(failureOptions?.body as Uint8Array))).toMatchObject({
                chat_id: routingPolicy.chatId, text: expect.stringContaining('5xx'), ...(privateChat ? {} : { message_thread_id: 41 }),
            });
            expect((await reportFailure()).statusCode).toBe(200);
            expect(telegram).toHaveBeenCalledTimes(initialNoticeCount + 1);
        }
        if (privateChat) return;

        const { guest, managed } = await createEnrolledSandbox({
            custodianAccountId: account.id, enrolledAccountId: account.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!, presetId, runId: delivery.id,
        });
        const proof = createManagedPolicyCensusProofV1({ ...request, custodianAccountId: account.id, privateKey: keys.secretKey });
        const bind = (selectedPresetId = presetId) => app.inject({
            method: 'POST', url: '/v1/machines/managed/controller/bind-preset-target',
            headers: { 'x-test-user-id': account.id }, payload: {
                ...request, proof, target: { kind: 'webhook-delivery', deliveryId: delivery.id, presetId: selectedPresetId },
                managedId: managed.id, enrolledMachineId: guest.id,
            },
        });
        const foreignPreset = await bind('other-preset');
        expect(foreignPreset.statusCode).toBeGreaterThanOrEqual(400);
        expect(foreignPreset.json()).toMatchObject({ code: 'admission_unavailable' });
        expect((await bind()).json()).toEqual({ bound: false });
        const guestMaterialization = `mat_${randomUUID()}`;
        await materialize(guest.id, guestMaterialization);
        await db.managedMachine.update({ where: { id: managed.id }, data: { machineSetup: { state: 'running' } } });
        expect((await bind()).json()).toEqual({ bound: false });
        await db.managedMachine.update({ where: { id: managed.id }, data: { machineSetup: { state: 'succeeded' } } });
        expect((await bind()).json()).toEqual({ bound: true });
        expect((await bind()).json()).toEqual({ bound: true, alreadyBound: true });
        expect(await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).toMatchObject({
            targetMachineId: guest.id, targetMachineInstallationId: guest.installationId,
            targetMaterializationId: guestMaterialization, executionTarget, revision: 1,
        });
        expect((await readWakes()).presetAcquisitions).toBeUndefined();
        expect(await claimPluginWebhookDeliveryV1({ accountId: account.id, machine: {
            machineId: guest.id, machineInstallationId: guest.installationId!,
        } })).toMatchObject({ kind: 'delivery', deliveryId: delivery.id, envelope: delivery.payload });

        expect((await post(81, 2002)).status).toBe(202);
        const cancelled = await db.pluginWebhookDelivery.findFirstOrThrow({ where: { ...where, id: { not: delivery.id } } });
        const beforeDiscard = await readWakeHint();
        const discard = await app.inject({
            method: 'POST', url: PLUGIN_WEBHOOK_DELIVERY_DISCARD_HTTP_PATH_V1,
            headers: { 'x-test-user-id': account.id }, payload: { deliveryId: cancelled.id, expectedRevision: cancelled.revision },
        });
        expect(discard.json()).toMatchObject({ kind: 'discarded' });
        expect(await readWakeHint()).not.toEqual(beforeDiscard);
        expect((await readWakes()).presetAcquisitions).toBeUndefined();
        expect(await db.managedMachine.count({ where: { presetId } })).toBe(1);
    });
});

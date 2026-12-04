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
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createAutomation } from '@/app/automations/automationCrudService';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import {
    bindPresetAcquiredMachineToAutomationRunInTx,
    bindPresetAcquiredMachineToWebhookDeliveryInTx,
    readManagedWakeTargets,
} from './managedWake';
import { ExecutionTargetV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';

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
                },
            },
        });
        return { account, controller };
    }

    async function createEnrolledSandbox(params: Readonly<{
        custodianAccountId: string;
        enrolledAccountId?: string;
        controllerMachineId: string;
        controllerInstallationId: string;
        presetId: string;
        runId: string;
    }>) {
        const guestKeys = tweetnacl.sign.keyPair();
        const guest = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: params.enrolledAccountId ?? params.custodianAccountId,
                installationId: randomUUID(),
                active: true,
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
                retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' },
                wakeOnAcceptedMessage: true,
            },
        });
        return { guest, managed };
    }

    it('admits a preset-targeted run, wakes the controller, deduplicates retries, and binds the enrolled sandbox idempotently', async () => {
        const { account, controller } = await createControllerAccount();
        const presetId = `preset_${randomUUID()}`;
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
            recipeFeaturePolicy: { workflowsEnabled: true },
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
            recipeFeaturePolicy: { workflowsEnabled: true },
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

    it('enforces cross-Account manage authority and homeId boundaries at admission, census, and bind', async () => {
        const { account: custodian, controller } = await createControllerAccount();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = `preset_${randomUUID()}`;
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
            recipeFeaturePolicy: { workflowsEnabled: true },
        }));
        expect(wrongHomeResult).toEqual({ kind: 'ineligible', reason: 'target_unavailable' });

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
            recipeFeaturePolicy: { workflowsEnabled: true },
        }));
        expect(noGrantResult).toEqual({ kind: 'ineligible', reason: 'target_unavailable' });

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
            recipeFeaturePolicy: { workflowsEnabled: true },
        }));
        expect(useOnlyResult).toEqual({ kind: 'ineligible', reason: 'target_unavailable' });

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
            recipeFeaturePolicy: { workflowsEnabled: true },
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

    it('binds an enrolled preset sandbox directly to a durable PluginWebhookDelivery without a pre-existing AutomationRun', async () => {
        const { account, controller } = await createControllerAccount();
        const presetId = `preset_webhook_${randomUUID()}`;
        const parsedTarget = ExecutionTargetV1Schema.parse({
            kind: 'managedPreset',
            homeId,
            presetId,
            controllerMachineId: controller.id,
        });
        expect(parsedTarget.kind).toBe('managedPreset');

        const route = await db.pluginWebhookRoute.create({
            data: {
                id: `route_${randomUUID()}`,
                opaqueRouteId: `opaque_${randomUUID()}`,
                routingKind: 'accountEndpoint',
                verifierKind: 'github_hmac_sha256_v1',
                enabled: true,
            },
        });
        const endpointBinding = {
            targetMaterializationId: `mat_${randomUUID()}`,
            pluginId: 'happier.channel-telegram',
            webhookContributionId: 'telegram-updates',
            handlerActionId: 'handle-update',
            sourceInstanceId: `source_${randomUUID()}`,
        };
        const endpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `endpoint_${randomUUID()}`,
                accountId: account.id,
                routeId: route.id,
                routingKind: 'accountEndpoint',
                ...endpointBinding,
                targetMachineId: controller.id,
                targetMachineInstallationId: controller.installationId!,
                enabled: true,
                revision: 1,
            },
        });
        const delivery = await db.pluginWebhookDelivery.create({
            data: {
                id: `delivery_${randomUUID()}`,
                endpointId: endpoint.id,
                accountId: account.id,
                routeId: route.id,
                deliveryIdentityDigest: randomUUID().replace(/-/g, '').padEnd(64, 'b').slice(0, 64),
                verifierKind: 'github_hmac_sha256_v1',
                targetMachineId: controller.id,
                targetMachineInstallationId: controller.installationId!,
                targetMaterializationId: endpointBinding.targetMaterializationId,
                targetPluginId: endpointBinding.pluginId,
                targetPluginVersion: '1.0.0',
                endpointRevision: endpoint.revision,
                endpointWebhookContributionId: endpointBinding.webhookContributionId,
                endpointHandlerActionId: endpointBinding.handlerActionId,
                endpointSourceInstanceId: endpointBinding.sourceInstanceId,
                payloadKind: 'plain',
                wireVersion: 1,
                payloadVersion: 1,
                payload: { t: 'plain', v: { update_id: 1 } },
                payloadBytes: 32n,
                state: 'queued',
                attemptCount: 0,
                nextAttemptAt: new Date(),
                metadataDeleteAt: new Date(Date.now() + 86_400_000),
                receivedAt: new Date(),
            },
        });

        const { guest, managed } = await createEnrolledSandbox({
            custodianAccountId: account.id,
            enrolledAccountId: account.id,
            controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId!,
            presetId,
            runId: delivery.id,
        });

        const bound = await inTx(tx => bindPresetAcquiredMachineToWebhookDeliveryInTx(tx, {
            custodianAccountId: account.id,
            homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            deliveryId: delivery.id,
            presetId,
            managedId: managed.id,
            enrolledMachineId: guest.id,
        }));
        expect(bound).toEqual({ bound: true });

        // Replaying with the same enrolled sandbox is idempotent.
        const replayed = await inTx(tx => bindPresetAcquiredMachineToWebhookDeliveryInTx(tx, {
            custodianAccountId: account.id,
            homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            deliveryId: delivery.id,
            presetId,
            managedId: managed.id,
            enrolledMachineId: guest.id,
        }));
        expect(replayed).toEqual({ bound: true, alreadyBound: true });

        const updatedDelivery = await db.pluginWebhookDelivery.findUniqueOrThrow({
            where: { id: delivery.id },
            select: { targetMachineId: true, targetMachineInstallationId: true, revision: true },
        });
        expect(updatedDelivery).toEqual({
            targetMachineId: guest.id,
            targetMachineInstallationId: guest.installationId,
            revision: 1,
        });
    });
});

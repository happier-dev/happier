import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { MACHINE_PLAIN_DATA_KEY_MARKER, computeContentPublicKeyFingerprint, isPlainMachineDataKeyMarker, machineStoredContentMatchesAccountMode, openEncryptedDataKeyEnvelopeV1, signAccountContentKeyBindingV1, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { decryptWithDataKey } from '../../../../../cli/src/api/encryption';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { countAccountManagedServersInTx } from '@/app/plans/accountPlanEntitlement';
import { createPluginWebhookDeliveryIdentityDigestV1 } from '@/app/plugins/webhooks/deliveryIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readStoredOpaquePresetLaunch, storeOpaquePresetLaunch } from './managedRows';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import {
    admitHostedPresetSandbox,
    bindHostedPresetSandboxToAutomationRunInTx,
    bindHostedPresetSandboxToWebhookDeliveryInTx,
    enrollHostedPresetSandboxInTx,
    issueHostedPresetControllerJobCapabilityInTx,
    readHostedPresetAutomationRunJobsInTx,
} from './hostedPresetController';

const pqc = vi.hoisted(() => ({ enabled: false }));
vi.mock('@happier-dev/protocol/crypto/pqcWriterActivation', () => ({
    get pqcWriterActivationEnabled() { return pqc.enabled; },
}));

function createHostedPresetWorkflowTemplate(params: Readonly<{
    homeId: string;
    presetId: string;
    controllerMachineId?: string;
}>): string {
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 2,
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
                        input: { message: { kind: 'literal', value: 'Hosted A2 sandbox run' } },
                    }],
                },
            },
        },
        presetTarget: {
            homeId: params.homeId,
            presetId: params.presetId,
            ...(params.controllerMachineId ? { controllerMachineId: params.controllerMachineId } : {}),
        },
    });
    if (serialized.kind !== 'available') {
        throw new Error('Failed to serialize hosted preset workflow recipe');
    }
    return serialized.serialized;
}

describe('A2 Home-owned hosted preset enrollment and binding seam (real composed storage, zero user daemons)', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>> | undefined;
    const homeId = `srv_${'a'.repeat(32)}`;
    const initialEnv = snapshotEnv();

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-hosted-a2-',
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

    async function createRealLaunchablePreset(accountId: string, presetId: string) {
        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const saved = await app.inject({
                method: 'POST',
                url: '/v1/machines/presets/create',
                headers: { 'x-test-user-id': accountId },
                payload: {
                    homeId,
                    id: presetId,
                    owner: { kind: 'account', accountId },
                    contentEncryptionMode: 'plain',
                    retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' },
                    wakeOnAcceptedMessage: true,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Hosted A2 Sandbox Preset',
                            launch: {
                                provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                                schemaVersion: 1,
                                name: 'Hosted Sandbox',
                                choices: {},
                            },
                        },
                    },
                    recipients: [],
                },
            });
            expect(saved.statusCode, saved.body).toBe(200);
        } finally {
            await app.close();
        }
    }

    it('pins the Home-hosted provider secret revision at admission', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createRealLaunchablePreset(account.id, presetId);
        const preset = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
        const stored = readStoredOpaquePresetLaunch(preset.launch);
        if (stored.content.t !== 'plain') throw new Error('Expected plain preset');
        const hostedProviderSecretRef = { resourceId: 'hosted-secret', resourceRevision: 3 };
        await db.managedMachinePreset.update({ where: { id: presetId }, data: { launch: storeOpaquePresetLaunch({
            ...stored, content: { t: 'plain', v: { ...stored.content.v, hostedProviderSecretRef } },
        }) } });
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, presetId, requesterAccountId: account.id, requestId: randomUUID(),
        }));
        const admitted = await admitHostedPresetSandbox({ job });
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } })).bootstrapCredentialRef)
            .toEqual({ kind: 'shared_resource', ...hostedProviderSecretRef });
    });

    it('seals hosted Machine content for E2EE and refuses inconsistent or plaintext input', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createRealLaunchablePreset(account.id, presetId);
        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, presetId, requesterAccountId: account.id, requestId: randomUUID(),
        }));
        const { machine: managed } = await admitHostedPresetSandbox({ job });
        const enroll = (extra: { encryptedMetadata?: string; dataEncryptionKey?: Uint8Array | null } = {}) =>
            inTx(tx => enrollHostedPresetSandboxInTx(tx, {
                job, managedId: managed.id, installationPublicKey: signing.publicKey,
                nativeResource: { vmId: 'e2ee' }, ...extra,
            }));
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
        await expect(enroll()).rejects.toMatchObject({ code: 'admission_unavailable' });
        expect(await db.machine.count({ where: { accountId: account.id } })).toBe(0);
        await db.account.update({ where: { id: account.id }, data: {
            publicKey: Buffer.from(signing.publicKey).toString('hex'),
            contentPublicKey: content.publicKey,
            contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: content.publicKey }),
        } });
        const marker = new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'));
        await expect(enroll({ encryptedMetadata: 'opaque', dataEncryptionKey: marker })).rejects.toMatchObject({ code: 'admission_unavailable' });
        await expect(enroll({ encryptedMetadata: encodePlainMachineStoredContent({ host: 'leak' }) })).rejects.toMatchObject({ code: 'admission_unavailable' });
        expect(await db.machine.count({ where: { accountId: account.id } })).toBe(0);
        const { enrolledMachineId } = await enroll();
        const stored = await db.machine.findUniqueOrThrow({ where: { id: enrolledMachineId } });
        expect(stored.active).toBe(false);
        expect(isPlainMachineDataKeyMarker(stored.dataEncryptionKey)).toBe(false);
        expect(machineStoredContentMatchesAccountMode({ mode: 'e2ee', metadata: stored.metadata, dataEncryptionKey: stored.dataEncryptionKey })).toBe(true);
        expect(stored.contentPublicKeyFingerprint).toBe(computeContentPublicKeyFingerprint(content.publicKey));
        const opened = openEncryptedDataKeyEnvelopeV1({ envelope: stored.dataEncryptionKey!, recipientSecretKeyOrSeed: content.secretKey });
        expect(opened).not.toBeNull();
        expect(decryptWithDataKey(Buffer.from(stored.metadata, 'base64'), opened!)).toMatchObject({ host: 'hosted-sandbox', platform: 'linux' });
    });

    it('acquires, enrolls, and binds a fresh sandbox with zero pre-existing user Machines or daemons online', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = `preset_a2_${randomUUID()}`;
        await createRealLaunchablePreset(account.id, presetId);

        // Zero user Machines exist anywhere for this Account before the run.
        expect(await db.machine.count({ where: { accountId: account.id } })).toBe(0);

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Offline Hosted A2 Automation',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: createHostedPresetWorkflowTemplate({ homeId, presetId }),
            },
        });

        const now = new Date();
        const admitted = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: `a2-trigger-${randomUUID()}`,
            triggerEvidenceEnvelope: null,
            now,
            recipeFeaturePolicy: { workflowsEnabled: true },
        }));
        expect(admitted.kind).toBe('admitted');
        if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');

        // 1. Stateless runtime_worker discovers the Home-owned job.
        const { jobs } = await inTx(tx => readHostedPresetAutomationRunJobsInTx(tx, { homeId, legacy: false }));
        expect(jobs).toEqual([
            {
                runId: admitted.run.id,
                requesterAccountId: account.id,
                presetId,
                revision: admitted.run.revision,
            },
        ]);

        // 2. Mint job-scoped controller capability — still 0 persistent Machines in DB.
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            requestId: admitted.run.id,
            presetId,
        }));
        expect(await db.machine.count({ where: { accountId: account.id } })).toBe(0);

        // 3. Admit sandbox allocation through canonical admitManagedAcquire (controller: undefined) + verify idempotent replay.
        const acquireFirst = await admitHostedPresetSandbox({ job });
        expect(acquireFirst.machine.controller).toBeUndefined();
        expect(acquireFirst.replayed).toBe(false);
        const acquireReplay = await admitHostedPresetSandbox({ job });
        expect(acquireReplay.replayed).toBe(true);
        expect(acquireReplay.machine.id).toBe(acquireFirst.machine.id);

        // 4. Cross-Account job capability cannot enroll Account A's admitted sandbox.
        const foreignJob = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId,
            requesterAccountId: otherAccount.id,
            requestId: admitted.run.id,
            presetId,
        }));
        const sandboxKeys = tweetnacl.sign.keyPair();
        await expect(inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job: foreignJob,
            managedId: acquireFirst.machine.id,
            nativeResource: { contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, value: { vmId: 'vm-1' } },
            installationPublicKey: sandboxKeys.publicKey,
        }))).rejects.toMatchObject({ code: 'admission_unavailable' });

        // 5. Enroll the fresh sandbox Machine under Home's job-scoped capability + verify idempotent replay.
        const enrolled = await inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job,
            managedId: acquireFirst.machine.id,
            nativeResource: { contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, value: { vmId: 'vm-1' } },
            installationPublicKey: sandboxKeys.publicKey,
        }));
        expect(enrolled.alreadyEnrolled).toBeUndefined();
        const enrolledReplay = await inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job,
            managedId: acquireFirst.machine.id,
            nativeResource: { contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, value: { vmId: 'vm-1' } },
            installationPublicKey: sandboxKeys.publicKey,
        }));
        expect(enrolledReplay).toEqual({
            managedId: acquireFirst.machine.id,
            enrolledMachineId: enrolled.enrolledMachineId,
            installationId: enrolled.installationId,
            alreadyEnrolled: true,
        });
        const differentKey = tweetnacl.sign.keyPair().publicKey;
        const replayWithDifferentKey = () => inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job,
            managedId: acquireFirst.machine.id,
            nativeResource: { contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, value: { vmId: 'vm-1' } },
            installationPublicKey: differentKey,
        }));
        await expect(replayWithDifferentKey()).resolves.toEqual(enrolledReplay);
        const retainedGuest = await db.machine.findUniqueOrThrow({ where: { id: enrolled.enrolledMachineId } });
        expect(Buffer.from(retainedGuest.installationPublicKey!)).toEqual(Buffer.from(sandboxKeys.publicKey));
        pqc.enabled = true;
        try {
            await expect(replayWithDifferentKey()).rejects.toMatchObject({ code: 'enrollment_retired' });
        } finally {
            pqc.enabled = false;
        }

        // 6. Bind the enrolled sandbox directly to the waiting Automation Run.
        const bound = await inTx(tx => bindHostedPresetSandboxToAutomationRunInTx(tx, {
            job,
            managedId: acquireFirst.machine.id,
            enrolledMachineId: enrolled.enrolledMachineId,
        }));
        expect(bound).toEqual({ bound: true });

        // Run now has the fresh sandbox assignment and disappears from hosted pending jobs.
        const updatedRun = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.run.id },
            include: { assignments: true },
        });
        expect(updatedRun.managedCreationId).toBe(acquireFirst.machine.id);
        expect(updatedRun.assignments.map(a => a.machineId)).toEqual([enrolled.enrolledMachineId]);
        expect(await db.machine.count({ where: { accountId: account.id } })).toBe(1);
        const activeManagedServers = await inReadSnapshot(tx => countAccountManagedServersInTx(tx, account.id));
        expect(activeManagedServers).toBe(0);

        const { jobs: remainingJobs } = await inTx(tx => readHostedPresetAutomationRunJobsInTx(tx, { homeId, legacy: false }));
        expect(remainingJobs).toEqual([]);
    });

    it('keeps a Home webhook delivery queued until its enrolled guest can claim the handler', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createRealLaunchablePreset(account.id, presetId);
        const route = await db.pluginWebhookRoute.create({
            data: { opaqueRouteId: randomUUID(), verifierKind: 'telegram_secret_token_v1', routingKind: 'accountEndpoint' },
        });
        const endpoint = await db.pluginWebhookEndpoint.create({ data: {
            id: formatPluginWebhookEndpointIdV1(randomBytes(16)), accountId: account.id, pluginId: 'happier.channel.telegram',
            routeId: route.id, routingKind: route.routingKind,
        } });
        const now = new Date();
        const payload = { t: 'plain', v: {
            v: 1, receivedAtMs: now.getTime(), contentType: null, headers: [], rawBodyBytes: 0, rawBodyBase64: '',
            verified: { verifier: route.verifierKind, providerDeliveryId: '1', credentialVersionId: 'version' },
        } };
        const delivery = await db.pluginWebhookDelivery.create({ data: {
            endpointId: endpoint.id, accountId: account.id, routeId: route.id,
            deliveryIdentityDigest: createPluginWebhookDeliveryIdentityDigestV1({ verifierKind: 'telegram_secret_token_v1',
                routeId: route.id, providerDeliveryId: payload.v.verified.providerDeliveryId }),
            verifierKind: route.verifierKind, executionTarget: { kind: 'managedPreset', homeId, presetId },
            targetPluginId: endpoint.pluginId, targetPluginVersion: '1.0.0', endpointRevision: endpoint.revision,
            endpointWebhookContributionId: 'telegram-updates', endpointHandlerActionId: 'receive',
            endpointSourceInstanceId: randomUUID(), payloadKind: payload.t, payload,
            payloadBytes: BigInt(Buffer.byteLength(JSON.stringify(payload))), wireVersion: 1, payloadVersion: 1,
            state: 'queued', nextAttemptAt: now, receivedAt: now, metadataDeleteAt: new Date(now.getTime() + 60_000),
        } });
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, presetId, requesterAccountId: account.id, requestId: delivery.id,
        }));
        const { machine } = await admitHostedPresetSandbox({ job });
        const { enrolledMachineId } = await inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job, managedId: machine.id, installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            nativeResource: { contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                schemaVersion: 1, value: { vmId: 'webhook-guest' } },
        }));

        await expect(inTx(tx => bindHostedPresetSandboxToWebhookDeliveryInTx(tx, {
            job, managedId: machine.id, enrolledMachineId,
        }))).resolves.toEqual({ bound: false });
        await expect(db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } }))
            .resolves.toMatchObject({ state: 'queued', targetMachineId: null, targetMaterializationId: null });
    });
});

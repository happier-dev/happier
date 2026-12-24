import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { MACHINE_PLAIN_DATA_KEY_MARKER, computeContentPublicKeyFingerprint, isPlainMachineDataKeyMarker, machineStoredContentMatchesAccountMode, openEncryptedDataKeyEnvelopeV1, signAccountContentKeyBindingV1, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { decryptWithDataKey } from '../../../../../cli/src/api/encryption';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount, registerLegacyFullMachine } from '@/testkit/accountEncryption';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { readMachineInstallationRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { openMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { ManagedMachinePresetStoredContentV1Schema, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { countAccountManagedServersInTx } from '@/app/plans/accountPlanEntitlement';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readStoredOpaquePresetLaunch, storeOpaquePresetLaunch } from './managedRows';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import {
    admitHostedPresetSandbox,
    bindHostedPresetSandboxToAutomationRunInTx,
    enrollHostedPresetSandboxInTx,
    issueHostedPresetControllerJobCapabilityInTx,
    readHostedPresetAutomationRunJobsInTx,
} from './hostedPresetController';

const pqc = vi.hoisted(() => ({ enabled: false }));

function createHostedPresetWorkflowTemplate(params: Readonly<{
    homeId: string;
    presetId: string;
    controllerMachineId?: string;
    templateVersion?: number;
}>): string {
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: params.templateVersion ?? 2,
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

    async function createRealLaunchablePreset(accountId: string, presetId: string, stopWhenQuiet?: boolean) {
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
                    ...(stopWhenQuiet === undefined ? {} : { stopWhenQuiet }),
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

    it.each([
        [true, { kind: 'unused', afterMs: 60_000, effect: 'stop' }],
        [false, { kind: 'until-delete' }],
    ] as const)('carries quiet-stop %s into the retention read by the hosted sweep', async (stopWhenQuiet, retention) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createRealLaunchablePreset(account.id, presetId, stopWhenQuiet);
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, presetId, requesterAccountId: account.id, requestId: randomUUID(),
        }));
        const admitted = await admitHostedPresetSandbox({ job });
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } });
        expect(row.retention).toEqual(retention);
    });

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

    it('requires an armed Run before a Home job can launch an encrypted preset', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createRealLaunchablePreset(account.id, presetId);
        const row = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
        const preset = readStoredOpaquePresetLaunch(row.launch);
        if (preset.content.t !== 'plain') throw new Error('Expected plain fixture');
        const { currentRecipient } = await createRotatedE2eeAccount({ existingAccountId: account.id });
        const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
            ownerAccountId: account.id, accountIds: [], teamIds: [], groupIds: [], envelopes: [],
        }));
        const sealed = await sealManagedMachinePresetContentV1({
            homeId, presetId, mode: 'e2ee', content: preset.content.v, randomBytes, recipientCensus: census.recipients,
            actor: { accountId: account.id, readXWingPublicKey: async () => currentRecipient.publicKey },
        });
        await db.managedMachinePreset.update({ where: { id: presetId }, data: { launch: storeOpaquePresetLaunch({
            contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients],
        }) } });
        await expect(inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, presetId, requesterAccountId: account.id, requestId: randomUUID(),
        }))).rejects.toMatchObject({ code: 'automation_rearm_required' });
        expect(await db.managedMachine.count({ where: { custodianAccountId: account.id } })).toBe(0);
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
        expect(decryptWithDataKey(Buffer.from(stored.metadata, 'base64'), opened!)).toMatchObject({ displayName: 'Hosted Sandbox', host: 'hosted-sandbox', platform: 'linux' });
    });

    it('hands a plain computer its sign-in again on replay, but not after its Account became encrypted', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createRealLaunchablePreset(account.id, presetId);
        const signing = tweetnacl.sign.keyPair();
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, presetId, requesterAccountId: account.id, requestId: randomUUID(),
        }));
        const { machine: managed } = await admitHostedPresetSandbox({ job });
        const enroll = () => inTx(tx => enrollHostedPresetSandboxInTx(tx, { job, managedId: managed.id, installationPublicKey: signing.publicKey,
            nativeResource: { vmId: 'plain' }, hostedInstallation: { installationId: 'plain-guest',
                installationEd25519Pk: Buffer.from(signing.publicKey).toString('base64url'),
                installationXWingPk: Buffer.alloc(1216, 7).toString('base64url') } }));
        expect((await enroll()).nativeRegistration).toMatchObject({ kind: 'hosted-plain' });
        expect((await enroll()).nativeRegistration).toMatchObject({ kind: 'hosted-plain' });
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
        await expect(enroll()).rejects.toMatchObject({ code: 'automation_rearm_required' });
    });

    it('seals new hosted Machine content to the enrolled recipient before the Home content switch', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createRealLaunchablePreset(accountId, presetId);
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, presetId, requesterAccountId: accountId, requestId: randomUUID(),
        }));
        const { machine: managed } = await admitHostedPresetSandbox({ job });
        const recoverySecret = new Uint8Array(randomBytes(32));
        const legacySecret = new Uint8Array(randomBytes(32));
        const classical = tweetnacl.box.keyPair.fromSecretKey(legacySecret);
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(classical.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            await registerLegacyFullMachine(app, { accountId, legacySecret });
        }, { authentication: 'real' });
        await enrollE2eeFixtureAccount(accountId, recoverySecret);
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId },
            select: { accountScopedWriteV2At: true } })).toEqual({ accountScopedWriteV2At: null });

        const signing = tweetnacl.sign.keyPair();
        const enroll = (content?: { encryptedMetadata: string; dataEncryptionKey: Uint8Array }) =>
            inTx(tx => enrollHostedPresetSandboxInTx(tx, { job, managedId: managed.id, installationPublicKey: signing.publicKey,
                nativeResource: { vmId: 'enrolled-unrotated' }, ...content }));
        const oldWrap = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'machine', dataKey: randomBytes(32),
            recipientPublicKey: classical.publicKey, randomBytes });
        await expect(enroll({ encryptedMetadata: Buffer.from('opaque').toString('base64'), dataEncryptionKey: oldWrap }))
            .rejects.toMatchObject({ code: 'admission_unavailable' });
        expect(await db.machine.count({ where: { accountId } })).toBe(1);

        const { enrolledMachineId } = await enroll();
        const stored = await db.machine.findUniqueOrThrow({ where: { id: enrolledMachineId } });
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)));
        expect(stored.contentPublicKeyFingerprint).toBe(computeContentPublicKeyFingerprint(recipient.publicKey));
        const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: stored.dataEncryptionKey!, recipient, purpose: 'machine',
            kem: await loadXWingDraft11() });
        expect(dataKey).toHaveLength(32);
        expect(decryptWithDataKey(Buffer.from(stored.metadata, 'base64'), dataKey!)).toMatchObject({ host: 'hosted-sandbox' });
    });

    it('seals the hosted Machine key to the current Account key after rotation and refuses a supplied retired-key wrap', async () => {
        pqc.enabled = true;
        try {
            const plainAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
            const presetId = randomUUID();
            await createRealLaunchablePreset(plainAccount.id, presetId);
            const rotated = await createRotatedE2eeAccount({ seed: 47, existingAccountId: plainAccount.id });
            const signing = tweetnacl.sign.keyPair();
            const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
                homeId, presetId, requesterAccountId: rotated.accountId, requestId: randomUUID(),
            }));
            const { machine: managed } = await admitHostedPresetSandbox({ job });
            const enroll = (extra: { encryptedMetadata?: string; dataEncryptionKey?: Uint8Array | null } = {}) =>
                inTx(tx => enrollHostedPresetSandboxInTx(tx, {
                    job, managedId: managed.id, installationPublicKey: signing.publicKey,
                    nativeResource: { vmId: 'rotated' }, ...extra,
                }));
            const retiredWrap = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'machine', dataKey: randomBytes(32),
                recipientPublicKey: rotated.retiredContent.publicKey, randomBytes: length => new Uint8Array(randomBytes(length)) });
            await expect(enroll({ encryptedMetadata: Buffer.from('opaque').toString('base64'), dataEncryptionKey: retiredWrap }))
                .rejects.toMatchObject({ code: 'admission_unavailable' });
            expect(await db.machine.count({ where: { accountId: rotated.accountId } })).toBe(0);

            const { enrolledMachineId } = await enroll();
            const stored = await db.machine.findUniqueOrThrow({ where: { id: enrolledMachineId } });
            const envelope = new Uint8Array(stored.dataEncryptionKey!);
            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: rotated.retiredContent.secretKey })).toBeNull();
            const opened = openEncryptedDataKeyEnvelopeV1({ envelope, recipient: rotated.currentRecipient, purpose: 'machine',
                kem: await loadXWingDraft11() });
            expect(opened).toHaveLength(32);
            expect(decryptWithDataKey(Buffer.from(stored.metadata, 'base64'), opened!)).toMatchObject({ host: 'hosted-sandbox' });
            expect(stored.contentPublicKeyFingerprint).toBe(computeContentPublicKeyFingerprint(rotated.currentRecipient.publicKey));
        } finally {
            pqc.enabled = false;
        }
    });

    it('enrolls the exact signed Restricted installation and seals one Machine key for both readers', async () => {
        pqc.enabled = true;
        try {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            const presetId = randomUUID();
            await createRealLaunchablePreset(account.id, presetId);
            const seed = 49;
            const rotated = await createRotatedE2eeAccount({ seed, existingAccountId: account.id });
            const current = await inTx(tx => readCurrentAccountPqBindingInTx(tx, account.id));
            if (!current) throw new Error('Expected the rotated Account binding');
            const guestSigning = tweetnacl.sign.keyPair();
            const guestRecipient = await createXWingDraft11Recipient(randomBytes(32));
            const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
                homeId, presetId, requesterAccountId: account.id, requestId: randomUUID(),
            }));
            const { machine: managed } = await admitHostedPresetSandbox({ job });
            const facts = {
                installationId: randomUUID(),
                installationEd25519Pk: encodeBase64(guestSigning.publicKey, 'base64url'),
                installationXWingPk: encodeBase64(guestRecipient.publicKey, 'base64url'),
            };
            const scope = { homeId, accountId: account.id, machineId: randomUUID(), installationId: facts.installationId };
            const binding = await signMachineInstallationBindingV1({
                payload: { v: 1, ...scope, ...facts },
                recoverySecret: new Uint8Array(32).fill(seed + 12),
                accountMlDsa65Pk: current.binding.mlDsa65Pk, randomBytes,
            });
            if (!binding) throw new Error('Expected a signed guest binding');
            const pinnedResource = { vmId: 'pinned-restricted' };
            const enroll = (installation = facts, nativeResource = pinnedResource) => inTx(tx => enrollHostedPresetSandboxInTx(tx, {
                job, managedId: managed.id, installationPublicKey: guestSigning.publicKey, nativeResource,
                restrictedInstallation: { machineId: scope.machineId, installation, binding },
            }));
            await expect(enroll()).rejects.toMatchObject({ code: 'resource_mismatch' });
            const storedLaunch = readStoredOpaquePresetLaunch((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).launch);
            const storedContent = ManagedMachinePresetStoredContentV1Schema.parse(storedLaunch.content);
            if (storedContent.t !== 'plain') throw new Error('Expected the admitted hosted preset content');
            await db.managedMachine.update({ where: { id: managed.id }, data: {
                launch: { ...storedLaunch, content: { t: 'plain', v: { ...storedContent.v, nativeResult: { kind: 'bound', resource: {
                    contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, value: pinnedResource,
                } } } } },
            } });
            await expect(enroll(facts, { vmId: 'foreign-resource' })).rejects.toMatchObject({ code: 'resource_mismatch' });
            const foreignGuest = await createXWingDraft11Recipient(randomBytes(32));
            const substituted = { ...facts, installationXWingPk: encodeBase64(foreignGuest.publicKey, 'base64url') };
            await expect(enroll(substituted)).rejects.toMatchObject({ code: 'admission_unavailable' });
            expect(await db.machine.count({ where: { accountId: account.id } })).toBe(0);

            await expect(enroll()).resolves.toMatchObject({ enrolledMachineId: scope.machineId, installationId: scope.installationId });
            const stored = await db.machine.findUniqueOrThrow({ where: { id: scope.machineId } });
            expect(stored).toMatchObject({ accessClass: 'restricted', installationId: scope.installationId,
                installationBinding: binding, installationXWingPublicKey: guestRecipient.publicKey });
            await expect(inTx(tx => readMachineInstallationRecipientInTx(tx, { machineId: scope.machineId })))
                .resolves.toMatchObject({ status: 'available' });
            expect(stored.dataEncryptionKey).not.toBeNull();
            expect(stored.installationDataEncryptionKey).not.toBeNull();
            const accountKey = await openEncryptedDataKeyEnvelopeV1({ envelope: stored.dataEncryptionKey!,
                recipient: rotated.currentRecipient, purpose: 'machine', kem: await loadXWingDraft11() });
            const guestKey = await openMachineInstallationDataKeyEnvelopeV1({ envelope: stored.installationDataEncryptionKey!,
                recipient: scope, installationXWing: guestRecipient, scope: { purpose: 'machine' } });
            expect(guestKey).toHaveLength(32);
            expect(guestKey).toEqual(accountKey);
            expect(decryptWithDataKey(Buffer.from(stored.metadata, 'base64'), guestKey!)).toMatchObject({ host: 'hosted-sandbox' });
            await expect(enroll()).resolves.toMatchObject({ alreadyEnrolled: true });
            await expect(enroll(substituted)).rejects.toMatchObject({ code: 'admission_unavailable' });
            foreignGuest.secretKey.fill(0);
            guestRecipient.secretKey.fill(0);
        } finally {
            pqc.enabled = false;
        }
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
        }));
        expect(admitted.kind).toBe('admitted');
        if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');

        // A subsequent edit can arm a different revision while this Run is still queued.
        await db.automation.update({ where: { id: automation.id }, data: {
            templateVersion: 3,
            templateCiphertext: createHostedPresetWorkflowTemplate({ homeId, presetId, templateVersion: 3 }),
        } });

        // 1. Stateless runtime_worker discovers the job admitted from revision 2.
        const { jobs } = await inTx(tx => readHostedPresetAutomationRunJobsInTx(tx, { homeId, legacy: false }));
        expect(jobs).toEqual([
            {
                runId: admitted.run.id,
                automationId: automation.id,
                templateVersion: 2,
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
        await expect(replayWithDifferentKey()).rejects.toMatchObject({ code: 'enrollment_retired' });
        const retainedGuest = await db.machine.findUniqueOrThrow({ where: { id: enrolled.enrolledMachineId } });
        expect(Buffer.from(retainedGuest.installationPublicKey!)).toEqual(Buffer.from(sandboxKeys.publicKey));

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

    it.each([
        [
            'retention delete without wakeOnAcceptedMessage',
            { retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' } as const },
            { kind: 'unused', afterMs: 60_000, effect: 'delete' },
            false,
        ],
        [
            'omitted retention and wakeOnAcceptedMessage',
            {},
            { kind: 'unused', afterMs: 3_600_000, effect: 'stop' },
            true,
        ],
    ] as const)('admits hosted preset with %s using canonical defaults', async (_label, policyFields, expectedRetention, expectedWake) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const saved = await app.inject({
                method: 'POST',
                url: '/v1/machines/presets/create',
                headers: { 'x-test-user-id': account.id },
                payload: {
                    homeId,
                    id: presetId,
                    owner: { kind: 'account', accountId: account.id },
                    contentEncryptionMode: 'plain',
                    ...policyFields,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Hosted Default Policy Preset',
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
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, presetId, requesterAccountId: account.id, requestId: randomUUID(),
        }));
        const admitted = await admitHostedPresetSandbox({ job });
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } });
        expect(row.retention).toEqual(expectedRetention);
        expect(row.wakeOnAcceptedMessage).toBe(expectedWake);
    });

});

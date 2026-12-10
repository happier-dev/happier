import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { openTeamControllerArmedWorkflowGrantV1, projectWorkflowMaterializationLaunchFacts, prepareAutomationArmingGrantV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { parseCapabilitiesInvokeResponse } from '@happier-dev/protocol/capabilities/invokeResponse';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { attestTeamControllerArmingKeyV1, signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { signMachineInstallationBindingV1, signMachineInstallationBindingV2, verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { setSavedSecretGrantAutomationScopeInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { prepareArmedWorkflowGrantInTx } from '@/app/automations/automationArmingGrant';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { getMachineInstallationSocketRoom } from '@/app/api/socketRooms';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { forwardManagedInstallationResponse } from './forwardManagedInstallationResponse';

vi.mock('@happier-dev/protocol/crypto/pqcWriterActivation', () => ({ pqcWriterActivationEnabled: true }));

describe('Team Workflow controller arming key request', () => {
    const homeId = 'srv_team_controller_arming';
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-controller-arm-key-', initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('requires both the exact Full installation grant and current Team Saved Secret consent', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 68 });
        const actor = await createRotatedE2eeAccount({ seed: 69 });
        const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId, actor.accountId]));
        const ownerRecipient = recipients.get(owner.accountId);
        const actorRecipient = recipients.get(actor.accountId);
        if (!ownerRecipient || !actorRecipient) throw new Error('Expected both enrolled recipients');
        const installation = { accountId: owner.accountId, machineId: randomUUID(), installationId: randomUUID() };
        const signer = tweetnacl.sign.keyPair();
        const installationXWingSeed = randomBytes(32);
        const opener = await createXWingDraft11Recipient(installationXWingSeed);
        opener.secretKey.fill(0);
        const installationPayload = { v: 1 as const, homeId, ...installation,
            installationEd25519Pk: encodeBase64(signer.publicKey, 'base64url'),
            installationXWingPk: encodeBase64(opener.publicKey, 'base64url') };
        const binding = await signMachineInstallationBindingV1({ payload: installationPayload,
            recoverySecret: new Uint8Array(32).fill(80), accountMlDsa65Pk: ownerRecipient.signedXWingRecipient.binding.mlDsa65Pk, randomBytes });
        if (!binding) throw new Error('Expected the signed installation binding');
        const dataKey = randomBytes(32);
        const [ownerSeal, actorSeal] = await Promise.all([ownerRecipient, actorRecipient].map(current =>
            sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: current.recipient }, purpose: 'machine', dataKey, randomBytes })));
        const ownerEnvelope = decodeBase64(ownerSeal.encryptedDataKey);
        const machine = await db.machine.create({ data: { id: installation.machineId, accountId: owner.accountId,
            kind: 'persistent', accessClass: 'full', installationId: installation.installationId,
            installationPublicKey: signer.publicKey, installationXWingPublicKey: opener.publicKey, installationBinding: binding,
            metadata: 'encrypted-metadata', dataEncryptionKey: ownerEnvelope } });
        const team = await db.team.create({ data: { name: 'Arming controller' } });
        await db.teamMembership.createMany({ data: [owner, actor].map(member => ({ teamId: team.id, accountId: member.accountId, role: 'member' })) });
        await db.machineKeyEnvelope.create({ data: { machineId: machine.id, recipientAccountId: actor.accountId,
            encryptedDataKey: decodeBase64(actorSeal.encryptedDataKey),
            machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(ownerEnvelope),
            recipientContentPublicKeyFingerprint: actorSeal.recipientContentPublicKeyFingerprint } });

        const saved = await db.savedSecretResource.create({ data: {
            ownerAccountId: owner.accountId, displayName: 'Team resource', kind: 'value',
            encryptionMode: 'e2ee', storedContent: 'opaque-value',
            teamGrants: { create: { teamId: team.id, createdByAccountId: owner.accountId } },
        } });
        const setConsent = (allowed: boolean) => inTx(tx => setSavedSecretGrantAutomationScopeInTx(tx, {
            accountId: owner.accountId, authentication: { authenticationAuthority: 'present_user' },
            resourceId: saved.id, expectedRevision: saved.revision,
            automationScope: { grant: { kind: 'team', teamId: team.id }, allowed },
        }));
        const resources = [{ kind: 'savedSecret' as const, ownerAccountId: owner.accountId,
            resourceId: saved.id, resourceRevision: saved.revision }];
        const scope = { v: 1 as const, homeId, accountId: actor.accountId, automationId: randomUUID(), templateVersion: 1,
            armingGrantId: randomUUID(), presetId: randomUUID(), resources, expiresAtMs: Date.now() + 60_000,
            capability: 'restrictedEnrollmentAndFirstRun' as const, delegate: { kind: 'teamController' as const, ...installation } };
        const issued = await attestTeamControllerArmingKeyV1({ scope, installationSecretKey: signer.secretKey });
        const method = `${machine.id}:${RPC_METHODS.CAPABILITIES_INVOKE}`;
        const receiver = vi.fn(async () => ({ ok: true, result: issued }));
        const target = { id: 'target', data: { clientType: 'machine-scoped', userId: owner.accountId,
            machineId: machine.id, verifiedMachineInstallationId: installation.installationId, rpcRegisteredMethods: [method] },
            timeout: () => ({ emitWithAck: receiver }) };
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === getMachineInstallationSocketRoom(owner.accountId, machine.id, installation.installationId) || room === target.id ? [target] : []);
        const socket = createAuthenticatedFakeSocket({ id: 'arming-device', data: {
            userId: actor.accountId, clientType: 'user-scoped', authTokenKind: 'account',
        } }) as unknown as Socket;
        const call = (params = scope) => forwardManagedInstallationResponse({ io, socket, actorAccountId: actor.accountId,
            method, params: { id: 'tool.systemTasks', method: 'attestAutomationArmingKey', params },
            inboundAuthorization: undefined, timeoutMs: 1_000 });

        await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'team', teamId: team.id,
            accessLevel: 'view', createdByAccountId: owner.accountId } });
        await expect(call()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(receiver).not.toHaveBeenCalled();
        await expect(setConsent(true)).resolves.toMatchObject({ ok: true });
        const response = await call();
        expect(response).toMatchObject({ ok: true, result: { ok: true, result: { installation: binding, ...issued } } });
        expect(receiver).toHaveBeenCalledOnce();
        const delegation = await signRestrictedArmingDelegationV1({ scope: issued.scope,
            accountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk, recoverySecret: new Uint8Array(32).fill(81),
            randomBytes, teamControllerProof: { installation: binding, signature: issued.installationSignature } });
        expect(delegation?.delegate).toEqual(issued.scope.delegate);

        await expect(call({ ...scope, delegate: { ...scope.delegate, installationId: randomUUID() } }))
            .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        await expect(setConsent(false)).resolves.toMatchObject({ ok: true });
        await expect(call()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(receiver).toHaveBeenCalledOnce();
        await expect(setConsent(true)).resolves.toMatchObject({ ok: true });
        const definition = { workspace: { directory: '/test' }, executionTarget: { kind: 'session' as const },
            inlineDefinition: { version: 1 as const, blocks: [{ kind: 'wait' as const, id: 'wait',
                document: { text: 'Wait', references: [], attachments: [] } }] } };
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: scope.templateVersion,
            presetTarget: { homeId, presetId: scope.presetId, controllerMachineId: machine.id },
            workflow: { t: 'plain', v: definition }, triggerEvidence: null });
        if (recipe.kind !== 'available') throw new Error('Expected the Team Workflow recipe fixture');
        const grant = await prepareAutomationArmingGrantV1({ kind: 'team-device', material: { v: 1, definition,
            scope: { homeId, accountId: actor.accountId, automationId: scope.automationId, templateVersion: scope.templateVersion,
                armingGrantId: scope.armingGrantId, presetId: scope.presetId },
            launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
            runKeyCensus: { ownerAccountId: actor.accountId,
                ownerAccountCurrentness: { mode: 'e2ee', version: 2, contentKeyFingerprint: 'fixture' },
                ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(actorRecipient.recipient.publicKey),
                    bindingFingerprint: actorRecipient.recipient.bindingFingerprint } } },
            resources, expiresAtMs: scope.expiresAtMs, nowMs: Date.now(), installation: installationPayload,
            requesterBinding: actorRecipient.signedXWingRecipient, controllerAccountMlDsa65Pk: ownerRecipient.signedXWingRecipient.binding.mlDsa65Pk,
            requesterXWingPublicKey: actorRecipient.recipient.publicKey, randomBytes,
            signDelegation: (delegationScope, teamControllerProof) => signRestrictedArmingDelegationV1({ scope: delegationScope,
                accountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk,
                recoverySecret: new Uint8Array(32).fill(81), randomBytes,
                ...(teamControllerProof ? { teamControllerProof } : {}) }),
            requestAttestation: async requested => {
                receiver.mockResolvedValueOnce({ ok: true, result: await attestTeamControllerArmingKeyV1({
                    scope: requested, installationSecretKey: signer.secretKey,
                }) });
                const reply = await call(requested);
                const result = reply?.ok ? parseCapabilitiesInvokeResponse(reply.result) : null;
                return result?.ok ? result.result : null;
            },
        });
        if (!grant) throw new Error('Expected the present device to write a Team arm');
        const persist = () => inTx(tx => prepareArmedWorkflowGrantInTx(tx, {
            accountId: actor.accountId, automationId: scope.automationId, enabled: true, scopeSessionId: null,
            templateCiphertext: recipe.serialized, templateVersion: scope.templateVersion, grant,
        }));
        const retained = await persist();
        expect(retained).toMatchObject({ accountId: actor.accountId, armingDelegation: grant.armingDelegation });
        const guestRecipient = await createXWingDraft11Recipient(randomBytes(32));
        guestRecipient.secretKey.fill(0);
        const guest = { homeId, accountId: actor.accountId, machineId: randomUUID(), installationId: randomUUID(),
            installationEd25519Pk: encodeBase64(tweetnacl.sign.keyPair().publicKey, 'base64url'),
            installationXWingPk: encodeBase64(guestRecipient.publicKey, 'base64url') };
        const runId = randomUUID();
        const runScope = { ...guest, automationId: scope.automationId, templateVersion: scope.templateVersion,
            armingGrantId: scope.armingGrantId, runId, automationRunId: runId, managedId: randomUUID() };
        const currentController = { kind: 'teamController' as const, ...installation };
        const verify = (binding: unknown) => verifyMachineInstallationBindingV1({ binding, expected: { v: 1, ...guest },
            accountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk,
            delegated: { currentArm: retained, presetId: scope.presetId, scope: runScope, delegate: currentController, nowMs: Date.now() } });
        const prepared = await openTeamControllerArmedWorkflowGrantV1({ grant: retained, presetId: scope.presetId,
            nowMs: Date.now(), installation: installationPayload, installationEd25519SecretKey: signer.secretKey,
            installationXWingSeed, requesterBinding: actorRecipient.signedXWingRecipient,
            use: async ({ material, delegation, delegateSigningSeed }) => ({ definition: material.definition,
                binding: await signMachineInstallationBindingV2({ scope: runScope, delegation, delegateSigningSeed, randomBytes }) }),
        });
        expect(prepared?.definition).toMatchObject(definition);
        await expect(verify(prepared?.binding)).resolves.toMatchObject({ v: 2, ...guest });
        await expect(setConsent(false)).resolves.toMatchObject({ ok: true });
        await expect(persist()).rejects.toThrow('automation_resource_consent_required');
        await expect(setConsent(true)).resolves.toMatchObject({ ok: true });
        await db.machineGrant.deleteMany({ where: { machineId: machine.id } });
        await expect(call()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        await expect(persist()).rejects.toThrow('automation_controller_online_required');
        expect(receiver).toHaveBeenCalledTimes(2);
        installationXWingSeed.fill(0);
        signer.secretKey.fill(0);
    });
});

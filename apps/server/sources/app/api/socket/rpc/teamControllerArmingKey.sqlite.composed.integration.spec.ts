import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { AutomationV3WorkerClaimResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { openTeamControllerArmedWorkflowGrantV1, projectWorkflowMaterializationLaunchFacts, prepareAutomationArmingGrantV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationTriggerDefinitionBindingV1Schema, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1, openAutomationRunTriggerEvidenceForInstallationV1, sealAutomationRunTriggerEvidenceEnvelopeV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { parseCapabilitiesInvokeResponse } from '@happier-dev/protocol/capabilities/invokeResponse';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { attestTeamControllerArmingKeyV1, signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { signMachineInstallationBindingV1, signMachineInstallationBindingV2, verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { WORKFLOW_ADMISSION_REVIEW_SLOT_V1, WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1,
    WORKFLOW_RUN_STORAGE_HTTP_PATH, workflowAdmissionReviewIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { setSavedSecretGrantAutomationScopeInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { prepareArmedWorkflowGrantInTx, readArmedWorkflowStartForRunInTx, withdrawQueuedArmedWorkflowStartsInTx } from '@/app/automations/automationArmingGrant';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { AUTOMATION_WORKER_CLAIM_HTTP_PATH } from '@/app/api/routes/automations/automationWorkerPublisher';
import { getMachineInstallationSocketRoom } from '@/app/api/socketRooms';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedPluginInstallationPublisherHeader } from '@/testkit/pluginInstallationPublisherTestkit';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { forwardManagedInstallationResponse } from './forwardManagedInstallationResponse';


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
            armingGrantId: randomUUID(), presetId: randomUUID(), resources,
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

        const readInstallation = (overrides: { installationId?: string } = {}) => forwardManagedInstallationResponse({
            io, socket, actorAccountId: actor.accountId, method,
            params: { id: 'tool.systemTasks', method: 'readAutomationArmingInstallation',
                params: { homeId, accountId: actor.accountId, machineId: machine.id, installationId: installation.installationId,
                    resources, ...overrides } },
            inboundAuthorization: undefined, timeoutMs: 1_000,
        });

        await expect(readInstallation()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'team', teamId: team.id,
            accessLevel: 'view', createdByAccountId: owner.accountId } });
        await expect(call()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(receiver).not.toHaveBeenCalled();
        await expect(setConsent(true)).resolves.toMatchObject({ ok: true });
        await expect(readInstallation()).resolves.toMatchObject({ ok: true, result: { ok: true, result: {
            installation: binding, signedXWingRecipient: ownerRecipient.signedXWingRecipient,
            recipientEd25519Pk: ownerRecipient.recipientEd25519Pk,
        } } });
        await expect(readInstallation({ installationId: randomUUID() }))
            .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(receiver).not.toHaveBeenCalled();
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
        const material = { type: 'contentRoot' as const, contentRoot: actor.rotatedRoot };
        const accountCurrentness = await inReadSnapshot(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, actor.accountId));
        if (accountCurrentness?.mode !== 'e2ee' || accountCurrentness.contentKeyFingerprint === null) {
            throw new Error('Expected the current E2EE Account');
        }
        const encryption = { kind: 'available' as const,
            witness: { ...accountCurrentness, mode: accountCurrentness.mode, contentKeyFingerprint: accountCurrentness.contentKeyFingerprint },
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }),
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
        };
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: scope.templateVersion,
            presetTarget: { homeId, presetId: scope.presetId, controllerMachineId: machine.id },
            workflow: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: encryption.writePolicy, kind: 'automation_template_payload', material, payload: definition, randomBytes,
            }) }, triggerEvidence: null });
        if (recipe.kind !== 'available') throw new Error('Expected the Team Workflow recipe fixture');
        const grant = await prepareAutomationArmingGrantV1({ kind: 'team-device', material: { v: 1, definition,
            scope: { homeId, accountId: actor.accountId, automationId: scope.automationId, templateVersion: scope.templateVersion,
                armingGrantId: scope.armingGrantId, presetId: scope.presetId },
            launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
            runKeyCensus: { ownerAccountId: actor.accountId,
                ownerAccountCurrentness: accountCurrentness,
                ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(actorRecipient.recipient.publicKey),
                    bindingFingerprint: actorRecipient.recipient.bindingFingerprint } } },
            resources, installation: installationPayload,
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
            delegated: { currentArm: retained, presetId: scope.presetId, scope: runScope, delegate: currentController } });
        const prepared = await openTeamControllerArmedWorkflowGrantV1({ grant: retained, presetId: scope.presetId,
            installation: installationPayload, installationEd25519SecretKey: signer.secretKey,
            installationXWingSeed, requesterBinding: actorRecipient.signedXWingRecipient,
            use: async ({ material, delegation, delegateSigningSeed }) => ({ definition: material.definition,
                binding: await signMachineInstallationBindingV2({ scope: runScope, delegation, delegateSigningSeed, randomBytes }) }),
        });
        expect(prepared?.definition).toMatchObject(definition);
        await expect(verify(prepared?.binding)).resolves.toMatchObject({ v: 2, ...guest });
        const triggerBinding = AutomationTriggerDefinitionBindingV1Schema.parse({
            v: 1, automationId: scope.automationId, triggerId: randomUUID(), triggerRevision: 3,
            triggerKind: 'pluginEvent', eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' },
            sourceSelectorId: randomUUID(),
        });
        if (triggerBinding.triggerKind !== 'pluginEvent') throw new Error('Expected the Event trigger fixture');
        const triggerEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', writePolicy: encryption.writePolicy, randomBytes,
            material,
            binding: triggerBinding, definition: { defaultApprovalProfileId: 'review' },
        });
        await db.automation.create({ data: { id: scope.automationId, accountId: actor.accountId, name: 'Team Workflow',
            templateVersion: scope.templateVersion, templateCiphertext: recipe.serialized, armedWorkflowGrant: { ...retained },
            triggers: { create: { id: triggerBinding.triggerId, kind: triggerBinding.triggerKind, revision: triggerBinding.triggerRevision,
                eventPluginId: triggerBinding.eventRef.pluginId, eventLocalId: triggerBinding.eventRef.localId,
                sourceSelectorId: triggerBinding.sourceSelectorId, sourceContractVersion: 1,
                observationTransport: 'checkpointedPull', definitionEnvelope: JSON.stringify(triggerEnvelope) } },
        } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const read = (accountId: string, revision = triggerBinding.triggerRevision) => app.inject({
                method: 'GET', headers: { 'x-test-user-id': accountId },
                url: `/v3/automations/${scope.automationId}/trigger-recipient-context?triggerId=${triggerBinding.triggerId}&triggerRevision=${revision}`,
            });
            const current = await read(actor.accountId);
            expect(current.statusCode, current.body).toBe(200);
            expect(current.json()).toMatchObject({ grant: retained, presetId: scope.presetId,
                requesterBinding: actorRecipient.signedXWingRecipient, installationBinding: binding,
                controllerAccountMlDsa65Pk: ownerRecipient.signedXWingRecipient.binding.mlDsa65Pk,
                triggerDefinition: { binding: triggerBinding, envelope: triggerEnvelope },
            });
            expect((await read(owner.accountId)).statusCode).toBe(404);
            expect((await read(actor.accountId, triggerBinding.triggerRevision + 1)).statusCode).toBe(404);
            await expect(setConsent(false)).resolves.toMatchObject({ ok: true });
            expect((await read(actor.accountId)).statusCode).toBe(404);
            await expect(setConsent(true)).resolves.toMatchObject({ ok: true });
        });
        const { triggerId, triggerRevision } = triggerBinding;
        const triggerApproval = { defaultApprovalProfileId: 'review' };
        const placedTarget = { homeId, presetId: scope.presetId, controllerMachineId: machine.id,
            controllerInstallationId: installationPayload.installationId };
        const headSha = 'a'.repeat(40);
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' } as const;
        const freezeOccurrence = async (id: string, placement: 'controller' | 'direct') => {
            const event = { v: 1, kind: 'pluginEvent', eventRef: triggerBinding.eventRef,
                sourceSelectorId: triggerBinding.sourceSelectorId, occurrenceId: id,
                occurredAt: 1, payload: { pullRequest: { id: '17', number: 17, action: 'opened',
                    headSha, headRef: 'review', baseRef: 'main', baseRepository: repository, headRepository: repository,
                    author: { id: '101', login: 'contributor', kind: 'human' }, authorAssociation: 'external',
                } } } as const;
            const evidence = { ...event, sourceInstanceId: 'team-source', sourceContractVersion: 1,
                observationReceivedAt: 2, filter: { version: null, result: 'matched' } } as const;
            const occurrence = { triggerId, triggerRevision, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: event }) };
            const triggerEvidence = await sealAutomationRunTriggerEvidenceEnvelopeV1({
                material, evidence, writePolicy: encryption.writePolicy, randomBytes,
                installationRecipient: { grant: retained, presetId: scope.presetId,
                    requesterBinding: actorRecipient.signedXWingRecipient, installation: installationPayload,
                    installationBinding: binding, controllerAccountMlDsa65Pk: ownerRecipient.signedXWingRecipient.binding.mlDsa65Pk,
                    accountSigningSeed: deriveAccountSigningSeedV2(new Uint8Array(32).fill(81)), occurrence, triggerApproval },
            });
            await db.automationRun.create({ data: {
                id, automationId: scope.automationId, accountId: actor.accountId,
                ...encodeAutomationRunCause({ kind: 'trigger', triggerKind: 'pluginEvent', ...occurrence, occurredAt: event.occurredAt,
                    evidence: { eventRef: triggerBinding.eventRef, sourceSelectorId: triggerBinding.sourceSelectorId } }),
                scheduledAt: new Date(1), dueAt: new Date(1),
                workflowCustodyState: 'pending',
                executionInputEnvelope: createCanonicalJsonSigningInput(recipe.recipe.workflow),
                triggerEvidenceEnvelope: JSON.stringify(triggerEvidence),
                occurrenceEvidenceEqualityTag: deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1({
                    encryption, accountId: actor.accountId, automationId: scope.automationId, triggerId, evidence: event,
                }).occurrenceEvidenceEqualityTag,
                ...(placement === 'direct' ? {
                    admittedPresetPlacement: { kind: 'none' },
                    assignments: { create: { machineId: machine.id, admittedMachineInstallationId: installation.installationId } },
                } : {
                    admittedPresetPlacement: { kind: 'controller', ...placedTarget, templateVersion: scope.templateVersion },
                }),
            } });
            return { evidence, occurrence, triggerEvidence };
        };
        const { evidence, occurrence, triggerEvidence } = await freezeOccurrence(runId, 'controller');
        const readStart = (target: typeof placedTarget) => inReadSnapshot(tx => readArmedWorkflowStartForRunInTx(tx, {
            accountId: actor.accountId, runId, placedTarget: target,
        }));
        const start = await readStart(placedTarget);
        expect(start.status).toBe('available');
        expect(start).toMatchObject({ teamController: { presetId: scope.presetId, installation: installationPayload },
            frozenInputs: { triggerOccurrence: occurrence, triggerEvidenceEnvelope: JSON.stringify(triggerEvidence) } });
        await expect(inReadSnapshot(tx => readArmedWorkflowStartForRunInTx(tx, {
            accountId: owner.accountId, runId, placedTarget,
        }))).resolves.toEqual({ status: 'no_run' });
        await expect(openAutomationRunTriggerEvidenceForInstallationV1({
            installation: installationPayload, grant: retained, presetId: scope.presetId,
            requesterBinding: actorRecipient.signedXWingRecipient, installationXWingSeed, occurrence, envelope: triggerEvidence,
        })).resolves.toEqual({ evidence, triggerApproval });
        await expect(readStart({ ...placedTarget, controllerInstallationId: randomUUID() }))
            .resolves.toEqual({ status: 'automation_rearm_required' });
        await expect(inReadSnapshot(tx => readArmedWorkflowStartForRunInTx(tx, { accountId: actor.accountId, runId })))
            .resolves.toMatchObject({ status: 'automation_rearm_required' });
        await db.automationTrigger.update({ where: { id: triggerId }, data: { revision: triggerRevision + 1 } });
        await expect(readStart(placedTarget)).resolves.toEqual({ status: 'automation_rearm_required' });
        await db.automationTrigger.update({ where: { id: triggerId }, data: { revision: triggerRevision } });
        await db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID() } });
        await expect(readStart(placedTarget)).resolves.toEqual({ status: 'automation_rearm_required' });
        await db.machine.update({ where: { id: machine.id }, data: { installationId: installation.installationId } });
        await expect(setConsent(false)).resolves.toMatchObject({ ok: true });
        await expect(readStart(placedTarget)).resolves.toEqual({ status: 'automation_rearm_required' });
        await expect(persist()).rejects.toThrow('automation_resource_consent_required');
        await expect(setConsent(true)).resolves.toMatchObject({ ok: true });
        await inTx(async tx => {
            await withdrawQueuedArmedWorkflowStartsInTx(tx, {
                accountId: actor.accountId, automationId: scope.automationId, now: new Date(),
            });
            await tx.automation.update({ where: { id: scope.automationId }, data: { armedWorkflowGrant: prismaRuntime.DbNull } });
        });
        await expect(readStart(placedTarget)).resolves.toEqual({ status: 'automation_rearm_required' });
        await expect(db.automationRun.findUnique({ where: { id: runId }, select: { state: true, attempt: true, errorCode: true } }))
            .resolves.toEqual({ state: 'failed', attempt: 0, errorCode: 'automation_rearm_required' });
        await db.automation.update({ where: { id: scope.automationId }, data: { armedWorkflowGrant: { ...retained } } });
        const directRunId = randomUUID();
        const direct = await freezeOccurrence(directRunId, 'direct');
        await withAuthenticatedTestApp(app => {
            registerAutomationV3Routes(app);
            registerWorkflowRunStorageRoutes(app);
        }, async app => {
            const claim = (accountId: string, exactRunId?: string, installationId = installation.installationId) => {
                const body = { machineId: machine.id, scope: 'workflow', leaseDurationMs: 30_000,
                    ...(exactRunId ? { teamArmedRunId: exactRunId } : {}) };
                return app.inject({ method: 'POST', url: AUTOMATION_WORKER_CLAIM_HTTP_PATH, payload: body,
                    headers: {
                        'x-test-user-id': accountId,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair: signer, machineId: machine.id, installationId,
                            path: AUTOMATION_WORKER_CLAIM_HTTP_PATH, body, nonce: randomUUID(),
                        }),
                    },
                });
            };
            const generic = await claim(actor.accountId);
            expect(generic.statusCode, generic.body).toBe(200);
            expect(generic.json()).toMatchObject({ run: null });
            await expect(db.automationRun.findUnique({ where: { id: directRunId }, select: { state: true, attempt: true } }))
                .resolves.toEqual({ state: 'queued', attempt: 0 });
            const expectRefusal = async (result: ReturnType<typeof claim>) => {
                const refused = await result;
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toEqual({ error: 'automation_rearm_required' });
                await expect(db.automationRun.findUnique({ where: { id: directRunId }, select: { state: true, attempt: true } }))
                    .resolves.toEqual({ state: 'queued', attempt: 0 });
            };
            await expectRefusal(claim(actor.accountId, directRunId));
            await expectRefusal(claim(owner.accountId, directRunId, randomUUID()));
            await db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID() } });
            await expectRefusal(claim(owner.accountId, directRunId));
            await db.machine.update({ where: { id: machine.id }, data: { installationId: installation.installationId } });
            await db.automationTrigger.update({ where: { id: triggerId }, data: { revision: triggerRevision + 1 } });
            await expectRefusal(claim(owner.accountId, directRunId));
            await db.automationTrigger.update({ where: { id: triggerId }, data: { revision: triggerRevision } });
            await db.automation.update({ where: { id: scope.automationId }, data: { armedWorkflowGrant: prismaRuntime.DbNull } });
            await expectRefusal(claim(owner.accountId, directRunId));
            await db.automation.update({ where: { id: scope.automationId }, data: { armedWorkflowGrant: { ...retained } } });
            const installed = await claim(owner.accountId, directRunId);
            expect(installed.statusCode, installed.body).toBe(200);
            const admitted = AutomationV3WorkerClaimResponseSchema.parse(installed.json());
            expect(admitted).toMatchObject({
                run: { id: directRunId, attempt: 1 },
                teamArmedStart: { grant: retained, teamController: { presetId: scope.presetId, installation: installationPayload },
                    frozenInputs: { triggerOccurrence: direct.occurrence, triggerEvidenceEnvelope: JSON.stringify(direct.triggerEvidence) } },
            });
            if (!admitted.run || !admitted.accountCurrentness) throw new Error('Expected the Team first claim');
            const storageBody = {
                operation: 'accepted-snapshot.resolve', publisherMachineId: machine.id, runId: directRunId,
                automationId: scope.automationId, expectedAttempt: 1, expectedRevision: admitted.run.revision,
                accountCurrentness: admitted.accountCurrentness, definitionEnvelope: createCanonicalJsonSigningInput(recipe.recipe.workflow),
                acceptedEnvelope: 'stale-arm-must-refuse-before-content', teamArmingGrantId: randomUUID(),
            };
            const staleStart = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, payload: storageBody,
                headers: { 'x-test-user-id': owner.accountId,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair: signer, machineId: machine.id, installationId: installation.installationId,
                        path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body: storageBody, nonce: randomUUID(),
                    }),
                },
            });
            expect(staleStart.statusCode, staleStart.body).toBe(403);
            expect(staleStart.json()).toEqual({ error: 'run_access_denied' });
            const failurePath = `/v3/automations/runs/${directRunId}/fail`;
            const failureBody = { machineId: machine.id, attempt: 1, accountCurrentness: admitted.accountCurrentness,
                errorCode: 'automation_rearm_required', errorDetailEnvelope: null };
            const failStart = (installationId: string) => app.inject({ method: 'POST', url: failurePath, payload: failureBody,
                headers: { 'x-test-user-id': owner.accountId,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair: signer, machineId: machine.id, installationId, path: failurePath,
                        body: failureBody, nonce: randomUUID(),
                    }),
                },
            });
            expect((await failStart(randomUUID())).statusCode).toBe(401);
            const invocationId = workflowAdmissionReviewIdV1(directRunId);
            const runDataKey = randomBytes(32);
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'e2ee', runDataKey, randomBytes,
                binding: { v: 1, purpose: 'invocation_progress', accountId: actor.accountId,
                    runId: directRunId, recordId: invocationId, ...WORKFLOW_ADMISSION_REVIEW_SLOT_V1 },
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: '0',
                    invocationPath: { blockId: WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1, scope: [] },
                    logicalInvocationRecordId: invocationId, wait: { waitKind: WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1 },
                    input: { occurrenceKey: direct.occurrence.occurrenceKey, headSha,
                        repository: 'acme/widgets', number: 17, author: 'contributor' } },
            }));
            const recipient = await sealAccountRecipientDataKey({ recipient: { kind: 'other',
                recipient: projectVerifiedOtherResourceRecipientV1(actorRecipient.signedXWingRecipient.binding) },
                purpose: 'workflow-run', dataKey: runDataKey, randomBytes });
            const parkBody = { operation: 'invocations.record_admission', publisherMachineId: machine.id, runId: directRunId,
                teamArmingGrantId: retained.armingGrantId, parentAttempt: 1, expectedRevision: admitted.run.revision,
                accountCurrentness: admitted.accountCurrentness, occurrenceKey: direct.occurrence.occurrenceKey,
                decision: 'waiting_for_review', contentEnvelope, recipientKeyEnvelopes: [recipient] };
            const parked = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, payload: parkBody,
                headers: { 'x-test-user-id': owner.accountId,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair: signer, machineId: machine.id, installationId: installation.installationId,
                        path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body: parkBody, nonce: randomUUID(),
                    }),
                },
            });
            expect(parked.statusCode, parked.body).toBe(200);
            const approvalBody = { operation: 'invocations.complete_review', runId: directRunId, invocationId,
                invocationAttempt: '0', expectedContentRevision: '0', accountCurrentness: admitted.accountCurrentness,
                mode: 'use_result', contentEnvelope };
            for (const [accountId, status] of [[owner.accountId, 404], [actor.accountId, 200]] as const) {
                const response = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    payload: approvalBody, headers: { 'x-test-user-id': accountId } });
                expect(response.statusCode, response.body).toBe(status);
                if (status === 404) expect(response.json()).toEqual({ error: 'run_not_found' });
            }
            const resumed = await claim(owner.accountId, directRunId);
            expect(resumed.statusCode, resumed.body).toBe(200);
            const resumedDelivery = AutomationV3WorkerClaimResponseSchema.parse(resumed.json());
            expect(resumedDelivery).toMatchObject({
                run: { id: directRunId, attempt: 2 },
                teamArmedStart: { grant: retained, frozenInputs: { triggerOccurrence: direct.occurrence } },
            });
            const { run: resumedClaim, teamArmedStart } = resumedDelivery;
            if (!resumedClaim || !teamArmedStart) throw new Error('Expected the resumed Team claim');
            expect(AutomationV3WorkerClaimResponseSchema.safeParse({
                ...resumedDelivery,
                teamArmedStart: { ...teamArmedStart, frozenInputs: { ...teamArmedStart.frozenInputs,
                    triggerOccurrence: { ...direct.occurrence, triggerRevision: triggerRevision + 1 },
                } },
            }).success).toBe(false);
            const readAdmission = (teamArmingGrantId: string) => {
                const payload = { operation: 'invocations.read_admission', publisherMachineId: machine.id,
                    runId: directRunId, teamArmingGrantId, parentAttempt: resumedClaim.attempt,
                    expectedRevision: resumedClaim.revision, occurrenceKey: direct.occurrence.occurrenceKey };
                return app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, payload,
                    headers: { 'x-test-user-id': owner.accountId,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair: signer, machineId: machine.id, installationId: installation.installationId,
                            path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body: payload, nonce: randomUUID(),
                        }),
                    },
                });
            };
            const staleRead = await readAdmission(randomUUID());
            expect(staleRead.statusCode, staleRead.body).toBe(403);
            expect(staleRead.json()).toEqual({ error: 'run_access_denied' });
            const resumedAdmission = await readAdmission(retained.armingGrantId);
            expect(resumedAdmission.statusCode, resumedAdmission.body).toBe(200);
            expect(resumedAdmission.json()).toMatchObject({
                invocation: { index: { id: invocationId, lifecycle: 'completed' }, contentEnvelope },
            });
        });
        await db.machineGrant.deleteMany({ where: { machineId: machine.id } });
        await expect(call()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        await expect(persist()).rejects.toThrow('automation_controller_online_required');
        expect(receiver).toHaveBeenCalledTimes(2);
        installationXWingSeed.fill(0);
        signer.secretKey.fill(0);
    });
});

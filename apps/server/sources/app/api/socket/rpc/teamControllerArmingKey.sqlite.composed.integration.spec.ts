import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountArmedWorkflowGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { openTeamControllerArmedWorkflowGrantV1, projectWorkflowMaterializationLaunchFacts, prepareAutomationArmingGrantV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationTriggerDefinitionBindingV1Schema, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1, openAutomationRunTriggerEvidenceForInstallationV1, sealAutomationRunTriggerEvidenceEnvelopeV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { CapabilitiesInvokeResponse } from '@happier-dev/protocol/capabilities';
import { parseCapabilitiesInvokeResponse } from '@happier-dev/protocol/capabilities/invokeResponse';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { attestTeamControllerArmingKeyV1, signRestrictedArmingDelegationV1, TeamControllerArmingKeyCapabilityRequestV1Schema } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { ManagedRestrictedEnrollmentContextV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { signMachineInstallationBindingV1, signMachineInstallationBindingV2, verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { OWN_MACHINE_ACCOUNT_KEYS_MESSAGE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { setSavedSecretGrantAutomationScopeInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { prepareArmedWorkflowGrantInTx, readArmedWorkflowStartForRunInTx, withdrawQueuedArmedWorkflowStartsInTx } from '@/app/automations/automationArmingGrant';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { getMachineInstallationSocketRoom } from '@/app/api/socketRooms';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
import { readMachinePresetRecipientCensus } from '@/app/machines/managed/machinePresetService';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { startRedisAdapterRecoveryCluster } from '@/testkit/redisAdapterRecoveryCluster';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { forwardManagedInstallationResponse } from './forwardManagedInstallationResponse';
import { registerSocketRpcHandlers } from './registerSocketRpcHandlers';


describe('Arming key request to the person\'s own controller', () => {
    const homeId = 'srv_team_controller_arming';
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-controller-arm-key-', initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('requires the exact own Full installation and current consent for a Team Saved Secret', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 68 });
        const actor = await createRotatedE2eeAccount({ seed: 69 });
        const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId, actor.accountId]));
        const ownerRecipient = recipients.get(owner.accountId);
        const actorRecipient = recipients.get(actor.accountId);
        if (!ownerRecipient || !actorRecipient) throw new Error('Expected both enrolled recipients');
        const installation = { accountId: actor.accountId, machineId: randomUUID(), installationId: randomUUID() };
        const signer = installationKeyPairFixture();
        const installationXWingSeed = randomBytes(32);
        const opener = await createXWingDraft11Recipient(installationXWingSeed);
        opener.secretKey.fill(0);
        const installationPayload = { v: 1 as const, homeId, ...installation,
            installationMlDsa65Pk: encodeBase64(signer.publicKey, 'base64url'),
            installationXWingPk: encodeBase64(opener.publicKey, 'base64url') };
        const binding = await signMachineInstallationBindingV1({ payload: installationPayload,
            recoverySecret: new Uint8Array(32).fill(81), accountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk, randomBytes });
        if (!binding) throw new Error('Expected the signed installation binding');
        const dataKey = randomBytes(32);
        const [actorSeal, memberSeal] = await Promise.all([actorRecipient, ownerRecipient].map(current =>
            sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: current.recipient }, purpose: 'machine', dataKey, randomBytes })));
        const custodianEnvelope = decodeBase64(actorSeal.encryptedDataKey);
        const machine = await db.machine.create({ data: { id: installation.machineId, accountId: actor.accountId,
            kind: 'persistent', accessClass: 'full', installationId: installation.installationId,
            installationMlDsa65PublicKey: signer.publicKey, installationXWingPublicKey: opener.publicKey, installationBinding: binding,
            metadata: 'encrypted-metadata', dataEncryptionKey: custodianEnvelope } });
        const team = await db.team.create({ data: { name: 'Arming controller' } });
        await db.teamMembership.createMany({ data: [owner, actor].map(member => ({ teamId: team.id, accountId: member.accountId, role: 'member' })) });
        await db.machineKeyEnvelope.create({ data: { machineId: machine.id, recipientAccountId: owner.accountId,
            encryptedDataKey: decodeBase64(memberSeal.encryptedDataKey),
            machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(custodianEnvelope),
            recipientContentPublicKeyFingerprint: memberSeal.recipientContentPublicKeyFingerprint } });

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
        const presetOwner = { kind: 'account' as const, accountId: actor.accountId };
        const presetRecipients = await readMachinePresetRecipientCensus({
            accountId: actor.accountId, input: { homeId, owner: presetOwner },
        });
        if (presetRecipients?.kind !== 'ready') throw new Error('Expected the Workflow preset recipient');
        const sealedPreset = await sealManagedMachinePresetContentV1({
            presetId: scope.presetId, homeId, mode: 'e2ee', actor: null, randomBytes,
            recipientCensus: presetRecipients.recipients,
            content: { v: 1, name: 'Workflow controller preset', launch: {
                provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                schemaVersion: 1, name: 'Workflow controller preset', choices: {},
            } },
        });
        await db.managedMachinePreset.create({ data: {
            id: scope.presetId, homeId, custodianAccountId: actor.accountId, name: '',
            launch: storeOpaquePresetLaunch({ ...sealedPreset, recipients: [...sealedPreset.recipients], contentEncryptionMode: 'e2ee' }),
        } });
        const issued = await attestTeamControllerArmingKeyV1({ scope, installationSecretKey: signer.secretKey, contentRoot: actor.rotatedRoot });
        const method = `${machine.id}:${RPC_METHODS.CAPABILITIES_INVOKE}`;
        const receiver = vi.fn(async (): Promise<CapabilitiesInvokeResponse> => ({ ok: true, result: issued }));
        const target = { id: 'target', data: { clientType: 'machine-scoped', userId: actor.accountId,
            machineId: machine.id, verifiedMachineInstallationId: installation.installationId, rpcRegisteredMethods: [method] },
            timeout: () => ({ emitWithAck: receiver }) };
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === getMachineInstallationSocketRoom(actor.accountId, machine.id, installation.installationId) || room === target.id ? [target] : []);
        const socket = createAuthenticatedFakeSocket({ id: 'arming-device', data: {
            userId: actor.accountId, clientType: 'user-scoped', authTokenKind: 'account',
        } }) as unknown as Socket;
        const call = (params = scope, transport = io) => forwardManagedInstallationResponse({ io: transport, socket, actorAccountId: actor.accountId,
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
        await expect(call()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(receiver).not.toHaveBeenCalled();
        await expect(setConsent(true)).resolves.toMatchObject({ ok: true });
        await expect(readInstallation()).resolves.toMatchObject({ ok: true, result: { ok: true, result: {
            installation: binding, signedXWingRecipient: actorRecipient.signedXWingRecipient,
            recipientEd25519Pk: actorRecipient.recipientEd25519Pk,
        } } });
        await expect(readInstallation({ installationId: randomUUID() }))
            .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(receiver).not.toHaveBeenCalled();
        // A computer without the Account's current key answers so, and only that reason reaches the App.
        const relink = { ok: false as const, error: { code: PAIRING_CONTENT_RELINK_REQUIRED, message: OWN_MACHINE_ACCOUNT_KEYS_MESSAGE } };
        receiver.mockResolvedValueOnce(relink);
        await expect(call()).resolves.toMatchObject({ ok: true, result: relink });
        receiver.mockResolvedValueOnce({ ok: false, error: { code: 'other', message: 'Other' } });
        await expect(call()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        receiver.mockClear();
        const response = await call();
        expect(response).toMatchObject({ ok: true, result: { ok: true, result: { installation: binding, ...issued } } });
        expect(receiver).toHaveBeenCalledOnce();
        const delegation = await signRestrictedArmingDelegationV1({ scope: issued.scope,
            accountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk, recoverySecret: new Uint8Array(32).fill(81),
            randomBytes, teamControllerProof: issued.accountKeyProof });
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
        const grant = await prepareAutomationArmingGrantV1({ kind: 'personal-device', material: { v: 1, definition,
            scope: { homeId, accountId: actor.accountId, automationId: scope.automationId, templateVersion: scope.templateVersion,
                armingGrantId: scope.armingGrantId, presetId: scope.presetId },
            launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
            runKeySeed: encodeBase64(randomBytes(32)),
            runKeyCensus: { ownerAccountId: actor.accountId,
                ownerAccountCurrentness: accountCurrentness,
                ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(actorRecipient.recipient.publicKey),
                    bindingFingerprint: actorRecipient.recipient.bindingFingerprint } } },
            resources, installation: installationPayload,
            requesterBinding: actorRecipient.signedXWingRecipient, controllerAccountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk,
            requesterXWingPublicKey: actorRecipient.recipient.publicKey, randomBytes,
            signDelegation: (delegationScope, teamControllerProof) => signRestrictedArmingDelegationV1({ scope: delegationScope,
                accountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk,
                recoverySecret: new Uint8Array(32).fill(81), randomBytes,
                ...(teamControllerProof ? { teamControllerProof } : {}) }),
            requestAttestation: async requested => {
                const cluster = await startRedisAdapterRecoveryCluster();
                const [source, remote] = cluster.nodes;
                const clients: ClientSocket[] = [];
                const displacedInstallationId = randomUUID();
                const chosenRoom = getMachineInstallationSocketRoom(actor.accountId, machine.id, installation.installationId);
                for (const { io } of cluster.nodes) {
                    // Supply the synthetic identities at the socket authentication boundary.
                    io.use(async (socket, next) => {
                        const installationId = socket.handshake.auth.installationId;
                        Object.assign(socket.data, { userId: actor.accountId, authAuthority: 'present_user', authTokenKind: 'account',
                            clientType: installationId ? 'machine-scoped' : 'user-scoped',
                            ...(installationId ? { machineId: machine.id, verifiedMachineInstallationId: installationId } : {}) });
                        if (installationId) await socket.join(getMachineInstallationSocketRoom(actor.accountId, machine.id, installationId));
                        next();
                    });
                    io.on('connection', socket => registerSocketRpcHandlers({ io, socket, userId: actor.accountId }));
                }
                const connectAppOrDaemon = async (port: number, installationId?: string) => {
                    const client = connect(`http://127.0.0.1:${port}`, { path: '/v1/updates', transports: ['websocket'],
                        reconnection: false, forceNew: true, auth: { installationId } });
                    clients.push(client);
                    await new Promise<void>((resolve, reject) => client.once('connect', resolve).once('connect_error', reject));
                    return client;
                };
                const register = (client: ClientSocket) => new Promise<void>((resolve, reject) => {
                    client.once(SOCKET_RPC_EVENTS.REGISTERED, () => resolve()).once(SOCKET_RPC_EVENTS.ERROR, reject);
                    client.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
                });
                try {
                    const app = await connectAppOrDaemon(source.port);
                    const displaced = await connectAppOrDaemon(source.port, displacedInstallationId);
                    const chosen = await connectAppOrDaemon(remote.port, installation.installationId);
                    const wrongReceiver = vi.fn((_request: unknown, ack: (value: unknown) => void) => ack({ ok: false }));
                    const chosenReceiver = vi.fn(async (request: SocketRpcRequestPayload, ack: (value: unknown) => void) => {
                        const capability = TeamControllerArmingKeyCapabilityRequestV1Schema.parse(request.params);
                        ack({ ok: true, result: await attestTeamControllerArmingKeyV1({
                            scope: capability.params, installationSecretKey: signer.secretKey, contentRoot: actor.rotatedRoot,
                        }) });
                    });
                    displaced.on(SOCKET_RPC_EVENTS.REQUEST, wrongReceiver);
                    chosen.on(SOCKET_RPC_EVENTS.REQUEST, chosenReceiver);
                    await register(displaced);

                    const adapter = source.io.sockets.adapter;
                    const fetchSockets = adapter.fetchSockets.bind(adapter);
                    const firstCensus = Promise.withResolvers<void>();
                    const census = vi.spyOn(adapter, 'fetchSockets').mockImplementation(async options => {
                        const result = await fetchSockets(options);
                        if (options.rooms.has(chosenRoom)) firstCensus.resolve();
                        return result;
                    });
                    try {
                        const pending = app.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, { method, timeoutMs: 1_000,
                            params: { id: 'tool.systemTasks', method: 'attestAutomationArmingKey', params: requested } });
                        await Promise.race([firstCensus.promise, pending.then(() => {
                            throw new Error('Attestation answered before the chosen installation census');
                        })]);
                        await register(chosen);
                        const reply = await pending;
                        expect(reply).toMatchObject({ ok: true, result: { ok: true } });
                        expect(chosenReceiver).toHaveBeenCalledOnce();
                        expect(wrongReceiver).not.toHaveBeenCalled();
                        const result = parseCapabilitiesInvokeResponse(reply.result);
                        return result?.ok ? result.result : null;
                    } finally {
                        census.mockRestore();
                    }
                } finally {
                    for (const client of clients) client.disconnect();
                    await cluster.close();
                }
            },
        });
        if (!grant) throw new Error('Expected the present device to write the arm');
        const persist = () => inTx(tx => prepareArmedWorkflowGrantInTx(tx, {
            accountId: actor.accountId, automationId: scope.automationId, enabled: true, scopeSessionId: null,
            templateCiphertext: recipe.serialized, templateVersion: scope.templateVersion, grant,
        }));
        const installationRoom = getMachineInstallationSocketRoom(actor.accountId, machine.id, installation.installationId);
        const replacedInstallationId = randomUUID();
        const replacementTransport = createSocketRoomDiscoveryHarness(async room => {
            if (room === installationRoom) {
                await db.machine.update({ where: { id: machine.id }, data: { installationId: replacedInstallationId } });
            }
            return room === installationRoom || room === target.id ? [target] : [];
        });
        try {
            // Discovery runs after admission. The admitted socket can finish its attestation,
            // but saving must still reject the now-displaced installation.
            await expect(call(scope, replacementTransport)).resolves.toMatchObject({
                ok: true, result: { ok: true, result: { installation: binding, ...issued } },
            });
            await expect(persist()).rejects.toThrow('automation_controller_online_required');
        } finally {
            await db.machine.update({ where: { id: machine.id }, data: { installationId: installation.installationId } });
        }
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': actor.accountId }, payload: { automationId: scope.automationId, name: 'Team Workflow',
                    enabled: true, executionRecipe: recipe.recipe, restrictedArmingGrant: grant, triggers: [] } });
            expect(response.statusCode, response.body).toBe(200);
        });
        const { armedWorkflowGrant } = await db.automation.findUniqueOrThrow({ where: { id: scope.automationId },
            select: { armedWorkflowGrant: true } });
        const retained = AccountArmedWorkflowGrantV1Schema.parse(armedWorkflowGrant);
        expect(retained).toMatchObject({ accountId: actor.accountId, armingDelegation: grant.armingDelegation });
        const guestRecipient = await createXWingDraft11Recipient(randomBytes(32));
        guestRecipient.secretKey.fill(0);
        const guest = { homeId, accountId: actor.accountId, machineId: randomUUID(), installationId: randomUUID(),
            installationMlDsa65Pk: encodeBase64(installationKeyPairFixture().publicKey, 'base64url'),
            installationXWingPk: encodeBase64(guestRecipient.publicKey, 'base64url') };
        const runId = randomUUID();
        const runScope = { ...guest, automationId: scope.automationId, templateVersion: scope.templateVersion,
            armingGrantId: scope.armingGrantId, runId, automationRunId: runId, managedId: randomUUID() };
        const currentController = { kind: 'teamController' as const, ...installation };
        const verify = (binding: unknown) => verifyMachineInstallationBindingV1({ binding, expected: { v: 1, ...guest },
            accountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk,
            delegated: { currentArm: retained, presetId: scope.presetId, scope: runScope, delegate: currentController } });
        const prepared = await openTeamControllerArmedWorkflowGrantV1({ grant: retained, presetId: scope.presetId,
            installation: installationPayload, installationSecretKey: signer.secretKey,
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
        await db.automationTrigger.create({ data: { automationId: scope.automationId, id: triggerBinding.triggerId,
            kind: triggerBinding.triggerKind, revision: triggerBinding.triggerRevision,
            eventPluginId: triggerBinding.eventRef.pluginId, eventLocalId: triggerBinding.eventRef.localId,
            sourceSelectorId: triggerBinding.sourceSelectorId, sourceContractVersion: 1,
            observationTransport: 'checkpointedPull', definitionEnvelope: JSON.stringify(triggerEnvelope),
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
                controllerAccountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk,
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
        const freezeOccurrence = async (id: string) => {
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
                    installationBinding: binding, controllerAccountMlDsa65Pk: actorRecipient.signedXWingRecipient.binding.mlDsa65Pk,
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
                admittedPresetPlacement: { kind: 'controller', ...placedTarget, templateVersion: scope.templateVersion },
            } });
            return { evidence, occurrence, triggerEvidence };
        };
        const { evidence, occurrence, triggerEvidence } = await freezeOccurrence(runId);
        const readStart = (target: typeof placedTarget) => inReadSnapshot(tx => readArmedWorkflowStartForRunInTx(tx, {
            accountId: actor.accountId, runId, placedTarget: target,
        }));
        const start = await readStart(placedTarget);
        expect(start.status).toBe('available');
        expect(start).toMatchObject({ teamController: { presetId: scope.presetId, installation: installationPayload },
            frozenInputs: { triggerOccurrence: occurrence, triggerEvidenceEnvelope: JSON.stringify(triggerEvidence) } });
        // The computer reads the Home's answer with this schema before it starts the Preset's computer.
        if (start.status !== 'available') throw new Error('Expected the available start');
        expect(ManagedRestrictedEnrollmentContextV1Schema.parse({ kind: 'restricted', grant: start.grant,
            accountBinding: actorRecipient.signedXWingRecipient, frozenInputs: start.frozenInputs }))
            .toMatchObject({ frozenInputs: { triggerOccurrence: occurrence } });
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
        await db.machine.update({ where: { id: machine.id }, data: { accessClass: 'restricted' } });
        await expect(call()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        await expect(persist()).rejects.toThrow('automation_controller_online_required');
        expect(receiver).toHaveBeenCalledTimes(2);
        installationXWingSeed.fill(0);
        signer.secretKey.fill(0);
    });
});

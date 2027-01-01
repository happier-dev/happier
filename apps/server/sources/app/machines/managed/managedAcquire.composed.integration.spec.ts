import { machineRegistrationKeys } from "../../../testkit/machineRegistrationKeys.testkit";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createManagedPolicyCensusProofV1, createManagedPolicyProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicySignature';
import { io as connect } from 'socket.io-client';
import { startSocket } from '@/app/api/socket';
import type { Fastify as AppFastify } from '@/app/api/types';
import { createMachineSocketToken } from '@/app/api/testkit/machineSocketCredential.testkit';
import { currentAccountStoredContentCompatibilitySocketAuth } from '@/app/api/testkit/accountStoredContentCompatibility';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '../../../../../cli/src/api/machine/machineRpcAuthorization';
import { sendSessionMessage } from '../../../../../cli/src/session/services/sendSessionMessage';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createCliActionDeps } from '../../../../../cli/src/session/actions/createCliActionDeps';
import type { RawSessionRecord } from '../../../../../cli/src/session/transport/http/sessionsHttp';
import { openServedSessionDataEncryptionKey } from '../../../../../cli/src/api/client/openSessionDataEncryptionKey';
import { sealOwnResourceDataKey } from '../../../../../cli/src/api/encryption/resourceDataKey';
import { encrypt } from '../../../../../cli/src/api/encryption';
import { RpcHandlerManager } from '../../../../../cli/src/api/rpc/RpcHandlerManager';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { openSessionReadEncryptionContext, tryDecryptSessionOwnerMetadataView } from '../../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { publishSessionPublisherReachability } from '@/app/presence/publishSessionPublisherReachability';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '../../../../../cli/src/api/clientCompatibility/cliClientCompatibility';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { accessKeysRoutes } from '@/app/api/routes/accessKeys/accessKeysRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import { createExternalActionAuthorizedRequestHeaders } from '../../../../../cli/src/api/externalActionExecutionAuthorization';
import { ensureSessionMachineAccessKeyBinding } from '../../../../../cli/src/api/session/ensureSessionMachineAccessKeyBinding';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { resolveMachineControlLocalityProof } from '../../../../../cli/src/session/machineControlLocality';
import { createDeferred } from '@/testkit/createDeferred';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { db } from "@/storage/db";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, projectSessionSharedMetadataV1, StoredSessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { inTx } from "@/storage/inTx";
import { requireCurrentManagedMachineInTx, readMachineDevcontainerChildInTx, readMachineDevcontainerChildrenInTx, readManagedAcquisitionIdentity, storeOpaquePresetLaunch } from "./managedRows";
import { qualifyManagedAcquisitionPolicy } from "./managedAcquire";
import { admitManagedAcquire } from "./managedAcquire";
import { buildManagedConfigurationFactsV1, ManagedConfigurationFactsV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { executeManagedMachineDeleteIntent } from '@happier-dev/cli-common/machines/managed';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { createActionExecutor, ManagedAcquireInputV1Schema, PluginManifestV2Schema, encodeManagedPolicyProofV1, MANAGED_POLICY_PROOF_HEADER, ManagedWakeTargetV1Schema, type ActionExecutorDeps, type ManagedCommittedIdleEvidenceV1 } from "@happier-dev/protocol";
import tweetnacl from 'tweetnacl';
import { defineProtocolObject, defineProtocolString } from "@happier-dev/protocol/plugins/actions/protocol-composable-schema";
import { defineMachineProvisionerSchemas, defineMachineProvisionerReconciliationSchemas, MachineProvisionerCheckResultProtocolV1Schema, MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema } from "@happier-dev/protocol/plugins/contributions/machineProvisioners";
import { createReleaseLessDeclarationV1 } from "@/app/plugins/availability/currentDeclaration";
import { submitManagedAcquire, reportManagedAcquire, createManagedBootstrapCredential, requireManagedEnrollmentInTx, linkManagedEnrollmentInTx, admitManagedControl, submitManagedIntent, reportManagedIntent, admitManagedPolicy, requireManagedPolicyPurposeInTx, reportManagedStoppedObservationInTx, submitHomeManagedStopInTx, withdrawHomeManagedStopInTx } from "./managedMutations";
import { enqueuePendingMessageByAuthenticatedMachine, deletePendingMessage } from '@/app/session/pending/pendingMessageService';
import { cancelManagedCreation, getManagedMachine, listManagedMachines, readManagedResourceDependenciesInTx, hasManagedRequesterRepositoryCacheInTx, admitsManagedTargetInTx } from "./managedRead";
import fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { registerManagedMachineRoutes } from './managedRoutes';
import { resolveManagedGuestActivityAdmissionInTx } from './managedGuestActivity';
import { readManagedWakeTargets } from './managedWake';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { eventRouter } from '@/app/events/eventRouter';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { resolveMachineAccessInTx } from '@/app/machines/machineAccess';
import { createAuthenticatedRouteRequest } from '@/app/api/testkit/requestFixtures';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { projectExternalActionManagedAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { digestManagedControllerPresetContentV1, ManagedAdmissionOutputV1Schema, ManagedControllerContextOutputV1Schema, ManagedControllerMachineOutputV1Schema, ManagedControllerSubmitOutputV1Schema, projectManagedEnrollmentCorrelationV1, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedPolicyCensusOutputV1Schema, MANAGED_CONTROLLER_STOPPED_OBSERVATION_PATH_V1,
    MANAGED_CONTROLLER_WORKSPACE_CLI_REPORT_PATH_V1, ManagedControllerWorkspaceCliReportOutputV1Schema,
    type ManagedPolicyProofPurposeV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { LUME_PLUGIN } from '../../../../../../packages/plugins/machine-lume/src/manifest';
import { createLumeNativeClient } from '../../../../../../packages/plugins/machine-lume/src/machine/nativeClient';
import { lumeProcessResult } from '../../../../../../packages/plugins/machine-lume/src/machine/nativeClient.testkit';
import { createLumeProvider } from '../../../../../../packages/plugins/machine-lume/src/machine/provider';
import { resolveMachineSetup, reportMachineSetup } from './machineSetup';
import { createManagedPresetHydrator, openManagedPresetCarrier } from '../../../../../cli/src/machines/managed/presetHydration';
import type { Socket } from 'socket.io';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { createFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler } from '@/app/api/testkit/socketHarness';
import { captureAccountStoredContentCompatibilityForHttpRequest, evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import * as managedMachineProjection from './managedMachineProjection';

describe("managed acquisition durable authority", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-managed-acquire-", initAuth: true, initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: `srv_${"a".repeat(32)}` } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('records a Workspace Sync CLI install only for the signed controller and admitted requester', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const host = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, active: true,
            metadata: encodePlainMachineStoredContent({ host: 'workspace-controller', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: keys.publicKey } });
        const controller = { machineId: host.id, installationId: host.installationId! };
        const provider = { pluginId: 'fixture.opaque', localId: 'vm' };
        const launch = { provider, schemaVersion: 1, name: 'Guest', choices: {} };
        const resource = { contributionRef: provider, schemaVersion: 1, value: { reference: 'guest' } };
        const stored = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, launch, name: launch.name, nativeResult: { kind: 'bound', resource } } } });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: owner.id, name: '', launch: stored } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id,
            controllerMachineId: host.id, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'workspace-cli-creation', admittedInput: { acquisitionMode: 'resource-bound' },
            presetId: preset.id, presetRevision: 1, launch: stored, allocation: 'bound', creationState: 'active',
            desired: 'start', desiredWhen: 'now', intentRevision: 3, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: owner.id }), { headers: request.headers });
        });
        onTestFinished(() => app.close());
        registerManagedMachineRoutes(app);
        const correlation = { homeId, managedId: row.id, controller, requestId: 'workspace-sync-target:copy', expectedIntentRevision: 3 };
        const body = { homeId, managedId: row.id, requesterAccountId: requester.id };
        const submit = (signed = correlation, privateKey = keys.secretKey, payload = body) => {
            const path = MANAGED_CONTROLLER_WORKSPACE_CLI_REPORT_PATH_V1;
            const proof = createManagedPolicyProofV1({ correlation: signed, purpose: { kind: 'workspace-cli-installed' },
                custodianAccountId: owner.id, path, body, privateKey });
            return app.inject({ method: 'POST', url: path, payload,
                headers: { [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(proof) } });
        };
        const read = () => db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        const denied = await submit();
        expect(denied.statusCode, denied.body).toBe(403);
        expect(denied.json()).toMatchObject({ code: 'permission_denied' });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: host.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        expect((await submit({ ...correlation, expectedIntentRevision: 2 })).statusCode).toBe(403);
        expect((await submit(correlation, installationKeyPairFixture().secretKey)).statusCode).toBe(403);
        expect((await submit(correlation, keys.secretKey, { ...body, requesterAccountId: owner.id })).statusCode).toBe(403);
        expect((await read()).admittedInput).toEqual({ acquisitionMode: 'resource-bound' });
        const accepted = await submit();
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(ManagedControllerWorkspaceCliReportOutputV1Schema.parse(accepted.json())).toEqual({ installed: true });
        expect((await read()).admittedInput).toEqual({ acquisitionMode: 'resource-bound', bootstrapInstalled: true });
    });

    it.each([false, true])('publishes a signed Project stopped observation for a bound guest (opaque=%s)', async opaque => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const host = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id, metadata: '{}',
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64') } });
        const controller = { machineId: host.id, installationId: host.installationId! };
        const provider = { pluginId: 'fixture.opaque', localId: 'vm' };
        const launch = { provider, schemaVersion: 1, name: 'Guest', choices: {} };
        const resource = { contributionRef: provider, schemaVersion: 1, value: { reference: 'guest' } };
        const content = { t: 'plain' as const, v: { v: 1 as const, launch, name: 'Guest',
            nativeResult: { kind: 'bound' as const, resource } } };
        const stored = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content, recipients: [] });
        const preset = opaque ? await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: account.id, name: '', launch: stored } }) : null;
        const managedId = crypto.randomUUID();
        const row = await db.managedMachine.create({ data: { homeId, id: managedId, custodianAccountId: account.id,
            controllerMachineId: host.id, controllerInstallationId: controller.installationId,
            admittedActionRequestId: `stopped-observation-${opaque}`,
            admittedInput: { submittedEffect: { homeId, managedId, requestId: 'earlier-start',
                expectedIntentRevision: 3, controller, intent: 'start' } },
            ...(preset ? { presetId: preset.id, presetRevision: 1, launch: stored }
                : { launch, resource }), allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 3,
            observation: { observedAt: 10, availability: 'present', power: 'running', storage: 'retained' },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: account.id }), { headers: request.headers });
        });
        onTestFinished(() => app.close());
        registerManagedMachineRoutes(app);
        const correlation = { homeId, managedId: row.id, controller, requestId: 'project-workspace-target', expectedIntentRevision: 3 };
        const submit = (observedAt: number, signed = correlation, key = keys.secretKey,
            body = { ...signed, observedAt }) => {
            const path = MANAGED_CONTROLLER_STOPPED_OBSERVATION_PATH_V1;
            const proof = createManagedPolicyProofV1({ correlation: signed, purpose: { kind: 'target-power-observation' },
                custodianAccountId: account.id, path, body, privateKey: key, ...(opaque ? {} : { resource }) });
            return app.inject({ method: 'POST', url: path, payload: body,
                headers: { [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(proof) } });
        };
        const read = () => db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        const readPolicyContext = (purpose: ManagedPolicyProofPurposeV1, structural: boolean, key = keys.secretKey) => {
            const path = '/v1/machines/managed/controller/context';
            const { requestId: _requestId, ...body } = correlation;
            const proof = createManagedPolicyProofV1({ correlation, purpose,
                custodianAccountId: account.id, path, body, privateKey: key, ...(structural ? {} : { resource }) });
            return app.inject({ method: 'POST', url: path, payload: body,
                headers: { [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(proof) } });
        };
        const purposes: ManagedPolicyProofPurposeV1[] = [{ kind: 'retention' }, { kind: 'accepted-input-start',
            target: { homeId, managedId: row.id, controller, expectedIntentRevision: 3, enrolledMachineId: 'guest', reason: 'admitted-work',
                origin: { kind: 'session-input', session: { homeId, sessionId: 'session' },
                    pendingRequestId: 'pending', requestedAt: 1 } } }];
        for (const purpose of purposes) {
            const context = await readPolicyContext(purpose, opaque);
            expect(context.statusCode, context.body).toBe(200);
            const projected = ManagedControllerContextOutputV1Schema.parse(context.json());
            if (opaque) {
                expect(projected.machine).not.toHaveProperty('resource');
                expect(projected.presetContent).toEqual({ content, recipients: [] });
            } else {
                expect(projected.machine.resource).toEqual(resource);
            }
            expect((await readPolicyContext(purpose, !opaque)).statusCode).toBe(403);
            expect((await readPolicyContext(purpose, opaque, installationKeyPairFixture().secretKey)).statusCode).toBe(403);
        }
        expect((await submit(99, { ...correlation, expectedIntentRevision: 2 })).statusCode).toBe(403);
        expect((await submit(99, correlation, installationKeyPairFixture().secretKey)).statusCode).toBe(403);
        expect((await submit(9)).statusCode).toBe(200);
        expect(await read()).toMatchObject({ observation: { power: 'running', observedAt: 10 },
            admittedInput: { submittedEffect: { intent: 'start' } } });
        const reply = await submit(20, correlation, keys.secretKey, {
            ...correlation, requestId: 'read-label', expectedIntentRevision: 2,
            controller: { ...controller, installationId: crypto.randomUUID() }, observedAt: 20,
        });
        expect(reply.statusCode, reply.body).toBe(200);
        const stopped = await read();
        expect(stopped).toMatchObject({ desired: 'start', intentRevision: 3,
            observation: { observedAt: 20, availability: 'present', power: 'stopped', storage: 'retained' } });
        expect(managedMachineProjection.projectManagedMachine(stopped).submittedNativeEffect).toBeUndefined();
        // Call-through cost probe: keep the real row projection and all signed-route checks.
        // A repeated observation needs the route's projection once, with no second full-row parse in publication.
        await db.managedMachine.update({ where: { id: managedId }, data: {
            intentRevision: 4, admittedInput: { submittedEffect: { homeId, managedId, controller,
                expectedIntentRevision: 4, requestId: 'new-start', intent: 'start' } },
        } });
        const projections = vi.spyOn(managedMachineProjection, 'projectManagedMachine');
        try {
            expect((await submit(21, { ...correlation, expectedIntentRevision: 4 })).statusCode).toBe(200);
            expect(await read()).toMatchObject({ desired: 'start', intentRevision: 4,
                observation: { observedAt: 20, power: 'stopped', storage: 'retained' },
                admittedInput: { submittedEffect: { requestId: 'new-start', intent: 'start' } } });
            expect(projections).toHaveBeenCalledTimes(1);
        } finally { projections.mockRestore(); }

        await db.managedMachine.update({ where: { id: managedId }, data: {
            observation: { observedAt: 22, availability: 'present', power: 'suspended', storage: 'retained' },
        } });
        expect((await submit(23, { ...correlation, expectedIntentRevision: 4 })).statusCode).toBe(200);
        expect(await read()).toMatchObject({
            observation: { observedAt: 22, power: 'suspended', storage: 'retained' },
            admittedInput: { submittedEffect: { requestId: 'new-start', intent: 'start' } },
        });
    });

    it.each(['bound', 'may-exist'] as const)('lets only the current controller settle an opaque preset canceled after allocation (%s)', async allocation => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const host = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id, metadata: '{}',
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64') } });
        const controller = { machineId: host.id, installationId: host.installationId! };
        const provider = { pluginId: 'fixture.opaque', localId: 'vm' };
        const launch = { provider, schemaVersion: 1, name: 'Allocated guest', choices: {} };
        const recipe = { v: 1 as const, launch, name: 'Opaque guest' };
        const content = { t: 'plain' as const, v: { ...recipe,
            ...(allocation === 'bound' ? { nativeResult: { kind: 'bound' as const, resource: { contributionRef: provider, schemaVersion: 1, value: {} } } } : {}) } };
        const stored = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content, recipients: [] });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: account.id, name: '', launch: stored } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: host.id, controllerInstallationId: controller.installationId,
            admittedActionRequestId: `opaque-create-${allocation}`, admittedInput: {}, presetId: preset.id, presetRevision: 1, launch: stored,
            allocation, creationState: 'active', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const { machine: canceled } = await cancelManagedCreation({ actorAccountId: account.id,
            input: { homeId, managedId: row.id, expectedIntentRevision: 0 } });
        expect(canceled).toMatchObject({ allocation, creationState: 'canceled', desired: 'delete' });
        expect(canceled.resource).toBeUndefined();

        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: account.id }), { headers: request.headers });
        });
        onTestFinished(() => app.close());
        registerManagedMachineRoutes(app);
        const purpose = { kind: 'creation-cleanup' as const };
        const correlation = { homeId, managedId: row.id, controller, requestId: 'opaque-cleanup', expectedIntentRevision: canceled.intentRevision };
        const post = (route: string, body: Record<string, unknown>, signed = correlation) => {
            const path = `/v1/machines/managed/controller/${route}`;
            const proof = createManagedPolicyProofV1({ correlation: signed, purpose,
                custodianAccountId: account.id, path, body, privateKey: keys.secretKey });
            return app.inject({ method: 'POST', url: path, payload: body,
                headers: { [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(proof) } });
        };
        const admission = { ...correlation, purpose };
        expect((await post('admit-policy', admission, { ...correlation, expectedIntentRevision: 0 })).statusCode).toBe(403);
        const context = { homeId, managedId: row.id, controller, expectedIntentRevision: correlation.expectedIntentRevision };
        const read = await post('context', context);
        expect(read.statusCode, read.body).toBe(200);
        expect(read.json()).toHaveProperty('presetContent');
        const admitted = await post('admit-policy', admission);
        expect(admitted.statusCode, admitted.body).toBe(200);
        const current = { ...correlation, expectedIntentRevision: admitted.json().machine.intentRevision };
        expect((await post('submit-intent', { ...current, requestId: 'unadmitted' }, { ...current, requestId: 'unadmitted' })).statusCode).toBe(409);
        expect((await post('current', current, current)).statusCode).toBe(200);
        if (allocation === 'may-exist') {
            const nativeResult = { kind: 'rejected', code: 'managed_not_found' };
            const absent = { ...current, result: { kind: nativeResult.kind },
                observation: { observedAt: 900, availability: 'absent' },
                presetContent: { t: 'plain', v: { ...recipe, nativeResult } } };
            expect((await post('report', { ...absent, requestId: 'unadmitted' }, current)).statusCode).toBe(409);
            expect((await post('report', { ...absent, observation: { observedAt: 900, availability: 'unavailable' } }, current)).statusCode).toBe(403);
            const reconciled = await post('report', absent, current);
            expect(reconciled.statusCode, reconciled.body).toBe(200);
            expect(reconciled.json()).toMatchObject({ machine: { allocation: 'confirmed-absent' } });
            expect((await post('current', current, current)).statusCode).toBe(200);
            return;
        }
        expect((await post('submit-intent', current, current)).statusCode).toBe(200);
        const settled = await post('report-intent', { ...current, result: { kind: 'confirmed' },
            observation: { observedAt: 900, availability: 'absent' },
            presetContent: { ...content, v: { ...content.v,
                nativeControlResult: { kind: 'delete', result: { kind: 'confirmed' } } } } }, current);
        expect(settled.statusCode, settled.body).toBe(200);
        expect(settled.json()).toMatchObject({ machine: { allocation: 'confirmed-absent' } });
        expect((await post('current', current, current)).statusCode).toBe(200);
    });

    it('settles an admitted opaque creation refusal before native submission', async () => {
        const { replaceManagedMachinePresetLaunchNameV1, openManagedMachinePresetContentV1 } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const { hydrateManagedOpaquePresetMachineV1 } = await import('@happier-dev/cli-common/machines/managed');
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const launch = { provider: { pluginId: 'fixture.refusal', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
        const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Preset', launch } };
        const stored = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content, recipients: [] });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: account.id, name: '', launch: stored } });
        // This fixture is the admitted Home row, before any provider effect.
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            admittedActionRequestId: crypto.randomUUID(), admittedInput: {}, presetId: preset.id, presetRevision: 1, launch: stored,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const correlation = { homeId, managedId: row.id, requestId: row.admittedActionRequestId, expectedIntentRevision: 0 };
        const nativeResult = { kind: 'rejected' as const, code: 'guest_payload_missing' };
        const presetContent = replaceManagedMachinePresetLaunchNameV1({ presetId: preset.id, mode: 'plain', content,
            launchName: launch.name, nativeResult });
        if (!presetContent) throw new Error('Expected the refusal report to seal');
        const report = { ...correlation, result: { kind: 'rejected' as const }, presetContent };
        await expect(reportManagedAcquire({ ...report, expectedIntentRevision: 1 }, { requestAuthority: 'creation' }))
            .rejects.toMatchObject({ code: 'intent_changed' });
        await expect(reportManagedAcquire({ ...report, result: { kind: 'unknown' } }, { requestAuthority: 'creation' }))
            .rejects.toMatchObject({ code: 'intent_changed' });
        await expect(reportManagedAcquire(report, { requestAuthority: 'creation' }))
            .resolves.toMatchObject({ machine: { id: row.id, allocation: 'confirmed-absent' } });
        const fresh = await getManagedMachine({ actorAccountId: account.id, input: { homeId, creationRequestId: row.admittedActionRequestId } });
        if (!('machine' in fresh)) throw new Error('Expected the creator’s preset read');
        const reopened = openManagedMachinePresetContentV1({ presetId: preset.id, mode: 'plain', content: fresh.presetContent.content });
        if (!reopened) throw new Error('Expected the refusal to reopen after the report');
        expect(hydrateManagedOpaquePresetMachineV1({ machine: fresh.machine, opened: reopened }))
            .toMatchObject({ allocation: 'confirmed-absent', startRefusal: 'guest_payload_missing' });
        await expect(submitManagedAcquire(correlation)).resolves.toMatchObject({ submitted: false,
            machine: { allocation: 'confirmed-absent' } });
    });

    it('retains the selected warm execution atomically before native spend and restores it after the submit window', async () => {
        const { replaceManagedMachinePresetLaunchNameV1, openManagedMachinePresetContentV1 } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const { hydrateManagedOpaquePresetMachineV1 } = await import('@happier-dev/cli-common/machines/managed');
        const { ManagedOpaquePresetMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const { readManagedOpaquePresetContent, projectManagedMachine } = await import('./managedRows');
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const host = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id, metadata: '{}', installationId: crypto.randomUUID() } });
        const controller = { machineId: host.id, installationId: host.installationId! };
        const launch = { provider: { pluginId: 'fixture.warm', localId: 'vm' }, schemaVersion: 1, name: 'Warm guest', choices: { image: 'authored-base' } };
        const setup = { scripts: [{ body: 'echo authored setup' }] };
        const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Warm preset', launch, setup } };
        const stored = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content, recipients: [] });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: account.id, name: '', launch: stored } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: host.id, controllerInstallationId: host.installationId!, admittedActionRequestId: crypto.randomUUID(),
            admittedInput: { acquisitionMode: 'resource-bound' }, presetId: preset.id, presetRevision: 1, launch: stored,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, machineSetup: { state: 'pending' } } });
        const preparationExecution = { launch: { ...launch, choices: { image: 'selected-artifact' } }, binaryPath: '/opt/happier/cli/current/happier' };
        const reviewedFacts = ManagedConfigurationFactsV1Schema.parse({ launch: preparationExecution.launch, controller, optionStatus: 'current',
            prerequisites: [], billing: { location: 'cloud', stoppedBilling: 'billed' }, retentionCapabilities: { supportedIntents: ['delete'] },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        const selected = replaceManagedMachinePresetLaunchNameV1({ presetId: preset.id, mode: 'plain', content,
            launchName: launch.name, reviewedFacts, preparationExecution });
        if (!selected) throw new Error('Expected the admitted warm selection to seal');
        const correlation = { homeId, managedId: row.id, controller, requestId: row.admittedActionRequestId, expectedIntentRevision: 0 };
        await expect(submitManagedAcquire({ ...correlation, presetContent: { t: 'encrypted', c: Buffer.alloc(64, 1).toString('base64') } }))
            .rejects.toMatchObject({ code: 'account_mode_mismatch' });
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).allocation).toBe('unsubmitted');
        const submission = { ...correlation, presetContent: selected };
        expect(await submitManagedAcquire(submission)).toMatchObject({ submitted: true, machine: { allocation: 'may-exist' } });
        // Restart in the window before any provider call: only the durable row
        // supplies the physical launch; no latest preset or options read participates.
        const restarted = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        const retained = readManagedOpaquePresetContent(restarted);
        const opened = openManagedMachinePresetContentV1({ presetId: preset.id, mode: 'plain', content: retained.content });
        expect(opened).toMatchObject({ launch, setup, preparationExecution });
        expect(opened && hydrateManagedOpaquePresetMachineV1({ machine: ManagedOpaquePresetMachineV1Schema.parse(projectManagedMachine(restarted)), opened }))
            .toMatchObject({ launch: preparationExecution.launch, machineSetup: { setup: {} } });
        expect(await submitManagedAcquire({ ...correlation, presetContent: content })).toMatchObject({ submitted: false });
        expect(readManagedOpaquePresetContent(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))).toEqual(retained);

        const cold = replaceManagedMachinePresetLaunchNameV1({ presetId: preset.id, mode: 'plain', content,
            launchName: launch.name, reviewedFacts: { ...reviewedFacts, launch } });
        if (!cold) throw new Error('Expected the authored cold selection to seal');
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: account.id }), {
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: controller.machineId,
                externalActionExecutionCustodianAccountId: account.id, externalActionEffectActionId: 'machines.managed.acquire',
                externalActionExecutionRequestId: correlation.requestId,
            });
        });
        onTestFinished(() => app.close());
        registerManagedMachineRoutes(app);
        const fallback = { ...correlation, presetContent: cold, replacesPresetContentDigest: digestManagedControllerPresetContentV1(selected) };
        const submitFallback = async (payload: typeof fallback) => {
            const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/submit', payload });
            expect(response.statusCode, response.body).toBe(200);
            return ManagedControllerSubmitOutputV1Schema.parse(response.json());
        };
        expect(await submitFallback({ ...fallback, replacesPresetContentDigest: digestManagedControllerPresetContentV1(content) }))
            .toMatchObject({ submitted: false });
        expect(await submitFallback(fallback)).toMatchObject({ submitted: true, machine: { allocation: 'may-exist' } });
        expect(await submitFallback(fallback)).toMatchObject({ submitted: false });
        const coldRow = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        const coldContent = openManagedMachinePresetContentV1({ presetId: preset.id, mode: 'plain',
            content: readManagedOpaquePresetContent(coldRow).content });
        expect(coldContent).not.toHaveProperty('preparationExecution');
        expect(coldContent && hydrateManagedOpaquePresetMachineV1({ machine: ManagedOpaquePresetMachineV1Schema.parse(projectManagedMachine(coldRow)),
            opened: coldContent })).toMatchObject({ launch, machineSetup: { setup } });
    });

    it('recovers retained Workflow placement by creation request without disclosing it to another Account', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
            metadata: '{}', installationId: crypto.randomUUID() } });
        const creationRequestId = crypto.randomUUID();
        const target = { kind: 'machine', machineId: controller.id, project: { machineId: controller.id,
            directory: '/workspace', sessionPlacement: { kind: 'preset', homeId, presetId: 'original-preset' } } };
        const retainedWorkflowRoot = {
            binding: { serverIdentityId: homeId, accountId: owner.id, authentication: { kind: 'account', tokenEpoch: 1 },
                actionId: 'workflow.run.start', requestId: 'original-workflow-request', target },
            envelope: { v: 1, requestId: 'original-workflow-request', target,
                input: { runId: 'retained-workflow-run', source: { kind: 'saved', definitionId: 'definition', revision: 1 } },
                workflowPreparation: { project: target.project, acquisition: { selection: { kind: 'preset', homeId, id: 'original-preset', revision: 7 },
                    controller: { machineId: controller.id, installationId: controller.installationId! } } } },
        };
        // Database boundary fixture represents Home's retained, not yet enrolled allocation.
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            admittedActionRequestId: creationRequestId, admittedInput: { enrollmentAccountId: owner.id,
                continuation: { requestEnvelopeDigest: 'original-root-digest', workflowRoot: retainedWorkflowRoot } },
            launch: { provider: { pluginId: 'fixture.workflow', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'may-exist', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        let actorAccountId = owner.id;
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: actorAccountId, authTokenLegacy: false }),
                { headers: request.headers, params: request.params, query: request.query });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const read = (requestId: string) => app.inject({ method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.get'),
            payload: { homeId, creationRequestId: requestId } });
        const found = await read(creationRequestId);
        expect(found.statusCode, found.body).toBe(200);
        expect(found.json()).toMatchObject({ id: row.id, controller: { machineId: controller.id }, retainedWorkflowRoot });
        actorAccountId = custodian.id;
        const custodyRead = await read(creationRequestId);
        expect(custodyRead.statusCode, custodyRead.body).toBe(200);
        expect(custodyRead.json()).toMatchObject({ id: row.id, controller: { machineId: controller.id } });
        expect(custodyRead.json()).not.toHaveProperty('retainedWorkflowRoot');
        actorAccountId = other.id;
        const foreign = await read(creationRequestId);
        const absent = await read(crypto.randomUUID());
        expect(foreign.statusCode).toBe(404);
        expect(foreign.json()).toEqual(absent.json());
        actorAccountId = owner.id;
        await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
        const wrongMode = await read(creationRequestId);
        expect(wrongMode.statusCode).toBe(404);
        expect(wrongMode.json()).toEqual(absent.json());

        const { ExternalActionRetainedWorkflowRootV1Schema, sealExternalActionRequestV2, openExternalActionRequestV2 } =
            await import('@happier-dev/protocol/actions/externalActionEncryption');
        const { projectExternalActionMachineRuntimeDemandV1 } = await import('@happier-dev/protocol/actions/actionSpecs');
        const original = ExternalActionRetainedWorkflowRootV1Schema.parse(retainedWorkflowRoot);
        if (original.envelope.v !== 1) throw new Error('plain_original_root_required');
        const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(19) };
        const encrypted = { binding: original.binding, envelope: sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            binding: original.binding, input: original.envelope.input, workflowPreparation: original.envelope.workflowPreparation,
            material, randomBytes: length => new Uint8Array(length).fill(7), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        }) };
        await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: { enrollmentAccountId: owner.id,
            continuation: { requestEnvelopeDigest: 'encrypted-root-digest', workflowRoot: encrypted } } } });
        const recovered = await read(creationRequestId);
        expect(recovered.statusCode, recovered.body).toBe(200);
        expect(recovered.body).not.toContain('definitionId');
        const ciphertext = ExternalActionRetainedWorkflowRootV1Schema.parse(recovered.json().retainedWorkflowRoot);
        if (ciphertext.envelope.v !== 2) throw new Error('encrypted_original_root_required');
        const replay = { envelope: ciphertext.envelope, binding: ciphertext.binding, material,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
        expect(openExternalActionRequestV2(replay)).toMatchObject({ input: original.envelope.input,
            workflowPreparation: original.envelope.workflowPreparation });
        expect(openExternalActionRequestV2({ ...replay, binding: { ...ciphertext.binding, accountId: other.id } })).toBeNull();
    });

    it('keeps archived managed resources discoverable by the custodian after controller revocation', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
            metadata: '{}', installationId: crypto.randomUUID(), revokedAt: new Date(), active: false } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            admittedActionRequestId: crypto.randomUUID(), admittedInput: {},
            launch: { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'confirmed-absent', archivedAt: new Date(), retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        expect((await listManagedMachines({ actorAccountId: account.id, input: { homeId, archived: true } })).machines)
            .toEqual([expect.objectContaining({ id: row.id })]);
    });

    it('resolves the admitted environment after preset edits and keeps retry and skip on the same enrolled resource', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const controller = { machineId: 'setup-controller', installationId: 'setup-controller-install' };
        const guestId = 'setup-guest';
        await db.machine.createMany({ data: [controller.machineId, guestId].map(id => ({ id, accountId: account.id, metadata: '{}',
            installationId: id === guestId ? 'guest-install' : controller.installationId })) });
        const launch = { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
        const setup = { scripts: [{ body: 'echo admitted' }] };
        const admittedContent = { t: 'plain' as const, v: { v: 1, name: 'Admitted setup', launch, setup } };
        const editedContent = { t: 'plain' as const, v: { v: 1, name: 'Edited setup', launch,
            setup: { scripts: [{ body: 'echo changed' }] } } };
        await db.managedMachinePreset.create({ data: { id: 'setup-preset', homeId, custodianAccountId: account.id, name: '',
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: editedContent, recipients: [] }),
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            revision: 2 } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'setup-create', admittedInput: {}, presetId: 'setup-preset', presetRevision: 1,
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: admittedContent, recipients: [] }),
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, allocation: 'bound', enrolledMachineId: guestId,
            machineSetup: { state: 'pending' } } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        let signer = guestId;
        // Guest setup reports are signed; the person's recovery uses their present-user Account.
        app.decorate('authenticate', async (request: FastifyRequest) => {
            const signedSetup = request.url !== '/v1/machines/managed/actions/setup.skip';
            Object.assign(request, createAuthenticatedRouteRequest({ userId: account.id,
                authTokenLegacy: false, authMachineId: null,
                ...(signedSetup ? { externalActionExecutionAuthorized: true, externalActionExecutionMachineId: signer,
                externalActionEffectActionId: 'machines.setup.apply', externalActionExecutionRequestId: 'apply',
                externalActionExecutionCustodianAccountId: account.id,
                // The route consumes the child Action's already-verified
                // continuation to bind this exact admitted creation row.
                externalActionExecutionAuthorizationBinding: { managedContinuation: { managedId: row.id } } } : {}),
            }), { headers: request.headers, params: request.params, query: request.query });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const target = { homeId, machineId: guestId, presetId: 'setup-preset', presetRevision: 1 };
        const sources = [{ kind: 'accountPresetOpaque' as const, presetId: 'setup-preset', presetRevision: 1,
            contentEncryptionMode: 'plain' as const },
            { kind: 'direct', setup: {}}];
        const copied = await app.inject({ method: 'POST', url: '/v1/machines/setup/resolve', payload: { homeId, machineId: guestId, sources } });
        expect(copied.statusCode, copied.body).toBe(200);
        const creation = { managedId: row.id, preset: { id: 'setup-preset', revision: 1 } };
        expect(copied.json()).toEqual({ sources: [{ ...sources[0], presetContent: { content: admittedContent, recipientEnvelope: null } }, sources[1]], creation });
        const substituted = await app.inject({ method: 'POST', url: '/v1/machines/setup/resolve', payload: { homeId, machineId: guestId,
            sources: [{ ...sources[0], presetRevision: 2 }, sources[1]] } });
        expect(substituted.statusCode, substituted.body).toBe(409);
        const report = (state: 'running' | 'failed' | 'succeeded', operationId = 'setup-first') => app.inject({ method: 'POST',
            url: '/v1/machines/setup/report', payload: { ...target, managedId: row.id, state, operation: { operationId },
                ...(state === 'failed' ? { errorCode: 'setup_failed' } : {}) } });
        expect((await report('running')).statusCode).toBe(200);
        expect((await app.inject({ method: 'POST', url: '/v1/machines/managed/actions/setup.skip', payload: {
            homeId, managedId: row.id, expectedIntentRevision: 0 } })).statusCode).toBe(409);
        const failedReport = await report('failed');
        expect(failedReport.statusCode).toBe(200);
        const settledAtMs = failedReport.json().machine.machineSetup.settledAtMs;
        expect(settledAtMs).toEqual(expect.any(Number));
        expect((await report('failed')).json().machine.machineSetup.settledAtMs).toBe(settledAtMs);
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).machineSetup)
            .toMatchObject({ state: 'failed', operation: { operationId: 'setup-first' }, settledAtMs });
        // A retry reads only the existing creation origin, not a new
        // certification of the Machine-held copy or the edited live Preset.
        const originRequest = { homeId, machineId: guestId, purpose: 'creationOrigin', candidates: [sources[0]] };
        const origin = await app.inject({ method: 'POST', url: '/v1/machines/setup/resolve', payload: originRequest });
        expect(origin.statusCode, origin.body).toBe(200);
        expect(origin.json()).toEqual({ purpose: 'creationOrigin', creation });
        for (const candidate of [{ ...sources[0], presetId: 'unrelated-preset' },
            { ...sources[0], presetRevision: 2 }]) {
            const unrelated = await app.inject({ method: 'POST', url: '/v1/machines/setup/resolve',
                payload: { ...originRequest, candidates: [candidate] } });
            // A signed creation continuation names this exact retained source;
            // an unrelated current Preset cannot turn it into a new origin.
            expect(unrelated.statusCode, unrelated.body).toBe(409);
            expect(unrelated.json()).toEqual({ code: 'intent_changed' });
        }
        expect((await report('running', 'setup-retry')).statusCode).toBe(200);
        expect((await report('succeeded', 'setup-first')).statusCode).toBe(409);
        expect((await report('failed', 'setup-retry')).statusCode).toBe(200);
        signer = 'another-machine';
        expect((await report('succeeded', 'setup-retry')).statusCode).toBe(403);
        const skipped = await app.inject({ method: 'POST', url: '/v1/machines/managed/actions/setup.skip', payload: {
            homeId, managedId: row.id, expectedIntentRevision: 0 } });
        expect(skipped.statusCode, skipped.body).toBe(200);
        expect(skipped.json()).toMatchObject({ machine: { id: row.id, enrolledMachineId: guestId,
            machineSetup: { state: 'skipped' } },
        presetContent: { content: admittedContent, recipientEnvelope: null } });
        signer = guestId;
        expect((await report('succeeded', 'setup-retry')).statusCode).toBe(409);
        expect((await report('running', 'setup-after-skip')).statusCode).toBe(409);
        expect((await app.inject({ method: 'POST', url: '/v1/machines/setup/resolve', payload: originRequest })).json())
            .toEqual({ purpose: 'creationOrigin' });
        expect((await app.inject({ method: 'POST', url: '/v1/machines/setup/resolve', payload: { homeId, machineId: guestId, sources } })).statusCode).toBe(409);
        await db.managedMachine.update({ where: { id: row.id }, data: { desired: 'delete', intentRevision: 1,
            machineSetup: { state: 'running', operation: { operationId: 'setup-delete-race' } } } });
        expect((await report('succeeded', 'setup-delete-race')).statusCode).toBe(409);
        expect(await db.managedMachine.count({ where: { admittedActionRequestId: 'setup-create' } })).toBe(1);
    });

    it.each(['plain', 'e2ee'] as const)('resolves %s one-off setup only for its enrolled creation and keeps retry and skip on that Machine', async mode => {
        const { MachineSetupResolveResultV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
        const { MANAGED_HOME_CREATION_PATH_V1 } = await import('@happier-dev/protocol/machines/managed/homeCreationV1');
        const homeId = `srv_${'a'.repeat(32)}`;
        const owner = await db.account.create({ data: { encryptionMode: mode } });
        const outsider = await db.account.create({ data: { encryptionMode: mode } });
        const guest = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: crypto.randomUUID() } });
        const launch = { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'One-off', choices: {} };
        const selection = { kind: 'one-off', homeId, launch, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
        const setup = { scripts: [{ body: 'echo admitted one-off' }] };
        const reviewedFacts = ManagedConfigurationFactsV1Schema.parse({ launch, optionStatus: 'current',
            prerequisites: [], billing: { location: 'cloud', stoppedBilling: 'billed' }, retentionCapabilities: { supportedIntents: ['delete'] },
            retention: selection.retention, wakeOnAcceptedMessage: false });
        const creationRequestId = crypto.randomUUID();
        const { sealManagedOneOffSetupContentV1 } = await import('@happier-dev/protocol/machines/managed/managedOneOffSetupContentV1');
        const setupContent = mode === 'plain' ? { t: 'plain', v: setup }
            : sealManagedOneOffSetupContentV1({
                homeId, requestId: creationRequestId, setup,
                material: { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id,
            admittedActionRequestId: creationRequestId, admittedInput: { enrollmentAccountId: owner.id,
                requestEnvelopeDigest: 'a'.repeat(64), computeInput: { selection, reviewedFacts,
                    ...(setupContent.t === 'encrypted' ? { oneOffSetupContent: setupContent } : {}) } },
            launch, reviewedFacts: mode === 'plain' ? { ...reviewedFacts, setup } : reviewedFacts,
            retention: selection.retention, wakeOnAcceptedMessage: false,
            allocation: 'bound', enrolledMachineId: guest.id,
            resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: guest.id } },
            machineSetup: { setup: {}, state: 'pending' } } });

        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        let actorAccountId = owner.id;
        let continuationId: string | undefined = row.id;
        app.decorate('authenticate', async (request: FastifyRequest) => {
            const guestSignIn = request.url === MANAGED_HOME_CREATION_PATH_V1;
            const signedSetup = request.url.startsWith('/v1/machines/setup/');
            Object.assign(request, createAuthenticatedRouteRequest({ userId: actorAccountId,
                authTokenLegacy: false, authMachineId: guestSignIn ? guest.id : null,
                ...(signedSetup ? { externalActionExecutionAuthorized: true, externalActionExecutionMachineId: guest.id,
                    externalActionEffectActionId: 'machines.setup.apply', externalActionExecutionRequestId: 'apply',
                    externalActionExecutionCustodianAccountId: owner.id,
                    ...(continuationId ? { externalActionExecutionAuthorizationBinding: {
                        admittedMachineRole: 'manage', managedContinuation: { managedId: continuationId },
                    } } : {}) } : {}),
            }), { headers: request.headers, params: request.params, query: request.query });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const sources = [{ kind: 'direct', setup: {} }];
        const target = { homeId, machineId: guest.id };
        const resolve = (candidate = sources) => app.inject({ method: 'POST', url: '/v1/machines/setup/resolve',
            payload: { ...target, sources: candidate } });
        const resolved = await resolve();
        expect(resolved.statusCode, resolved.body).toBe(200);
        expect(MachineSetupResolveResultV1Schema.parse(resolved.json())).toEqual({
            sources, creation: { managedId: row.id, requestId: creationRequestId, setupContent },
        });
        if (mode === 'e2ee') expect(resolved.body).not.toContain(setup.scripts[0].body);
        const substituted = await resolve([{ kind: 'direct', setup }]);
        expect(substituted.json()).toEqual({ code: 'intent_changed' });
        continuationId = crypto.randomUUID();
        expect((await resolve()).json()).toEqual({ code: 'resource_mismatch' });
        continuationId = undefined;
        expect((await resolve()).json()).toEqual({ sources });
        continuationId = row.id;
        actorAccountId = outsider.id;
        expect((await resolve()).statusCode).toBe(403);
        actorAccountId = owner.id;

        const homeCreation = (settled?: { requestId: string; errorCode: string }) => app.inject({ method: 'POST',
            url: MANAGED_HOME_CREATION_PATH_V1, payload: { ...target, ...(settled ? { settled } : {}) } });
        expect((await homeCreation()).json()).toEqual({ creation: { managedId: row.id, requestId: creationRequestId } });
        if (mode === 'e2ee') {
            const errorCode = 'machine_setup_content_unavailable';
            expect((await homeCreation({ requestId: crypto.randomUUID(), errorCode })).json()).toEqual({ code: 'request_conflict' });
            expect((await homeCreation({ requestId: creationRequestId, errorCode })).json()).toEqual({ creation: null });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).machineSetup).toEqual({
                setup: {}, state: 'failed', errorCode, settledAtMs: expect.any(Number),
            });
            expect((await homeCreation()).json()).toEqual({ creation: null });
        }

        const report = (state: 'running' | 'failed' | 'succeeded', operationId: string, requestId = creationRequestId) =>
            app.inject({ method: 'POST', url: '/v1/machines/setup/report', payload: {
                ...target, managedId: row.id, creationRequestId: requestId, state, operation: { operationId },
                ...(state === 'failed' ? { errorCode: 'setup_failed' } : {}),
            } });
        expect((await report('running', 'first', crypto.randomUUID())).json()).toEqual({ code: 'intent_changed' });
        continuationId = undefined;
        expect((await report('running', 'first')).statusCode).toBe(403);
        continuationId = row.id;
        const running = await report('running', 'first');
        expect(running.statusCode, running.body).toBe(200);
        const failed = await report('failed', 'first');
        expect(failed.statusCode, failed.body).toBe(200);
        expect(failed.json()).toMatchObject({ machine: { id: row.id, enrolledMachineId: guest.id,
            machineSetup: { setup: {}, state: 'failed', errorCode: 'setup_failed' } } });
        expect((await report('running', 'retry')).statusCode).toBe(200);
        expect((await report('succeeded', 'first')).json()).toEqual({ code: 'intent_changed' });
        expect((await report('failed', 'retry')).statusCode).toBe(200);
        const skipped = await app.inject({ method: 'POST', url: '/v1/machines/managed/actions/setup.skip',
            payload: { homeId, managedId: row.id, expectedIntentRevision: 0 } });
        expect(skipped.statusCode, skipped.body).toBe(200);
        expect(skipped.json()).toMatchObject({ id: row.id, enrolledMachineId: guest.id,
            machineSetup: { state: 'skipped' } });
        expect((await report('running', 'after-skip')).json()).toEqual({ code: 'intent_changed' });
        expect((await resolve()).json()).toEqual({ code: 'intent_changed' });
    });

    it('applies admitted setup to the requester guest while the controller custodian inherits Manage', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
            metadata: '{}', installationId: crypto.randomUUID() } });
        const guest = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: requester.id,
            metadata: '{}', installationId: crypto.randomUUID() } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: controller.id, accountId: requester.id,
            accessLevel: 'admin', createdByAccountId: custodian.id } });
        const launch = { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'Requester', choices: {} };
        const setup = { scripts: [{ body: 'echo requester' }] };
        const admittedContent = { t: 'plain' as const, v: { v: 1, name: 'Admitted', launch, setup } };
        const storedLaunch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: admittedContent, recipients: [] });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: custodian.id,
            name: '', launch: storedLaunch, controllerMachineId: controller.id, controllerInstallationId: controller.installationId! } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            admittedActionRequestId: crypto.randomUUID(), admittedInput: { enrollmentAccountId: requester.id },
            presetId: preset.id, presetRevision: preset.revision, enrolledMachineId: guest.id, allocation: 'bound', launch: storedLaunch,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, machineSetup: { state: 'pending' } } });
        const sources = [{ kind: 'accountPresetOpaque' as const, presetId: preset.id, presetRevision: preset.revision, contentEncryptionMode: 'plain' as const },
            { kind: 'direct' as const, setup: {}}];
        const input = { homeId, machineId: guest.id, sources };
        expect(await resolveMachineSetup({ actorAccountId: requester.id, custodianAccountId: requester.id, creationManagedId: row.id, input }))
            .toMatchObject({ sources: [{ ...sources[0], presetContent: { content: admittedContent, recipientEnvelope: null } }, sources[1]], creation: { managedId: row.id } });
        await expect(resolveMachineSetup({ actorAccountId: custodian.id, custodianAccountId: custodian.id, creationManagedId: row.id, input }))
            .rejects.toMatchObject({ code: 'permission_denied' });
        expect(await reportMachineSetup({ actorAccountId: requester.id, custodianAccountId: requester.id, input: {
            homeId, machineId: guest.id, managedId: row.id, presetId: preset.id, presetRevision: preset.revision,
            state: 'running', operation: { operationId: 'requester-setup' },
        } })).toMatchObject({ machine: { enrollmentAccountId: requester.id, machineSetup: { state: 'running' } } });
        expect(await resolveMachineAccessInTx(db, { actorAccountId: custodian.id, machineId: guest.id }))
            .toMatchObject({ role: 'manage', encryptionMode: 'plain', accessState: 'refused', reason: 'encryption_material_unavailable' });
    });

    it('retains cross-Account bootstrap custody without loading opaque preset Setup rows', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const resourceId = 'immutable-setup-secret';
        const secretOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: secretOwner.id,
            displayName: 'Setup token', kind: 'token', encryptionMode: 'plain',
            storedContent: JSON.stringify({ t: 'plain', v: { v: 1, name: 'Setup token', kind: 'token', value: 'private' } }) } });
        const launch = { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
        const presetLaunch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: launch.name, launch, setup: { secretRefs: {
                v: 1, bindings: { TOKEN: { ref: `happier:shared-secret:v1:${resourceId}`, revision: 1 } },
            } } } } });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: account.id, name: 'Preset',
            launch: presetLaunch, controllerMachineId: 'immutable-controller', controllerInstallationId: 'immutable-install' } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: 'immutable-controller', controllerInstallationId: 'immutable-install',
            admittedActionRequestId: 'retained-bootstrap-census', admittedInput: {}, launch,
            allocation: 'may-exist', archivedAt: new Date(), retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId } } });
        await db.managedMachine.createMany({ data: Array.from({ length: 128 }, (_, index) => ({
            homeId, custodianAccountId: account.id, controllerMachineId: 'unrelated-controller',
            controllerInstallationId: 'unrelated-install', admittedActionRequestId: `opaque-setup-${index}`,
            admittedInput: {}, launch: presetLaunch, presetId: preset.id, presetRevision: 0,
            allocation: 'may-exist', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            machineSetup: { state: 'pending' },
        })) });
        for (const target of [{ kind: 'saved-secret', resourceId }, { kind: 'account', accountId: secretOwner.id }] as const) {
            const returned: Array<{ id: string }> = [];
            const queries: unknown[] = [];
            const stop = observeSqliteRequests({ after(request, result) {
                if (request.model !== 'ManagedMachine' || request.action !== 'findMany') return;
                queries.push(request.args);
                if (Array.isArray(result)) returned.push(...result);
            } });
            try {
                const dependencies = await inTx(tx => readManagedResourceDependenciesInTx(tx, target));
                expect(dependencies.map(dependency => dependency.managedId)).toEqual([row.id]);
                expect.soft(returned).toHaveLength(1);
                expect.soft(returned[0]).not.toHaveProperty('admittedActionRequestId');
                expect.soft(returned[0]).not.toHaveProperty('lastSessionStartedAt');
                const bootstrap = { bootstrapCredentialRef: expect.any(Object) };
                const referenceLookup = expect.objectContaining({
                    where: expect.objectContaining(target.kind === 'saved-secret' ? bootstrap : { OR: [expect.objectContaining(bootstrap)] }),
                    select: expect.objectContaining({ id: true }),
                });
                expect.soft(queries).toEqual(target.kind === 'saved-secret' ? [referenceLookup] : [
                    expect.objectContaining({ where: expect.objectContaining({ custodianAccountId: secretOwner.id }) }),
                    referenceLookup,
                ]);
            } finally {
                stop();
            }
        }
        expect(await inTx(tx => readManagedResourceDependenciesInTx(tx, { kind: 'saved-secret', resourceId: 'unrelated-secret' }))).toEqual([]);
        await db.managedMachine.update({ where: { id: row.id }, data: { allocation: 'confirmed-absent' } });
        expect(await inTx(tx => readManagedResourceDependenciesInTx(tx, { kind: 'saved-secret', resourceId }))).toEqual([]);
        // The separately stored bootstrap key is server-visible even when
        // the provisioner's Setup and declaration are opaque.
        const opaque = await db.managedMachine.update({ where: { homeId_admittedActionRequestId: { homeId, admittedActionRequestId: 'opaque-setup-0' } }, data: {
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId },
        } });
        for (const target of [{ kind: 'saved-secret', resourceId }, { kind: 'account', accountId: secretOwner.id }] as const) {
            expect(await inTx(tx => readManagedResourceDependenciesInTx(tx, target)))
                .toMatchObject([{ managedId: opaque.id, opaquePreset: true }]);
        }
    });

    it("qualifies retained wake against the selected native provisioner at admission", () => {
        expect(qualifyManagedAcquisitionPolicy({ retention: { kind: "unused", afterMs: 17, effect: "stop" }, wakeOnAcceptedMessage: true }, { billing: { location: "cloud", stoppedBilling: "billed" }, retention: { supportedIntents: ["delete"] } })).toMatchObject({ retention: { kind: "unused", afterMs: 17, effect: "delete" }, wakeOnAcceptedMessage: false });
    });

    it("qualifies acquisition against selected native variant capabilities before the descriptor fallback", () => {
        const declaration: Parameters<typeof qualifyManagedAcquisitionPolicy>[1] = { billing: { location: 'cloud', stoppedBilling: 'unknown' },
            retention: { supportedIntents: ['start', 'stop', 'delete'] } };
        const requested = { retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: true };
        expect(qualifyManagedAcquisitionPolicy(requested, declaration, { supportedIntents: ['delete'], finiteOnly: true }))
            .toMatchObject({ retention: { kind: 'unused', effect: 'delete' }, wakeOnAcceptedMessage: false });
        expect(qualifyManagedAcquisitionPolicy(requested, declaration, { supportedIntents: ['start', 'stop', 'delete'], finiteOnly: false }))
            .toMatchObject(requested);
        expect(qualifyManagedAcquisitionPolicy(requested, declaration)).toMatchObject(requested);
    });

    it('binds controller capabilities and refuses an inconsistent receipt or another launch', async () => {
        const { account, controller, input, request, launch, manifest } = await createManagedComputeFixture('selected-variant',
            { location: 'cloud', stoppedBilling: 'billed' });
        const reviewedFacts = ManagedConfigurationFactsV1Schema.parse(buildManagedConfigurationFactsV1({ choicesSchema: createPluginJsonSchemaZodValueAdapter(launch.jsonSchema),
            launch: input.selection.launch, controller, optionStatus: 'current', prerequisites: [],
            billing: { location: 'cloud', stoppedBilling: 'billed' }, retentionCapabilities: { supportedIntents: ['delete'], finiteOnly: true },
            machineOverride: { retention: input.selection.retention, wakeOnAcceptedMessage: input.selection.wakeOnAcceptedMessage } }));
        const reviewedRequest = { ...request, input: { ...request.input, input: { ...input, reviewedFacts } } };
        await expect(admitManagedAcquire({ ...reviewedRequest, input: { ...reviewedRequest.input, requestId: 'other-variant-receipt',
            input: { ...input, reviewedFacts: { ...reviewedFacts, launch: { ...reviewedFacts.launch, choices: { image: 'another-image' } } } } } }))
            .rejects.toMatchObject({ code: 'invalid_request' });
        // Controller capabilities now come from its declaration, so a receipt
        // whose policy required requester-only finite capabilities is stale.
        await expect(admitManagedAcquire(reviewedRequest)).rejects.toMatchObject({ code: 'invalid_request' });
        expect(await db.managedMachine.count({ where: { custodianAccountId: account.id } })).toBe(0);
        const provisioner = manifest.contributes?.machineProvisioners?.[0];
        if (!provisioner) throw new Error('Expected controller provisioner');
        const admittedFacts = buildManagedConfigurationFactsV1({ choicesSchema: createPluginJsonSchemaZodValueAdapter(launch.jsonSchema),
            launch: input.selection.launch, controller, optionStatus: 'current', prerequisites: [],
            billing: provisioner.billing, retentionCapabilities: provisioner.retention,
            machineOverride: { retention: input.selection.retention, wakeOnAcceptedMessage: input.selection.wakeOnAcceptedMessage } });
        const currentRequest = { ...reviewedRequest, input: { ...reviewedRequest.input, input: { ...input, reviewedFacts: admittedFacts } } };
        const created = await admitManagedAcquire(currentRequest);
        expect(created.machine).toMatchObject({ retention: input.selection.retention, wakeOnAcceptedMessage: false, reviewedFacts: admittedFacts });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({
            retention: admittedFacts.retention, wakeOnAcceptedMessage: false, reviewedFacts: admittedFacts });
        expect(await admitManagedAcquire(currentRequest)).toMatchObject({ replayed: true, machine: { id: created.machine.id } });
    });

    it("retains managed allocation independently of a Machine or initiating process", async () => {
        const tables = await db.$queryRawUnsafe<Array<{ name: string }>>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ManagedMachine', 'ManagedMachinePreset')",
        );
        expect(tables.map((table) => table.name).sort()).toEqual(["ManagedMachine", "ManagedMachinePreset"]);
    });

    it("preflights every retained credential purpose once, including archived uncertain allocations", async () => {
        const account = await db.account.create({ data: { publicKey: 'managed-plural-preflight' } });
        const provider = { pluginId: 'fixture.compute', localId: 'compute' };
        const accounts = ['cloud', 'sandbox'].map(accountId => ({
            service: { pluginId: 'fixture.credentials', localId: accountId }, accountId,
        }));
        const row = await db.managedMachine.create({ data: {
            homeId: `srv_${"a".repeat(32)}`, custodianAccountId: account.id,
            controllerMachineId: 'retained-offline-controller', controllerInstallationId: 'retained-installation',
            admittedActionRequestId: 'plural-preflight', admittedInput: {}, allocation: 'may-exist', archivedAt: new Date(),
            launch: { provider, schemaVersion: 1, name: 'Possibly billed', choices: {},
                credentials: accounts.map(ref => ({ purpose: { consumer: provider, purpose: ref.accountId }, account: ref })) },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        for (const ref of accounts) {
            const dependencies = await inTx(tx => readManagedResourceDependenciesInTx(tx, {
                kind: 'connected-account', accountId: account.id, ref,
            }));
            expect(dependencies.map(dependency => dependency.managedId)).toEqual([row.id]);
        }
        const plugin = await inTx(tx => readManagedResourceDependenciesInTx(tx, {
            kind: 'plugin', accountId: account.id, pluginId: 'fixture.credentials',
        }));
        expect(plugin.map(dependency => dependency.managedId)).toEqual([row.id]);
        expect(await inTx(tx => readManagedResourceDependenciesInTx(tx, {
            kind: 'connected-account', accountId: account.id, ref: { ...accounts[0]!, accountId: 'unrelated' },
        }))).toEqual([]);
    });

    it('projects only Home-admitted retention continuations, preserving manual rows in the census', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const controller = { machineId: crypto.randomUUID(), installationId: crypto.randomUUID() };
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: '{}',
            installationId: controller.installationId, installationMlDsa65PublicKey: keys.publicKey } });
        const provider = { pluginId: 'fixture.compute', localId: 'vm' };
        const expected: Array<{ managedId: string; requestId: string }> = [];
        const ids: string[] = [];
        for (const kind of ['control', 'policy'] as const) for (const intent of ['stop', 'suspend'] as const) for (const submitted of [false, true]) {
            const requestId = crypto.randomUUID();
            const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
                controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
                admittedActionRequestId: crypto.randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
                launch: { provider, schemaVersion: 1, name: 'Guest', choices: {} },
                resource: { contributionRef: provider, schemaVersion: 1, value: {} },
                desired: intent, desiredWhen: 'now', intentRevision: 1,
                retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true } });
            const correlation = { homeId, managedId: row.id, controller, expectedIntentRevision: 1, requestId };
            await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: {
                currentAdmission: kind === 'policy' ? { kind, request: { ...correlation, purpose: { kind: 'retention' } } }
                    : { kind, request: { action: 'machines.managed.power.set', requestId,
                        input: { homeId, managedId: row.id, intent, when: 'now', expectedRevision: 0 } } },
                ...(submitted ? { submittedEffect: { ...correlation, intent } } : {}),
            } } });
            ids.push(row.id);
            if (kind === 'policy') expected.push({ managedId: row.id, requestId });
        }
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => { request.userId = account.id; });
        registerManagedMachineRoutes(app);
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies', payload: {
                homeId, controller, proof: createManagedPolicyCensusProofV1({ homeId, controller,
                    custodianAccountId: account.id, privateKey: keys.secretKey }),
            } });
            expect(response.statusCode, response.body).toBe(200);
            const census = ManagedPolicyCensusOutputV1Schema.parse(response.json());
            expect(census.machines.map(machine => machine.id).sort()).toEqual(ids.sort());
            expect(census).toHaveProperty('retentionContinuations', expect.arrayContaining(expected));
            expect(response.json().retentionContinuations).toHaveLength(expected.length);
        } finally { await app.close(); }
    });

    it('includes canceled pending native cleanup in the current controller census before Machine binding', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: 'pending-cleanup-census' } });
        const keys = installationKeyPairFixture();
        const controller = { machineId: 'pending-census-controller', installationId: 'pending-census-installation' };
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: 'ciphertext',
            installationId: controller.installationId, installationMlDsa65PublicKey: Buffer.from(keys.publicKey) } });
        const provider = { pluginId: 'fixture.pending', localId: 'compute' };
        const nativeOperationRef = { contributionRef: provider, schemaVersion: 1, value: { id: 'proven-owned-partial' } };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'pending-census-purchase', admittedInput: {},
            launch: { provider, schemaVersion: 1, name: 'Pending cleanup', choices: {} }, nativeOperationRef,
            allocation: 'may-exist', creationState: 'canceled', desired: 'delete', desiredWhen: 'now',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            cleanup: { disposition: 'pending', reason: 'creation_canceled' } } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        // Authentication is the boundary; census proof, lifecycle and row projection are real.
        app.decorate('authenticate', async (request: FastifyRequest) => { request.userId = account.id; });
        registerManagedMachineRoutes(app);
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies', payload: {
                homeId, controller, proof: createManagedPolicyCensusProofV1({ homeId, controller,
                    custodianAccountId: account.id, privateKey: keys.secretKey }),
            } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().machines).toEqual(expect.arrayContaining([expect.objectContaining({
                id: row.id, allocation: 'may-exist', nativeOperationRef, creationState: 'canceled', desired: 'delete',
            })]));
        } finally { await app.close(); }
    });

    it.each([
        ['retained', 'new-policy', 'before Send'], ['fresh', 'new-policy', 'before Send'],
        ['fresh', 'plain-new-policy', 'before Send'], ['retained', 'same-rebuild', 'before Send'],
        ['fresh', 'requester-account', 'before Send'], ['fresh', 'compute', 'before Send'],
        ['fresh', 'new-policy', 'after readiness'], ['fresh', 'plain-new-policy', 'after readiness'],
        ['fresh', 'plain-new-policy', 'unpublished'],
    ] as const)(
        "requires fresh managed proof after reviewed rebuild before %s installation reconnects under %s admission with publication %s", async (installation, settlementAdmission, publication) => {
        const compute = settlementAdmission === 'compute';
        const fixtureSuffix = `${installation}-${settlementAdmission}-${publication.replaceAll(' ', '-')}`;
        const sameRebuildAdmission = settlementAdmission === 'same-rebuild';
        const homeId = `srv_${"a".repeat(32)}`;
        // Disposable fixture keys cross the real Account-currentness boundary;
        // an arbitrary public-key label cannot authorize E2EE registration.
        const plain = settlementAdmission === 'plain-new-policy';
        if (plain) {
            harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
            onTestFinished(() => harness.restoreEnv());
        }
        const encryptionMode = plain ? 'plain' as const : 'e2ee' as const;
        const machineMetadata = plain ? encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux',
            happyCliVersion: 'test', homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }) : 'ciphertext';
        const machineDataKey = plain ? decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) : undefined;
        const account = await db.account.create({
            data: plain ? { encryptionMode } : { ...createSignedAccountContentBinding(), encryptionMode },
        });
        const enrollmentAccount = settlementAdmission === 'requester-account'
            ? await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } }) : account;
        const creationRequestId = `rebuild-creation-${fixtureSuffix}`;
        const controller = { machineId: `managed-rebuild-controller-${fixtureSuffix}`, installationId: `managed-rebuild-controller-install-${fixtureSuffix}` };
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: "ciphertext", installationId: controller.installationId,
            pluginMaterializationRevision: BigInt(1) } });
        if (enrollmentAccount.id !== account.id) await db.machineGrant.create({ data: { principalKind: 'account',
            machineId: controller.machineId, accountId: enrollmentAccount.id, accessLevel: 'admin', createdByAccountId: account.id,
        } });
        const native = defineProtocolObject({ id: defineProtocolString({ minLength: 1 }) }, { policy: "closed" });
        const roles = defineMachineProvisionerSchemas({ launch: native, resource: native });
        const definitions = [
            { id: "check", inputSchema: roles.checkInput.jsonSchema, resultSchema: MachineProvisionerCheckResultProtocolV1Schema.jsonSchema },
            { id: "acquire", inputSchema: roles.acquireInput.jsonSchema, resultSchema: roles.acquireResult.jsonSchema },
            { id: "bootstrap", inputSchema: roles.bootstrapInput.jsonSchema, resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema },
            { id: "inspect", inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerObservationV1Schema.jsonSchema },
            { id: "destroy", inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
            { id: "rebuild", inputSchema: roles.rebuildInput.jsonSchema, resultSchema: roles.rebuildResult.jsonSchema },
        ];
        const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: "fixture.rebuild", version: "1.0.0", displayName: "Rebuild fixture", engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 }, contributes: {
            machineProvisioners: [{ id: "child", title: "Child", icon: "machine", resourceKind: compute ? "compute" : "fixture-nested-child", schemaVersion: 1,
                ...(compute ? {} : { nestedChild: true }),
                launchSchema: native.jsonSchema, resourceSchema: native.jsonSchema, platforms: ["linux"], prerequisites: [],
                billing: { location: "local", stoppedBilling: "not-billed" }, retention: { supportedIntents: ["delete", "rebuild"] },
                actions: { check: "check", acquire: "acquire", bootstrap: "bootstrap", inspect: "inspect", destroy: "destroy", rebuild: "rebuild" } }],
            actions: definitions.map(action => ({ ...action, title: action.id, execution: { target: "daemon" }, surfaces: ["plugin"], scopes: ["global"], dangerLevel: "safe" })),
        } });
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: account.id, pluginId: manifest.id, enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId, machineId: controller.machineId, materializationId: controller.installationId,
            pluginId: manifest.id, version: manifest.version, sourceClass: "bundledFirstParty", portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: new Date() } });
        const decoyController = { machineId: `managed-rebuild-decoy-controller-${fixtureSuffix}`, installationId: `managed-rebuild-decoy-installation-${fixtureSuffix}` };
        await db.machine.create({ data: { id: decoyController.machineId, accountId: account.id, metadata: 'ciphertext', installationId: decoyController.installationId,
            pluginMaterializationRevision: BigInt(1) } });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId, machineId: decoyController.machineId,
            materializationId: decoyController.installationId, pluginId: manifest.id, version: manifest.version, sourceClass: 'bundledFirstParty',
            portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        const decoy = await admitManagedAcquire({ requesterAccountId: account.id, custodianAccountId: account.id, requestEnvelopeDigest: 'reviewed-decoy-creation', input: {
            requestId: `rebuild-decoy-${fixtureSuffix}`, continuationPresent: false, input: { enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' }, selection: { kind: 'one-off', homeId, controller: decoyController,
                launch: { provider: { pluginId: manifest.id, localId: 'child' }, schemaVersion: 1, name: 'Decoy', choices: { id: 'decoy' } },
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } },
        } });
        const created = await admitManagedAcquire({ requesterAccountId: enrollmentAccount.id, custodianAccountId: account.id, requestEnvelopeDigest: "reviewed-child-creation", input: {
            requestId: creationRequestId, continuationPresent: false, input: { enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' }, selection: { kind: "one-off", homeId, controller,
                launch: { provider: { pluginId: manifest.id, localId: "child" }, schemaVersion: 1, name: "child", choices: { id: "config" } },
                retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false } },
        } });
        const original = { homeId, managedId: created.machine.id, expectedIntentRevision: 0, requestId: creationRequestId, controller };
        const devcontainerObservation = { nativeResourceId: 'old-native', user: 'coder', workspaceFolder: '/work',
            storage: { kind: 'child' as const, childPath: '/work' } };
        const resource = { contributionRef: { pluginId: manifest.id, localId: "child" }, schemaVersion: 1, value: { id: "old-native" },
            ...(compute ? {} : { devcontainerObservation }) };
        await submitManagedAcquire(original);
        await reportManagedAcquire({ ...original, result: { kind: "bound", resource }, bootstrapInstalled: true });
        const oldGuestKeys = installationKeyPairFixture();
        const oldGuest = await db.machine.create({ data: { id: `managed-rebuild-old-guest-${fixtureSuffix}`, accountId: enrollmentAccount.id, metadata: machineMetadata, dataEncryptionKey: machineDataKey,
            installationId: `old-installation-${fixtureSuffix}`, installationMlDsa65PublicKey: Buffer.from(oldGuestKeys.publicKey) } });
        await inTx(tx => linkManagedEnrollmentInTx(tx, { ...original, resource }, enrollmentAccount.id, oldGuest.id));
        const registrationApp = fastify().withTypeProvider<ZodTypeProvider>();
        registrationApp.setValidatorCompiler(validatorCompiler);
        registrationApp.setSerializerCompiler(serializerCompiler);
        // HTTP authentication is the boundary. The retained installation proof,
        // registration transaction, and managed enrollment owners stay real.
        registrationApp.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: enrollmentAccount.id }),
                { headers: request.headers, params: request.params, query: request.query });
            captureAccountStoredContentCompatibilityForHttpRequest(request);
        });
        machinesRoutes(registrationApp);
        onTestFinished(() => registrationApp.close());
        const retainedRegistration = {
            id: oldGuest.id, metadata: oldGuest.metadata,
            ...(machineDataKey ? { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } : {}),
            installationId: oldGuest.installationId!, ...machineRegistrationKeys(oldGuestKeys),
            installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(oldGuestKeys), machineId: oldGuest.id,
                installationId: oldGuest.installationId!, accountId: enrollmentAccount.id }, privateKey: oldGuestKeys.secretKey }),
        };
        const originalReconnect = await registrationApp.inject({ method: 'POST', url: '/v1/machines', headers: buildCurrentAccountStoredContentCompatibilityHttpHeaders(), payload: retainedRegistration });
        expect(originalReconnect.statusCode, originalReconnect.body).toBe(200);
        const encryption = plain ? null : { type: 'legacy' as const, secret: tweetnacl.randomBytes(32) };
        const historicalDataKey = encryption ? tweetnacl.randomBytes(32) : null;
        const historicalMetadata = (machineId: string) => {
            const metadata = { machineId, path: '/work/replacement-probe',
                runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, claudeSessionId: 'fixture-provider-session' };
            return historicalDataKey ? encodeBase64(encrypt(historicalDataKey, 'dataKey', metadata)) : JSON.stringify(metadata);
        };
        const historicalKeyEnvelope = encryption && historicalDataKey
            ? decodeBase64(sealOwnResourceDataKey(encryption, 'session', historicalDataKey)) : null;
        const sessionMetadata = historicalMetadata(oldGuest.id);
        const session = await db.session.create({ data: { accountId: enrollmentAccount.id, tag: "managed-rebuild-retained-session",
            metadata: sessionMetadata, encryptionMode,
        } });
        if (historicalKeyEnvelope) await db.sessionDataKeyEnvelope.create({ data: { sessionId: session.id,
            recipientAccountId: enrollmentAccount.id, encryptedDataKey: historicalKeyEnvelope,
        } });
        await db.accessKey.create({ data: { accountId: enrollmentAccount.id, machineId: oldGuest.id, sessionId: session.id, data: "retained-key" } });
        const control = { actorAccountId: account.id, custodianAccountId: account.id, input: { action: "machines.managed.rebuild", requestId: "reviewed-rebuild", input: {
            homeId, managedMachineId: created.machine.id, kind: "rebuild", expectedRevision: 0, reviewedEffectDigest: "reviewed-host-child-effects",
        } } } as const;
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        // The externally verified HTTP principal is the boundary. Controller
        // binding, selected row lookup and admission execute their real owners.
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: account.id,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: controller.machineId,
                externalActionEffectActionId: control.input.action, externalActionExecutionRequestId: control.input.requestId,
                externalActionExecutionCustodianAccountId: account.id,
            }), { headers: request.headers, params: request.params, query: request.query });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload: control.input });
        expect(response.statusCode, response.body).toBe(200);
        const accepted = response.json<Awaited<ReturnType<typeof admitManagedControl>>>();
        expect(accepted.machine).toMatchObject({ id: created.machine.id, intentRevision: 1, desired: "rebuild", enrolledMachineId: oldGuest.id });
        await expect(admitManagedControl({ ...control, input: { ...control.input, requestId: "stale-rebuild" } })).rejects.toMatchObject({ code: "intent_changed" });
        const current = { ...original, expectedIntentRevision: 1, requestId: "reviewed-rebuild" };
        const submitted = await submitManagedIntent(current);
        expect(submitted.machine.submittedNativeEffect).toMatchObject({ reviewedEffectDigest: 'reviewed-host-child-effects' });
        if (compute) {
            const replacement = { ...resource, value: { id: 'new-native' } };
            const reported = await reportManagedIntent({ ...current, result: { kind: 'bound', resource: replacement } });
            expect(reported.machine).toMatchObject({ allocation: 'bound', resource: replacement });
            expect(reported.machine.submittedNativeEffect).toBeUndefined();
            return;
        }
        const uncertain = await reportManagedIntent({ ...current, result: { kind: 'unknown', recovery: { reference: 'old-native', reason: 'native_rebuild_unknown' } },
            observation: { observedAt: 1, availability: 'absent' } });
        expect(uncertain.machine).toMatchObject({ allocation: 'bound', recovery: { reference: 'old-native', reason: 'native_rebuild_unknown' },
            submittedNativeEffect: { intent: 'rebuild' } });
        const stillUncertain = await reportManagedIntent({ ...current, result: { kind: 'unknown', recovery: { reference: 'old-native', reason: 'native_rebuild_unknown' } },
            observation: { observedAt: 2, availability: 'present' } });
        expect(stillUncertain.machine.submittedNativeEffect).toMatchObject({ intent: 'rebuild' });
        await expect(inTx(tx => requireManagedEnrollmentInTx(tx, { ...current, resource }, account.id))).rejects.toMatchObject({ code: 'enrollment_retired' });
        await expect(reportManagedIntent({ ...current, result: { kind: 'bound', resource } })).rejects.toMatchObject({ code: 'resource_mismatch' });
        await expect(reportManagedIntent({ ...current, result: { kind: 'bound', resource: { ...resource,
            devcontainerObservation: { ...devcontainerObservation, user: 'different-user' } } } })).rejects.toMatchObject({ code: 'resource_mismatch' });
        if (!sameRebuildAdmission) {
            const updatedPolicy = await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id,
                input: { action: 'machines.managed.retention.update', requestId: 'reviewed-policy', input: { homeId, managedId: created.machine.id,
                    expectedIntentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } } });
            expect(updatedPolicy.machine.submittedNativeEffect).toMatchObject({ reviewedEffectDigest: 'reviewed-host-child-effects', requestId: 'reviewed-rebuild' });
        }
        const enrollmentRevision = sameRebuildAdmission ? 1 : 2;
        const enrollmentRequestId = sameRebuildAdmission ? current.requestId : 'reviewed-policy';
        const replacement = { ...resource, value: { id: "new-native" },
            devcontainerObservation: { ...devcontainerObservation, nativeResourceId: 'new-native' } };
        const replacementPublications: unknown[] = [];
        eventRouter.setIo({ to: () => ({ emit: (event, payload) => { if (event === 'update') replacementPublications.push(payload); },
            disconnectSockets: () => undefined }) });
        onTestFinished(() => eventRouter.clearIo());
        const reported = await reportManagedIntent({ ...current, result: { kind: "bound", resource: replacement } });
        expect(reported.machine).toMatchObject({ id: created.machine.id, allocation: "bound", resource: replacement, intentRevision: enrollmentRevision });
        expect(reported.machine.enrolledMachineId).toBeUndefined();
        expect(reported.machine.bootstrapInstalled).toBeUndefined();
        expect(replacementPublications.flatMap(value => {
            const parsed = UpdateContainerSchema.safeParse(value);
            return parsed.success ? [parsed.data.body] : [];
        })).toEqual(expect.arrayContaining([expect.objectContaining({
            t: 'update-machine', machineId: oldGuest.id, devcontainerChild: null,
        })]));
        expect((await db.machine.findUniqueOrThrow({ where: { id: oldGuest.id } })).metadata).toBe(machineMetadata);
        // A replacement's reviewed startup hook may run a retained-Home daemon
        // before protected fresh enrollment. Ordinary registration must not
        // turn that pending replacement into an unrelated ordinary Machine.
        const unprovedReconnect = await registrationApp.inject({ method: 'POST', url: '/v1/machines', headers: buildCurrentAccountStoredContentCompatibilityHttpHeaders(), payload: retainedRegistration });
        expect(unprovedReconnect.statusCode, unprovedReconnect.body).toBe(409);
        expect(unprovedReconnect.json()).toMatchObject({ error: 'invalid-params', reason: 'enrollment_retired' });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({ enrolledMachineId: null });
        // A current proof for another managed row is not the replacement's
        // proof, even when its custodian and provisioner are the same.
        const decoyResource = { contributionRef: resource.contributionRef, schemaVersion: 1, value: { id: 'decoy-native' } };
        const decoyCorrelation = { homeId, managedId: decoy.machine.id, expectedIntentRevision: 0,
            requestId: `rebuild-decoy-${fixtureSuffix}`, controller: decoyController };
        await submitManagedAcquire(decoyCorrelation);
        await reportManagedAcquire({ ...decoyCorrelation, result: { kind: 'bound', resource: decoyResource } });
        const unrelatedProof = await registrationApp.inject({ method: 'POST', url: '/v1/machines', headers: buildCurrentAccountStoredContentCompatibilityHttpHeaders(), payload: {
            ...retainedRegistration, managedEnrollment: { ...decoyCorrelation, resource: decoyResource },
        } });
        expect(unrelatedProof.statusCode, unrelatedProof.body).toBe(409);
        expect(unrelatedProof.json()).toMatchObject({ error: 'invalid-params', reason: 'enrollment_retired' });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: decoy.machine.id } })).toMatchObject({ enrolledMachineId: null });
        await expect(inTx(tx => requireManagedEnrollmentInTx(tx, { ...original, resource }, account.id))).rejects.toMatchObject({ code: "intent_changed" });
        if (!sameRebuildAdmission) await expect(inTx(tx => requireManagedEnrollmentInTx(tx, { ...current, resource: replacement }, account.id))).rejects.toMatchObject({ code: "request_conflict" });
        const newGuestKeys = installation === 'retained' ? oldGuestKeys : installationKeyPairFixture();
        const enrolledGuest = installation === 'retained' ? oldGuest : {
            id: `managed-rebuild-new-guest-${fixtureSuffix}`, accountId: enrollmentAccount.id, metadata: machineMetadata,
            installationId: `new-installation-${fixtureSuffix}`, installationMlDsa65PublicKey: Buffer.from(newGuestKeys.publicKey),
        };
        let racedCreate = false;
        if (installation === 'fresh') {
            const machineDelegate = db.machine;
            const originalReadMachine = machineDelegate.findFirst;
            const readMachine = originalReadMachine.bind(machineDelegate);
            // Only the database read boundary is interleaved. The winning insert,
            // unique failure, enrollment transaction and identity update are real.
            const interleavedRead = ((args: Parameters<typeof readMachine>[0]) => readMachine(args).then(async currentMachine => {
                if (!currentMachine && args?.where?.id === enrolledGuest.id && !racedCreate) {
                    await db.machine.create({ data: { id: enrolledGuest.id, accountId: enrollmentAccount.id,
                        metadata: enrolledGuest.metadata, dataEncryptionKey: machineDataKey } });
                    racedCreate = true;
                }
                return currentMachine;
            })) as typeof readMachine;
            // Prisma exposes delegate methods virtually; spy restoration can
            // remove that virtual method for the next fixture. Restore the
            // captured database boundary itself, not its property descriptor.
            machineDelegate.findFirst = interleavedRead;
            onTestFinished(() => { machineDelegate.findFirst = originalReadMachine; });
        }
        const protectedRegistration = {
            id: enrolledGuest.id, metadata: enrolledGuest.metadata,
            ...(machineDataKey ? { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } : {}),
            installationId: enrolledGuest.installationId!, ...machineRegistrationKeys(newGuestKeys),
            installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(newGuestKeys), machineId: enrolledGuest.id,
                installationId: enrolledGuest.installationId!, accountId: enrollmentAccount.id }, privateKey: newGuestKeys.secretKey }),
            managedEnrollment: { ...current, expectedIntentRevision: enrollmentRevision, requestId: enrollmentRequestId, resource: replacement },
        };
        const protectedReconnect = await registrationApp.inject({ method: 'POST', url: '/v1/machines', headers: buildCurrentAccountStoredContentCompatibilityHttpHeaders(), payload: protectedRegistration });
        expect(protectedReconnect.statusCode, protectedReconnect.body).toBe(200);
        expect(protectedReconnect.json()).toMatchObject({ machine: { id: enrolledGuest.id,
            installationId: enrolledGuest.installationId,
            installationMlDsa65PublicKey: Buffer.from(newGuestKeys.publicKey).toString('base64url'),
            devcontainerChild: { relation: { managedMachineId: created.machine.id }, observation: replacement.devcontainerObservation } } });
        expect(racedCreate).toBe(installation === 'fresh');
        const adoptedGuest = await db.machine.findUniqueOrThrow({ where: { id: enrolledGuest.id } });
        expect(adoptedGuest.installationId).toBe(enrolledGuest.installationId);
        expect(adoptedGuest.installationMlDsa65PublicKey).not.toBeNull();
        if (!adoptedGuest.installationMlDsa65PublicKey) throw new Error('Committed installation proof must retain its public key');
        expect(Buffer.from(adoptedGuest.installationMlDsa65PublicKey)).toEqual(Buffer.from(newGuestKeys.publicKey));
        expect((await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: created.machine.id } })).enrolledMachineId).toBe(enrolledGuest.id);
        expect(await db.managedMachine.count({ where: { id: created.machine.id } })).toBe(1);
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ metadata: sessionMetadata });
        expect(await db.accessKey.findFirst({ where: { sessionId: session.id } })).toMatchObject({ machineId: oldGuest.id });
        expect(await db.machine.findUniqueOrThrow({ where: { id: oldGuest.id } })).toMatchObject({
            revokedAt: null, replacedByMachineId: installation === 'retained' ? null : enrolledGuest.id,
            ...(installation === 'fresh' ? { active: false, replacementSource: 'automatic' } : {}),
        });
        const admittedReconnect = await registrationApp.inject({ method: 'POST', url: '/v1/machines', headers: buildCurrentAccountStoredContentCompatibilityHttpHeaders(), payload: {
            ...protectedRegistration, managedEnrollment: undefined,
        } });
        expect(admittedReconnect.statusCode, admittedReconnect.body).toBe(200);
        if (installation === 'fresh' && (settlementAdmission === 'new-policy' || plain)) {
            const ordinaryOld = await db.machine.create({ data: {
                accountId: account.id, metadata: machineMetadata, dataEncryptionKey: machineDataKey, active: false, accessClass: 'full',
                id: `ordinary-predecessor-${fixtureSuffix}`, installationId: `ordinary-predecessor-${fixtureSuffix}`, installationMlDsa65PublicKey: oldGuestKeys.publicKey,
            } });
            const ordinarySuccessorKeys = installationKeyPairFixture();
            const ordinarySuccessor = await db.machine.create({ data: {
                accountId: account.id, metadata: machineMetadata, dataEncryptionKey: machineDataKey, active: true, accessClass: 'full',
                id: `ordinary-successor-${fixtureSuffix}`, installationId: `ordinary-successor-${fixtureSuffix}`, installationMlDsa65PublicKey: ordinarySuccessorKeys.publicKey,
            } });
            const ordinarySession = await db.session.create({ data: {
                accountId: account.id, tag: 'ordinary-session', metadata: historicalMetadata(ordinaryOld.id), encryptionMode,
            } });
            if (historicalKeyEnvelope) await db.sessionDataKeyEnvelope.create({ data: { sessionId: ordinarySession.id,
                recipientAccountId: account.id, encryptedDataKey: historicalKeyEnvelope,
            } });
            await db.accessKey.create({ data: {
                accountId: account.id, sessionId: ordinarySession.id, machineId: ordinaryOld.id, data: 'historical-binding',
            } });
            const home = fastify();
            let observeStoppedRead: ((url: string) => void) | undefined;
            home.addHook('onResponse', async request => observeStoppedRead?.(request.url));
            enableSchemaValidation(home);
            enableAuthentication(home);
            const closeHomeSocket = startSocket(home as unknown as AppFastify);
            machinesRoutes(home);
            accessKeysRoutes(home);
            sessionPendingRoutes(home);
            registerSessionListingRoutes(home);
            registerSessionPatchRoute(home);
            registerExternalActionRoutes(home);
            registerAccountEncryptionRoutes(home);
            onTestFinished(() => Promise.all([home.close(), closeHomeSocket()]));
            const serverUrl = await home.listen({ host: '127.0.0.1', port: 0 });
            const token = await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const terminalToken = await auth.createToken(account.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
            const method = RPC_METHODS.SPAWN_HAPPY_SESSION;
            const publisher = createSessionPublisherPresence();
            const attachOnSpawn = new Set<string>();
            const launchWithUnconfirmedOutcome = new Set<string>();
            const launches = new Map<string, number>();
            const registerRunner = async (machineId: string, sessionId: string) => {
                await ensureSessionMachineAccessKeyBinding({ serverUrl, token: terminalToken, sessionId, machineId });
                const result = await publisher.registerPublisher({ socket: {}, binding: { accountId: account.id, machineId, sessionId },
                    completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
                if (result.status !== 'registered') throw new Error(`Publisher registration ${result.status}`);
                await publishSessionPublisherReachability({ sessionId, publisherAccountId: account.id, result });
            };
            const connectResumeReceiver = async (
                machine: typeof ordinarySuccessor, keys: typeof ordinarySuccessorKeys, retainedSessionId: string,
            ) => {
                const installationId = machine.installationId!;
                const daemonToken = await createMachineSocketToken(machine.id);
                const receiver = connect(serverUrl, { path: '/v1/updates', transports: ['websocket'], autoConnect: false,
                    reconnection: false, auth: { token: daemonToken, clientType: 'machine-scoped',
                        machineId: machine.id, runtimeId: 'replacement-probe', startupSource: 'manual', serviceManaged: false,
                        installationId,
                        installationProof: signMachineInstallationProof({ payload: { version: 1, machineId: machine.id,
                            installationId, accountId: account.id }, privateKey: keys.secretKey }),
                        ...currentAccountStoredContentCompatibilitySocketAuth,
                    } });
                onTestFinished(() => { receiver.disconnect(); });
                const manager = new RpcHandlerManager({ scopePrefix: machine.id, localMachineId: machine.id,
                    ...(encryption ? { encryptionMode: 'e2ee' as const, encryptionVariant: 'legacy' as const,
                        encryptionKey: encryption.secret } : { encryptionMode: 'plain' as const }),
                    logger() {},
                    authorizeRequest: request => authorizeMachineRpcRequest(request, {
                        machineId: machine.id, resolveInstallationId: () => installationId,
                        resolveCustodianAccountId: async () => account.id,
                        resolveHomeServerIdentityId: getOrCreateServerIdentityId,
                        readAgentIsolation: () => ({ enabled: false }),
                        verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input,
                            privateKey: keys.secretKey, daemonToken, serverHttpBaseUrl: serverUrl }),
                    }),
                });
                // Stop at the native spawn boundary. The receiver proves what request reached its codec and handler.
                manager.registerHandler(method, async options => {
                    launches.set(retainedSessionId, (launches.get(retainedSessionId) ?? 0) + 1);
                    if (launchWithUnconfirmedOutcome.has(retainedSessionId)) {
                        return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
                            errorMessage: 'The runner did not report readiness' };
                    }
                    if (attachOnSpawn.has(retainedSessionId)) await registerRunner(machine.id, retainedSessionId);
                    return { type: 'success', machineId: machine.id, options, sessionId: retainedSessionId };
                });
                receiver.on(SOCKET_RPC_EVENTS.REQUEST, async (request: SocketRpcRequestPayload, respond: (value: unknown) => void) => {
                    respond(await manager.handleRequest(request));
                });
                await new Promise<void>((resolve, reject) => {
                    receiver.once('connect', resolve); receiver.once('connect_error', reject); receiver.connect();
                });
                await new Promise<void>((resolve, reject) => {
                    const qualified = `${machine.id}:${method}`;
                    receiver.once(SOCKET_RPC_EVENTS.REGISTERED, () => resolve());
                    receiver.once(SOCKET_RPC_EVENTS.ERROR, reject);
                    receiver.emit(SOCKET_RPC_EVENTS.REGISTER, { method: qualified });
                });
            };
            await connectResumeReceiver(ordinarySuccessor, ordinarySuccessorKeys, ordinarySession.id);
            await connectResumeReceiver(adoptedGuest, newGuestKeys, session.id);
            const replaced = await home.inject({
                method: 'POST', url: `/v1/machines/${ordinaryOld.id}/replacement`,
                headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${token}` },
                payload: { replacementMachineId: ordinarySuccessor.id },
            });
            expect(replaced.statusCode, replaced.body).toBe(200);
            expect(replaced.json()).toMatchObject({ machine: { id: ordinaryOld.id, replacedByMachineId: ordinarySuccessor.id } });
            for (const [label, predecessor, successor, keys, retained] of [
                ['ordinary', ordinaryOld, ordinarySuccessor, ordinarySuccessorKeys, ordinarySession],
                ['rebuild', oldGuest, adoptedGuest, newGuestKeys, session],
            ] as const) {
                expect(successor.accessClass, label).toBe('full');
                const locality = (machineId: string) => runWithServerHttpBaseUrl(serverUrl, () => resolveMachineControlLocalityProof({
                    sessionMachineId: predecessor.id, currentMachineId: machineId, credentials: { token },
                }));
                expect(await locality(successor.id), label).toBe('canonical_replacement');
                const unrelated = label === 'ordinary' ? adoptedGuest : ordinarySuccessor;
                const unrelatedKeys = label === 'ordinary' ? newGuestKeys : ordinarySuccessorKeys;
                expect(await locality(unrelated.id), label).toBeNull();

                const credentials = { token: terminalToken, encryption, credentialProvenance: 'stored_session' as const };
                await db.machine.update({ where: { id: successor.id }, data: {
                    operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
                    operationProtocolCapabilitiesRevision: 1,
                } });
                const exercisesNamedModel = plain && publication === 'before Send' && label === 'ordinary';
                const model = (modelId: string) => ({
                    agentTargetKey: 'agent:happier.agent.claude/claude' as const, providerConnectionId: null, modelId,
                });
                let ownerMetadata: string | undefined;
                let sharedMetadata = retained.metadata;
                if (exercisesNamedModel) {
                    const historical = JSON.parse(retained.metadata!);
                    sharedMetadata = JSON.stringify(projectSessionSharedMetadataV1({ metadata: historical }));
                    const converted = createSessionOwnerMetadataV1({ metadata: {
                        ...historical,
                        modelSelectionIntentV1: { v: 1, updatedAt: 10, selection: model('saved') },
                    } });
                    if (!converted.ok) throw new Error('Invalid owner metadata fixture');
                    ownerMetadata = JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(converted.ownerMetadata));
                }
                const readSavedModel = async () => {
                    const row = await db.session.findUniqueOrThrow({ where: { id: retained.id } });
                    const envelope = StoredSessionOwnerMetadataEnvelopeV1Schema.parse(JSON.parse(row.ownerMetadata!));
                    return envelope.t === 'plain' ? envelope.v.runtime?.modelSelectionIntentV1?.selection : undefined;
                };
                await db.session.update({ where: { id: retained.id }, data: { active: false,
                    ...(ownerMetadata ? { metadataLayoutVersion: 1, metadata: sharedMetadata, ownerMetadata } : {}),
                    runtimeMachineTarget: {
                    homeId, accountId: account.id, sessionId: retained.id, machineId: predecessor.id,
                    installationId: predecessor.installationId!,
                } } });
                const readDetail = () => home.inject({
                    method: 'GET', url: `/v2/sessions/${retained.id}`,
                    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${token}` },
                });
                const detail = await readDetail();
                expect(detail.statusCode, label + ' historical Session detail').toBe(200);
                const { session: rawSession } = detail.json<{ session: RawSessionRecord }>();
                const ctx = await openSessionReadEncryptionContext(credentials, rawSession);
                const metadata = tryDecryptSessionOwnerMetadataView({ credentials: credentials, accountEncryptionMode: encryptionMode,
                    rawSession, ...(ctx ? { ctx } : {}),
                });
                expect(metadata, label + ' historical metadata').toMatchObject({ machineId: predecessor.id, path: '/work/replacement-probe' });
                if (!metadata) throw new Error('Expected owner metadata');
                const resumeFromCli = () => runWithServerHttpBaseUrl(serverUrl, () =>
                    createCliActionDeps({ credentials, token: credentials.token, sessionId: '', serverId: 'home',
                        serverHttpBaseUrl: serverUrl, mode: encryptionMode, ctx: null,
                    }).sessionOpen!({ sessionId: retained.id, serverId: 'home', actionRequestId: crypto.randomUUID() },
                        { surface: 'cli', authority: 'present_user' }));
                const sendFromCli = (localId: string, targetMachineId?: string, waitsAtHome?: true) =>
                    runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
                        credentials, idOrPrefix: retained.id, message: 'Continue from CLI', localId,
                        ...(targetMachineId ? { targetMachineId } : {}),
                        ...(waitsAtHome ? { waitsAtHome } : {}),
                        ...(exercisesNamedModel && (!targetMachineId || waitsAtHome) ? { modelSelectionInput: model('named') } : {}),
                        explicitMessageSend: true, executionAuthority: 'present_user', wait: false, timeoutMs: 3000,
                        inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'),
                        serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                            capabilities: { serverIdentity: { serverIdentityId: homeId } } }) },
                    }));
                const unrelatedInput = crypto.randomUUID();
                expect(await sendFromCli(unrelatedInput, unrelated.id)).toMatchObject({
                    ok: false, admissionResult: { status: 'rejected', code: 'session_input_target_unavailable' },
                });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: retained.id, localId: unrelatedInput } })).toBe(0);
                const checkNamedSendRefusal = async (
                    reason: string, rejection: { code: string; failureCause?: { errorCode: string } }, pinnedTarget?: string,
                ) => {
                    if (!exercisesNamedModel) return;
                    const localId = crypto.randomUUID();
                    expect(await sendFromCli(localId, pinnedTarget, pinnedTarget ? true : undefined), reason).toMatchObject({
                        ok: false, admissionResult: { status: 'rejected', ...rejection },
                    });
                    expect(await db.sessionPendingMessage.count({ where: { sessionId: retained.id, localId } }), reason).toBe(0);
                    const saved = await readSavedModel();
                    expect.soft(saved, reason).toEqual(model('saved'));
                    // Give each refusal and the accepted send its own starting model even when collecting RED evidence.
                    await db.session.update({ where: { id: retained.id }, data: { ownerMetadata } });
                };
                if (label === 'ordinary') {
                    const outsider = await db.account.create({ data: { encryptionMode } });
                    const otherAccountsMachine = await db.machine.create({ data: {
                        id: crypto.randomUUID(), accountId: outsider.id, installationId: crypto.randomUUID(), active: true, metadata: successor.metadata,
                    } });
                    for (const invalidSuccessor of [crypto.randomUUID(), otherAccountsMachine.id]) {
                        await db.machine.update({ where: { id: predecessor.id }, data: { replacedByMachineId: invalidSuccessor } });
                        expect(await resumeFromCli())
                            .toMatchObject({ ok: false, errorCode: 'authority_unavailable', effectAttempted: false });
                        await checkNamedSendRefusal('Unavailable replacement', { code: 'session_input_machine_binding_unavailable' });
                    }
                    await db.machine.update({ where: { id: predecessor.id }, data: { replacedByMachineId: successor.id } });
                    await db.machine.update({ where: { id: successor.id }, data: { accessClass: 'restricted' } });
                    expect(await resumeFromCli())
                        .toMatchObject({ ok: false, errorCode: 'requester_session_custody_unavailable', effectAttempted: false });
                    await checkNamedSendRefusal('Restricted replacement', { code: 'session_input_target_unavailable',
                        failureCause: { errorCode: 'requester_account_material_unavailable' } });
                    await db.machine.update({ where: { id: successor.id }, data: { accessClass: 'full' } });
                    await checkNamedSendRefusal('Unrelated pinned target', { code: 'session_input_machine_binding_unavailable' }, unrelated.id);
                    expect(launches.get(retained.id) ?? 0).toBe(0);
                }
                const resume = await resumeFromCli();
                expect.soft(resume, label + ' CLI Resume').toMatchObject({ ok: true });
                expect.soft(launches.get(retained.id), label + ' historical Resume reached the successor once').toBe(1);

                const draft = { role: 'user', content: { type: 'text', text: 'Continue' } };
                const opened = await openServedSessionDataEncryptionKey({ credential: credentials, session: rawSession });
                expect(opened ? Buffer.from(opened.key).equals(historicalDataKey!) : historicalDataKey === null, label).toBe(true);
                if (encryption) expect(await openServedSessionDataEncryptionKey({
                    credential: { token, encryption: null }, session: rawSession,
                }), label).toBeNull();
                const message = opened
                    ? { ciphertext: encodeBase64(encrypt(opened.key, 'dataKey', draft)) }
                    : { content: { t: 'plain', v: draft } };
                const pending = (machineId: string, localId = crypto.randomUUID()) => home.inject({
                    method: 'POST', url: `/v2/sessions/${retained.id}/pending`,
                    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${token}` },
                    payload: { localId, targetMachineId: machineId, requestedAction: { v: 1, kind: 'enqueue' },
                        ...message,
                    },
                });
                const checkPendingRefusal = async (machineId: string) => {
                    const response = await pending(machineId);
                    expect(response.statusCode, label + ' pending: ' + response.body).toBe(403);
                    expect(response.json()).toMatchObject({ code: 'session_input_machine_binding_unavailable' });
                };
                await checkPendingRefusal(predecessor.id);
                await checkPendingRefusal(successor.id);
                const target = { kind: 'machine' as const, machineId: successor.id };
                const sessionTarget = { kind: 'session' as const, sessionId: retained.id };
                const actionId = 'session.message.send' as const;
                const requestId = crypto.randomUUID();
                const mint = (root: typeof target) => auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId: homeId, accountId: account.id,
                    authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, machineId: root.machineId,
                    actionId, requestId, target: root,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target: root, input: { sessionId: retained.id, message: 'Continue' } }),
                });
                const authorization = await mint(target);
                const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
                const verify = (resolved: typeof target | typeof sessionTarget, privateKey = keys.secretKey,
                    signed = authorization, installationId = successor.installationId!) => {
                    const verifyBody = { v: 1 as const, binding: signed.binding };
                    return home.inject({
                        method: 'POST', url: path, payload: verifyBody, headers: createExternalActionAuthorizedRequestHeaders({
                            authorization: signed, effectActionId: actionId, target: resolved, installationId,
                            method: 'POST', path, body: verifyBody, privateKey,
                        }),
                    });
                };
                expect((await verify(target)).statusCode, label + ' Machine root').toBe(200);
                expect((await verify(sessionTarget)).statusCode, label + ' before runner binds').toBe(401);
                await runWithServerHttpBaseUrl(serverUrl, () => ensureSessionMachineAccessKeyBinding({
                    serverUrl, token, sessionId: retained.id, machineId: successor.id,
                }));
                const sent = await verify(sessionTarget);
                expect(sent.statusCode, label + ' after runner binds: ' + sent.body).toBe(200);
                expect((await verify(sessionTarget, oldGuestKeys.secretKey)).statusCode, label + ' predecessor signer').toBe(401);
                const unrelatedGrant = await mint({ kind: 'machine', machineId: unrelated.id });
                const denied = await verify(sessionTarget, unrelatedKeys.secretKey, unrelatedGrant, unrelated.installationId!);
                expect(denied.statusCode, label + ' unrelated signer').toBe(401);
                await checkPendingRefusal(successor.id);
                if (exercisesNamedModel) {
                    const localId = crypto.randomUUID();
                    const beforeTimeout = launches.get(retained.id) ?? 0;
                    launchWithUnconfirmedOutcome.add(retained.id);
                    const timedOut = await sendFromCli(localId);
                    launchWithUnconfirmedOutcome.delete(retained.id);
                    expect(launches.get(retained.id)).toBe(beforeTimeout + 1);
                    expect(timedOut).toMatchObject({
                        ok: false, admissionResult: { status: 'rejected', code: 'session_input_target_unavailable' },
                    });
                    expect(await db.sessionPendingMessage.count({ where: { sessionId: retained.id, localId } })).toBe(0);
                    expect(await readSavedModel()).toEqual(model('named'));
                    await db.session.update({ where: { id: retained.id }, data: { ownerMetadata } });
                }
                const beforeSend = launches.get(retained.id) ?? 0;
                const localId = crypto.randomUUID();
                if (publication !== 'before Send') {
                    const readAfterReady = new Promise<'waiting'>(resolve => {
                        observeStoppedRead = url => {
                            if (url.split('?')[0] === `/v2/sessions/${retained.id}` && launches.get(retained.id) === beforeSend + 1) {
                                resolve('waiting');
                            }
                        };
                    });
                    const originalSend = sendFromCli(localId);
                    expect.soft(await Promise.race([readAfterReady, originalSend]), label + ' Send waits after readiness').toBe('waiting');
                    observeStoppedRead = undefined;
                    expect.soft(await db.sessionPendingMessage.count({ where: { sessionId: retained.id, localId } }),
                        label + ' no input before publisher registration').toBe(0);
                    if (publication === 'unpublished') {
                        expect.soft(await originalSend, label + ' existing start deadline').toMatchObject({
                            ok: false, admissionResult: { status: 'rejected', code: 'session_input_target_unavailable',
                                failureCause: { errorCode: 'target_unavailable' } },
                        });
                        expect.soft(await db.sessionPendingMessage.count({ where: { sessionId: retained.id, localId } }),
                            label + ' no input after the wait ends').toBe(0);
                        continue;
                    }
                    await registerRunner(successor.id, retained.id);
                    expect.soft(await originalSend, label + ' original CLI Send').toMatchObject({
                        ok: true, admissionResult: { status: 'accepted', localId },
                    });
                } else {
                    attachOnSpawn.add(retained.id);
                    expect.soft(await sendFromCli(localId), label + ' CLI Send').toMatchObject({
                        ok: true, admissionResult: { status: 'accepted', localId },
                    });
                }
                expect.soft(launches.get(retained.id), label + ' Send awaited one ready reply').toBe(beforeSend + 1);
                expect.soft(await db.sessionPendingMessage.count({ where: { sessionId: retained.id, localId } }), label + ' single durable input').toBe(1);
                expect.soft((await pending(predecessor.id)).statusCode, label + ' former publisher').toBe(404);
                expect(await db.accessKey.count({ where: { sessionId: retained.id, accountId: account.id } }), label).toBe(2);
                expect(await db.session.findUniqueOrThrow({ where: { id: retained.id } })).toMatchObject({
                    metadata: sharedMetadata,
                });
                if (exercisesNamedModel) expect(await readSavedModel()).toEqual(model('named'));
            }
        }
        if (sameRebuildAdmission) {
            // Public retry keeps the original reviewed request, but successful
            // replacement+fresh proof is not permission to destroy it again.
            const replayResponse = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload: control.input });
            expect(replayResponse.statusCode, replayResponse.body).toBe(200);
            const replay = replayResponse.json<Awaited<ReturnType<typeof admitManagedControl>>>();
            expect(replay).toMatchObject({ replayed: true, machine: { id: created.machine.id,
                intentRevision: enrollmentRevision, resource: replacement, enrolledMachineId: enrolledGuest.id } });
            const replaySubmission = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/submit-intent', payload: current });
            expect(replaySubmission.statusCode, replaySubmission.body).toBe(200);
            expect(replaySubmission.json()).toMatchObject({ submitted: false, machine: {
                intentRevision: enrollmentRevision, resource: replacement, enrolledMachineId: enrolledGuest.id,
            } });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({
                intentRevision: enrollmentRevision, resource: replacement, enrolledMachineId: enrolledGuest.id,
                admittedInput: { currentAdmission: { kind: 'control', request: control.input } },
            });
        }
        if (installation === 'retained') {
            const manualRebuildRequestId = 'reviewed-manual-responsibility-rebuild';
            await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                action: 'machines.managed.rebuild', requestId: manualRebuildRequestId, input: {
                    homeId, managedMachineId: created.machine.id, kind: 'rebuild', expectedRevision: enrollmentRevision,
                    reviewedEffectDigest: 'reviewed-manual-rebuild-effects',
                },
            } });
            const manualRevision = enrollmentRevision + 1;
            const manualRebuild = { ...current, expectedIntentRevision: manualRevision, requestId: manualRebuildRequestId };
            await submitManagedIntent(manualRebuild);
            const manualResource = { ...replacement, value: { id: 'manual-native' },
                devcontainerObservation: { ...replacement.devcontainerObservation, nativeResourceId: 'manual-native' } };
            await reportManagedIntent({ ...manualRebuild, result: { kind: 'bound', resource: manualResource } });
            const ordinaryRegistration = { ...protectedRegistration, managedEnrollment: undefined };
            expect((await registrationApp.inject({ method: 'POST', url: '/v1/machines', payload: ordinaryRegistration })).statusCode).toBe(409);
            await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                action: 'machines.managed.retire', requestId: 'reviewed-manual-retirement', input: {
                    homeId, managedId: created.machine.id, expectedIntentRevision: manualRevision, manualResponsibility: true,
                },
            } });
            const manuallyOwnedReconnect = await registrationApp.inject({ method: 'POST', url: '/v1/machines', payload: ordinaryRegistration });
            expect(manuallyOwnedReconnect.statusCode, manuallyOwnedReconnect.body).toBe(200);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({
                archivedAt: expect.any(Date), enrolledMachineId: null, resource: manualResource,
                admittedInput: { replacementEnrollment: { machineId: enrolledGuest.id } },
                cleanup: { disposition: 'unavailable', reason: 'manual_responsibility' },
            });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ metadata: sessionMetadata });
        }
    });

    async function createManagedComputeFixture(suffix: string,
        billing: { location: 'local' | 'cloud'; stoppedBilling: 'billed' | 'not-billed' } = { location: 'local', stoppedBilling: 'not-billed' },
        nativeIdentity = false) {
        const homeId = `srv_${"a".repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: `managed-${suffix}-admission` } });
        const controller = { machineId: `managed-${suffix}-controller`, installationId: `${suffix}-installation` };
        const controllerKeys = installationKeyPairFixture();
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: "ciphertext", installationId: controller.installationId,
            installationMlDsa65PublicKey: Buffer.from(controllerKeys.publicKey), pluginMaterializationRevision: BigInt(1) } });
        const launch = defineProtocolObject({ image: defineProtocolString({ minLength: 1 }) }, { policy: "closed" });
        const native = defineProtocolObject({ id: defineProtocolString({ minLength: 1 }) }, { policy: "closed" });
        const roles = defineMachineProvisionerSchemas({ launch, resource: native });
        const actions = [
            { id: "check", inputSchema: roles.checkInput.jsonSchema, resultSchema: MachineProvisionerCheckResultProtocolV1Schema.jsonSchema },
            { id: "acquire", inputSchema: roles.acquireInput.jsonSchema, resultSchema: roles.acquireResult.jsonSchema },
            { id: "bootstrap", inputSchema: roles.bootstrapInput.jsonSchema, resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema },
            { id: "inspect", inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerObservationV1Schema.jsonSchema },
            { id: "destroy", inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
            { id: "power", inputSchema: roles.powerInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
        ];
        const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: "fixture.compute", version: "1.0.0", displayName: "Managed integration fixture", engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 }, contributes: {
            machineProvisioners: [{ id: "compute", title: "Guest", icon: "machine", resourceKind: "vm", schemaVersion: 1, launchSchema: launch.jsonSchema, resourceSchema: native.jsonSchema, ...(nativeIdentity ? { resourceIdentityPath: 'id' } : {}), platforms: ["linux"], prerequisites: [], billing, retention: { supportedIntents: ["start", "stop", "delete", "resume"] }, actions: { check: "check", acquire: "acquire", bootstrap: "bootstrap", inspect: "inspect", power: "power", destroy: "destroy" } }],
            actions: actions.map(action => ({ ...action, title: action.id, execution: { target: "daemon" }, surfaces: ["plugin"], scopes: ["global"], dangerLevel: "safe" })),
        } });
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: account.id, pluginId: manifest.id, enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId, machineId: controller.machineId, materializationId: controller.installationId, pluginId: manifest.id, version: manifest.version, sourceClass: "bundledFirstParty", portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: new Date() } });
        const input = { enrollmentIdentity: { kind: 'existingUser' as const, role: 'adopted' as const },
            selection: { kind: "one-off" as const, homeId, controller, launch: { provider: { pluginId: manifest.id, localId: "compute" }, schemaVersion: 1, name: "reviewed", choices: { image: "linux" } }, retention: { kind: "until-delete" as const }, wakeOnAcceptedMessage: false } };
        const request = { requesterAccountId: account.id, custodianAccountId: account.id, requestEnvelopeDigest: "verified-original-private-continuation", input: { input, requestId: `managed-${suffix}-request`, continuationPresent: true } };
        return { homeId, account, controller, controllerKeys, manifest, declaration, input, request, launch, native };
    }

    it('refuses attachment before the installed custodian has probed the selected guest', async () => {
        const fixture = await createManagedComputeFixture('workspace-attach-without-probe');
        const request = {
            ...fixture.request,
            input: {
                ...fixture.request.input,
                continuationPresent: false,
                input: {
                    ...fixture.input,
                    selection: { ...fixture.input.selection, attachWorkspace: true as const },
                },
            },
        };
        await expect(admitManagedAcquire(request)).rejects.toMatchObject({ code: 'permission_denied' });
        expect(await db.managedMachine.count({ where: { custodianAccountId: fixture.account.id } })).toBe(0);
    });

    it.each(['account', 'daemon'] as const)('clears only a portable %s cloud controller and retains its admitted descriptor', async target => {
        const selected = await createManagedComputeFixture(`clear-${target}`, { location: 'cloud', stoppedBilling: 'not-billed' });
        const { homeId, account, controller, input } = selected;
        const manifest = PluginManifestV2Schema.parse({ ...selected.manifest, contributes: { ...selected.manifest.contributes,
            actions: selected.manifest.contributes?.actions?.map(action => ({ ...action, execution: target === 'account'
                ? { target, account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } : { target } })) } });
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } },
            data: { releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { machineId: controller.machineId, pluginId: manifest.id },
            data: { archiveDigestSha256: declaration.manifestDigestSha256 } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: crypto.randomUUID(), admittedInput: { enrollmentAccountId: account.id },
            launch: input.selection.launch, allocation: 'bound', resource: { contributionRef: input.selection.launch.provider,
                schemaVersion: 1, value: { id: 'same-cloud-resource' } }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true } });
        const request = { action: 'machines.managed.controller.update' as const, requestId: crypto.randomUUID(),
            input: { homeId, managedId: row.id, expectedIntentRevision: 0, controller: null, reviewedPendingEffects: true as const } };
        const clear = () => admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: request });
        if (target === 'daemon') {
            await expect(clear()).rejects.toMatchObject({ code: 'provider_unavailable' });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ controllerMachineId: controller.machineId });
            return;
        }
        const changed = await clear();
        expect(changed.machine.controller).toBeUndefined();
        expect(changed.machine.reviewedFacts?.provisioner).toEqual(manifest.contributes!.machineProvisioners![0]);
        await db.machine.update({ where: { id: controller.machineId }, data: { revokedAt: new Date() } });
        expect(await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: row.id } }))
            .toMatchObject({ id: row.id, resource: { value: { id: 'same-cloud-resource' } }, reviewedFacts: { provisioner: { id: 'compute' } } });
    });

    it.each(['retained', 'absent'] as const)('preserves the Account Move prerequisite boundary with %s reviewed observations', async observations => {
        const selected = await createManagedComputeFixture(`clear-prerequisite-${observations}`, { location: 'cloud', stoppedBilling: 'not-billed' });
        const { homeId, account, controller, input } = selected;
        const requirement = { kind: 'managedDependency' as const, id: 'fixture-executable' };
        const manifest = PluginManifestV2Schema.parse({ ...selected.manifest, contributes: { ...selected.manifest.contributes,
            machineProvisioners: selected.manifest.contributes?.machineProvisioners?.map(provisioner => ({ ...provisioner, prerequisites: [requirement] })),
            actions: selected.manifest.contributes?.actions?.map(action => ({ ...action,
                execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } })) } });
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } },
            data: { releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { machineId: controller.machineId, pluginId: manifest.id },
            data: { archiveDigestSha256: declaration.manifestDigestSha256 } });
        const provisioner = manifest.contributes!.machineProvisioners![0];
        const prerequisites = [{ requirement, status: 'unavailable' as const, reason: 'The reviewed executable is unavailable' }];
        const reviewedFacts = buildManagedConfigurationFactsV1({ choicesSchema: createPluginJsonSchemaZodValueAdapter(selected.launch.jsonSchema),
            launch: input.selection.launch, controller, optionStatus: 'current', provisioner, prerequisites,
            billing: provisioner.billing, retentionCapabilities: provisioner.retention,
            machineOverride: { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: crypto.randomUUID(), admittedInput: { enrollmentAccountId: account.id },
            launch: input.selection.launch, allocation: 'bound', resource: { contributionRef: input.selection.launch.provider,
                schemaVersion: 1, value: { id: 'same-cloud-resource' } }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            ...(observations === 'retained' ? { reviewedFacts } : {}) } });
        const request = { action: 'machines.managed.controller.update' as const, requestId: crypto.randomUUID(),
            input: { homeId, managedId: row.id, expectedIntentRevision: 0, controller: null, reviewedPendingEffects: true as const } };
        const move = () => admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: request });
        if (observations === 'absent') {
            await expect(move()).rejects.toMatchObject({ code: 'provider_unavailable' });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
            return;
        }
        const changed = await move();
        expect(changed.machine.controller).toBeUndefined();
        expect(changed.machine.reviewedFacts?.prerequisites).toEqual(prerequisites);
        expect(changed.machine.resource).toEqual(row.resource);
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).reviewedFacts)
            .toMatchObject({ prerequisites, provisioner });
    });

    it('enforces requester-owned idle proof while retaining custodian native policy authority', async () => {
        const { account: custodian, homeId, controller, input } = await createManagedComputeFixture('requester-retention');
        const requester = await db.account.create({ data: { publicKey: 'requester-retention-key' } });
        const keys = installationKeyPairFixture();
        const guest = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: requester.id,
            metadata: 'ciphertext', installationId: crypto.randomUUID(), installationMlDsa65PublicKey: keys.publicKey } });
        const resource = { contributionRef: input.selection.launch.provider, schemaVersion: 1, value: { id: 'requester-retention-native' } };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: crypto.randomUUID(), admittedInput: { enrollmentAccountId: requester.id },
            launch: input.selection.launch, allocation: 'bound', resource, enrolledMachineId: guest.id,
            retention: { kind: 'unused', afterMs: 17, effect: 'stop' }, wakeOnAcceptedMessage: false } });
        // The requester owns this encrypted computer and hasn't shared its content. Its custodian still manages the resource.
        expect(await inTx(tx => resolveMachineAccessInTx(tx, { actorAccountId: custodian.id, machineId: guest.id })))
            .toMatchObject({ role: 'manage', accessState: 'refused', reason: 'machine_owner_share_required' });
        const context = { actorAccountId: custodian.id, custodianAccountId: requester.id, machineId: guest.id,
            installationId: guest.installationId!, role: 'manage' as const, encryptionMode: 'e2ee' as const };
        const managedTarget = { homeId, managedId: row.id, expectedRevision: 0, controller };
        const method = `${guest.id}:managed.admission.drain.confirm`;
        const decision = { kind: 'idle' as const, since: 100, confirmedAt: 118 };
        const evidence: ManagedCommittedIdleEvidenceV1 = { context, method, managedTarget, decision,
            proof: signMachineInstallationProof({ payload: { version: 1, machineId: guest.id,
                installationId: guest.installationId!, accountId: requester.id,
                rpcAdmission: { context, method, managedTarget, managedIdleDecision: decision } }, privateKey: keys.secretKey }) };
        const policyInput = { homeId, managedId: row.id, expectedIntentRevision: 0, requestId: crypto.randomUUID(), controller,
            purpose: { kind: 'retention' as const, evidence } };
        const wrongContext = { ...context, custodianAccountId: custodian.id };
        await expect(admitManagedPolicy({ custodianAccountId: custodian.id, input: { ...policyInput,
            purpose: { kind: 'retention', evidence: { ...evidence, context: wrongContext,
                proof: signMachineInstallationProof({ payload: { version: 1, machineId: guest.id,
                    installationId: guest.installationId!, accountId: custodian.id,
                    rpcAdmission: { context: wrongContext, method, managedTarget, managedIdleDecision: decision } }, privateKey: keys.secretKey }) } } } }))
            .rejects.toMatchObject({ code: 'permission_denied' });
        await expect(admitManagedPolicy({ custodianAccountId: requester.id, input: policyInput })).rejects.toMatchObject({ code: 'permission_denied' });
        expect(await admitManagedPolicy({ custodianAccountId: custodian.id, input: policyInput }))
            .toMatchObject({ machine: { id: row.id, desired: 'stop', intentRevision: 1 } });
    });

    it.each(['active', 'canceled'] as const)('lets the custodian and controller Admin read a cross-account reservation and settles %s enrollment', async state => {
        const fixture = await createManagedComputeFixture(`requester-enrollment-${state}`);
        const { account: custodian, homeId, controller } = fixture;
        const requester = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        await db.account.update({ where: { id: custodian.id }, data: createSignedAccountContentBinding() });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: controller.machineId, accountId: requester.id,
            accessLevel: 'admin', createdByAccountId: custodian.id } });
        const request = { ...fixture.request, requesterAccountId: requester.id };
        const created = await admitManagedAcquire(request);
        expect(created.machine).toMatchObject({ custodianAccountId: custodian.id, enrollmentAccountId: requester.id });
        const reservation = { homeId, creationRequestId: request.input.requestId };
        const reservationDetails = {
            id: created.machine.id, enrollmentAccountId: requester.id, controller, allocation: 'unsubmitted',
        };
        await expect(getManagedMachine({ actorAccountId: custodian.id, input: reservation }))
            .resolves.toMatchObject(reservationDetails);
        await expect(getManagedMachine({ actorAccountId: requester.id, input: reservation }))
            .resolves.toMatchObject(reservationDetails);
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).admittedInput)
            .toMatchObject({ enrollmentAccountId: requester.id });
        expect(await admitManagedAcquire(request)).toMatchObject({ replayed: true });
        await expect(admitManagedAcquire({ ...request, requesterAccountId: custodian.id }))
            .rejects.toMatchObject({ code: 'request_conflict' });
        const correlation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        const resource = { contributionRef: fixture.input.selection.launch.provider, schemaVersion: 1, value: { id: 'requester-native' } };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        let enrollingAccountId = custodian.id;
        const registrationAtIngress = createDeferred<void>();
        const releaseRegistration = createDeferred<void>();
        app.addHook('onRequest', async incoming => {
            if (state !== 'canceled' || enrollingAccountId !== requester.id
                || incoming.method !== 'POST' || incoming.url !== '/v1/machines') return;
            registrationAtIngress.resolve();
            await releaseRegistration.promise;
        });
        // HTTP authentication is the boundary; registration, installation proof and storage stay real.
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            Object.assign(incoming, createAuthenticatedRouteRequest({ userId: enrollingAccountId,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: controller.machineId,
                externalActionEffectActionId: 'machines.managed.acquire', externalActionExecutionRequestId: request.input.requestId,
                externalActionExecutionCustodianAccountId: custodian.id }),
                { headers: incoming.headers, params: incoming.params, query: incoming.query });
        });
        machinesRoutes(app);
        onTestFinished(() => app.close());
        const enrollmentContext = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/enrollment-context',
            payload: { ...correlation, resource } });
        expect(enrollmentContext.statusCode, enrollmentContext.body).toBe(200);
        expect(enrollmentContext.json()).toMatchObject({ machine: { enrollmentAccountId: requester.id } });
        const keys = installationKeyPairFixture();
        const machineId = `requester-enrolled-guest-${state}`;
        const installationId = `requester-enrolled-installation-${state}`;
        const register = () => app.inject({ method: 'POST', url: '/v1/machines', payload: {
            id: machineId, metadata: 'ciphertext', installationId,
            ...machineRegistrationKeys(keys),
            installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(keys), machineId, installationId,
                accountId: enrollingAccountId }, privateKey: keys.secretKey }),
            managedEnrollment: { ...correlation, resource },
        } });
        const refused = await register();
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({ reason: 'resource_mismatch' });
        expect(await db.machine.findUnique({ where: { id: machineId } })).toBeNull();
        enrollingAccountId = requester.id;
        if (state === 'canceled') {
            const pendingRegistration = register();
            try {
                await Promise.race([registrationAtIngress.promise, pendingRegistration.then(response => {
                    throw new Error(`Registration returned ${response.statusCode} before its ingress was released`);
                })]);
                const canceled = await cancelManagedCreation({ actorAccountId: custodian.id,
                    input: { homeId, managedId: created.machine.id, expectedIntentRevision: 0 } });
                expect(canceled.machine).toMatchObject({ creationState: 'canceled', intentRevision: 1 });
            } finally {
                releaseRegistration.resolve();
            }
            const retired = await pendingRegistration;
            expect(retired.statusCode, retired.body).toBe(409);
            expect(retired.json()).toMatchObject({ reason: 'enrollment_retired' });
            expect(await db.machine.findUnique({ where: { id: machineId } })).toBeNull();
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).enrolledMachineId).toBeNull();
            return;
        }
        const enrolled = await register();
        expect(enrolled.statusCode, enrolled.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: machineId } })).toMatchObject({ accountId: requester.id });
        expect(await register()).toMatchObject({ statusCode: 200 });
        // Guest ownership does not grant native activity authority for until-delete resources.
        expect(await inTx(tx => resolveManagedGuestActivityAdmissionInTx(tx, { actorAccountId: requester.id,
            machineId, rpcMethod: 'managed.activity.read',
            target: { homeId, managedId: created.machine.id, expectedRevision: 0, controller } }))).toBeNull();
        const retained = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        expect(retained).toMatchObject({ custodianAccountId: custodian.id, enrolledMachineId: machineId,
            admittedInput: { enrollmentAccountId: requester.id } });
    });

    it('rejects malformed retained enrollment identity independently of guest currentness', async () => {
        const fixture = await createManagedComputeFixture('malformed-enrollment');
        const created = await admitManagedAcquire(fixture.request);
        const correlation = { homeId: fixture.homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: fixture.request.input.requestId, controller: fixture.controller };
        const resource = { contributionRef: fixture.input.selection.launch.provider, schemaVersion: 1,
            value: { id: 'malformed-enrollment-native' } };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource } });
        await expect(inTx(tx => requireManagedEnrollmentInTx(tx, { ...correlation, resource }, fixture.account.id)))
            .resolves.toMatchObject({ id: created.machine.id });
        const retained = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        await db.managedMachine.update({ where: { id: retained.id }, data: {
            admittedInput: { ...readManagedAcquisitionIdentity(retained.admittedInput), enrollmentAccountId: '' },
        } });
        await expect(inTx(tx => requireManagedEnrollmentInTx(tx, { ...correlation, resource }, fixture.account.id)))
            .rejects.toMatchObject({ code: 'resource_mismatch' });
    });

    it('returns retained creation context only to the present-user custodian of an Account-owned resource', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            admittedActionRequestId: crypto.randomUUID(), admittedInput: {},
            launch: { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'unsubmitted', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        let actor = account.id;
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: actor, authTokenLegacy: false, authMachineId: null }),
                { headers: request.headers, params: request.params, query: request.query });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const payload = { homeId, managedId: row.id, expectedIntentRevision: 0 };
        const own = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/context', payload });
        expect(own.statusCode, own.body).toBe(200);
        expect(ManagedControllerContextOutputV1Schema.parse(own.json())).toMatchObject({
            requestId: row.admittedActionRequestId, machine: { id: row.id } });
        const wrong = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/context',
            payload: { ...payload, requestId: 'unrelated-request' } });
        expect(wrong.json()).toMatchObject({ code: 'request_conflict' });
        await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: {
            computeInput: { selection: { kind: 'one-off', launch: row.launch } }, continuation: null,
        } } });
        const requiresReview = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/context', payload });
        expect(requiresReview.statusCode, requiresReview.body).toBe(409);
        expect(requiresReview.json()).toEqual({ code: 'enrollment_identity_review_required' });
        actor = foreign.id;
        const denied = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/context', payload });
        expect(denied.json()).toMatchObject({ code: 'permission_denied' });
    });

    it.each(['one-off', 'preset', 'preset-default'] as const)('retains reviewed enrollment identity through %s admission, cold read and bootstrap retry after policy admission', async kind => {
        const fixture = await createManagedComputeFixture(`identity-${kind}`);
        const { homeId, account, controller } = fixture;
        await db.account.update({ where: { id: account.id }, data: createSignedAccountContentBinding() });
        const enrollmentIdentity = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
            role: 'server', adminAccessAtCreation: 'ask', administrator: { username: 'reviewed-admin' } } as const;
        const baseContent = { t: 'plain' as const, v: { v: 1, name: 'Reviewed preset', launch: fixture.input.selection.launch,
            ...(kind === 'preset-default' ? { enrollmentIdentity } : {}) } };
        const admittedContent = { t: 'plain' as const, v: { ...baseContent.v, enrollmentIdentity } };
        const enrollingAccount = kind !== 'one-off' ? await db.account.create({ data: createSignedAccountContentBinding() }) : account;
        const signIn = await db.accountSignIn.create({ data: { accountId: enrollingAccount.id, kind: 'terminal' } });
        const preset = kind !== 'one-off' ? await db.managedMachinePreset.create({ data: {
            homeId, custodianAccountId: enrollingAccount.id, name: '', launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: baseContent, recipients: [] }),
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
        } }) : undefined;
        if (preset) await db.machineGrant.create({ data: { principalKind: 'account', machineId: controller.machineId,
            accountId: enrollingAccount.id, accessLevel: 'admin', createdByAccountId: account.id } });
        const computeInput = preset
            ? { selection: { kind: 'preset' as const, homeId, id: preset.id, revision: preset.revision }, controller,
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                ...(kind === 'preset' ? { presetContentOverride: { content: admittedContent } } : {}) }
            : { ...fixture.input, enrollmentIdentity };
        const request = { ...fixture.request, requesterAccountId: enrollingAccount.id, input: { ...fixture.request.input, input: computeInput } };
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        let action = 'machines.managed.acquire';
        // Authentication is the boundary; acquisition, cold row, currentness and serializers stay real.
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            Object.assign(incoming, createAuthenticatedRouteRequest({ userId: enrollingAccount.id,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: controller.machineId,
                externalActionEffectActionId: action, externalActionExecutionRequestId: request.input.requestId,
                externalActionExecutionCustodianAccountId: account.id,
            }), { ...(incoming.url === '/v1/machines' ? { authTokenKind: 'terminal', authSignInId: signIn.id,
                authTokenEpoch: enrollingAccount.tokenEpoch } : {}), externalActionExecutionRequestEnvelopeDigest: request.requestEnvelopeDigest,
                headers: incoming.headers, params: incoming.params, query: incoming.query });
        });
        machinesRoutes(app);
        onTestFinished(() => app.close());
        const admitted = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit', payload: request.input });
        expect(admitted.statusCode, admitted.body).toBe(200);
        const created = ManagedAdmissionOutputV1Schema.parse(admitted.json());
        const original = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        await submitManagedAcquire(original);
        const resource = { contributionRef: fixture.input.selection.launch.provider, schemaVersion: 1, value: { id: `identity-${kind}` } };
        await reportManagedAcquire(preset
            ? { ...original, result: { kind: 'bound' }, presetContent: { t: 'plain', v: { ...admittedContent.v, nativeResult: { kind: 'bound', resource } } } }
            : { ...original, result: { kind: 'bound', resource } });
        const control = { actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.retention.update', requestId: `identity-${kind}-control`, input: {
                homeId, managedId: created.machine.id, expectedIntentRevision: 0,
                retention: { kind: 'deadline', at: 1, effect: 'stop' }, wakeOnAcceptedMessage: false,
            },
        } } as const;
        const updated = await admitManagedControl(control);
        if (preset) {
            const actorRead = await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: created.machine.id } });
            expect(updated).toEqual({ ...actorRead, replayed: false });
            await expect(admitManagedControl(control)).resolves.toEqual({ ...actorRead, replayed: true });
        }
        const controlled = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        expect(controlled.admittedInput).toMatchObject({ currentAdmission: { kind: 'control', request: {
            requestId: `identity-${kind}-control` } }, computeInput: preset ? { selection: computeInput.selection } : { enrollmentIdentity } });
        await admitManagedPolicy({ custodianAccountId: account.id, input: { ...original, expectedIntentRevision: 1,
            requestId: `identity-${kind}-policy`, purpose: { kind: 'retention' } } });
        const cold = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        const storedComputeInput = preset && 'presetContentOverride' in computeInput
            ? (({ presetContentOverride: _private, ...structural }) => structural)(computeInput) : computeInput;
        expect(readManagedAcquisitionIdentity(cold.admittedInput).computeInput).toEqual(storedComputeInput);
        expect(cold.admittedInput).toMatchObject({ currentAdmission: { kind: 'policy', request: {
            requestId: `identity-${kind}-policy` } }, computeInput: preset ? { selection: computeInput.selection } : { enrollmentIdentity } });
        expect(JSON.stringify(cold.admittedInput)).not.toContain('password');
        action = 'machines.managed.bootstrap.retry';
        const context = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/context',
            payload: { homeId, managedId: cold.id, controller, expectedIntentRevision: 2 } });
        expect(context.statusCode, context.body).toBe(200);
        expect(ManagedControllerContextOutputV1Schema.parse(context.json())).toMatchObject({
            requestId: original.requestId, machine: { enrollmentAccountId: enrollingAccount.id, ...(preset ? {} : { enrollmentIdentity }) },
            ...(preset ? { presetContent: { content: { t: 'plain', v: { enrollmentIdentity } } } } : {}) });
        const pairingEffect = vi.fn(async () => ({ paired: true }));
        const method = `${controller.machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}`;
        const target = { id: `identity-${kind}-socket`, data: { clientType: 'machine-scoped', userId: account.id,
            machineId: controller.machineId, verifiedMachineInstallationId: controller.installationId,
            accountStoredContentCompatibility: evaluateAccountStoredContentSocketCompatibility({
                accountStoredContentCompatibility: { v: 1, protocolVersion: 2 },
            }).evaluation }, timeout: () => ({ emitWithAck: pairingEffect }) };
        const io = createSocketRoomDiscoveryHarness(async room => room === target.id || room === `rpc:${account.id}:${method}` ? [target] : []);
        const caller = createFakeSocket({ data: { userId: enrollingAccount.id, authTokenKind: 'account', authAuthority: 'present_user' } });
        registerSocketRpcHandlers({ userId: enrollingAccount.id, socket: caller as unknown as Socket, io });
        const pairing = async (binding: object, socket = caller) => {
            const response = vi.fn();
            await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, { method, params: { id: 'tool.systemTasks', method: 'respond',
                params: { ...binding, operationId: 'identity-pairing-operation', taskId: 'identity-pairing-task',
                    requestId: undefined, // The UI producer lets Home select the current admitted request.
                    expectedPromptKind: 'auth.approveRemoteProvisioning', delivery: { kind: 'terminalPairing' } } } }, response);
            return response.mock.calls[0]?.[0];
        };
        // Authentication is substituted at HTTP; project from Home's actual
        // retained row after opening its admitted snapshot for local native IO.
        const hydrator = createManagedPresetHydrator({ credentials: {
            token: `fixture.${Buffer.from(JSON.stringify({ sub: account.id })).toString('base64url')}.signature`,
        }, serverUrl: 'https://fixture-home.invalid' });
        const retainedContext = ManagedControllerContextOutputV1Schema.parse(context.json());
        const opened = await openManagedPresetCarrier(retainedContext, hydrator);
        const fullCorrelation = { ...original, expectedIntentRevision: 2, resource: opened.machine.resource! };
        const correlation = projectManagedEnrollmentCorrelationV1(retainedContext.machine, fullCorrelation);
        expect('resource' in correlation).toBe(!preset);
        expect(await pairing(correlation)).toEqual({ ok: true, result: { paired: true } });
        const bootstrap = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/enrollment-context',
            payload: correlation });
        expect(bootstrap.statusCode, bootstrap.body).toBe(200);
        expect(ManagedControllerMachineOutputV1Schema.parse(bootstrap.json())).toMatchObject({
            machine: { enrollmentAccountId: enrollingAccount.id, ...(preset ? {} : { enrollmentIdentity }) } });
        if (preset) expect(bootstrap.json()).not.toHaveProperty('presetContent');
        if (preset) expect(JSON.stringify(cold.admittedInput)).not.toContain('reviewed-admin');
        const { resource: _privateResource, ...structuralCorrelation } = fullCorrelation;
        const wrongShape = preset ? fullCorrelation : structuralCorrelation;
        expect(await pairing(wrongShape)).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
        expect(await pairing({ ...correlation, controller: { ...controller, installationId: 'other-installation' } }))
            .toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const strangerSocket = createFakeSocket({ data: { userId: stranger.id, authTokenKind: 'account', authAuthority: 'present_user' } });
        registerSocketRpcHandlers({ userId: stranger.id, socket: strangerSocket as unknown as Socket, io });
        expect(await pairing(correlation, strangerSocket)).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
        expect(pairingEffect).toHaveBeenCalledOnce();
        const leaked = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/enrollment-context', payload: wrongShape });
        expect(leaked.statusCode, leaked.body).toBe(409);
        expect(leaked.json()).toMatchObject({ code: 'invalid_request' });
        const keys = installationKeyPairFixture();
        const machineId = `identity-${kind}-guest`;
        const register = (id: string, managedEnrollment: typeof correlation) => app.inject({ method: 'POST', url: '/v1/machines', payload: {
            id, metadata: 'ciphertext', installationId: `${id}-installation`,
            ...machineRegistrationKeys(keys),
            installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(keys), machineId: id, installationId: `${id}-installation`,
                accountId: enrollingAccount.id }, privateKey: keys.secretKey }), managedEnrollment,
        } });
        const refusedRegistration = await register(machineId, wrongShape);
        expect(refusedRegistration.statusCode, refusedRegistration.body).toBe(409);
        expect(refusedRegistration.json()).toMatchObject({ reason: 'invalid_request' });
        expect(await db.machine.findUnique({ where: { id: machineId } })).toBeNull();
        const registered = await register(machineId, correlation);
        expect(registered.statusCode, registered.body).toBe(200);
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: cold.id } })).enrolledMachineId).toBe(machineId);
        expect((await db.machine.findUniqueOrThrow({ where: { id: machineId } })).signInId).toBe(signIn.id);
        expect((await register(machineId, correlation)).statusCode).toBe(200);
        const substitutedGuest = await register(`${machineId}-other`, correlation);
        expect(substitutedGuest.statusCode, substitutedGuest.body).toBe(409);
        expect(substitutedGuest.json()).toMatchObject({ reason: 'resource_mismatch' });
        expect(await db.machine.findUnique({ where: { id: `${machineId}-other` } })).toBeNull();
    });

    it('requires a new review for pending pre-identity acquisition without rewriting completed enrollment', async () => {
        const fixture = await createManagedComputeFixture('identity-missing');
        const { homeId, account, controller } = fixture;
        const resource = { contributionRef: fixture.input.selection.launch.provider, schemaVersion: 1,
            value: { id: 'identity-missing-native' } };
        // The writer before d22730f487e retained computeInput and continuation without enrollmentIdentity.
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'identity-missing-request', admittedInput: {
                computeInput: { selection: fixture.input.selection }, continuation: null },
            launch: fixture.input.selection.launch, allocation: 'bound', resource,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const correlation = { homeId, managedId: row.id, expectedIntentRevision: 0,
            requestId: row.admittedActionRequestId, controller, resource };
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        // Only the signed request boundary is substituted; retry reads the real retained row.
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            Object.assign(incoming, createAuthenticatedRouteRequest({ userId: account.id,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: controller.machineId,
                externalActionEffectActionId: 'machines.managed.bootstrap.retry',
                externalActionExecutionRequestId: row.admittedActionRequestId,
                externalActionExecutionCustodianAccountId: account.id,
            }), { headers: incoming.headers, params: incoming.params, query: incoming.query });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const retry = () => app.inject({ method: 'POST', url: '/v1/machines/managed/controller/context',
            payload: { homeId, managedId: row.id, expectedIntentRevision: 0, controller } });
        const enrollment = () => app.inject({ method: 'POST', url: '/v1/machines/managed/controller/enrollment-context',
            payload: correlation });
        for (const refused of await Promise.all([retry(), enrollment()])) {
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ code: 'enrollment_identity_review_required' });
        }
        await expect(admitManagedAcquire({ ...fixture.request, input: { ...fixture.request.input,
            requestId: row.admittedActionRequestId } })).rejects.toMatchObject({ code: 'enrollment_identity_review_required' });
        const enrolled = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
            metadata: 'ciphertext', installationId: crypto.randomUUID() } });
        await db.managedMachine.update({ where: { id: row.id }, data: { enrolledMachineId: enrolled.id,
            admittedInput: row.admittedInput! } });
        expect(await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: row.id } }))
            .toMatchObject({ id: row.id, enrolledMachineId: enrolled.id });
        const historical = await retry();
        expect(historical.statusCode, historical.body).toBe(200);
        expect(ManagedControllerContextOutputV1Schema.parse(historical.json()).machine)
            .toMatchObject({ id: row.id, enrolledMachineId: enrolled.id });
        const historicalEnrollment = await enrollment();
        expect(historicalEnrollment.statusCode, historicalEnrollment.body).toBe(200);
        expect(ManagedControllerMachineOutputV1Schema.parse(historicalEnrollment.json()).machine)
            .toMatchObject({ id: row.id, enrolledMachineId: enrolled.id });
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).admittedInput)
            .toEqual(row.admittedInput);
    });

    it.each(['before', 'after'] as const)('settles canceled creation cleanup when native absence arrives %s Cancel', async order => {
        const { homeId, account, controller, request } = await createManagedComputeFixture(`cancel-absence-${order}`);
        const created = await admitManagedAcquire(request);
        const correlation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        const cancellation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0 };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation,
            result: { kind: 'unknown', recovery: { reference: 'native-create', reason: 'native_acquisition_unconfirmed' } } });
        if (order === 'after') {
            const canceled = await cancelManagedCreation({ actorAccountId: account.id, input: cancellation });
            expect(canceled.machine).toMatchObject({ creationState: 'canceled', allocation: 'may-exist',
                intentRevision: 1, cleanup: { disposition: 'pending' } });
            const uncertain = await reportManagedAcquire({ ...correlation, expectedIntentRevision: 1,
                result: { kind: 'unknown', recovery: { reference: 'native-create', reason: 'native_read_unavailable' } },
                observation: { observedAt: 1, availability: 'unavailable', reason: 'native_read_unavailable' },
            }, { requestAuthority: 'intent' });
            expect(uncertain.machine).toMatchObject({ allocation: 'may-exist', cleanup: { disposition: 'pending' } });
        }
        // Inspect's exact native not-found report uses the current intent; it performs no native Delete.
        const absent = await reportManagedAcquire({ ...correlation, expectedIntentRevision: order === 'after' ? 1 : 0,
            result: { kind: 'rejected', code: 'managed_not_found' },
            observation: { observedAt: 2, availability: 'absent', reason: 'managed_not_found' },
        }, { requestAuthority: 'intent' });
        const settled = order === 'before'
            ? await cancelManagedCreation({ actorAccountId: account.id, input: cancellation }) : absent;
        expect(settled.machine).toMatchObject({ creationState: 'canceled', allocation: 'confirmed-absent',
            intentRevision: 1, desired: 'delete', observation: { availability: 'absent' } });
        expect(settled.machine.cleanup).toBeUndefined();
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } }))
            .toMatchObject({ cleanup: null, allocation: 'confirmed-absent' });
    });

    it.each(['unsubmitted', 'canceled', 'rejected'] as const)('settles Delete without a native target after %s creation', async state => {
        const { homeId, account, controller, request } = await createManagedComputeFixture(`delete-no-native-${state}`);
        const created = await admitManagedAcquire(request);
        const correlation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        if (state === 'rejected') {
            await submitManagedAcquire(correlation);
            await reportManagedAcquire({ ...correlation, result: { kind: 'rejected', code: 'native_refused' } });
        }
        const before = state === 'canceled'
            ? (await cancelManagedCreation({ actorAccountId: account.id, input: { homeId, managedId: created.machine.id, expectedIntentRevision: 0 } })).machine
            : created.machine;
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        // Authentication is the HTTP boundary; admission, persisted lifecycle and projection stay real.
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            const body = incoming.body as { action: string; requestId: string };
            Object.assign(incoming, createAuthenticatedRouteRequest({ userId: account.id,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: controller.machineId,
                externalActionEffectActionId: body.action, externalActionExecutionRequestId: body.requestId,
                externalActionExecutionCustodianAccountId: account.id,
            }), { headers: incoming.headers, body: incoming.body });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const payload = { action: 'machines.managed.delete', requestId: `delete-no-native-${state}`,
            input: { homeId, managedId: created.machine.id, when: 'now', intent: 'delete',
                expectedRevision: before.intentRevision, reviewedDependencies: true } };
        const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload });
        expect(response.statusCode, response.body).toBe(200);
        expect(ManagedAdmissionOutputV1Schema.parse(response.json())).toMatchObject({ replayed: false,
            machine: { id: created.machine.id, allocation: 'confirmed-absent', creationState: 'canceled',
                desired: 'delete', desiredWhen: 'now', intentRevision: before.intentRevision + 1 } });
        const stored = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        expect(stored).toMatchObject({ allocation: 'confirmed-absent', resource: null, nativeOperationRef: null, cleanup: null });
        const replay = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload });
        expect(ManagedAdmissionOutputV1Schema.parse(replay.json())).toMatchObject({ replayed: true,
            machine: { allocation: 'confirmed-absent', intentRevision: before.intentRevision + 1 } });
        await expect(submitManagedAcquire(correlation)).rejects.toMatchObject({ code: 'enrollment_retired' });
    });

    it('retries approved cleanup of a canceled bound resource through the current controller without reviving creation', async () => {
        const { homeId, account, controller, request } = await createManagedComputeFixture('canceled-cleanup-retry');
        const created = await admitManagedAcquire(request);
        const correlation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        const resource = { contributionRef: request.input.input.selection.launch.provider, schemaVersion: 1,
            value: { id: 'canceled-cleanup-resource' } };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource } });
        expect(await db.homeAdministrationEvent.count({ where: { action: 'machine.infrastructure_action', targetId: created.machine.id } })).toBe(1);
        await cancelManagedCreation({ actorAccountId: account.id, input: { homeId, managedId: created.machine.id, expectedIntentRevision: 0 } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        // Authentication is the HTTP boundary; row/currentness, authorization and schemas stay real.
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            const body = incoming.body as { action?: string; requestId?: string };
            Object.assign(incoming, createAuthenticatedRouteRequest({ userId: account.id,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: controller.machineId,
                externalActionEffectActionId: body.action ?? 'machines.managed.delete',
                externalActionExecutionRequestId: body.requestId,
                externalActionExecutionCustodianAccountId: account.id,
            }), { headers: incoming.headers, body: incoming.body });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const target = { homeId, managedId: created.machine.id, when: 'now' as const, expectedRevision: 1 };
        const revive = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload: {
            action: 'machines.managed.power.set', requestId: 'canceled-revive', input: { ...target, intent: 'start' },
        } });
        expect(revive.statusCode).toBe(409);
        expect(revive.json()).toEqual({ code: 'resource_mismatch' });
        const payload = { action: 'machines.managed.delete', requestId: 'canceled-cleanup-approved',
            input: { ...target, intent: 'delete', reviewedDependencies: true } };
        const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload });
        expect(response.statusCode, response.body).toBe(200);
        const admitted = ManagedAdmissionOutputV1Schema.parse(response.json());
        expect(admitted).toMatchObject({ replayed: false, machine: { creationState: 'canceled', intentRevision: 2,
            desired: 'delete', resource, cleanup: { disposition: 'pending' } } });
        const replay = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload });
        expect(ManagedAdmissionOutputV1Schema.parse(replay.json())).toMatchObject({ replayed: true, machine: { intentRevision: 2 } });
        const current = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/current', payload: {
            ...correlation, expectedIntentRevision: 2, requestId: payload.requestId,
        } });
        expect(current.statusCode, current.body).toBe(200);
        expect(ManagedControllerMachineOutputV1Schema.parse(current.json())).toMatchObject({ machine: { resource, creationState: 'canceled' } });
        expect(await db.managedMachine.count({ where: { custodianAccountId: account.id } })).toBe(1);
    });

    it('publishes each owner-approved Start transition once to the member Machine stream', async () => {
        const { homeId, account, controller, input } = await createManagedComputeFixture('member-start');
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id, metadata: 'ciphertext' } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: guest.id, accountId: member.id,
            accessLevel: 'view', createdByAccountId: account.id } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'member-start-create', admittedInput: {}, enrolledMachineId: guest.id,
            launch: input.selection.launch, resource: { contributionRef: input.selection.launch.provider,
                schemaVersion: 1, value: { id: 'member-start-guest' } }, allocation: 'bound',
            desired: 'stop', desiredWhen: 'now', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 10, availability: 'present', power: 'stopped', storage: 'retained' } } });
        const emitted = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        onTestFinished(() => { emitted.mockRestore(); });
        const memberStates = () => emitted.mock.calls.flatMap(([event]) => {
            if (event.userId !== member.id || event.recipientFilter?.type !== 'machine-scoped-only'
                || event.recipientFilter.machineId !== guest.id) return [];
            const { body } = UpdateContainerSchema.parse(event.payload);
            return body.t === 'update-machine' && body.managedInputRuntime ? [body.managedInputRuntime.state] : [];
        });

        const requestId = 'member-start-approved';
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.power.set', requestId, input: { homeId, managedId: row.id,
                expectedRevision: 0, when: 'now', intent: 'start' },
        } });
        expect(memberStates()).toEqual([]);
        const correlation = { homeId, managedId: row.id, expectedIntentRevision: 1, requestId, controller };
        expect(await submitManagedIntent(correlation)).toMatchObject({ submitted: true });
        expect(await submitManagedIntent(correlation)).toMatchObject({ submitted: false });
        expect(memberStates()).toEqual(['starting']);

        await reportManagedIntent({ ...correlation, result: { kind: 'confirmed' },
            observation: { observedAt: 20, availability: 'present', power: 'running', storage: 'retained' } });
        expect(memberStates()).toEqual(['starting', null]);

        // Its Home stops it again: everybody who sees the computer hears that it is asleep, not only who may read its record.
        expect(await inTx(tx => submitHomeManagedStopInTx(tx, row.id))).toBe(true);
        expect(memberStates()).toEqual(['starting', null, 'stopping']);
        await inTx(async tx => reportManagedStoppedObservationInTx(tx, await tx.managedMachine.findUniqueOrThrow({ where: { id: row.id } }),
            { observedAt: 30 }, { hostedRetentionStop: true }));
        expect(memberStates()).toEqual(['starting', null, 'stopping', 'asleep']);
    });

    it('says that a computer whose stop did not happen is no longer stopping', async () => {
        const { homeId, account, controller, input } = await createManagedComputeFixture('stop-withdrawn');
        const guest = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id, metadata: 'ciphertext' } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'stop-withdrawn-create', admittedInput: {}, enrolledMachineId: guest.id,
            launch: input.selection.launch, resource: { contributionRef: input.selection.launch.provider,
                schemaVersion: 1, value: { id: 'stop-withdrawn-guest' } }, allocation: 'bound',
            desired: 'start', desiredWhen: 'now', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 10, availability: 'present', power: 'running', storage: 'retained' } } });
        const emitted = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        onTestFinished(() => { emitted.mockRestore(); });
        await inTx(tx => submitHomeManagedStopInTx(tx, row.id));
        await inTx(tx => withdrawHomeManagedStopInTx(tx, row.id));
        expect(emitted.mock.calls.flatMap(([event]) => {
            const { body } = UpdateContainerSchema.parse(event.payload);
            return event.userId === account.id && body.t === 'update-machine' && body.managedInputRuntime ? [body.managedInputRuntime.state] : [];
        })).toEqual(['stopping', null]);
    });

    it('settles a Lume Delete from exact native not-found through the report-intent route', async () => {
        const { homeId, account, controller } = await createManagedComputeFixture('lume-delete');
        const manifest = PluginManifestV2Schema.parse(LUME_PLUGIN.manifest);
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: account.id, pluginId: manifest.id, enabled: true,
            writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { machineId: controller.machineId,
            materializationId: controller.installationId }, data: { pluginId: manifest.id,
            version: manifest.version, archiveDigestSha256: declaration.manifestDigestSha256 } });
        const contributionRef = { pluginId: manifest.id, localId: 'lume' };
        const value = { storage: 'home', vmName: 'happier-cmvo56azi00oomc7ywy8jvmem' };
        const resource = { contributionRef, schemaVersion: 1, value };
        const choices = { storage: 'home', image: { kind: 'catalog', id: 'ghcr.io/trycua/macos:26-slim' },
            cpu: 2, memoryBytes: 4294967296, diskBytes: 161061273600 };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'lume-original-create', admittedInput: {},
            launch: { provider: contributionRef, schemaVersion: 1, name: 'Retained Lume guest', choices },
            resource, allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const requestId = 'lume-delete-exact';
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.delete', requestId, input: { homeId, managedId: row.id,
                expectedRevision: 0, when: 'now', intent: 'delete', reviewedDependencies: true },
        } });
        const correlation = { homeId, managedId: row.id, expectedIntentRevision: 1, requestId, controller };
        expect(await submitManagedIntent(correlation)).toMatchObject({ submitted: true });
        let exists = true;
        const nativeRequests: string[] = [];
        // Pinned Lume deletes a stopped VM through a fresh CLI process (b33ac5c7340);
        // the process runner is the OS boundary, the HTTP reads stay real.
        const native = createLumeNativeClient({ baseUrl: 'http://localhost:7777', command: {
            executable: { kind: 'managedDependency', id: { pluginId: 'happier.machine.lume', localId: 'lume-cli' } },
            exec: { run: async request => {
                expect(request.args).toEqual(['delete', '--storage', value.storage, '--', value.vmName]);
                expect(new TextDecoder().decode(request.stdin)).toBe('y\n');
                nativeRequests.push('CLI delete'); expect(exists).toBe(true); exists = false;
                return lumeProcessResult(0);
            } } }, fetch: async (input, init) => {
            const url = new URL(String(input));
            expect(url.pathname).toBe(`/lume/vms/${value.vmName}`);
            expect(url.searchParams.get('storage')).toBe(value.storage);
            nativeRequests.push(init?.method ?? 'GET');
            return exists ? Response.json({ name: value.vmName, locationName: value.storage, status: 'stopped', os: 'macos',
                cpuCount: choices.cpu, memorySize: choices.memoryBytes, diskSize: { allocated: 1073741824, total: choices.diskBytes } })
                : Response.json({ message: `Virtual machine not found: ${value.vmName}` }, { status: 400 });
        } });
        const provider = createLumeProvider({ native, observedAt: 300 });
        const result = await provider.destroy(value);
        const observation = await provider.inspect(value);
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        // Only the authenticated HTTP boundary is substituted; the native
        // producer, report schema, authority and SQLite settlement stay real.
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: account.id,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: controller.machineId,
                externalActionEffectActionId: 'machines.managed.delete', externalActionExecutionRequestId: requestId,
                externalActionExecutionCustodianAccountId: account.id,
            }), { headers: request.headers, body: request.body });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/report-intent',
            payload: { ...correlation, result, observation } });
        expect(response.statusCode, response.body).toBe(200);
        const settled = ManagedControllerMachineOutputV1Schema.parse(response.json()).machine;
        expect(settled).toMatchObject({ id: row.id, allocation: 'confirmed-absent',
            observation: { availability: 'absent' }, desired: 'delete', resource });
        expect(settled.cleanup).toBeUndefined();
        expect(settled.submittedNativeEffect).toBeUndefined();
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))
            .toMatchObject({ allocation: 'confirmed-absent', cleanup: null });
        expect(nativeRequests).toEqual(['GET', 'CLI delete', 'GET']);
    });

    it.each(['retry', 'canceled', 'same-admission', 'unavailable', 'stale', 'policy-edit', 'moved-controller'] as const)(
        'settles uncertain Delete custody for %s without replaying the old admission', async mode => {
        const { homeId, account, controller, request } = await createManagedComputeFixture(`delete-${mode}`,
            { location: 'cloud', stoppedBilling: 'billed' });
        const created = await admitManagedAcquire(request);
        const acquisition = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        await submitManagedAcquire(acquisition);
        const resource = { contributionRef: request.input.input.selection.launch.provider, schemaVersion: 1, value: { id: `delete-${mode}` } };
        await reportManagedAcquire({ ...acquisition, result: { kind: 'bound', resource } });
        const admitDelete = (requestId: string, expectedRevision: number) => admitManagedControl({ actorAccountId: account.id,
            custodianAccountId: account.id, input: { action: 'machines.managed.delete', requestId,
                input: { homeId, managedId: created.machine.id, expectedRevision, when: 'now', intent: 'delete', reviewedDependencies: true } } });
        await admitDelete('old-delete', 0);
        const old = { ...acquisition, expectedIntentRevision: 1, requestId: 'old-delete' };
        expect(await submitManagedIntent(old)).toMatchObject({ submitted: true });
        await reportManagedIntent({ ...old, result: { kind: 'unknown' }, observation: {
            observedAt: 10, availability: 'present', power: 'stopped' } });
        if (mode === 'canceled') await db.managedMachine.update({ where: { id: created.machine.id }, data: { creationState: 'canceled' } });
        if (mode === 'policy-edit') await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id,
            input: { action: 'machines.managed.retention.update', requestId: 'policy-edit', input: { homeId,
                managedId: created.machine.id, expectedIntentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } } });
        else if (mode !== 'same-admission') await admitDelete('fresh-delete', 1);
        if (mode === 'moved-controller') {
            // A destination controller must not release an earlier installation's effect.
            await db.managedMachine.update({ where: { id: created.machine.id }, data: { controllerInstallationId: 'replacement-installation' } });
        }
        const observed = await reportManagedIntent({ ...old, result: { kind: 'unknown' }, observation: {
            observedAt: mode === 'stale' ? 10 : 20, availability: mode === 'unavailable' ? 'unavailable' : 'present',
            ...(mode === 'unavailable' ? {} : { power: 'stopped' as const }) } });
        if (mode === 'retry' || mode === 'canceled') {
            expect(observed.machine.submittedNativeEffect).toBeUndefined();
            expect(observed.machine).toMatchObject({ resource, desired: 'delete', intentRevision: 2, allocation: 'bound' });
            const fresh = { ...old, expectedIntentRevision: 2, requestId: 'fresh-delete' };
            expect(await submitManagedIntent(fresh)).toMatchObject({ submitted: true });
            expect(await submitManagedIntent(fresh)).toMatchObject({ submitted: false });
            const settled = await reportManagedIntent({ ...fresh, result: { kind: 'confirmed' }, observation: {
                observedAt: 30, availability: 'absent' } });
            expect(settled.machine).toMatchObject({ allocation: 'confirmed-absent', observation: { availability: 'absent' } });
            expect(settled.machine.submittedNativeEffect).toBeUndefined();
        } else expect(observed.machine.submittedNativeEffect).toMatchObject({ requestId: 'old-delete', intentRevision: 1 });
    });

    it('refuses pending deletion evidence for a submitted power effect', async () => {
        const { homeId, account, controller, request } = await createManagedComputeFixture('pending-delete-power');
        const created = await admitManagedAcquire(request);
        const acquisition = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        await submitManagedAcquire(acquisition);
        const resource = { contributionRef: request.input.input.selection.launch.provider, schemaVersion: 1,
            value: { id: 'power-resource' } };
        await reportManagedAcquire({ ...acquisition, result: { kind: 'bound', resource } });
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.power.set', requestId: 'start-pending-evidence', input: { homeId,
                managedId: created.machine.id, expectedRevision: 0, when: 'now', intent: 'start' },
        } });
        const correlation = { ...acquisition, expectedIntentRevision: 1, requestId: 'start-pending-evidence' };
        await submitManagedIntent(correlation);
        await expect(reportManagedIntent({ ...correlation, result: { kind: 'pending' } }))
            .rejects.toMatchObject({ code: 'resource_mismatch' });
    });

    it('retains an accepted native destroy operation until the provisioner confirms deletion', async () => {
        const { homeId, account, controller, manifest, request, launch, native } = await createManagedComputeFixture('destroy-custody',
            { location: 'cloud', stoppedBilling: 'billed' });
        const nativeOperation = defineProtocolObject({ operationId: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' });
        const reconciliation = defineMachineProvisionerReconciliationSchemas({ launch, resource: native, nativeOperation });
        const declarationManifest = PluginManifestV2Schema.parse({ ...manifest, contributes: { ...manifest.contributes,
            machineProvisioners: manifest.contributes.machineProvisioners!.map(provider => ({ ...provider,
                reconciliation: { action: 'reconcile', nativeOperationSchema: nativeOperation.jsonSchema } })),
            actions: [...manifest.contributes.actions!.map(action => action.id === 'acquire'
                ? { ...action, resultSchema: reconciliation.result.jsonSchema }
                : action.id === 'destroy'
                    ? { ...action, inputSchema: reconciliation.destroyInput.jsonSchema, resultSchema: reconciliation.destroyResult.jsonSchema }
                    : action),
                { id: 'reconcile', title: 'Reconcile', inputSchema: reconciliation.input.jsonSchema,
                    resultSchema: reconciliation.result.jsonSchema, execution: { target: 'daemon' }, surfaces: ['plugin'],
                    scopes: ['global'], dangerLevel: 'safe' }],
        } });
        const declaration = createReleaseLessDeclarationV1(declarationManifest);
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } },
            data: { releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id, pluginId: manifest.id },
            data: { archiveDigestSha256: declaration.manifestDigestSha256 } });

        const created = await admitManagedAcquire(request);
        const acquireCorrelation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        const resource = { contributionRef: request.input.input.selection.launch.provider, schemaVersion: 1,
            value: { id: 'destroy-custody-resource' } };
        await submitManagedAcquire(acquireCorrelation);
        await reportManagedAcquire({ ...acquireCorrelation, result: { kind: 'bound', resource } });
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.delete', requestId: 'destroy-custody-delete', input: { homeId,
                managedId: created.machine.id, expectedRevision: 0, when: 'now', intent: 'delete', reviewedDependencies: true },
        } });
        const destroyCorrelation = { ...acquireCorrelation, expectedIntentRevision: 1, requestId: 'destroy-custody-delete' };
        await submitManagedIntent(destroyCorrelation);
        const retainedResource = { ...resource, value: { ...resource.value, futureNative: true } };
        await db.managedMachine.update({ where: { id: created.machine.id }, data: { resource: retainedResource } });
        const nativeOperationRef = { contributionRef: resource.contributionRef, schemaVersion: 1,
            value: { operationId: 'delete-operation-1' } };

        await expect(reportManagedIntent({ ...destroyCorrelation, result: { kind: 'accepted', nativeOperationRef: {
            ...nativeOperationRef, contributionRef: { pluginId: 'fixture.other', localId: 'compute' },
        } } })).rejects.toMatchObject({ code: 'resource_mismatch' });
        expect(await reportManagedIntent({ ...destroyCorrelation, result: { kind: 'accepted', nativeOperationRef } })).toMatchObject({
            machine: { allocation: 'bound', resource: retainedResource, nativeOperationRef, cleanup: { disposition: 'pending' },
                submittedNativeEffect: { intent: 'delete' } },
        });
        expect(await reportManagedIntent({ ...destroyCorrelation, result: reconciliation.destroyResult.parse({ kind: 'pending' }) }))
            .toMatchObject({ machine: { nativeOperationRef, resource: retainedResource, allocation: 'bound',
                submittedNativeEffect: { requestId: 'destroy-custody-delete', intent: 'delete' } } });
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.delete', requestId: 'destroy-custody-retry', input: { homeId,
                managedId: created.machine.id, expectedRevision: 1, when: 'now', intent: 'delete', reviewedDependencies: true },
        } });
        expect(await reportManagedIntent({ ...destroyCorrelation, result: { kind: 'unknown' }, observation: {
            observedAt: 50, availability: 'present', power: 'stopped',
        } })).toMatchObject({ machine: { nativeOperationRef, submittedNativeEffect: { requestId: 'destroy-custody-delete' } } });
        const refused = await reportManagedIntent({ ...destroyCorrelation, result: { kind: 'refused', code: 'native_action_failed' } });
        expect(refused.machine).toMatchObject({ allocation: 'bound', resource: retainedResource,
            cleanup: { disposition: 'unavailable', reason: 'native_action_failed' } });
        expect(refused.machine.submittedNativeEffect).toBeUndefined();
        expect(refused.machine.nativeOperationRef).toBeUndefined();

        const retry = { ...destroyCorrelation, expectedIntentRevision: 2, requestId: 'destroy-custody-retry' };
        const submittedRetry = await submitManagedIntent(retry);
        expect(submittedRetry).toMatchObject({ submitted: true, machine: { resource: retainedResource } });
        expect(submittedRetry.machine.nativeOperationRef).toBeUndefined();
        const ambiguousRetry = await reportManagedIntent({ ...retry, result: { kind: 'unknown' } });
        expect(ambiguousRetry.machine.submittedNativeEffect).toMatchObject({ requestId: 'destroy-custody-retry' });
        expect(ambiguousRetry.machine.nativeOperationRef).toBeUndefined();

        const settled = await reportManagedIntent({ ...retry, result: { kind: 'confirmed' }, observation: {
            observedAt: 100, availability: 'absent',
        } });
        expect(settled).toMatchObject({ machine: { allocation: 'confirmed-absent' } });
        expect(settled.machine.nativeOperationRef).toBeUndefined();
        expect(settled.machine.submittedNativeEffect).toBeUndefined();
    });

    it('admits an offline-controller Move through the destination route while preserving exact resource and pending native effect custody', async () => {
        const { homeId, account, controller, manifest, declaration, request } = await createManagedComputeFixture('offline-move',
            { location: 'cloud', stoppedBilling: 'billed' });
        const created = await admitManagedAcquire(request);
        const correlation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0, requestId: request.input.requestId, controller };
        const resource = { contributionRef: { pluginId: manifest.id, localId: 'compute' }, schemaVersion: 1, value: { id: 'offline-move-native' } };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource } });
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.power.set', requestId: 'offline-move-stop', input: { homeId, managedId: created.machine.id,
                when: 'now', intent: 'stop', expectedRevision: 0 },
        } });
        await submitManagedIntent({ ...correlation, expectedIntentRevision: 1, requestId: 'offline-move-stop' });
        const destination = { machineId: 'offline-move-destination', installationId: 'offline-move-destination-installation' };
        await db.machine.create({ data: { id: destination.machineId, accountId: account.id, metadata: 'ciphertext',
            installationId: destination.installationId, pluginMaterializationRevision: BigInt(1) } });
        await db.machine.update({ where: { id: controller.machineId }, data: { active: false } });
        const moveRequest = { action: 'machines.managed.controller.update' as const, requestId: 'offline-move-control', input: {
            homeId, managedId: created.machine.id, expectedIntentRevision: 1, controller: destination, reviewedPendingEffects: true as const,
        } };
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        let executor = destination.machineId;
        let reportingSubmittedIntent = false;
        // Installed execution authentication is the boundary; actual route,
        // Account custody, current launch admission and row mutation stay real.
        app.decorate('authenticate', async (routeRequest: FastifyRequest) => {
            Object.assign(routeRequest, createAuthenticatedRouteRequest({ userId: account.id,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: executor,
                externalActionEffectActionId: reportingSubmittedIntent ? 'machines.managed.power.set' : moveRequest.action,
                externalActionExecutionRequestId: reportingSubmittedIntent ? 'offline-move-stop' : moveRequest.requestId,
                externalActionExecutionCustodianAccountId: account.id,
            }), { headers: routeRequest.headers, params: routeRequest.params, query: routeRequest.query });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const send = (payload: typeof moveRequest = moveRequest) => app.inject({ method: 'POST',
            url: '/v1/machines/managed/controller/admit-control', payload });
        const unavailableLaunch = await send();
        expect(unavailableLaunch.statusCode, unavailableLaunch.body).toBe(409);
        expect(unavailableLaunch.json()).toMatchObject({ code: 'provider_unavailable' });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId,
            machineId: destination.machineId, materializationId: destination.installationId, pluginId: manifest.id,
            version: manifest.version, sourceClass: 'bundledFirstParty', portableRelease: false,
            archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        const staleRevision = await send({ ...moveRequest, input: { ...moveRequest.input, expectedIntentRevision: 0 } });
        expect(staleRevision.statusCode, staleRevision.body).toBe(409);
        expect(staleRevision.json()).toMatchObject({ code: 'intent_changed' });
        const staleInstallation = await send({ ...moveRequest, input: { ...moveRequest.input,
            controller: { ...destination, installationId: 'replaced-installation' } } });
        expect(staleInstallation.statusCode, staleInstallation.body).toBe(409);
        expect(staleInstallation.json()).toMatchObject({ code: 'controller_retired' });
        const foreignAccount = await db.account.create({ data: { publicKey: 'offline-move-foreign-account' } });
        const foreignController = { machineId: 'offline-move-foreign-controller', installationId: 'offline-move-foreign-installation' };
        await db.machine.create({ data: { id: foreignController.machineId, accountId: foreignAccount.id,
            metadata: 'ciphertext', installationId: foreignController.installationId } });
        executor = foreignController.machineId;
        const foreignCustody = await send({ ...moveRequest, input: { ...moveRequest.input, controller: foreignController } });
        expect(foreignCustody.statusCode, foreignCustody.body).toBe(403);
        expect(foreignCustody.json()).toMatchObject({ code: 'permission_denied' });
        executor = controller.machineId;
        const oldExecutor = await send();
        expect(oldExecutor.statusCode, oldExecutor.body).toBe(403);
        expect(oldExecutor.json()).toMatchObject({ code: 'permission_denied' });
        executor = destination.machineId;
        const response = await send();
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json<Awaited<ReturnType<typeof admitManagedControl>>>()).toMatchObject({ replayed: false,
            machine: { intentRevision: 2, controller: destination, resource,
                submittedNativeEffect: { requestId: 'offline-move-stop', intent: 'stop', controller } } });
        executor = controller.machineId;
        expect((await send()).statusCode).toBe(403);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({
            controllerMachineId: destination.machineId, controllerInstallationId: destination.installationId,
            intentRevision: 2, allocation: 'bound', resource, admittedActionRequestId: request.input.requestId,
            admittedInput: { currentAdmission: { kind: 'control', request: moveRequest },
                submittedEffect: { requestId: 'offline-move-stop', controller } },
        });
        expect(await db.machine.findUniqueOrThrow({ where: { id: controller.machineId } })).toMatchObject({ active: false });
        reportingSubmittedIntent = true;
        const lateReport = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/report-intent',
            payload: { ...correlation, expectedIntentRevision: 1, requestId: 'offline-move-stop', result: { kind: 'confirmed' } } });
        expect(lateReport.statusCode, lateReport.body).toBe(200);
        expect(lateReport.json()).toMatchObject({ machine: { id: created.machine.id, intentRevision: 2, controller: destination, resource } });
    });

    it.each([
        { incumbent: 'offline', deleting: true },
        { incumbent: 'removed', deleting: true },
        { incumbent: 'reinstalled', deleting: true },
        { incumbent: 'revoked', deleting: true },
        { incumbent: 'removed', deleting: false },
        { incumbent: 'reinstalled', deleting: false },
    ])('moves a bound computer from a $incumbent controller (waiting Delete: $deleting)', async ({ incumbent, deleting }) => {
        const suffix = `move-${incumbent}-${deleting}`;
        const { homeId, account, controller, controllerKeys, manifest, declaration, request } =
            await createManagedComputeFixture(suffix, { location: 'cloud', stoppedBilling: 'billed' });
        const created = await admitManagedAcquire(request);
        const managedId = created.machine.id;
        const acquisition = { homeId, managedId, controller, expectedIntentRevision: 0, requestId: request.input.requestId };
        const resource = { contributionRef: request.input.input.selection.launch.provider, schemaVersion: 1, value: { id: `${suffix}-exact-id` } };
        await submitManagedAcquire(acquisition);
        await reportManagedAcquire({ ...acquisition, result: { kind: 'bound', resource } });
        const old = { ...acquisition, expectedIntentRevision: 1, requestId: `${suffix}-delete` };
        if (deleting) {
            await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                action: 'machines.managed.delete', requestId: old.requestId, input: { homeId, managedId,
                    expectedRevision: 0, when: 'now', intent: 'delete', reviewedDependencies: true },
            } });
        }
        const oldMachine = await db.machine.findUniqueOrThrow({ where: { id: controller.machineId } });
        if (incumbent === 'removed') await db.machine.delete({ where: { id: controller.machineId } });
        else await db.machine.update({ where: { id: controller.machineId }, data: { active: false,
            ...(incumbent === 'reinstalled' ? { installationId: `${suffix}-new-installation` } : {}),
            ...(incumbent === 'revoked' ? { revokedAt: new Date() } : {}),
        } });

        const destination = { machineId: `${suffix}-destination`, installationId: `${suffix}-destination-installation` };
        const destinationKeys = installationKeyPairFixture();
        await db.machine.create({ data: { id: destination.machineId, accountId: account.id, metadata: 'ciphertext', active: true,
            installationId: destination.installationId, installationMlDsa65PublicKey: destinationKeys.publicKey, pluginMaterializationRevision: BigInt(1) } });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId,
            machineId: destination.machineId, materializationId: destination.installationId, pluginId: manifest.id,
            version: manifest.version, sourceClass: 'bundledFirstParty', portableRelease: false,
            archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });

        const move = { action: 'machines.managed.controller.update' as const, requestId: `${suffix}-move`, input: {
            homeId, managedId, expectedIntentRevision: deleting ? 1 : 0, controller: destination, reviewedPendingEffects: true as const,
        } };
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            const installed = incoming.url.endsWith('/admit-control') ? { externalActionExecutionAuthorized: true,
                externalActionExecutionMachineId: destination.machineId, externalActionEffectActionId: move.action,
                externalActionExecutionRequestId: move.requestId, externalActionExecutionCustodianAccountId: account.id } : {};
            Object.assign(incoming, createAuthenticatedRouteRequest({ userId: account.id, ...installed }), { headers: incoming.headers });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const moved = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload: move });
        expect(moved.statusCode, moved.body).toBe(200);
        const revision = move.input.expectedIntentRevision + 1;
        expect(moved.json()).toMatchObject({ machine: { id: managedId, controller: destination, intentRevision: revision, resource } });
        if (!deleting) return;

        const purpose = { kind: 'creation-cleanup' } as const;
        const post = (route: 'admit-policy' | 'submit-intent' | 'report-intent', correlation: typeof old,
            privateKey: Uint8Array, fields: Record<string, unknown> = {}) => {
            const path = `/v1/machines/managed/controller/${route}`;
            const body = { ...correlation, ...fields };
            const proof = createManagedPolicyProofV1({ correlation, purpose, resource, path, body,
                custodianAccountId: account.id, privateKey });
            return app.inject({ method: 'POST', url: path, payload: body,
                headers: { [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(proof) } });
        };
        if (incumbent === 'offline') {
            await db.machine.update({ where: { id: oldMachine.id }, data: { active: true } });
            const returned = await post('submit-intent', old, controllerKeys.secretKey);
            expect(returned.statusCode, returned.body).toBe(403);
            expect(returned.json()).toMatchObject({ code: 'permission_denied' });
        }
        const next = { ...old, controller: destination, expectedIntentRevision: revision };
        const admitted = await post('admit-policy', { ...next, requestId: `${suffix}-resume` }, destinationKeys.secretKey, { purpose });
        expect(admitted.statusCode, admitted.body).toBe(200);
        const { requestId } = admitted.json<{ requestId: string }>();
        const current = { ...next, requestId };
        const submit = () => post('submit-intent', current, destinationKeys.secretKey);
        const submitted = await submit();
        expect(submitted.statusCode, submitted.body).toBe(200);
        const submission = ManagedControllerSubmitOutputV1Schema.parse(submitted.json());
        expect(submission.submitted).toBe(true);
        const duplicate = await submit();
        expect(duplicate.statusCode, duplicate.body).toBe(200);
        expect(duplicate.json()).toMatchObject({ submitted: false });
        const destroys: unknown[] = [];
        let exists = incumbent !== 'removed';
        const deletion = await executeManagedMachineDeleteIntent({ machine: ManagedMachineFullV1Schema.parse(submission.machine),
            async invoke(role, body) {
                expect(body).toEqual({ resource: resource.value });
                if (role === 'inspect') return { observedAt: Date.now(), availability: exists ? 'present' : 'absent' };
                expect(role).toBe('destroy');
                destroys.push(body);
                if (!exists) return { kind: 'unknown' };
                exists = false;
                return { kind: 'confirmed' };
            } });
        const settled = await post('report-intent', current, destinationKeys.secretKey, deletion);
        expect(settled.statusCode, settled.body).toBe(200);
        expect(settled.json()).toMatchObject({ machine: { allocation: 'confirmed-absent', resource,
            observation: { availability: 'absent' }, controller: destination } });
        expect(destroys).toEqual([{ resource: resource.value }]);
    });

    it('clears acquisition custody on bind without losing a later accepted Delete handle', async () => {
        const { homeId, account, controller, manifest, request, launch, native } = await createManagedComputeFixture('bound-acquisition-custody');
        const nativeOperation = defineProtocolObject({ request: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' });
        const reconciliation = defineMachineProvisionerReconciliationSchemas({ launch, resource: native, nativeOperation });
        const reconcilingManifest = PluginManifestV2Schema.parse({ ...manifest, contributes: { ...manifest.contributes,
            machineProvisioners: manifest.contributes.machineProvisioners!.map(provider => ({ ...provider,
                reconciliation: { action: 'reconcile', nativeOperationSchema: nativeOperation.jsonSchema } })),
            actions: [...manifest.contributes.actions!.map(action => action.id === 'acquire'
                ? { ...action, resultSchema: reconciliation.result.jsonSchema }
                : action.id === 'destroy' ? { ...action, inputSchema: reconciliation.destroyInput.jsonSchema } : action),
                { id: 'reconcile', title: 'Reconcile', inputSchema: reconciliation.input.jsonSchema, resultSchema: reconciliation.result.jsonSchema,
                    execution: { target: 'daemon' }, surfaces: ['plugin'], scopes: ['global'], dangerLevel: 'safe' }],
        } });
        const declaration = createReleaseLessDeclarationV1(reconcilingManifest);
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } },
            data: { releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id, pluginId: manifest.id },
            data: { archiveDigestSha256: declaration.manifestDigestSha256 } });
        const created = await admitManagedAcquire(request);
        const correlation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        const resource = { contributionRef: request.input.input.selection.launch.provider, schemaVersion: 1, value: { id: 'recovered-native' } };
        const acquisitionHandle = { contributionRef: resource.contributionRef, schemaVersion: 1, value: { request: 'acquisition-request' } };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'pending', nativeOperationRef: acquisitionHandle } });
        expect(await db.homeAdministrationEvent.count({ where: { action: 'machine.infrastructure_action', targetId: created.machine.id } })).toBe(0);
        const bound = await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource } }, { requestAuthority: 'intent' });
        expect(bound.machine).toMatchObject({ allocation: 'bound', resource });
        expect(await db.homeAdministrationEvent.count({ where: { action: 'machine.infrastructure_action', targetId: created.machine.id } })).toBe(1);
        expect(bound.machine.nativeOperationRef).toBeUndefined();
        expect((await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: created.machine.id } })).nativeOperationRef).toBeUndefined();
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).nativeOperationRef).toBeNull();

        await cancelManagedCreation({ actorAccountId: account.id, input: { homeId, managedId: created.machine.id, expectedIntentRevision: 0 } });
        const deletion = { ...correlation, expectedIntentRevision: 1 };
        expect(await submitManagedIntent(deletion)).toMatchObject({ submitted: true });
        // A lost destroy reply retains its submitted effect, never the old acquisition handle.
        const unknown = await reportManagedIntent({ ...deletion, result: { kind: 'unknown' } });
        expect(unknown.machine.submittedNativeEffect).toMatchObject({ intent: 'delete' });
        expect(unknown.machine.nativeOperationRef).toBeUndefined();
        const deleteHandle = { ...acquisitionHandle, value: { request: 'accepted-delete-request' } };
        await reportManagedIntent({ ...deletion, result: { kind: 'accepted', nativeOperationRef: deleteHandle } });
        const retainedDeleteHandle = { ...deleteHandle, value: { ...deleteHandle.value, futureNative: true } };
        await db.managedMachine.update({ where: { id: created.machine.id }, data: { nativeOperationRef: retainedDeleteHandle } });
        // A duplicate late acquisition report cannot discard the newer destroy custody.
        expect(await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource } }))
            .toMatchObject({ machine: { nativeOperationRef: retainedDeleteHandle, submittedNativeEffect: { intent: 'delete' } } });
        await reportManagedIntent({ ...deletion, result: { kind: 'refused', code: 'native_cleanup_unavailable' } });
        const refused = await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource } });
        expect(refused.machine.nativeOperationRef).toEqual(retainedDeleteHandle);
        expect(refused.machine.submittedNativeEffect).toBeUndefined();
        await submitManagedIntent(deletion);
        const settled = await reportManagedIntent({ ...deletion, result: { kind: 'confirmed' },
            observation: { observedAt: 100, availability: 'absent' } });
        expect(settled.machine).toMatchObject({ allocation: 'confirmed-absent' });
        expect(settled.machine.submittedNativeEffect).toBeUndefined();
        expect(settled.machine.nativeOperationRef).toBeUndefined();

        // Unbound canceled acquisition cleanup can acquire Delete custody before binding.
        const cleanupRequest = { ...request, input: { ...request.input, requestId: 'bound-acquisition-late-cleanup' } };
        const cleanup = await admitManagedAcquire(cleanupRequest);
        const originalCleanup = { ...correlation, managedId: cleanup.machine.id, requestId: cleanupRequest.input.requestId };
        await submitManagedAcquire(originalCleanup);
        await reportManagedAcquire({ ...originalCleanup, result: { kind: 'pending', nativeOperationRef: acquisitionHandle } });
        await cancelManagedCreation({ actorAccountId: account.id, input: { homeId, managedId: cleanup.machine.id, expectedIntentRevision: 0 } });
        const currentCleanup = { ...originalCleanup, expectedIntentRevision: 1 };
        await submitManagedIntent(currentCleanup);
        await reportManagedIntent({ ...currentCleanup, result: { kind: 'accepted', nativeOperationRef: deleteHandle } });
        expect(await reportManagedAcquire({ ...originalCleanup, result: { kind: 'bound', resource } }))
            .toMatchObject({ machine: { allocation: 'bound', resource, nativeOperationRef: deleteHandle,
                submittedNativeEffect: { intent: 'delete' } } });
    });

    it('replays an admitted retention Delete through signed cleanup and submits it once', async () => {
        const { homeId, account, controller, controllerKeys, input, request } = await createManagedComputeFixture('resume-retention-delete');
        const created = await admitManagedAcquire({ ...request, input: { ...request.input, input: { ...input,
            selection: { ...input.selection, retention: { kind: 'deadline', at: 1, effect: 'delete' } } } } });
        const original = { homeId, controller, managedId: created.machine.id, expectedIntentRevision: 0, requestId: request.input.requestId };
        const resource = { contributionRef: input.selection.launch.provider, schemaVersion: 1, value: { id: 'retained-resource' } };
        await submitManagedAcquire(original);
        await reportManagedAcquire({ ...original, result: { kind: 'bound', resource } });

        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            Object.assign(incoming, createAuthenticatedRouteRequest({ userId: account.id }), { headers: incoming.headers });
        });
        registerManagedMachineRoutes(app);
        onTestFinished(() => app.close());
        const post = (route: string, correlation: typeof original, purpose: { kind: 'retention' | 'creation-cleanup' },
            result?: { kind: 'refused'; code: 'cancelled' }) => {
            const path = `/v1/machines/managed/controller/${route}`;
            const body = { ...correlation, ...(route === 'admit-policy' ? { purpose } : {}), ...(result ? { result } : {}) };
            return app.inject({ method: 'POST', url: path, payload: body, headers: { [MANAGED_POLICY_PROOF_HEADER]:
                encodeManagedPolicyProofV1(createManagedPolicyProofV1({ correlation, purpose, resource,
                    custodianAccountId: account.id, path, body, privateKey: controllerKeys.secretKey })) } });
        };
        const admittedRequestId = 'admitted-retention-delete';
        const admitted = await post('admit-policy', { ...original, requestId: admittedRequestId }, { kind: 'retention' });
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(admitted.json()).toMatchObject({ requestId: admittedRequestId, machine: { intentRevision: 1, desired: 'delete' } });

        const current = { ...original, expectedIntentRevision: 1, requestId: admittedRequestId };
        const cleanup = { kind: 'creation-cleanup' } as const;
        for (const requestId of ['first-recovery', 'second-recovery']) {
            const replay = await post('admit-policy', { ...current, requestId }, cleanup);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toMatchObject({ requestId: admittedRequestId, replayed: true, machine: { intentRevision: 1 } });
        }
        for (const submitted of [true, false]) {
            const response = await post('submit-intent', current, cleanup);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ submitted, machine: {
                submittedNativeEffect: { requestId: admittedRequestId, intent: 'delete', intentRevision: 1 },
            } });
        }

        const stopped = await post('report-intent', current, cleanup, { kind: 'refused', code: 'cancelled' });
        expect(stopped.statusCode, stopped.body).toBe(200);
        expect(stopped.json()).toMatchObject({ machine: { allocation: 'bound', cleanup: { disposition: 'unavailable', reason: 'cancelled' } } });
        expect(stopped.json().machine.submittedNativeEffect).toBeUndefined();
        const afterStop = await post('admit-policy', { ...current, requestId: 'after-stop' }, cleanup);
        expect(afterStop.statusCode, afterStop.body).toBe(409);
    });

    it('authenticates policy follow-ups after guest retirement without accepting a user Action request', async () => {
        const { homeId, account, controller, controllerKeys, input } = await createManagedComputeFixture('admitted-policy');
        const guestKeys = installationKeyPairFixture();
        const guest = { machineId: 'admitted-policy-guest', installationId: 'admitted-policy-installation' };
        await db.machine.create({ data: { id: guest.machineId, accountId: account.id, metadata: 'ciphertext',
            installationId: guest.installationId, installationMlDsa65PublicKey: Buffer.from(guestKeys.publicKey) } });
        const resource = { contributionRef: input.selection.launch.provider, schemaVersion: 1, value: { id: 'paid-resource' } };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'admitted-policy-created', admittedInput: {}, launch: input.selection.launch,
            allocation: 'bound', resource, enrolledMachineId: guest.machineId,
            retention: { kind: 'unused', afterMs: 10, effect: 'stop' }, wakeOnAcceptedMessage: false } });
        const context = { actorAccountId: account.id, custodianAccountId: account.id, ...guest,
            role: 'manage' as const, encryptionMode: 'e2ee' as const };
        const managedTarget = { homeId, managedId: row.id, expectedRevision: 0, controller };
        const method = `${guest.machineId}:managed.admission.drain.confirm`;
        const decision = { kind: 'idle' as const, since: 100, confirmedAt: 111 };
        const purpose = { kind: 'retention' as const, evidence: { context, method, managedTarget, decision,
            proof: signMachineInstallationProof({ payload: { version: 1, machineId: guest.machineId,
                installationId: guest.installationId, accountId: account.id,
                rpcAdmission: { context, method, managedTarget, managedIdleDecision: decision } }, privateKey: guestKeys.secretKey }) } };
        const admitted = await admitManagedPolicy({ custodianAccountId: account.id, input: {
            homeId, managedId: row.id, expectedIntentRevision: 0, controller, requestId: 'admitted-policy-stop', purpose,
        } });
        await db.machine.update({ where: { id: guest.machineId }, data: { revokedAt: new Date() } });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        let actor = account.id;
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: actor }), { headers: request.headers });
        });
        registerManagedMachineRoutes(app);
        const path = '/v1/machines/managed/controller/current';
        const correlation = { homeId, managedId: row.id, expectedIntentRevision: admitted.machine.intentRevision,
            controller, requestId: admitted.requestId };
        const headersFor = (body: typeof correlation, key = controllerKeys.secretKey, route = path,
            signedPurpose: Parameters<typeof createManagedPolicyProofV1>[0]['purpose'] = purpose) => ({ [MANAGED_POLICY_PROOF_HEADER]:
            encodeManagedPolicyProofV1(createManagedPolicyProofV1({ correlation: body, purpose: signedPurpose, resource,
                custodianAccountId: account.id, path: route, body, privateKey: key })) });
        try {
            const owner = await app.inject({ method: 'POST', url: path, payload: correlation, headers: headersFor(correlation) });
            expect(owner.statusCode, owner.body).toBe(200);
            expect(owner.json()).toMatchObject({ machine: { id: row.id, desired: 'stop' } });
            const mismatchedPurposeResponses = [];
            for (const route of [path, '/v1/machines/managed/controller/submit-intent']) {
                const response = await app.inject({ method: 'POST', url: route, payload: correlation,
                    headers: headersFor(correlation, controllerKeys.secretKey, route, { kind: 'creation-cleanup' }) });
                mismatchedPurposeResponses.push({ status: response.statusCode, body: response.json() });
            }
            const otherRequest = { ...correlation, requestId: 'not-admitted' };
            expect((await app.inject({ method: 'POST', url: path, payload: otherRequest, headers: headersFor(otherRequest) })).statusCode).toBe(409);
            expect((await app.inject({ method: 'POST', url: path, payload: correlation,
                headers: headersFor(correlation, installationKeyPairFixture().secretKey) })).statusCode).toBe(403);
            actor = 'another-account';
            expect((await app.inject({ method: 'POST', url: path, payload: correlation, headers: headersFor(correlation) })).statusCode).toBe(403);
            await expect(admitManagedPolicy({ custodianAccountId: account.id, input: { ...correlation,
                requestId: 'new-policy-stop', purpose } })).rejects.toMatchObject({ code: 'permission_denied' });
            actor = account.id;
            const action = await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id,
                input: { action: 'machines.managed.power.set', requestId: 'user-action-stop', input: {
                    homeId, managedId: row.id, when: 'now', intent: 'stop', expectedRevision: admitted.machine.intentRevision,
                } } });
            const actionCorrelation = { ...correlation, expectedIntentRevision: action.machine.intentRevision,
                requestId: 'user-action-stop' };
            const policyResponses = [];
            for (const route of [path, '/v1/machines/managed/controller/submit-intent']) {
                const response = await app.inject({ method: 'POST', url: route, payload: actionCorrelation,
                    headers: headersFor(actionCorrelation, controllerKeys.secretKey, route) });
                policyResponses.push({ status: response.statusCode, body: response.json() });
            }
            expect(policyResponses).toEqual([
                { status: 409, body: { code: 'request_conflict' } },
                { status: 409, body: { code: 'request_conflict' } },
            ]);
            expect(mismatchedPurposeResponses).toEqual([
                { status: 409, body: { code: 'request_conflict' } },
                { status: 409, body: { code: 'request_conflict' } },
            ]);
        } finally { await app.close(); }
    });

    it.each(['enrollment', 'observation'] as const)('accepts a historical native identity echoed for %s', async followUp => {
        const { homeId, account, controller, manifest, request } = await createManagedComputeFixture(`retained-identity-${followUp}`);
        const created = await admitManagedAcquire(request);
        const correlation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            requestId: request.input.requestId, controller };
        const resource = { contributionRef: { pluginId: manifest.id, localId: 'compute' }, schemaVersion: 1,
            value: { id: 'native-identity' } };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource } });
        const retained = { ...resource, value: { ...resource.value, futureNative: true } };
        await db.managedMachine.update({ where: { id: created.machine.id }, data: { resource: retained } });

        const observation = { observedAt: 10, availability: 'present' as const, power: 'running' as const };
        const apply = (candidate: typeof resource) => followUp === 'enrollment'
            ? inTx(tx => requireManagedEnrollmentInTx(tx, { ...correlation, resource: candidate }, account.id))
            : reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource: candidate }, bootstrapInstalled: true, observation });
        await expect(apply({ ...resource, value: { id: 'other-native-identity' } })).rejects.toMatchObject({ code: 'resource_mismatch' });
        await apply(retained);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({
            resource: retained,
            ...(followUp === 'observation' ? { observation, admittedInput: { bootstrapInstalled: true } } : {}),
        });
    });

    it('refuses one native resource bound to two requester rows', async () => {
        const fixture = await createManagedComputeFixture('requester-native-identity', undefined, true);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const resource = { contributionRef: { pluginId: fixture.manifest.id, localId: 'compute' }, schemaVersion: 1,
            value: { id: 'one-provider-resource' } };
        const bind = async (requestId: string, requesterAccountId: string, nativeId: string) => {
            const request = { ...fixture.request, input: { ...fixture.request.input, requestId } };
            const created = await admitManagedAcquire(request);
            const row = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
            await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: {
                ...(row.admittedInput as Record<string, unknown>), acquisitionMode: 'resource-bound', enrollmentAccountId: requesterAccountId,
            } } });
            const correlation = { homeId: fixture.homeId, managedId: row.id, expectedIntentRevision: 0,
                requestId, controller: fixture.controller };
            await submitManagedAcquire(correlation);
            return reportManagedAcquire({ ...correlation, result: { kind: 'bound' as const,
                resource: { ...resource, value: { id: nativeId } } } });
        };
        const first = await bind('requester-native-first', fixture.account.id, 'one-provider-resource');
        expect(first).toMatchObject({
            machine: { allocation: 'bound' },
        });
        expect(await inTx(async tx => hasManagedRequesterRepositoryCacheInTx(tx,
            await tx.managedMachine.findUniqueOrThrow({ where: { id: first.machine.id } }), fixture.account.id))).toBe(true);
        const opaqueLaunch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Opaque peer', launch: fixture.input.selection.launch } } });
        const preset = await db.managedMachinePreset.create({ data: { homeId: fixture.homeId,
            custodianAccountId: fixture.account.id, name: '', launch: opaqueLaunch } });
        const opaquePeer = await db.managedMachine.create({ data: { homeId: fixture.homeId,
            custodianAccountId: fixture.account.id, controllerMachineId: fixture.controller.machineId,
            controllerInstallationId: fixture.controller.installationId, admittedActionRequestId: 'native-opaque-peer',
            admittedInput: { acquisitionMode: 'resource-bound', enrollmentAccountId: other.id },
            presetId: preset.id, presetRevision: 1, launch: opaqueLaunch, allocation: 'bound', creationState: 'active',
            desired: 'start', desiredWhen: 'now', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        expect(await inTx(async tx => hasManagedRequesterRepositoryCacheInTx(tx,
            await tx.managedMachine.findUniqueOrThrow({ where: { id: first.machine.id } }), fixture.account.id))).toBe(false);
        await db.managedMachine.update({ where: { id: opaquePeer.id }, data: { archivedAt: new Date() } });
        await expect(bind('requester-native-other', other.id, 'one-provider-resource'))
            .rejects.toMatchObject({ code: 'resource_mismatch' });
        const second = await bind('requester-native-distinct', other.id, 'second-provider-resource');
        expect(second).toMatchObject({
            machine: { allocation: 'bound' },
        });
        // A pre-upgrade duplicate cannot acquire cache authority when the new reader first sees it.
        await db.managedMachine.update({ where: { id: second.machine.id }, data: { resource } });
        expect(await inTx(async tx => hasManagedRequesterRepositoryCacheInTx(tx,
            await tx.managedMachine.findUniqueOrThrow({ where: { id: first.machine.id } }), fixture.account.id))).toBe(false);
    });

    it('refuses shared kept execution when a full resource has no declared native identity', async () => {
        const fixture = await createManagedComputeFixture('requester-native-unsupported');
        const created = await admitManagedAcquire(fixture.request);
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: {
            ...(row.admittedInput as Record<string, unknown>), acquisitionMode: 'resource-bound',
            enrollmentAccountId: fixture.account.id, reuseIdle: true,
        } } });
        const correlation = { homeId: fixture.homeId, managedId: row.id, expectedIntentRevision: 0,
            requestId: fixture.request.input.requestId, controller: fixture.controller };
        await submitManagedAcquire(correlation);
        await expect(reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource: {
            contributionRef: { pluginId: fixture.manifest.id, localId: 'compute' }, schemaVersion: 1,
            value: { id: 'unsupported-provider-resource' },
        } } })).rejects.toMatchObject({ code: 'resource_mismatch' });
    });

    it('refuses duplicate committed opaque requester resources and admits unique retained caches', async () => {
        const fixture = await createManagedComputeFixture('opaque-requester-native-identity', undefined, true);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Opaque native identity', launch: fixture.input.selection.launch } } });
        const preset = await db.managedMachinePreset.create({ data: { homeId: fixture.homeId,
            custodianAccountId: fixture.account.id, name: '', launch } });
        const makeRow = async (requestId: string, requesterAccountId: string) => db.managedMachine.create({ data: {
            homeId: fixture.homeId, custodianAccountId: fixture.account.id,
            controllerMachineId: fixture.controller.machineId, controllerInstallationId: fixture.controller.installationId,
            admittedActionRequestId: requestId, admittedInput: { acquisitionMode: 'resource-bound',
                enrollmentAccountId: requesterAccountId, reuseIdle: true }, presetId: preset.id, presetRevision: 1,
            launch, allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const report = async (requestId: string, requesterAccountId: string, commitment?: string) => {
            const row = await makeRow(requestId, requesterAccountId);
            const result = await reportManagedAcquire({ homeId: fixture.homeId, managedId: row.id,
                expectedIntentRevision: 0, requestId, controller: fixture.controller,
                result: { kind: 'bound' as const }, presetContent: launch.content,
                ...(commitment ? { resourceIdentityCommitment: commitment } : {}) });
            return result.machine.id;
        };
        await expect(report('opaque-native-unproven', other.id)).rejects.toMatchObject({ code: 'resource_mismatch' });
        const firstId = await report('opaque-native-first', fixture.account.id, 'A'.repeat(43));
        expect(await db.homeAdministrationEvent.count({ where: { action: 'machine.infrastructure_action', targetId: firstId } })).toBe(1);
        const rejected = await makeRow('opaque-native-rejected', other.id);
        expect(await reportManagedAcquire({ homeId: fixture.homeId, managedId: rejected.id,
            expectedIntentRevision: 0, requestId: 'opaque-native-rejected', controller: fixture.controller,
            result: { kind: 'rejected', code: 'native_refused' }, presetContent: launch.content }))
            .toMatchObject({ machine: { allocation: 'confirmed-absent' } });
        expect(await db.homeAdministrationEvent.count({ where: { action: 'machine.infrastructure_action', targetId: rejected.id } })).toBe(0);
        await expect(report('opaque-native-duplicate', other.id, 'A'.repeat(43)))
            .rejects.toMatchObject({ code: 'resource_mismatch' });
        expect(await inTx(async tx => hasManagedRequesterRepositoryCacheInTx(tx,
            await tx.managedMachine.findUniqueOrThrow({ where: { id: firstId } }), fixture.account.id))).toBe(true);
        const secondId = await report('opaque-native-distinct', other.id, 'B'.repeat(43));
        expect(secondId).not.toBe(firstId);
        expect(await inTx(async tx => hasManagedRequesterRepositoryCacheInTx(tx,
            await tx.managedMachine.findUniqueOrThrow({ where: { id: secondId } }), other.id))).toBe(true);
        await expect(reportManagedAcquire({ homeId: fixture.homeId, managedId: firstId, expectedIntentRevision: 0,
            requestId: 'opaque-native-first', controller: fixture.controller,
            result: { kind: 'bound' }, presetContent: launch.content }))
            .rejects.toMatchObject({ code: 'resource_mismatch' });
        const legacy = await makeRow('opaque-native-legacy', other.id);
        await db.managedMachine.update({ where: { id: legacy.id }, data: { allocation: 'bound' } });
        const legacySession = await db.session.create({ data: { accountId: other.id, tag: 'opaque-native-legacy-session',
            metadata: '{}', managedCreationId: legacy.id } });
        expect(await inTx(tx => admitsManagedTargetInTx(tx, legacy, { requesterAccountId: other.id,
            committedSessionId: legacySession.id }))).toBe(false);
        expect(await inTx(async tx => hasManagedRequesterRepositoryCacheInTx(tx,
            await tx.managedMachine.findUniqueOrThrow({ where: { id: legacy.id } }), other.id))).toBe(false);
        expect(await inTx(async tx => hasManagedRequesterRepositoryCacheInTx(tx,
            await tx.managedMachine.findUniqueOrThrow({ where: { id: secondId } }), other.id))).toBe(false);
        await db.managedMachine.updateMany({ where: { id: { in: [firstId, secondId] } }, data: { archivedAt: new Date() } });
        await reportManagedAcquire({ homeId: fixture.homeId, managedId: legacy.id, expectedIntentRevision: 0,
            requestId: 'opaque-native-legacy', controller: fixture.controller,
            result: { kind: 'bound' }, presetContent: launch.content, resourceIdentityCommitment: 'C'.repeat(43) });
        expect(await inTx(async tx => admitsManagedTargetInTx(tx,
            await tx.managedMachine.findUniqueOrThrow({ where: { id: legacy.id } }),
            { requesterAccountId: other.id, committedSessionId: legacySession.id }))).toBe(true);
    });

    it('retains the admitted finite-only capability when the current provisioner becomes non-finite', async () => {
        const { homeId, account, controller, manifest, declaration, input, request } = await createManagedComputeFixture('finite-authority');
        const finiteManifest = PluginManifestV2Schema.parse({ ...manifest, contributes: { ...manifest.contributes,
            machineProvisioners: manifest.contributes.machineProvisioners!.map(provider => ({ ...provider,
                retention: { ...provider.retention, finiteOnly: true } })) } });
        const finiteDeclaration = createReleaseLessDeclarationV1(finiteManifest);
        const publishDeclaration = async (value: typeof declaration) => {
            await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } },
                data: { releaseLessDeclaration: value } });
            await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id, pluginId: manifest.id },
                data: { archiveDigestSha256: value.manifestDigestSha256 } });
        };
        await publishDeclaration(finiteDeclaration);
        const retention = { kind: 'unused' as const, afterMs: 17, effect: 'stop' as const };
        const created = await admitManagedAcquire({ ...request, input: { ...request.input,
            input: { ...input, selection: { ...input.selection, retention } } } });
        const correlation = { homeId, controller, managedId: created.machine.id,
            requestId: request.input.requestId, expectedIntentRevision: 0 };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound', resource: {
            contributionRef: input.selection.launch.provider, schemaVersion: 1, value: { id: 'native-finite' },
        } } });
        await publishDeclaration(declaration);
        await expect(admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id,
            input: { action: 'machines.managed.retention.update', requestId: 'invalid-finite-keep', input: {
                homeId, managedId: created.machine.id, expectedIntentRevision: 0,
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            } } })).rejects.toMatchObject({ code: 'provider_unavailable' });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({
            intentRevision: 0, retention, wakeOnAcceptedMessage: false,
        });
    });

    it("creates one durable reviewed allocation and projects a zero idle delay", async () => {
        const idleDelay = 0;
        const { homeId, account, controller, controllerKeys, manifest, declaration, input, request, launch, native } = await createManagedComputeFixture('first', { location: 'cloud', stoppedBilling: 'billed' });
        const created = await admitManagedAcquire(request);
        expect(created).toMatchObject({ replayed: false, machine: { allocation: "unsubmitted", custodianAccountId: account.id } });
        expect(await admitManagedAcquire(request)).toMatchObject({ replayed: true, machine: { id: created.machine.id } });
        const retained = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        expect(retained.admittedInput).toMatchObject({ computeInput: input, continuation: { requestEnvelopeDigest: request.requestEnvelopeDigest },
            enrollmentAccountId: account.id, requestEnvelopeDigest: request.requestEnvelopeDigest,
            // Home pins the guest CLI it will serve at admission (4902f15c22d).
            guestCli: expect.objectContaining({ source: 'home-payload' }) });
        expect(await db.managedMachine.count({ where: { admittedActionRequestId: "managed-first-request" } })).toBe(1);
        await expect(admitManagedAcquire({ ...request, requestEnvelopeDigest: "verified-changed-private-continuation" })).rejects.toMatchObject({ code: "request_conflict" });
        const correlation = { homeId, managedId: created.machine.id, expectedIntentRevision: 0, requestId: request.input.requestId, controller };
        await submitManagedAcquire(correlation);
        const resource = { contributionRef: { pluginId: manifest.id, localId: "compute" }, schemaVersion: 1, value: { id: "native-first" } };
        // A retained generic handle is readable, but a new provider claim must
        // have a declared reconciliation contract before becoming durable.
        await expect(reportManagedAcquire({ ...correlation, result: { kind: "pending", nativeOperationRef: {
            contributionRef: resource.contributionRef, schemaVersion: 1, value: { request: "undeclared-native-request" },
        } } })).rejects.toMatchObject({ code: "provider_unavailable" });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({ allocation: "may-exist", nativeOperationRef: null });
        const retainedPending = { contributionRef: resource.contributionRef, schemaVersion: 1, value: { request: "retained-native-request", legacyField: "manual recovery evidence" } };
        await db.managedMachine.update({ where: { id: created.machine.id }, data: { nativeOperationRef: retainedPending } });
        expect(await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: created.machine.id } })).toMatchObject({ allocation: "may-exist", nativeOperationRef: retainedPending });
        await expect(reportManagedAcquire({ ...correlation, result: { kind: "bound", resource: { ...resource, value: { id: "native-first", undeclared: true } } } })).rejects.toMatchObject({ code: "resource_mismatch" });
        expect(await reportManagedAcquire({ ...correlation, result: { kind: "bound", resource } })).toMatchObject({ machine: { allocation: "bound", resource } });
        await db.managedMachine.update({ where: { id: created.machine.id }, data: { launch: { ...input.selection.launch, futureEnvelope: true, choices: { image: "linux", futureChoice: true } }, resource: { ...resource, value: { id: "native-first", futureNative: true } } } });
        const projected = await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: created.machine.id } });
        expect(projected).toMatchObject({ launch: input.selection.launch, resource });
        expect(projected.launch).toEqual({ ...input.selection.launch, choices: { ...input.selection.launch.choices, futureChoice: true } });
        const control = { actorAccountId: account.id, custodianAccountId: account.id };
        const policyEdit = { action: 'machines.managed.retention.update' as const, requestId: 'invalid-destructive-wake', input: {
            homeId, managedId: created.machine.id, expectedIntentRevision: 0,
            retention: { kind: 'unused' as const, afterMs: 17, effect: 'delete' as const }, wakeOnAcceptedMessage: true,
        } };
        await expect(admitManagedControl({ ...control, input: policyEdit })).rejects.toMatchObject({ code: 'provider_unavailable' });
        const stopped = await admitManagedControl({ ...control, input: { action: 'machines.managed.power.set', requestId: 'stop-request', input: { homeId, managedId: created.machine.id, when: 'after-idle', intent: 'stop', afterMs: idleDelay } } });
        expect(stopped.machine).toMatchObject({ id: created.machine.id, intentRevision: 1, desired: 'stop', desiredWhen: 'after-idle', desiredAfterMs: idleDelay, resource });
        expect(stopped.machine.observation?.power).not.toBe('stopped');
        const stoppedCorrelation = { ...correlation, expectedIntentRevision: 1, requestId: 'stop-request' };
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({
            desiredAfterMs: idleDelay,
            admittedActionRequestId: request.input.requestId,
            admittedInput: { computeInput: input, continuation: { requestEnvelopeDigest: request.requestEnvelopeDigest },
                currentAdmission: { kind: 'control', request: { action: 'machines.managed.power.set', requestId: 'stop-request' } } },
        });
        expect(await submitManagedIntent(stoppedCorrelation)).toMatchObject({ submitted: true });
        expect(await submitManagedIntent(stoppedCorrelation)).toMatchObject({ submitted: false });
        const edited = await admitManagedControl({ ...control, input: { action: 'machines.managed.retention.update', requestId: 'policy-request', input: { homeId, managedId: created.machine.id, expectedIntentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } } });
        expect(edited.machine).toMatchObject({ intentRevision: 2, retention: { kind: 'until-delete' }, resource });
        expect(await reportManagedIntent({ ...stoppedCorrelation, result: { kind: 'unknown' } })).toMatchObject({ machine: { intentRevision: 2, retention: { kind: 'until-delete' }, resource } });
        const local = await createManagedComputeFixture('local-first');
        const localCreated = await admitManagedAcquire(local.request);
        const localCorrelation = { homeId, managedId: localCreated.machine.id, controller: local.controller,
            expectedIntentRevision: 0, requestId: local.request.input.requestId };
        await submitManagedAcquire(localCorrelation);
        await reportManagedAcquire({ ...localCorrelation, result: { kind: 'bound',
            resource: { ...resource, value: { id: 'native-local-first' } } } });
        await expect(admitManagedControl({ actorAccountId: local.account.id, custodianAccountId: local.account.id,
            input: { action: 'machines.managed.controller.update', requestId: 'local-move', input: { homeId,
                managedId: localCreated.machine.id, expectedIntentRevision: 0, controller: local.controller,
                reviewedPendingEffects: true } } })).rejects.toMatchObject({ code: 'controller_unavailable' });
        const cloud = PluginManifestV2Schema.parse({ ...manifest, contributes: { ...manifest.contributes,
            machineProvisioners: manifest.contributes.machineProvisioners!.map(provider => ({ ...provider, billing: { location: 'cloud', stoppedBilling: 'billed' } })) } });
        const cloudDeclaration = createReleaseLessDeclarationV1(cloud);
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } }, data: { releaseLessDeclaration: cloudDeclaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id, pluginId: manifest.id }, data: { archiveDigestSha256: cloudDeclaration.manifestDigestSha256 } });
        const destination = { machineId: 'managed-cloud-destination', installationId: 'cloud-destination-installation' };
        await db.machine.create({ data: { id: destination.machineId, accountId: account.id, metadata: 'ciphertext', installationId: destination.installationId, pluginMaterializationRevision: BigInt(1) } });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId, machineId: destination.machineId, materializationId: destination.installationId, pluginId: cloud.id, version: cloud.version, sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: cloudDeclaration.manifestDigestSha256, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        await db.machine.update({ where: { id: controller.machineId }, data: { active: false } });
        const moveRequest = { action: 'machines.managed.controller.update' as const, requestId: 'move-request', input: {
            homeId, managedId: created.machine.id, expectedIntentRevision: 2, controller: destination, reviewedPendingEffects: true as const,
        } };
        const moveApp = fastify().withTypeProvider<ZodTypeProvider>();
        moveApp.setValidatorCompiler(validatorCompiler); moveApp.setSerializerCompiler(serializerCompiler);
        let moveExecutor = destination.machineId;
        // Only installed execution authentication is substituted; the route,
        // destination custody, declaration, launch and row CAS stay real.
        moveApp.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: account.id,
                externalActionExecutionAuthorized: true, externalActionExecutionMachineId: moveExecutor,
                externalActionEffectActionId: moveRequest.action, externalActionExecutionRequestId: moveRequest.requestId,
                externalActionExecutionCustodianAccountId: account.id,
            }), { headers: request.headers, params: request.params, query: request.query });
        });
        registerManagedMachineRoutes(moveApp);
        onTestFinished(() => moveApp.close());
        // Retained future choices remain readable, but a new controller's
        // fresh launch review uses its current declared schema.
        const invalidMove = await moveApp.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload: moveRequest });
        expect(invalidMove.statusCode, invalidMove.body).toBe(409);
        expect(invalidMove.json()).toEqual({ code: 'invalid_request' });
        await db.managedMachine.update({ where: { id: created.machine.id }, data: { launch: input.selection.launch } });
        const moveResponse = await moveApp.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload: moveRequest });
        expect(moveResponse.statusCode, moveResponse.body).toBe(200);
        const moved = moveResponse.json<Awaited<ReturnType<typeof admitManagedControl>>>();
        expect(moved.machine).toMatchObject({ intentRevision: 3, controller: destination, resource, submittedNativeEffect: { requestId: 'stop-request', intent: 'stop', controller } });
        moveExecutor = controller.machineId;
        const oldExecutorReplay = await moveApp.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload: moveRequest });
        expect(oldExecutorReplay.statusCode).toBe(403);
        expect(oldExecutorReplay.json()).toMatchObject({ code: 'permission_denied' });
        await expect(submitManagedIntent(stoppedCorrelation)).rejects.toMatchObject({ code: 'controller_retired' });
        expect(await submitManagedIntent({ ...stoppedCorrelation, controller: destination, expectedIntentRevision: 3, requestId: 'move-request' })).toMatchObject({ submitted: false });
        expect(await reportManagedIntent({ ...stoppedCorrelation, result: { kind: 'confirmed' } })).toMatchObject({ machine: { controller: destination, submittedNativeEffect: { requestId: 'stop-request' } } });
        expect(await reportManagedIntent({ ...stoppedCorrelation, result: { kind: 'confirmed' }, observation: { observedAt: 100, availability: 'present', power: 'stopped' } })).toMatchObject({ machine: { intentRevision: 3, controller: destination, observation: { power: 'stopped' } } });
        const settledRow = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        expect(settledRow).toMatchObject({ admittedActionRequestId: request.input.requestId, cleanup: null,
            admittedInput: { computeInput: input, continuation: { requestEnvelopeDigest: request.requestEnvelopeDigest },
                currentAdmission: { kind: 'control', request: { requestId: 'move-request' } } } });
        expect(settledRow.admittedInput).not.toHaveProperty('submittedEffect');
        const archived = await admitManagedControl({ ...control, input: { action: 'machines.managed.retire', requestId: 'retire-request', input: { homeId, managedId: created.machine.id, expectedIntentRevision: 3, manualResponsibility: true } } });
        expect(archived.machine).toMatchObject({ intentRevision: 4, allocation: 'bound', resource, archivedAt: expect.any(Number), cleanup: { disposition: 'unavailable', reason: 'manual_responsibility' } });
        expect((await listManagedMachines({ actorAccountId: account.id, input: { homeId, archived: true } })).machines).toEqual(expect.arrayContaining([expect.objectContaining({ id: created.machine.id })]));

        // Native control must not turn an original purchase replay into another
        // unsubmitted allocation by replacing its creation correlation.
        expect(await admitManagedAcquire(request)).toMatchObject({ replayed: true, machine: { id: created.machine.id } });
        expect(await db.managedMachine.count({ where: { custodianAccountId: account.id } })).toBe(1);

        // A provider may return an identity after the user accepts manual
        // retirement of a submitted purchase. Keep that exact paid identity for
        // recovery; retirement must never make it unreportable or buy again.
        const lateRequest = { ...request, input: { ...request.input, requestId: 'managed-retiring-purchase' } };
        const purchasing = await admitManagedAcquire(lateRequest);
        const lateCorrelation = { ...correlation, managedId: purchasing.machine.id, requestId: lateRequest.input.requestId };
        expect(await submitManagedAcquire(lateCorrelation)).toMatchObject({ submitted: true });
        await admitManagedControl({ ...control, input: { action: 'machines.managed.retire', requestId: 'retire-purchasing-request', input: {
            homeId, managedId: purchasing.machine.id, expectedIntentRevision: 0, manualResponsibility: true,
        } } });
        const lateResource = { ...resource, value: { id: 'paid-native-after-retirement' } };
        expect(await reportManagedAcquire({ ...lateCorrelation, result: { kind: 'bound', resource: lateResource } })).toMatchObject({
            machine: { id: purchasing.machine.id, allocation: 'bound', resource: lateResource, archivedAt: expect.any(Number) },
        });
        await expect(inTx(tx => requireManagedEnrollmentInTx(tx, { ...lateCorrelation, resource: lateResource }, account.id))).rejects.toMatchObject({ code: 'enrollment_retired' });
        expect(await db.managedMachine.count({ where: { custodianAccountId: account.id } })).toBe(2);

        // The accepted input keeps its immutable identity while current
        // controller custody and policy revisions change around that input.
        const moveGuest = { machineId: 'managed-pending-move-guest', installationId: 'managed-pending-move-installation' };
        await db.machine.create({ data: { id: moveGuest.machineId, accountId: account.id, metadata: 'ciphertext',
            installationId: moveGuest.installationId, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        const moveSession = await db.session.create({ data: { accountId: account.id, tag: 'managed-pending-move', metadata: 'ciphertext' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: moveGuest.machineId, sessionId: moveSession.id, data: 'encrypted' } });
        const moveInput = { ...input, selection: { ...input.selection, wakeOnAcceptedMessage: true } };
        const moveAcquire = await admitManagedAcquire({ ...request, input: { input: moveInput, requestId: 'managed-pending-move-purchase', continuationPresent: false } });
        const moveCorrelation = { ...correlation, managedId: moveAcquire.machine.id, requestId: 'managed-pending-move-purchase' };
        await submitManagedAcquire(moveCorrelation);
        const devcontainerObservation = { nativeResourceId: 'managed-pending-move-native', user: 'custom-user',
            workspaceFolder: '/work/custom', storage: { kind: 'bind' as const, hostPath: '/host/project', childPath: '/work/custom' } };
        const moveResource = { ...resource, value: { id: 'managed-pending-move-native' }, devcontainerObservation };
        await reportManagedAcquire({ ...moveCorrelation, result: { kind: 'bound', resource: moveResource },
            observation: { observedAt: 300, availability: 'present', power: 'stopped', storage: 'retained' } });
        await expect(inTx(tx => linkManagedEnrollmentInTx(tx, { ...moveCorrelation, resource: moveResource }, account.id,
            controller.machineId))).rejects.toMatchObject({ code: 'resource_mismatch' });
        const clonedController = await db.machine.create({ data: { id: 'managed-controller-cloned-installation', accountId: account.id,
            metadata: 'ciphertext', installationId: controller.installationId } });
        await expect(inTx(tx => linkManagedEnrollmentInTx(tx, { ...moveCorrelation, resource: moveResource }, account.id,
            clonedController.id))).rejects.toMatchObject({ code: 'resource_mismatch' });
        const pendingRecipient = await db.account.create({ data: { publicKey: 'managed-child-key-pending-recipient' } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: moveGuest.machineId, accountId: pendingRecipient.id,
            createdByAccountId: account.id, accessLevel: 'view' } });
        expect(await inTx(tx => resolveMachineAccessInTx(tx, { machineId: moveGuest.machineId,
            actorAccountId: pendingRecipient.id }))).toMatchObject({ accessState: 'key_pending' });
        const childPublications: Array<{ room: string | string[]; payload: unknown }> = [];
        // Only the Socket.IO room transport is replaced; the transaction, current
        // row projection, cursors, recipient decisions and EventRouter stay real.
        eventRouter.setIo({ to: room => ({ emit: (event, payload) => { if (event === 'update') childPublications.push({ room, payload }); },
            disconnectSockets: () => undefined }) });
        onTestFinished(() => eventRouter.clearIo());
        await inTx(tx => linkManagedEnrollmentInTx(tx, { ...moveCorrelation, resource: moveResource }, account.id, moveGuest.machineId));
        expect(await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: moveAcquire.machine.id } })).toMatchObject({
            enrolledMachineId: moveGuest.machineId, devcontainerChild: {
                relation: { managedMachineId: moveAcquire.machine.id, managedMachineKind: 'devcontainer', parentMachineId: controller.machineId },
                observation: devcontainerObservation,
            },
        });
        const publishedChild = await inTx(tx => readMachineDevcontainerChildInTx(tx, moveGuest.machineId));
        expect(publishedChild).toEqual({ relation: { managedMachineId: moveAcquire.machine.id,
            managedMachineKind: 'devcontainer', parentMachineId: controller.machineId }, observation: devcontainerObservation });
        expect(await inTx(tx => readMachineDevcontainerChildInTx(tx, controller.machineId))).toBeNull();
        const fleetChildren = await inTx(tx => readMachineDevcontainerChildrenInTx(tx, [moveGuest.machineId, controller.machineId, 'absent-machine']));
        expect(fleetChildren.get(moveGuest.machineId)).toEqual(publishedChild);
        expect(fleetChildren.get(controller.machineId) ?? null).toBeNull();
        expect(fleetChildren.get('absent-machine') ?? null).toBeNull();
        const readChildPublications = (accountId?: string) => childPublications.flatMap(value => {
            if (accountId && ![value.room].flat().includes(`user-scoped:${accountId}`)) return [];
            const parsed = UpdateContainerSchema.safeParse(value.payload);
            return parsed.success ? [parsed.data.body] : [];
        });
        expect(readChildPublications()).toEqual(expect.arrayContaining([expect.objectContaining({
            t: 'update-machine', machineId: moveGuest.machineId, devcontainerChild: publishedChild,
        })]));
        expect(readChildPublications(pendingRecipient.id)).toEqual(expect.arrayContaining([expect.objectContaining({
            t: 'update-machine', machineId: moveGuest.machineId, devcontainerChild: null,
        })]));
        expect(readChildPublications(pendingRecipient.id).some(body => body.t === 'update-machine'
            && body.devcontainerChild !== null && body.devcontainerChild !== undefined)).toBe(false);
        expect((await db.machine.findUniqueOrThrow({ where: { id: moveGuest.machineId } })).metadata).toBe('ciphertext');
        const movedPending = await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id, sourceMachineId: controller.machineId,
            targetMachineId: moveGuest.machineId, sessionId: moveSession.id, localId: 'managed-pending-move-input',
            content: { t: 'encrypted', c: 'accepted-before-controller-move' }, requestedAction: { v: 1, kind: 'send_now' },
        });
        expect(movedPending, JSON.stringify(movedPending)).toMatchObject({ status: 'accepted' });
        const moveOrigin = ManagedWakeTargetV1Schema.parse((await db.session.findUniqueOrThrow({ where: { id: moveSession.id } })).pendingActivationManagedTarget);
        const census = (currentController: typeof controller) => readManagedWakeTargets({ actorAccountId: account.id,
            request: { homeId, controller: currentController } });
        expect(await census(controller)).toMatchObject({ targets: [moveOrigin] });
        await admitManagedControl({ ...control, input: { action: 'machines.managed.controller.update', requestId: 'managed-pending-move-control',
            input: { homeId, managedId: moveAcquire.machine.id, expectedIntentRevision: 0, controller: destination, reviewedPendingEffects: true } } });
        expect(await census(controller)).toEqual({ targets: [] });
        const movedTarget = { ...moveOrigin, controller: destination, expectedIntentRevision: 1 };
        expect(await census(destination)).toEqual({ targets: [movedTarget] });
        expect(await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: moveAcquire.machine.id } })).toMatchObject({ resource: moveResource, controller: destination });
        await admitManagedPolicy({ custodianAccountId: account.id, input: { homeId, managedId: moveAcquire.machine.id,
            expectedIntentRevision: 1, requestId: 'managed-pending-move-wake', controller: destination,
            purpose: { kind: 'accepted-input-start', target: movedTarget } } });
        expect(await census(destination)).toEqual({ targets: [{ ...movedTarget, expectedIntentRevision: 2 }] });
        await admitManagedControl({ ...control, input: { action: 'machines.managed.retention.update', requestId: 'managed-pending-move-wake-off',
            input: { homeId, managedId: moveAcquire.machine.id, expectedIntentRevision: 2, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } } });
        expect(await census(destination)).toEqual({ targets: [] });
        await admitManagedControl({ ...control, input: { action: 'machines.managed.retention.update', requestId: 'managed-pending-move-wake-on',
            input: { homeId, managedId: moveAcquire.machine.id, expectedIntentRevision: 3, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true } } });
        expect(await census(destination)).toEqual({ targets: [{ ...movedTarget, expectedIntentRevision: 4 }] });
        await db.machine.update({ where: { id: moveGuest.machineId }, data: { revokedAt: new Date() } });
        expect(await census(destination)).toEqual({ targets: [] });
        await db.machine.update({ where: { id: moveGuest.machineId }, data: { revokedAt: null } });
        expect(await census(destination)).toEqual({ targets: [{ ...movedTarget, expectedIntentRevision: 4 }] });
        await expect(deletePendingMessage({ actorUserId: account.id, sessionId: moveSession.id,
            localId: 'managed-pending-move-input', withdraw: true,
            authentication: createPresentUserSessionAccessAuthentication() })).resolves.toMatchObject({ ok: true, outcome: 'removed' });
        expect(await census(destination)).toEqual({ targets: [] });

        const guestKeys = installationKeyPairFixture();
        const guest = { machineId: 'policy-guest', installationId: 'policy-guest-installation' };
        await db.machine.create({ data: { id: guest.machineId, accountId: account.id, metadata: 'ciphertext', installationId: guest.installationId, installationMlDsa65PublicKey: Buffer.from(guestKeys.publicKey) } });
        const policyRow = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'policy-created', admittedInput: {}, launch: input.selection.launch,
            allocation: 'bound', resource, enrolledMachineId: guest.machineId,
            retention: { kind: 'unused', afterMs: 17.5, effect: 'stop' }, wakeOnAcceptedMessage: true } });
        const context = { actorAccountId: account.id, custodianAccountId: account.id, ...guest, role: 'manage' as const, encryptionMode: account.encryptionMode === 'plain' ? 'plain' as const : 'e2ee' as const };
        const managedTarget = { homeId, managedId: policyRow.id, expectedRevision: 0, controller };
        const method = `${guest.machineId}:managed.admission.drain.confirm`;
        const decision = { kind: 'idle' as const, since: 100, confirmedAt: 118 };
        const evidence: ManagedCommittedIdleEvidenceV1 = { context, method, managedTarget, decision,
            proof: signMachineInstallationProof({ payload: { version: 1, machineId: guest.machineId,
                installationId: guest.installationId, accountId: account.id,
                rpcAdmission: { context, method, managedTarget, managedIdleDecision: decision } }, privateKey: guestKeys.secretKey }) };
        const policyInput = { homeId, managedId: policyRow.id, expectedIntentRevision: 0, requestId: 'policy-fire', controller,
            purpose: { kind: 'retention' as const, evidence } };
        await expect(admitManagedPolicy({ custodianAccountId: account.id, input: { ...policyInput, purpose: { kind: 'retention', evidence: { ...evidence, decision: { ...decision, since: 0 } } } } })).rejects.toMatchObject({ code: 'permission_denied' });
        expect(await admitManagedPolicy({ custodianAccountId: account.id, input: policyInput })).toMatchObject({
            machine: { id: policyRow.id, intentRevision: 1, desired: 'stop', desiredWhen: 'now', resource }, replayed: false,
        });
        expect(await admitManagedPolicy({ custodianAccountId: account.id, input: policyInput })).toMatchObject({ replayed: true });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: policyRow.id } })).toMatchObject({
            admittedActionRequestId: 'policy-created', admittedInput: { currentAdmission: { kind: 'policy', request: policyInput } },
        });
        // A provisioner that parks only with Suspend keeps its data: the unused-Stop policy is carried out as Suspend, never Delete.
        const suspendOnlyManifest = PluginManifestV2Schema.parse({ ...manifest, contributes: { ...manifest.contributes,
            machineProvisioners: manifest.contributes.machineProvisioners!.map(provider => ({ ...provider,
                retention: { ...provider.retention, supportedIntents: ['start', 'suspend', 'resume', 'delete'] } })) } });
        const suspendOnlyDeclaration = createReleaseLessDeclarationV1(suspendOnlyManifest);
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } }, data: { releaseLessDeclaration: suspendOnlyDeclaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id, pluginId: manifest.id }, data: { archiveDigestSha256: suspendOnlyDeclaration.manifestDigestSha256 } });
        const suspendGuestKeys = installationKeyPairFixture();
        const suspendGuest = { machineId: 'policy-suspend-guest', installationId: 'policy-suspend-guest-installation' };
        await db.machine.create({ data: { id: suspendGuest.machineId, accountId: account.id, metadata: 'ciphertext', installationId: suspendGuest.installationId, installationMlDsa65PublicKey: Buffer.from(suspendGuestKeys.publicKey) } });
        const suspendRow = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'policy-suspend-created', admittedInput: {}, launch: input.selection.launch,
            allocation: 'bound', resource, enrolledMachineId: suspendGuest.machineId,
            retention: { kind: 'unused', afterMs: 17.5, effect: 'stop' }, wakeOnAcceptedMessage: true } });
        const suspendContext = { ...context, ...suspendGuest };
        const suspendTarget = { ...managedTarget, managedId: suspendRow.id };
        const suspendMethod = `${suspendGuest.machineId}:managed.admission.drain.confirm`;
        const suspendEvidence: ManagedCommittedIdleEvidenceV1 = { context: suspendContext, method: suspendMethod, managedTarget: suspendTarget, decision,
            proof: signMachineInstallationProof({ payload: { version: 1, machineId: suspendGuest.machineId,
                installationId: suspendGuest.installationId, accountId: account.id,
                rpcAdmission: { context: suspendContext, method: suspendMethod, managedTarget: suspendTarget, managedIdleDecision: decision } }, privateKey: suspendGuestKeys.secretKey }) };
        expect(await admitManagedPolicy({ custodianAccountId: account.id, input: { homeId, managedId: suspendRow.id, expectedIntentRevision: 0,
            requestId: 'policy-suspend-fire', controller, purpose: { kind: 'retention', evidence: suspendEvidence } } })).toMatchObject({
            machine: { id: suspendRow.id, desired: 'suspend', desiredWhen: 'now', retention: { kind: 'unused', effect: 'stop' }, wakeOnAcceptedMessage: true }, replayed: false,
        });
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } }, data: { releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id, pluginId: manifest.id }, data: { archiveDigestSha256: declaration.manifestDigestSha256 } });
        await db.machine.update({ where: { id: guest.machineId }, data: { operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'managed-resume-accepted-input', metadata: 'ciphertext' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: guest.machineId, sessionId: session.id, data: 'encrypted' } });
        await db.managedMachine.update({ where: { id: policyRow.id }, data: { retention: { kind: 'until-delete' }, observation: { observedAt: 200, availability: 'present', power: 'suspended' } } });
        await expect(enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id, sourceMachineId: controller.machineId,
            targetMachineId: guest.machineId, sessionId: session.id, localId: 'resume-input', content: { t: 'encrypted', c: 'private-input' },
            requestedAction: { v: 1, kind: 'send_now' } })).resolves.toMatchObject({ status: 'accepted' });
        const acceptedSession = await db.session.findUniqueOrThrow({ where: { id: session.id } });
        const target = ManagedWakeTargetV1Schema.parse(acceptedSession.pendingActivationManagedTarget);
        const wakePurpose = { kind: 'accepted-input-start' as const, target };
        const resumeInput = { ...policyInput, expectedIntentRevision: 1, requestId: 'resume-policy', purpose: wakePurpose };
        expect(await admitManagedPolicy({ custodianAccountId: account.id, input: resumeInput })).toMatchObject({
            machine: { intentRevision: 2, desired: 'resume', resource }, requestId: 'resume-policy', replayed: false,
        });
        expect(await admitManagedPolicy({ custodianAccountId: account.id, input: { ...resumeInput, expectedIntentRevision: 2, requestId: 'duplicate-resume-policy' } })).toMatchObject({
            machine: { intentRevision: 2, desired: 'resume' }, requestId: 'resume-policy', replayed: true,
        });
        await expect(deletePendingMessage({ actorUserId: account.id, sessionId: session.id, localId: 'resume-input', withdraw: true,
            authentication: createPresentUserSessionAccessAuthentication() })).resolves.toMatchObject({ ok: true, outcome: 'removed' });
        const currentResume = await db.managedMachine.findUniqueOrThrow({ where: { id: policyRow.id } });
        await expect(inTx(tx => requireManagedPolicyPurposeInTx(tx, currentResume, wakePurpose))).rejects.toMatchObject({ code: 'admission_unavailable' });

        const nativeOperation = defineProtocolObject({ request: defineProtocolString({ minLength: 1 }), region: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' });
        const reconciliation = defineMachineProvisionerReconciliationSchemas({ launch, resource: native, nativeOperation });
        const reconcilingManifest = PluginManifestV2Schema.parse({ ...cloud, contributes: { ...cloud.contributes,
            machineProvisioners: cloud.contributes.machineProvisioners!.map(provider => ({ ...provider, reconciliation: { action: 'reconcile', nativeOperationSchema: nativeOperation.jsonSchema } })),
            actions: [...cloud.contributes.actions!.map(action => action.id === 'acquire' ? { ...action, resultSchema: reconciliation.result.jsonSchema }
                : action.id === 'destroy' ? { ...action, inputSchema: reconciliation.destroyInput.jsonSchema } : action),
                { id: 'reconcile', title: 'Reconcile', inputSchema: reconciliation.input.jsonSchema, resultSchema: reconciliation.result.jsonSchema,
                    execution: { target: 'daemon' }, surfaces: ['plugin'], scopes: ['global'], dangerLevel: 'safe' }],
        } });
        const reconcilingDeclaration = createReleaseLessDeclarationV1(reconcilingManifest);
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: account.id, pluginId: manifest.id } }, data: { releaseLessDeclaration: reconcilingDeclaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id, pluginId: manifest.id }, data: { archiveDigestSha256: reconcilingDeclaration.manifestDigestSha256 } });
        const pendingRequest = { ...request, input: { ...request.input, requestId: 'managed-declared-pending' } };
        const pending = await admitManagedAcquire(pendingRequest);
        const pendingCorrelation = { ...correlation, managedId: pending.machine.id, requestId: pendingRequest.input.requestId };
        await submitManagedAcquire(pendingCorrelation);
        const nativeOperationRef = { contributionRef: resource.contributionRef, schemaVersion: 1, value: { request: 'submitted-request', region: 'reviewed-region' } };
        for (const { cancellation, retainsIdentity } of [
            { cancellation: false, retainsIdentity: true }, { cancellation: true, retainsIdentity: true },
            { cancellation: false, retainsIdentity: false },
        ]) {
            const cleanupRequest = { ...request, input: { ...request.input, requestId: `partial-cleanup-${cancellation}-${retainsIdentity}` } };
            const partial = await admitManagedAcquire(cleanupRequest);
            const original = { ...correlation, managedId: partial.machine.id, requestId: cleanupRequest.input.requestId };
            await submitManagedAcquire(original);
            if (retainsIdentity) await reportManagedAcquire({ ...original, result: { kind: 'pending', nativeOperationRef } });
            const cleanup = cancellation
                ? await cancelManagedCreation({ actorAccountId: account.id, input: { homeId, managedId: partial.machine.id, expectedIntentRevision: 0 } })
                : await admitManagedControl({ ...control, input: { action: 'machines.managed.delete', requestId: 'delete-partial', input: {
                    homeId, managedId: partial.machine.id, when: 'now', expectedRevision: 0, intent: 'delete', reviewedDependencies: true,
                } } });
            expect(cleanup.machine).toMatchObject({ allocation: 'may-exist', desired: 'delete',
                ...(retainsIdentity ? { nativeOperationRef } : {}) });
            expect(cleanup.machine.resource).toBeUndefined();
            const cleanupCorrelation = { ...original, expectedIntentRevision: 1,
                requestId: cancellation ? original.requestId : 'delete-partial' };
            let admittedCleanup: Awaited<ReturnType<typeof admitManagedPolicy>> | undefined;
            if (cancellation) {
                const policyInput = { ...cleanupCorrelation, requestId: 'cancel-partial-policy', purpose: { kind: 'creation-cleanup' as const } };
                const app = fastify().withTypeProvider<ZodTypeProvider>();
                app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
                // HTTP login is the boundary; retained native-target and installation proof checks are real.
                app.decorate('authenticate', async (request: FastifyRequest) => {
                    Object.assign(request, createAuthenticatedRouteRequest({ userId: account.id }), { headers: request.headers });
                });
                registerManagedMachineRoutes(app);
                const path = '/v1/machines/managed/controller/admit-policy';
                const carrier = createManagedPolicyProofV1({ correlation: { ...cleanupCorrelation, requestId: policyInput.requestId },
                    purpose: policyInput.purpose, nativeOperation: nativeOperationRef, custodianAccountId: account.id,
                    path, body: policyInput, privateKey: controllerKeys.secretKey });
                try {
                    const wrongTarget = createManagedPolicyProofV1({ correlation: { ...cleanupCorrelation, requestId: policyInput.requestId },
                        purpose: policyInput.purpose, nativeOperation: { ...nativeOperationRef, value: { ...nativeOperationRef.value, request: 'other-paid-attachment' } },
                        custodianAccountId: account.id, path, body: policyInput, privateKey: controllerKeys.secretKey });
                    const refused = await app.inject({ method: 'POST', url: path, payload: policyInput,
                        headers: { [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(wrongTarget) } });
                    expect(refused.statusCode, refused.body).toBe(403);
                    const response = await app.inject({ method: 'POST', url: path, payload: policyInput,
                        headers: { [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(carrier) } });
                    expect(response.statusCode, response.body).toBe(200);
                    admittedCleanup = response.json<Awaited<ReturnType<typeof admitManagedPolicy>>>();
                } finally { await app.close(); }
            }
            const currentCleanup = admittedCleanup ? { ...cleanupCorrelation, expectedIntentRevision: admittedCleanup.machine.intentRevision,
                requestId: admittedCleanup.requestId } : cleanupCorrelation;
            if (!retainsIdentity) {
                // Remove first runs the provisioner's existing correlation read.
                // Only that exact admitted report may bind the recovered identity.
                await expect(reportManagedAcquire({ ...currentCleanup, managedId: pending.machine.id,
                    result: { kind: 'bound', resource } }, { requestAuthority: 'intent' })).rejects.toMatchObject({ code: 'request_conflict' });
                await reportManagedAcquire({ ...currentCleanup, result: { kind: 'bound', resource } }, { requestAuthority: 'intent' });
            }
            expect(await submitManagedIntent(currentCleanup)).toMatchObject({ submitted: true });
            expect(await reportManagedIntent({ ...currentCleanup, result: { kind: 'unknown' } })).toMatchObject({
                machine: { allocation: retainsIdentity ? 'may-exist' : 'bound', ...(retainsIdentity ? { nativeOperationRef } : {}), cleanup: { disposition: 'pending' }, submittedNativeEffect: { intent: 'delete' } },
            });
            const settledCleanup = await reportManagedIntent({ ...currentCleanup, result: { kind: 'confirmed' }, observation: {
                observedAt: 900, availability: 'absent',
            } });
            expect(settledCleanup).toMatchObject({ machine: { allocation: 'confirmed-absent' } });
            expect(settledCleanup.machine.nativeOperationRef).toBeUndefined();
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: partial.machine.id } })).toMatchObject({ cleanup: null, nativeOperationRef: null });
            await expect(submitManagedAcquire(original)).rejects.toMatchObject({ code: cancellation ? 'enrollment_retired' : 'intent_changed' });
        }
        for (const invalid of [
            { ...nativeOperationRef, value: { ...nativeOperationRef.value, undeclared: true } },
            { ...nativeOperationRef, value: { request: 17, region: 'reviewed-region' } },
            { ...nativeOperationRef, schemaVersion: 2 },
            { ...nativeOperationRef, contributionRef: { pluginId: 'fixture.other', localId: 'compute' } },
        ]) await expect(reportManagedAcquire({ ...pendingCorrelation, result: { kind: 'pending', nativeOperationRef: invalid } })).rejects.toMatchObject({ code: 'resource_mismatch' });
        expect(await reportManagedAcquire({ ...pendingCorrelation, result: { kind: 'pending', nativeOperationRef } })).toMatchObject({ machine: { allocation: 'may-exist', nativeOperationRef } });
        await db.managedMachine.update({ where: { id: pending.machine.id }, data: { nativeOperationRef: { ...nativeOperationRef, futureEnvelope: true, value: { ...nativeOperationRef.value, futureNative: true } } } });
        expect((await getManagedMachine({ actorAccountId: account.id, input: { homeId, managedId: pending.machine.id } })).nativeOperationRef)
            .toEqual({ ...nativeOperationRef, value: { ...nativeOperationRef.value, futureNative: true } });
        expect(await admitManagedAcquire(pendingRequest)).toMatchObject({ replayed: true, machine: { id: pending.machine.id, nativeOperationRef } });
        expect(await submitManagedAcquire(pendingCorrelation)).toMatchObject({ submitted: false });
        await admitManagedControl({ ...control, input: { action: 'machines.managed.retire', requestId: 'retire-pending-recovery', input: {
            homeId, managedId: pending.machine.id, expectedIntentRevision: 0, manualResponsibility: true,
        } } });
        // Inspect reconciles with the current intent tuple, while a late
        // original purchase result retains its distinct creation authority.
        const recovered = await reportManagedAcquire({ ...pendingCorrelation, expectedIntentRevision: 1, requestId: 'retire-pending-recovery',
            result: { kind: 'bound', resource: { ...resource, value: { id: 'reconciled-native' } } } }, { requestAuthority: 'intent' });
        expect(recovered).toMatchObject({
            machine: { allocation: 'bound', resource: { value: { id: 'reconciled-native' } }, archivedAt: expect.any(Number),
                cleanup: { disposition: 'unavailable', reason: 'manual_responsibility' } },
        });
        expect(recovered.machine.nativeOperationRef).toBeUndefined();

        // Cancellation cannot unsend native allocation. Its late paid identity
        // must reach the same controller cleanup owner, not stay stranded.
        const canceledRequest = { ...request, input: { ...request.input, requestId: 'managed-canceled-native-purchase' } };
        const canceledPurchase = await admitManagedAcquire(canceledRequest);
        const canceledCorrelation = { ...correlation, managedId: canceledPurchase.machine.id, requestId: canceledRequest.input.requestId };
        await submitManagedAcquire(canceledCorrelation);
        expect(await cancelManagedCreation({ actorAccountId: account.id, input: { homeId, managedId: canceledPurchase.machine.id, expectedIntentRevision: 0 } })).toMatchObject({
            machine: { creationState: 'canceled', allocation: 'may-exist', desired: 'delete', intentRevision: 1, cleanup: { disposition: 'pending' } },
        });
        const canceledResource = { ...resource, value: { id: 'paid-native-after-cancel' } };
        // A known submitted native handle is a cleanup fact even before its
        // resource can be observed; cancellation must not strand that handle.
        expect(await reportManagedAcquire({ ...canceledCorrelation, result: { kind: 'pending', nativeOperationRef } })).toMatchObject({
            machine: { creationState: 'canceled', allocation: 'may-exist', nativeOperationRef, desired: 'delete', intentRevision: 1,
                cleanup: { disposition: 'pending' } },
        });
        expect(await reportManagedAcquire({ ...canceledCorrelation, result: { kind: 'bound', resource: canceledResource } })).toMatchObject({
            machine: { creationState: 'canceled', allocation: 'bound', resource: canceledResource, desired: 'delete', intentRevision: 1 },
        });
        await expect(inTx(tx => requireManagedEnrollmentInTx(tx, { ...canceledCorrelation, expectedIntentRevision: 1, resource: canceledResource }, account.id))).rejects.toMatchObject({ code: 'enrollment_retired' });
        const censusApp = fastify().withTypeProvider<ZodTypeProvider>();
        censusApp.setValidatorCompiler(validatorCompiler);
        censusApp.setSerializerCompiler(serializerCompiler);
        // Authentication is the HTTP boundary; the real installation proof,
        // current row and native-identity projection remain exercised.
        censusApp.decorate('authenticate', async (request: FastifyRequest) => { request.userId = account.id; });
        registerManagedMachineRoutes(censusApp);
        try {
            const response = await censusApp.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies', payload: { homeId, controller,
                proof: createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: account.id, privateKey: controllerKeys.secretKey }),
            } });
            expect(response.statusCode).toBe(200);
            expect(response.json().machines).toEqual(expect.arrayContaining([expect.objectContaining({ id: canceledPurchase.machine.id,
                creationState: 'canceled', resource: canceledResource, desired: 'delete', cleanup: expect.objectContaining({ disposition: 'pending' }) })]));
            expect(response.json().machines).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: pending.machine.id })]));
        } finally { await censusApp.close(); }
        const cleanupPurpose = { kind: 'creation-cleanup' as const };
        const cleanupAdmission = { ...canceledCorrelation, expectedIntentRevision: 1, requestId: 'canceled-purchase-cleanup', purpose: cleanupPurpose };
        await expect(admitManagedPolicy({ custodianAccountId: account.id, input: { ...cleanupAdmission, managedId: policyRow.id, expectedIntentRevision: 2 } })).rejects.toMatchObject({ code: 'resource_mismatch' });
        await expect(admitManagedPolicy({ custodianAccountId: account.id, input: { ...cleanupAdmission, managedId: pending.machine.id } })).rejects.toMatchObject({ code: 'resource_mismatch' });
        expect(await admitManagedPolicy({ custodianAccountId: account.id, input: cleanupAdmission })).toMatchObject({
            replayed: false, machine: { id: canceledPurchase.machine.id, creationState: 'canceled', desired: 'delete', intentRevision: 2, resource: canceledResource },
        });
        const cleanupCorrelation = { ...canceledCorrelation, expectedIntentRevision: 2, requestId: cleanupAdmission.requestId };
        expect(await submitManagedIntent(cleanupCorrelation)).toMatchObject({ submitted: true, machine: { submittedNativeEffect: { intent: 'delete' } } });
        expect(await submitManagedIntent(cleanupCorrelation)).toMatchObject({ submitted: false });
        expect(await reportManagedIntent({ ...cleanupCorrelation, result: { kind: 'confirmed' }, observation: { observedAt: 300, availability: 'absent' } })).toMatchObject({
            machine: { creationState: 'canceled', allocation: 'confirmed-absent', desired: 'delete' },
        });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: canceledPurchase.machine.id } })).toMatchObject({
            admittedActionRequestId: canceledRequest.input.requestId, cleanup: null,
        });
        expect(await admitManagedAcquire(canceledRequest)).toMatchObject({ replayed: true, machine: { id: canceledPurchase.machine.id } });
    });

    it('preserves manual responsibility while a submitted canceled-creation cleanup remains unknown', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: 'manual-submitted-cancel-cleanup' } });
        const controller = { machineId: 'manual-cleanup-controller', installationId: 'manual-cleanup-installation' };
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: 'ciphertext', installationId: controller.installationId } });
        const provider = { pluginId: 'fixture.compute', localId: 'compute' };
        const resource = { contributionRef: provider, schemaVersion: 1, value: { id: 'paid-native' } };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'manual-cleanup-purchase', admittedInput: {},
            launch: { provider, schemaVersion: 1, name: 'Retained cleanup', choices: {} }, resource,
            allocation: 'bound', creationState: 'canceled', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            cleanup: { disposition: 'pending', reason: 'creation_canceled' } } });
        const correlation = { homeId, managedId: row.id, expectedIntentRevision: 1, requestId: row.admittedActionRequestId, controller };
        expect(await submitManagedIntent(correlation)).toMatchObject({ submitted: true });
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.retire', requestId: 'retire-submitted-cancel-cleanup', input: {
                homeId, managedId: row.id, expectedIntentRevision: 1, manualResponsibility: true,
            },
        } });
        expect(await reportManagedIntent({ ...correlation, result: { kind: 'unknown' },
            observation: { observedAt: 200, availability: 'present', power: 'stopped' } })).toMatchObject({
            machine: { allocation: 'bound', archivedAt: expect.any(Number), resource,
                cleanup: { disposition: 'unavailable', reason: 'manual_responsibility' },
                submittedNativeEffect: { requestId: row.admittedActionRequestId, intent: 'delete' } },
        });
        expect(await reportManagedIntent({ ...correlation, result: { kind: 'confirmed' }, observation: { observedAt: 300, availability: 'absent' } })).toMatchObject({
            machine: { allocation: 'confirmed-absent', archivedAt: expect.any(Number) },
        });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ cleanup: null, admittedActionRequestId: row.admittedActionRequestId });
    });

    it('refuses guest activity for a retained resource after manual retirement', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: 'managed-retired-guest-currentness' } });
        const controller = { machineId: 'managed-retired-controller', installationId: 'retired-controller-installation' };
        const guest = { machineId: 'managed-retired-guest', installationId: 'retired-guest-installation' };
        const keys = installationKeyPairFixture();
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: 'ciphertext', installationId: controller.installationId } });
        await db.machine.create({ data: { id: guest.machineId, accountId: account.id, metadata: 'ciphertext', installationId: guest.installationId, installationMlDsa65PublicKey: Buffer.from(keys.publicKey) } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            enrolledMachineId: guest.machineId, admittedActionRequestId: 'retired-guest-purchase', admittedInput: {},
            launch: { provider: { pluginId: 'fixture.compute', localId: 'compute' }, schemaVersion: 1, name: 'Retained', choices: {} },
            allocation: 'bound', resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'compute' }, schemaVersion: 1, value: { id: 'retained-native' } },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const current = (expectedRevision: number, rpcMethod: 'managed.activity.read' | 'managed.admission.drain.confirm') =>
            inTx(tx => resolveManagedGuestActivityAdmissionInTx(tx, { actorAccountId: account.id,
                machineId: guest.machineId, rpcMethod, target: { homeId, managedId: row.id, expectedRevision, controller,
                    ...(rpcMethod === 'managed.admission.drain.confirm' ? { action: 'begin' as const } : {}) } }));
        expect(await current(0, 'managed.admission.drain.confirm')).not.toBeNull();
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.retire', requestId: 'retired-guest-manual-responsibility',
            input: { homeId, managedId: row.id, expectedIntentRevision: 0, manualResponsibility: true },
        } });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ enrolledMachineId: guest.machineId, resource: row.resource });
        for (const method of ['managed.activity.read', 'managed.admission.drain.confirm'] as const) {
            expect(await current(1, method)).toBeNull();
        }
    });

    it('keeps Account currentness controller-free while preserving its admitted policy signer', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const createController = async () => {
            const installationId = crypto.randomUUID();
            const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
                metadata: '{}', installationId } });
            return { machineId: machine.id, installationId };
        };
        const [signer, unrelated] = await Promise.all([createController(), createController()]);
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            admittedActionRequestId: 'account-create', admittedInput: {},
            launch: { provider: { pluginId: 'fixture.account', localId: 'cloud' }, schemaVersion: 1, name: 'Cloud', choices: {} },
            allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const creation = { homeId, managedId: row.id, expectedIntentRevision: 0, requestId: row.admittedActionRequestId };
        expect(await inTx(tx => requireCurrentManagedMachineInTx(tx, creation))).toMatchObject({ id: row.id });
        await expect(inTx(tx => requireCurrentManagedMachineInTx(tx, { ...creation, controller: signer })))
            .rejects.toMatchObject({ code: 'controller_retired' });
        const policy = { ...creation, requestId: 'account-policy', controller: signer, purpose: { kind: 'retention' } };
        await db.managedMachine.update({ where: { id: row.id }, data: {
            admittedInput: { currentAdmission: { kind: 'policy', request: policy } },
        } });
        expect(await inTx(tx => requireCurrentManagedMachineInTx(tx, policy))).toMatchObject({ id: row.id });
        await expect(inTx(tx => requireCurrentManagedMachineInTx(tx, { ...policy, controller: unrelated })))
            .rejects.toMatchObject({ code: 'controller_retired' });
        await expect(inTx(tx => requireCurrentManagedMachineInTx(tx, { ...creation, controller: signer }, { requestAuthority: 'creation' })))
            .rejects.toMatchObject({ code: 'controller_retired' });
        expect(await inTx(tx => requireCurrentManagedMachineInTx(tx, creation, { requestAuthority: 'creation' })))
            .toMatchObject({ id: row.id });
    });

    it('retains original purchase dedupe while one current control owns the row intent', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: 'managed-original-purchase-correlation' } });
        const controller = { machineId: 'managed-original-purchase-controller', installationId: 'original-purchase-installation' };
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: 'ciphertext', installationId: controller.installationId } });
        const launch = { provider: { pluginId: 'fixture.compute', localId: 'compute' }, schemaVersion: 1, name: 'Original', choices: {} };
        const input = { enrollmentIdentity: { kind: 'existingUser' as const, role: 'adopted' as const },
            selection: { kind: 'one-off' as const, homeId, controller, launch, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false } };
        const requestId = 'immutable-purchase';
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            // The retained-row read projection drops this member; raw CAS must not.
            admittedActionRequestId: requestId, admittedInput: { computeInput: input, continuation: null,
                futureStoredMember: { nested: [null, { opaque: true }] } }, launch,
            allocation: 'may-exist', retention: input.selection.retention, wakeOnAcceptedMessage: false } });
        expect(row.admittedInput).toEqual({ computeInput: input, continuation: null,
            futureStoredMember: { nested: [null, { opaque: true }] } });
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.retire', requestId: 'current-control', input: { homeId, managedId: row.id, expectedIntentRevision: 0, manualResponsibility: true } } });
        expect(await admitManagedAcquire({ custodianAccountId: account.id, requesterAccountId: account.id,
            requestEnvelopeDigest: 'original', input: { input, requestId, continuationPresent: false } })).toMatchObject({ replayed: true, machine: { id: row.id } });
        expect(await db.managedMachine.count({ where: { custodianAccountId: account.id } })).toBe(1);
        expect(await inTx(tx => requireCurrentManagedMachineInTx(tx, { homeId, managedId: row.id,
            expectedIntentRevision: 1, requestId: 'current-control', controller }, { allowInactiveCurrentIntent: true }))).toMatchObject({ id: row.id });
        expect(await inTx(tx => requireCurrentManagedMachineInTx(tx, { homeId, managedId: row.id,
            expectedIntentRevision: 0, requestId, controller }, { allowCanceledResourceReport: true }))).toMatchObject({ id: row.id });
        await expect(inTx(tx => requireCurrentManagedMachineInTx(tx, { homeId, managedId: row.id,
            expectedIntentRevision: 1, requestId, controller }, { requestAuthority: 'creation' }))).rejects.toMatchObject({ code: 'enrollment_retired' });
        await expect(createManagedBootstrapCredential({ homeId, managedId: row.id, expectedIntentRevision: 1, requestId, controller,
            credential: { resourceId: 'archived-bootstrap-refusal', displayName: 'Bootstrap', kind: 'other', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Bootstrap', kind: 'other', value: 'private-key' } } },
        })).rejects.toMatchObject({ code: 'enrollment_retired' });
        expect(await db.savedSecretResource.count({ where: { id: 'archived-bootstrap-refusal' } })).toBe(0);
    });

    it("does not accept a stale active intent as a late allocation report", async () => {
        const homeId = `srv_${"a".repeat(32)}`;
        await db.simpleCache.upsert({ where: { key: "server.identity.v1" }, create: { key: "server.identity.v1", value: homeId }, update: { value: homeId } });
        const account = await db.account.create({ data: { publicKey: "managed-currentness" } });
        const controller = await db.machine.create({ data: { id: "managed-controller", accountId: account.id, metadata: "ciphertext", installationId: "installation-1" } });
        const row = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: account.id, controllerMachineId: controller.id,
            controllerInstallationId: "installation-1", admittedActionRequestId: "request-1", admittedInput: {},
            launch: {}, retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false,
            allocation: "may-exist", intentRevision: 2,
        } });
        const correlation = { homeId, managedId: row.id, controller: { machineId: controller.id, installationId: "installation-1" }, requestId: "request-1", expectedIntentRevision: 0 };
        await expect(inTx((tx) => requireCurrentManagedMachineInTx(tx, correlation, { allowCanceledResourceReport: true }))).rejects.toMatchObject({ code: "intent_changed" });
        await db.managedMachine.update({ where: { id: row.id }, data: { creationState: "canceled" } });
        const late = await inTx((tx) => requireCurrentManagedMachineInTx(tx, correlation, { allowCanceledResourceReport: true }));
        expect(late.creationState).toBe("canceled");
        expect(await inTx((tx) => requireCurrentManagedMachineInTx(tx, { ...correlation, expectedIntentRevision: 2 }, { allowInactiveCurrentIntent: true }))).toMatchObject({ creationState: "canceled", intentRevision: 2 });
        await expect(inTx((tx) => requireCurrentManagedMachineInTx(tx, correlation, { allowInactiveCurrentIntent: true }))).rejects.toMatchObject({ code: "intent_changed" });
        // Ordinary creation admission is retired regardless of whether its
        // caller holds the old or current revision; pure intent currentness
        // above still distinguishes a stale revision as intent_changed.
        await expect(inTx((tx) => requireCurrentManagedMachineInTx(tx, correlation))).rejects.toMatchObject({ code: "enrollment_retired" });
        await expect(inTx((tx) => requireCurrentManagedMachineInTx(tx, { ...correlation, expectedIntentRevision: 2 }))).rejects.toMatchObject({ code: "enrollment_retired" });
        await expect(inTx((tx) => requireManagedEnrollmentInTx(tx, { ...correlation, expectedIntentRevision: 2, resource: { contributionRef: { pluginId: "fixture.compute", localId: "compute" }, schemaVersion: 1, value: { id: "native" } } }, account.id))).rejects.toMatchObject({ code: "enrollment_retired" });
    });

    it('claims acquisition using admission-owned account selection without a configuration fence', async () => {
        const homeId = `srv_${"a".repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: 'managed-connection-snapshot' } });
        const controller = { machineId: 'managed-connection-controller', installationId: 'connection-installation' };
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: 'ciphertext', installationId: controller.installationId } });
        const credentials = ['cloud', 'cua'].map(purpose => ({
            purpose: { consumer: { pluginId: 'fixture.compute', localId: 'compute' }, purpose },
            account: { service: { pluginId: 'fixture.accounts', localId: purpose }, accountId: `selected-${purpose}` },
        }));
        const launch = { provider: { pluginId: 'fixture.compute', localId: 'compute' }, schemaVersion: 1, name: 'reviewed', choices: {}, credentials };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'connection-request', admittedInput: {}, launch, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const correlation = { homeId, managedId: row.id, controller, expectedIntentRevision: 0, requestId: 'connection-request' };
        const submitted = await submitManagedAcquire(correlation);
        expect(submitted).toMatchObject({ submitted: true, machine: { allocation: 'may-exist',
            launch: { credentials } } });
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).launch).toEqual(launch);
        // The old optional carrier cannot replace the admission's account choice.
        const replay = await submitManagedAcquire({ ...correlation, credentials: credentials.map(credential => ({
            ...credential, account: { ...credential.account, accountId: 'different-account' }, configurationRevision: 'rotated',
        })) });
        expect(replay).toMatchObject({ submitted: false, machine: { launch: { credentials } } });
    });

    it('replays stored setup facts and refuses a changed setup request envelope', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = { machineId: 'migrated-setup-controller', installationId: 'migrated-setup-installation' };
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id,
            metadata: '{}', installationId: controller.installationId } });
        const launch = { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
        const setup = { scripts: [{ body: 'echo retained' }] };
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: account.id,
            name: 'Retained setup', launch, setup, controllerMachineId: controller.machineId,
            controllerInstallationId: controller.installationId } });
        const facts = ManagedConfigurationFactsV1Schema.parse({ launch, controller, optionStatus: 'current',
            prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' },
            retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, setup,
            preset: { id: preset.id, revision: 0 } });
        const legacyInput = { selection: { kind: 'preset', homeId, id: preset.id, revision: 0 },
            enrollmentIdentity: { kind: 'existingUser', role: 'adopted' }, controller,
            retention: facts.retention, wakeOnAcceptedMessage: false, reviewedFacts: facts };
        const input = ManagedAcquireInputV1Schema.parse({ selection: legacyInput.selection, controller,
            retention: facts.retention, wakeOnAcceptedMessage: false, presetContentOverride: { content: { t: 'plain',
                v: { v: 1, name: 'Retained setup', launch, setup, enrollmentIdentity: legacyInput.enrollmentIdentity } } } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'migrated-setup-request', presetId: preset.id, presetRevision: 0, launch,
            retention: facts.retention, wakeOnAcceptedMessage: false, reviewedFacts: facts,
            admittedInput: { computeInput: legacyInput, continuation: null,
                machineSetup: { requestEnvelopeDigest: 'retained-envelope' } },
            machineSetup: { setup, state: 'pending' } } });
        const request = { custodianAccountId: account.id, requesterAccountId: account.id,
            requestEnvelopeDigest: 'retained-envelope', input: { requestId: 'migrated-setup-request', continuationPresent: false, input } };
        expect(await admitManagedAcquire(request)).toMatchObject({ replayed: true,
            machine: { id: row.id, reviewedFacts: facts, machineSetup: { setup, state: 'pending' } } });
        await expect(admitManagedAcquire({ ...request, requestEnvelopeDigest: 'changed-envelope' }))
            .rejects.toMatchObject({ code: 'request_conflict' });
        expect(await db.managedMachine.count({ where: { admittedActionRequestId: 'migrated-setup-request' } })).toBe(1);
    });

    it("replays a content-free retained input identity and conflicts on changed compute input", async () => {
        const homeId = `srv_${"a".repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: "managed-replay" } });
        const controller = await db.machine.create({ data: { id: "managed-replay-controller", accountId: account.id, metadata: "ciphertext", installationId: "replay-installation" } });
        const input = ManagedAcquireInputV1Schema.parse({ enrollmentIdentity: { kind: 'existingUser', role: 'adopted' }, selection: { kind: "one-off", homeId, controller: { machineId: controller.id, installationId: "replay-installation" }, launch: { provider: { pluginId: "fixture.compute", localId: "compute" }, schemaVersion: 1, name: "reviewed", choices: { image: "linux" } }, retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false } });
        if (input.selection.kind !== "one-off") throw new Error("Expected explicit launch fixture");
        const identity = { computeInput: input, continuation: null };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id, controllerMachineId: controller.id, controllerInstallationId: "replay-installation", admittedActionRequestId: "replay-request", admittedInput: identity, launch: input.selection.launch, retention: input.selection.retention, wakeOnAcceptedMessage: false } });
        const replay = await admitManagedAcquire({ custodianAccountId: account.id, requesterAccountId: account.id, requestEnvelopeDigest: "verified-digest", input: { requestId: "replay-request", continuationPresent: false, input } });
        expect(replay).toMatchObject({ machine: { id: row.id, allocation: "unsubmitted" }, replayed: true });
        await expect(admitManagedAcquire({ custodianAccountId: account.id, requesterAccountId: account.id, requestEnvelopeDigest: "verified-digest", input: { requestId: "replay-request", continuationPresent: false, input: { ...input, selection: { ...input.selection, wakeOnAcceptedMessage: true } } } })).rejects.toMatchObject({ code: "request_conflict" });
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).admittedInput).toEqual(identity);
        expect(await db.managedMachine.count({ where: { admittedActionRequestId: "replay-request" } })).toBe(1);
        const currentness = { homeId, managedId: row.id, requestId: "replay-request", expectedIntentRevision: 0, controller: input.selection.controller };
        expect(await submitManagedAcquire(currentness)).toMatchObject({ submitted: true, machine: { id: row.id, allocation: "may-exist" } });
        expect(await submitManagedAcquire(currentness)).toMatchObject({ submitted: false, machine: { id: row.id, allocation: "may-exist" } });
        await expect(submitManagedAcquire({ ...currentness, requestId: "other-request" })).rejects.toMatchObject({ code: "request_conflict" });
        await expect(createManagedBootstrapCredential({ ...currentness, credential: { resourceId: "bootstrap-mode-refusal", displayName: "Bootstrap", kind: "other", encryptionMode: "plain", storedContent: { t: "plain", v: { v: 1, name: "Bootstrap", kind: "other", value: "private-key" } } } })).rejects.toMatchObject({ code: "credential_unavailable" });
        expect(await db.savedSecretResource.count({ where: { id: "bootstrap-mode-refusal" } })).toBe(0);
        // A replaced installation is refused by the signed-request verifier;
        // the admitted row's currentness owner does not re-admit lifecycle.
        await db.machine.update({ where: { id: controller.id }, data: { installationId: "replacement-installation" } });
        expect(await submitManagedAcquire(currentness)).toMatchObject({ submitted: false });
    });

    it("atomically creates a bootstrap secret for an unset reference and reuses the winning reference", async () => {
        const homeId = `srv_${"a".repeat(32)}`;
        const account = await db.account.create({ data: { publicKey: "managed-bootstrap-claim", encryptionMode: "plain" } });
        const controller = { machineId: "managed-bootstrap-controller", installationId: "bootstrap-installation" };
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, metadata: "ciphertext", installationId: controller.installationId } });
        const row = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: account.id, controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: "bootstrap-request", admittedInput: {},
            launch: { provider: { pluginId: "fixture.compute", localId: "compute" }, schemaVersion: 1, name: "reviewed", choices: {} },
            retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false,
        } });
        expect(row.bootstrapCredentialRef).toBeNull();
        const correlation = { homeId, managedId: row.id, expectedIntentRevision: 0, requestId: "bootstrap-request", controller };
        const credential = {
            resourceId: "bootstrap-claim-winner", displayName: "Bootstrap", kind: "other" as const, encryptionMode: "plain" as const,
            storedContent: { t: "plain" as const, v: { v: 1 as const, name: "Bootstrap", kind: "other" as const, value: "private-bootstrap-key" } },
        };
        expect(await createManagedBootstrapCredential({ ...correlation, credential })).toMatchObject({ machine: {
            id: row.id, intentRevision: 0, bootstrapCredentialRef: { kind: "shared_resource", resourceId: credential.resourceId },
        } });
        expect(await createManagedBootstrapCredential({ ...correlation, credential: { ...credential, resourceId: "bootstrap-claim-retry" } })).toMatchObject({ machine: {
            bootstrapCredentialRef: { kind: "shared_resource", resourceId: credential.resourceId },
        } });
        expect(await db.savedSecretResource.count({ where: { ownerAccountId: account.id } })).toBe(1);
        expect(await db.savedSecretResource.count({ where: { id: "bootstrap-claim-retry" } })).toBe(0);
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).bootstrapCredentialRef).toEqual({ kind: "shared_resource", resourceId: credential.resourceId });
    });

    it("correlates a private continuation without retaining its text or startup instructions", async () => {
        const fixture = await createManagedComputeFixture('private-continuation');
        const input = ManagedAcquireInputV1Schema.parse({ ...fixture.input, agentStart: {
            directory: { kind: "path", path: "/work" },
            agentTarget: { kind: "agent", identity: { pluginId: "fixture.agent", localId: "agent" } },
            initialInput: { text: "private-managed-initial-message" },
            agentSessionStartupInstructionsV1: { v: 1, id: "managed.startup", revision: 1, instructions: "private-managed-startup-instructions" },
        } });
        const projected = projectExternalActionManagedAdmissionV1('machines.managed.acquire', input);
        if (projected?.actionId !== 'machines.managed.acquire') throw new Error('Expected managed acquire admission');
        const request = { ...fixture.request, requestEnvelopeDigest: "verified-original-envelope",
            input: { requestId: fixture.request.input.requestId,
                continuationPresent: projected.continuationPresent, input: projected.input } };
        const created = await admitManagedAcquire(request);
        expect(created.replayed).toBe(false);
        const retained = (await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).admittedInput;
        const identity = { computeInput: projected.input, continuation: { requestEnvelopeDigest: request.requestEnvelopeDigest } };
        expect(retained).toEqual({ ...identity, enrollmentAccountId: fixture.account.id,
            requestEnvelopeDigest: request.requestEnvelopeDigest, guestCli: expect.objectContaining({ source: 'home-payload' }),
            acquireProvisioner: { provisioner: fixture.manifest.contributes?.machineProvisioners?.[0], accountAcquire: false } });
        expect(JSON.stringify(retained)).not.toContain("private-managed-initial-message");
        expect(JSON.stringify(retained)).not.toContain("private-managed-startup-instructions");
        // Historical rows retained the continuation digest without the newer
        // top-level digest or enrollment Account. Replay must keep that identity.
        await db.managedMachine.update({ where: { id: created.machine.id }, data: { admittedInput: identity } });
        expect(await admitManagedAcquire(request)).toMatchObject({ machine: { id: created.machine.id }, replayed: true });
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).admittedInput).toEqual(identity);
        await expect(admitManagedAcquire({ ...request, requestEnvelopeDigest: "verified-changed-envelope" }))
            .rejects.toMatchObject({ code: "request_conflict" });
        expect(await db.managedMachine.count({ where: { admittedActionRequestId: request.input.requestId } })).toBe(1);
    });

    it("reads shared recovery through current Machine grants and restricts cancellation to Manage", async () => {
        const homeId = `srv_${"a".repeat(32)}`;
        const owner = await db.account.create({ data: { publicKey: "managed-reader-owner" } });
        const viewer = await db.account.create({ data: { publicKey: "managed-reader-viewer" } });
        const manager = await db.account.create({ data: { publicKey: "managed-reader-manager" } });
        const controller = await db.machine.create({ data: { id: "managed-reader-controller", accountId: owner.id, metadata: "ciphertext", installationId: "reader-installation" } });
        await db.machineGrant.createMany({ data: [{ principalKind: 'account', machineId: controller.id, accountId: viewer.id, accessLevel: "view", createdByAccountId: owner.id }, { principalKind: 'account', machineId: controller.id, accountId: manager.id, accessLevel: "admin", createdByAccountId: owner.id }] });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id, controllerMachineId: controller.id, controllerInstallationId: "reader-installation", admittedActionRequestId: "reader-request", admittedInput: { futureStoredMember: true }, launch: { provider: { pluginId: "fixture.compute", localId: "compute" }, schemaVersion: 1, name: "reviewed", choices: {}, futureStoredMember: true }, retention: { kind: "until-delete", futureStoredMember: true }, wakeOnAcceptedMessage: false } });
        await expect(getManagedMachine({ actorAccountId: viewer.id, input: { homeId, managedId: row.id } })).rejects.toMatchObject({ code: 'permission_denied' });
        const cancel = { homeId, managedId: row.id, expectedIntentRevision: 0 };
        await expect(cancelManagedCreation({ actorAccountId: viewer.id, input: cancel })).rejects.toMatchObject({ code: "permission_denied" });
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        // Runtime composition keeps each host's source aliases and compiler root
        // with its owner, as in the shared cross-program testkit loaders.
        const { createAccountServerActionDeps } = await vi.importActual<{
            createAccountServerActionDeps(input: Readonly<{ token: string; serverId: string;
                serverIdentityId: string; serverHttpBaseUrl: string }>): Pick<ActionExecutorDeps, 'managedMachineAction'>;
        }>('../../../../../cli/src/api/accountServerActionDeps');
        const { installAxiosFastifyAdapter } = await vi.importActual<{
            installAxiosFastifyAdapter(input: Readonly<{ app: typeof app; origin: string }>): () => void;
        }>('../../../../../cli/src/testkit/http/axiosAdapter');
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        // Only credential authentication and HTTP delivery are substituted.
        // The CLI port, protocol executor, route, stored reader and mutation stay real.
        app.decorate('authenticate', async (request: FastifyRequest) => {
            Object.assign(request, createAuthenticatedRouteRequest({ userId: manager.id, authTokenLegacy: false, authMachineId: null }),
                { headers: request.headers, params: request.params, query: request.query });
        });
        registerManagedMachineRoutes(app);
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: 'http://managed-reader.test' });
        try {
            const executor = createActionExecutor(createAccountServerActionDeps({ token: 'interactive',
                serverId: 'managed-reader', serverIdentityId: homeId, serverHttpBaseUrl: 'http://managed-reader.test' }) as Parameters<typeof createActionExecutor>[0]);
            const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true } as const;
            const listed = await executor.execute('machines.managed.list', { homeId }, context);
            expect(listed).toMatchObject({ ok: true, result: { machines: [{ id: row.id,
                allocation: 'unsubmitted', creationState: 'active', desired: 'start', intentRevision: 0,
                retention: { kind: 'until-delete' } }] } });
            expect(JSON.stringify(listed)).not.toContain('futureStoredMember');
            expect(await executor.execute('machines.managed.cancel', cancel, context)).toMatchObject({ ok: true,
                result: { machine: { id: row.id, creationState: 'canceled', allocation: 'confirmed-absent', intentRevision: 1 } } });
        } finally { restoreHttp(); await app.close(); }
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
            admittedActionRequestId: "reader-request", retention: { kind: "until-delete", futureStoredMember: true },
        });
        await expect(cancelManagedCreation({ actorAccountId: manager.id, input: cancel })).rejects.toMatchObject({ code: "intent_changed" });
        expect((await db.account.findUniqueOrThrow({ where: { id: viewer.id } })).seq).toBe(0);
        expect((await db.account.findUniqueOrThrow({ where: { id: manager.id } })).seq).toBeGreaterThan(0);
        await db.machineGrant.delete({ where: { principalKind: 'account', machineId_accountId: { machineId: controller.id, accountId: viewer.id } } });
        await expect(getManagedMachine({ actorAccountId: viewer.id, input: { homeId, managedId: row.id } })).rejects.toMatchObject({ code: "permission_denied" });
    });
});

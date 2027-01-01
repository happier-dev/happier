import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { selectDeploymentReviewedChildPlanV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import tweetnacl from 'tweetnacl';
import { computeWorkspaceSyncPolicyDigest, DeploymentChildRpcV1Schema, projectDeploymentChildRoutingV1 } from '@happier-dev/protocol';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';

import { RpcError, RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { SESSION_WORKSPACE_RETURN_WRITE_SCOPED_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/sessionWorkspaceReturnActionIdsV1';
import { HANDOFF_FINITE_EXPORT_SERVER_ORIGIN, MACHINE_ACCESS_LOSS_SERVER_ORIGIN, SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS,
  resolveSocketRpcSessionWriteAuthorizationMethod } from '@happier-dev/protocol/socketRpc';

import { authorizeMachineRpcRequest, doesWorkspaceSyncSeedRootMatchRouting, verifyMachineRpcAdmissionCurrent, type MachineRpcAdmissionBoundary } from './machineRpcAuthorization';
import { logger } from '@/ui/logger';
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { ACTION_SPECS } from '@happier-dev/protocol/actions/actionSpecs';
import { collectActionSpecRpcMethodsForScopes, SESSION_SPAWN_NEW_RPC_SCOPES,
  MACHINE_SESSION_LIFECYCLE_RPC_SCOPES } from '@/rpc/handlers/actionSpecRpcRegistration';
import { PRIVATE_SPAWN_SESSION_RPC_METHODS } from '@/rpc/handlers/spawnSessionOptionsContract';
import { createDeploymentCandidatePublicationV1, ExternalActionExecutionAuthorizationV1Schema, projectDeploymentPreparationAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { WorkspaceSyncSeedRoutingV1Schema, WorkspaceSyncSourceWriterTargetRoutingV1Schema, WorkspaceSyncSourceExecutionV1Schema } from '@happier-dev/protocol/socketRpc';
import { deriveWorkspaceSyncRelationshipId } from '@happier-dev/protocol/actions/externalActionApi';
import { ApiMachineClient } from '@/api/apiMachine';
import { createPrivateWorkspaceSyncSourceSeedPreparation } from '@/daemon/startup/workspaceSyncPrivateExecution';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import type { FiniteTransferMachineTunnel, WorkspaceSyncMachineTunnel, WorkspaceSyncMachineTunnelOpenInput } from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerBashHandler } from '@/rpc/handlers/bash';
import { registerPreviewEnvHandler } from '@/rpc/handlers/previewEnv';
import { registerReadFileHandler } from '@/rpc/handlers/fileSystem/readFileHandler';
import { createFilesystemEffectAdmission, createFilesystemEffectRpcRegistrar } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { registerPathMutationHandlers } from '@/rpc/handlers/fileSystem/pathMutationHandlers';
import { registerMachineWorkspaceSyncRpcHandlers } from './rpcHandlers.workspaceSync';
import { createExternalActionSourceMachineRpcExecution } from '@/api/externalActionExecutionAuthorization';
import { ProjectServiceRelocateInputV1Schema } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import { projectServiceMoveStartInput } from '@/daemon/local/services/actions/projectServiceMoveChildren';
import { WorkspaceRefV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import * as installationStore from '@/daemon/identity/store';
import { encodeRequesterCredentials, encodeStoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { ScmWorkEvidenceAdmissionSchema } from '@happier-dev/protocol/scm';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { createDeferred } from '@/testkit/async/deferred';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createBeforeShutdownDrain } from '@/daemon/lifecycle/createBeforeShutdownDrain';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

describe('authorizeMachineRpcRequest', () => {
  describe('installed environment preview with daemon placement', () => {
    const ownerAdmission = {
      actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const,
    };
    const admission: MachineRpcAdmissionBoundary = {
      machineId: 'machine',
      resolveInstallationId: () => 'installation',
      resolveHomeServerIdentityId: async () => 'home',
      resolveCustodianAccountId: async () => 'owner',
      verifyMachineAdmission: async () => true,
      readAgentIsolation: () => ({ enabled: false }),
    };
    const sessionActionOrigin = {
      v: 1 as const,
      caller: { kind: 'session' as const, sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
      sourceTurnId: 'turn',
      callerPermissionMode: 'default' as const,
      requestId: 'preview-from-agent',
    };
    const request = {
      method: `machine:${RPC_METHODS.PREVIEW_ENV}`,
      callerAuthority: 'present_user' as const,
      params: {
        keys: ['PROFILE_PREVIEW_TEST_PUBLIC', 'PROFILE_PREVIEW_TEST_SECRET'],
        sensitiveKeys: ['PROFILE_PREVIEW_TEST_SECRET'],
        extraEnv: { PROFILE_PREVIEW_TEST_PUBLIC: '${PROFILE_PREVIEW_TEST_SECRET}' },
      },
    };
    const rpc = new RpcHandlerManager({
      scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (incoming, source) => authorizeMachineRpcRequest(incoming, admission, source),
    });
    registerPreviewEnvHandler(rpc);

    it.each(['present_user', 'account_automation'] as const)(
      'previews installed environment for the custodian (%s)', async callerAuthority => {
        vi.stubEnv('PROFILE_PREVIEW_TEST_SECRET', 'synthetic-installed-value');
        try {
          const result = await rpc.handleRequest({ ...request, callerAuthority, machineAdmission: ownerAdmission },
            undefined, 'authenticated_home_socket');
          expect(result).toMatchObject({
            values: {
              PROFILE_PREVIEW_TEST_PUBLIC: { value: 'synthetic-installed-value' },
              PROFILE_PREVIEW_TEST_SECRET: { isSet: true },
            },
          });
        } finally {
          vi.unstubAllEnvs();
        }
      });

    it.each([
      { requester: 'Use guest', role: 'use', actorAccountId: 'guest', origin: undefined },
      { requester: 'Manage guest Person', role: 'manage', actorAccountId: 'guest', origin: undefined },
      { requester: 'Manage guest automation', role: 'manage', actorAccountId: 'guest', origin: undefined, authority: 'account_automation' },
      { requester: 'Use guest Agent', role: 'use', actorAccountId: 'guest', origin: sessionActionOrigin },
      { requester: 'custodian Agent', role: 'manage', actorAccountId: 'owner', origin: sessionActionOrigin },
    ] as const)('refuses installed environment preview for the $requester', async row => {
      const { role, actorAccountId, origin } = row;
      vi.stubEnv('PROFILE_PREVIEW_TEST_SECRET', 'synthetic-installed-value');
      try {
        const response = await rpc.handleRequest({
          ...request,
          callerAuthority: 'authority' in row ? row.authority : request.callerAuthority,
          machineAdmission: { ...ownerAdmission, actorAccountId, role },
          ...(origin ? { sessionActionOrigin: origin } : {}),
        }, undefined, 'authenticated_home_socket');
        expect(response).toMatchObject({
          errorCode: RPC_ERROR_CODES.FORBIDDEN,
          effectAttempted: false,
        });
        expect(response).not.toHaveProperty('values');
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
  it('resolves independent local-root host identities together before selecting SCM custody', async () => {
    let custodianReadStarted = false;
    const boundary: MachineRpcAdmissionBoundary = {
      machineId: 'machine', resolveInstallationId: () => 'installation',
      resolveHomeServerIdentityId: async () => {
        await Promise.resolve();
        if (!custodianReadStarted) throw new Error('host_identity_reads_serialized');
        return 'home';
      },
      resolveCustodianAccountId: async () => { custodianReadStarted = true; return 'owner'; },
      verifyMachineAdmission: async () => true,
    };
    expect(await authorizeMachineRpcRequest({ method: `machine:${RPC_METHODS.SCM_STATUS_SNAPSHOT}`, params: {},
      callerAuthority: 'account_automation', localActionContext: {
        authenticatedLocalRootCustody: { serverIdentityId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' },
      } }, boundary)).toMatchObject({ ok: true });
  });
  it('drains a Machine RPC already reading while refusing a fresh SCM admission as shutdown', async () => {
    const drain = createDaemonAdmissionDrain();
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner',
      machineId: 'machine', installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const boundary = { machineId: 'machine', resolveInstallationId: () => 'installation',
      resolveCustodianAccountId: async () => 'owner', resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: async () => true, isDaemonShuttingDown: drain.isFinalShutdown };
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain',
      logger: () => {}, authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, boundary, source) });
    const reading = createDeferred<void>();
    const release = createDeferred<void>();
    let reads = 0;
    rpc.registerHandler(RPC_METHODS.SCM_STATUS_SNAPSHOT, async () => {
      if (++reads === 1) {
        reading.resolve();
        await release.promise;
      }
      return { success: true };
    });
    const beforeShutdown = createBeforeShutdownDrain({ admissionDrain: drain,
      spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
      shutdownSpawnDrainGraceMs: 10_000, shutdownSpawnDrainPollMs: 100,
      getApiMachineForSessions: () => ({ awaitPendingRpcRequests: () => rpc.waitForIdle() }),
      buildUnexpectedSpawnResult: errorMessage => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage }),
    });
    const request = { method: `machine:${RPC_METHODS.SCM_STATUS_SNAPSHOT}`, params: {},
      machineAdmission, callerAuthority: 'present_user' as const };
    const pending = rpc.handleRequest(request, undefined, 'authenticated_home_socket');
    await Promise.race([reading.promise, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
    const shutdown = beforeShutdown();
    try {
      await expect(rpc.handleRequest(request, undefined, 'authenticated_home_socket')).resolves.toMatchObject({
        errorCode: 'daemon_shutting_down', effectAttempted: false,
        failureCause: { errorCode: 'daemon_shutting_down', phase: 'rpc.admission' },
      });
    } finally {
      release.resolve();
      await shutdown;
      await expect(pending).resolves.toEqual({ success: true });
    }
  });

  it('binds checkout deletion to Home admission for the exact decrypted Session, including targeted input', async () => {
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine', resolveInstallationId: () => 'installation',
      resolveCustodianAccountId: async () => 'owner', resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: async () => true };
    for (const params of [{ sessionId: 'owned-session' }, { kind: 'targeted_action_rpc', v: 1,
      target: { kind: 'machine', machineId: 'machine' }, input: { sessionId: 'owned-session' } }]) {
      const request = { method: `machine:${SESSION_RPC_METHODS.SESSION_DELETE}`, params, machineAdmission };
      const authorization = { kind: 'session.write' as const, sessionId: 'owned-session' };
      expect(await authorizeMachineRpcRequest({ ...request, authorization }, boundary, 'authenticated_home_socket'))
        .toEqual({ ok: true });
      expect(await authorizeMachineRpcRequest(request, boundary, 'authenticated_home_socket'))
        .toMatchObject({ ok: false, admissionPredicate: 'session_authorization' });
      expect(await authorizeMachineRpcRequest({ ...request,
        authorization: { ...authorization, sessionId: 'another-session' } }, boundary, 'authenticated_home_socket'))
        .toMatchObject({ ok: false, admissionPredicate: 'session_target' });
      expect(await authorizeMachineRpcRequest({ ...request, authorization }, boundary))
        .toMatchObject({ ok: false, admissionPredicate: 'session_authorization' });
    }
  });

  it('admits native return capture only for its exact read-authorized Session', async () => {
    const request = { method: 'machine-1:session.workspace.return.capture',
      params: { sessionId: 'native-session', machineId: 'machine-1' } };
    await expect(authorizeMachineRpcRequest(request)).resolves.toMatchObject({ ok: false });
    await expect(authorizeMachineRpcRequest({ ...request,
      authorization: { kind: 'session.read', sessionId: 'other-session' } })).resolves.toMatchObject({ ok: false });
    await expect(authorizeMachineRpcRequest({ ...request,
      authorization: { kind: 'session.read', sessionId: 'native-session' } })).resolves.toEqual({ ok: true });
  });
  it.each(SESSION_WORKSPACE_RETURN_WRITE_SCOPED_ACTION_IDS_V1)('binds reviewed project return to its exact Session: %s', async method => {
    const request = { method: `machine-1:${method}`, params: { sessionId: 'own-session', machineId: 'machine-1' } };
    await expect(authorizeMachineRpcRequest(request)).resolves.toMatchObject({ ok: false, admissionPredicate: 'session_authorization' });
    await expect(authorizeMachineRpcRequest({ ...request,
      authorization: { kind: 'session.read', sessionId: 'own-session' } })).resolves.toMatchObject({ ok: false });
    await expect(authorizeMachineRpcRequest({ ...request,
      authorization: { kind: 'session.write', sessionId: 'other-session' } })).resolves.toMatchObject({ ok: false, admissionPredicate: 'session_target' });
    await expect(authorizeMachineRpcRequest({ ...request,
      authorization: { kind: 'session.write', sessionId: 'own-session' } })).resolves.toEqual({ ok: true });
  });
  it('delivers managed webhook registration only to the operation’s admitted Account and Machine', async () => {
    const boundary: MachineRpcAdmissionBoundary = {
      machineId: 'watcher',
      resolveInstallationId: () => 'watcher-installation',
      resolveCustodianAccountId: async () => 'endpoint-account',
      resolveHomeServerIdentityId: async () => 'endpoint-home',
      verifyMachineAdmission: async () => true,
    };
    const writes: string[] = [];
    const rpc = new RpcHandlerManager({
      scopePrefix: 'watcher', localMachineId: 'watcher', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, boundary, source),
    });
    const operation = { endpointId: formatPluginWebhookEndpointIdV1(new Uint8Array(16).fill(1)), operationId: 'fixture-setup' };
    const authorization = {
      kind: 'plugin.webhook.managed.serverOrigin' as const,
      accountId: 'endpoint-account', machineId: 'watcher',
    };
    const request = {
      method: 'watcher:plugin.webhook.managed',
      authorization,
      params: {
        kind: 'register' as const, ...operation, publicUrl: 'https://fixture.example/v1/plugins/webhooks/opaque',
        materializationId: 'watcher-github', repositoryId: '42', signingSecret: 'fixture-signing-secret',
        binding: { v: 1 as const, automationId: 'automation-1', triggerId: 'trigger-1',
          triggerRevision: 1, triggerKind: 'pluginEvent' as const,
          eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' },
          sourceSelectorId: '00000000-0000-4000-8000-000000000002' },
        storedDefinitionEnvelope: { t: 'plain' as const, v: { fixture: true } },
      },
    };
    // The remote write is the only effect under the gate. Home socket trust and
    // the credentialed plugin writer are proved separately in their composed fixtures.
    rpc.registerHandler('plugin.webhook.managed', async () => {
      writes.push(operation.operationId);
      return { kind: 'registered', hookId: '123' };
    });
    const foreign = [
      { ...request, authorization: { ...authorization, accountId: 'foreign-account' } },
      { ...request, authorization: { ...authorization, machineId: 'foreign-machine' } },
    ];
    for (const attempt of foreign) {
      await expect(rpc.handleRequest(attempt, undefined, 'authenticated_home_socket'))
        .resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
    }
    await expect(rpc.handleRequest(request))
      .resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
    expect(writes).toEqual([]);
    await expect(rpc.handleRequest(request, undefined, 'authenticated_home_socket'))
      .resolves.toEqual({ kind: 'registered', hookId: '123' });
    expect(writes).toEqual([operation.operationId]);
  });

  it('accepts SCM work evidence stamps only through authenticated Home ingress with existing Machine admission', async () => {
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    // The Home permit verifier is the network boundary. Keep manager dispatch,
    // source admission, SCM registration and per-Session refusal handling real.
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine', resolveInstallationId: () => 'installation',
      resolveCustodianAccountId: async () => 'owner', resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: async () => true };
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, boundary, source) });
    registerScmHandlers(rpc, process.cwd(), { machineId: 'machine',
      accessPolicy: { kind: 'restrictedRoots', roots: [process.cwd()] } });
    const request = { method: `machine:${RPC_METHODS.SCM_WORK_EVIDENCE_READ}`, machineAdmission,
      callerAuthority: 'present_user' as const,
      params: { sessions: [
        { sessionId: 'admitted-session', cwd: join(process.cwd(), '..'), turnIds: [] },
        { sessionId: 'session', cwd: process.cwd(), turnIds: [] },
      ] },
      authorization: ScmWorkEvidenceAdmissionSchema.parse({ kind: 'scm.workEvidence.admitted',
        admissions: [{ kind: 'session.write', sessionId: 'admitted-session' },
          { kind: 'refused', sessionId: 'session', errorCode: RPC_ERROR_CODES.FORBIDDEN }] }),
    };
    expect(await rpc.handleRequest(request, undefined, 'authenticated_home_socket')).toEqual({ sessions: [
      { sessionId: 'admitted-session', status: 'error', evidence: [], branchEvidence: [], errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH },
      { sessionId: 'session', status: 'error', evidence: [], branchEvidence: [], errorCode: RPC_ERROR_CODES.FORBIDDEN },
    ] });
    // A genuine Machine permit does not let a direct caller mint Session proofs.
    expect(await rpc.handleRequest(request)).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
    // A custodian Agent's daemon placement does not supply the evidence method's Home stamp.
    expect(await authorizeMachineRpcRequest({ ...request, authorization: undefined,
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'admitted-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: 'default', requestId: 'read-evidence' },
    }, { ...boundary, readAgentIsolation: () => ({ enabled: false }) }, 'authenticated_home_socket'))
      .toMatchObject({ ok: false, admissionPredicate: 'session_authorization' });
    for (const authorization of [undefined, { kind: 'scm.workEvidence' as const, sessionIds: ['session'] },
      { kind: 'session.write' as const, sessionId: 'session' }]) {
      expect(await rpc.handleRequest({ ...request, authorization }, undefined, 'authenticated_home_socket'))
        .toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
    }
    expect(await rpc.handleRequest({ ...request, machineAdmission: { ...machineAdmission, installationId: 'replaced' } },
      undefined, 'authenticated_home_socket')).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
  });

  it.each(['native', 'account-owned', 'other-installation', 'other-custodian'] as const)(
    'keeps managed installation socket custody native-only (%s)', async scenario => {
      const controller = scenario === 'account-owned' ? undefined
        : { machineId: 'controller', installationId: scenario === 'other-installation' ? 'other' : 'installation' };
      const params = { homeId: 'home', managedId: 'managed', requestId: 'request', operationId: 'operation', taskId: 'task',
        controller, expectedIntentRevision: 1,
        resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native' } },
        expectedPromptKind: 'ssh.trustHost' as const, answer: { accepted: true } };
      const result = await authorizeMachineRpcRequest({ method: `controller:${RPC_METHODS.CAPABILITIES_INVOKE}`,
        params: { id: 'tool.systemTasks', method: 'respond', params },
        authorization: { kind: 'machine.managedInstallation.serverOrigin', actorAccountId: 'owner', custodianAccountId: 'owner',
          purpose: { homeId: params.homeId, managedId: params.managedId, requestId: params.requestId,
            operationId: params.operationId, taskId: params.taskId, controller, expectedIntentRevision: params.expectedIntentRevision,
            resource: params.resource, expectedPromptKind: params.expectedPromptKind, phase: 'answer' } },
      }, { machineId: 'controller', resolveInstallationId: () => 'installation',
        resolveCustodianAccountId: async () => scenario === 'other-custodian' ? 'other' : 'owner',
        resolveHomeServerIdentityId: async () => 'home', verifyMachineAdmission: async () => true }, 'authenticated_home_socket');
      expect(result).toMatchObject({ ok: scenario === 'native' });
    });

  it('admits an arming attestation only from Home for the exact controller and scope', async () => {
    const scope = {
      v: 1 as const, homeId: 'srv_arming_home', accountId: 'requester', automationId: 'automation',
      templateVersion: 1, armingGrantId: '62f4b790-e312-4b1c-88a5-f04bcb3cce54', presetId: 'preset',
      resources: [], capability: 'restrictedEnrollmentAndFirstRun' as const,
      delegate: { kind: 'teamController' as const, accountId: 'owner', machineId: 'controller', installationId: 'installation' },
    };
    const request = { method: `controller:${RPC_METHODS.CAPABILITIES_INVOKE}`,
      params: { id: 'tool.systemTasks', method: 'attestAutomationArmingKey', params: scope },
      authorization: { kind: 'automation.controllerArmingKey.serverOrigin' as const, scope } };
    const machine = { machineId: 'controller', resolveInstallationId: () => 'installation',
      resolveCustodianAccountId: async () => 'owner', resolveHomeServerIdentityId: async () => scope.homeId,
      verifyMachineAdmission: async () => true };
    await expect(authorizeMachineRpcRequest(request, machine, 'authenticated_home_socket')).resolves.toMatchObject({ ok: true });
    await expect(authorizeMachineRpcRequest(request, machine)).resolves.toMatchObject({ ok: false });
    await expect(authorizeMachineRpcRequest({ ...request, params: { ...request.params, params: { ...scope, presetId: 'other' } } },
      machine, 'authenticated_home_socket')).resolves.toMatchObject({ ok: false });
    await expect(authorizeMachineRpcRequest(request, { ...machine, resolveInstallationId: () => 'displaced' },
      'authenticated_home_socket')).resolves.toMatchObject({ ok: false });
  });

  it('admits retained SOURCE Service Start to the installed payload finalizer before its child review', async () => {
    const keys = installationKeyPairFixture();
    const workspace = WorkspaceRefV1Schema.parse({ id: 'destination-workspace', serverId: 'home', machineId: 'worker',
      rootPath: '/worker/project', projectKey: 'project', createdAtMs: 1 });
    const move = ProjectServiceRelocateInputV1Schema.parse({ workspace: { serverId: 'home', refId: 'source-workspace' }, sourceMachineId: 'source',
      serviceName: 'web', requestId: 'move', currentTarget: { kind: 'managed_service', managedServiceId: 'incumbent',
        machineId: 'source', workspaceId: 'source-workspace', cwd: '/source/project',
        declaration: { workspaceRefId: 'source-workspace', selection: { kind: 'manifest', name: 'web' } } },
      selectedTarget: { machineId: 'worker' }, destination: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker' } },
      desiredPlacement: { workspace: { serverId: 'home', refId: 'source-workspace' }, serviceName: 'web',
        expectedRevision: 'absent', expected: { kind: 'absent' },
        value: { runsOn: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker' } }, unavailable: 'fail' } } });
    const envelope = { v: 1 as const, requestId: 'reviewed-move', target: { kind: 'machine' as const, machineId: 'source' }, input: move };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'source-root', binding: {
      serverIdentityId: 'home', accountId: 'requester', custodianAccountId: 'requester',
      authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
      actionId: 'projects.service.relocate', machineId: 'source', installationId: 'source-installation',
      target: envelope.target, requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
    const admission = { actorAccountId: 'requester', custodianAccountId: 'company', machineId: 'worker',
      installationId: 'worker-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const method = `worker:${RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START}`;
    const params = projectServiceMoveStartInput(move, workspace);
    const execution = createExternalActionSourceMachineRpcExecution({ authorization: root, target: root.binding.target,
      sourceMachineId: 'source', sourceInstallationId: 'source-installation', effectActionId: 'localServices.launcher.start',
      method, requestId: 'child', params, privateKey: keys.secretKey });
    const source = WorkspaceSyncSourceExecutionV1Schema.parse({ method, params, requestId: 'child', originalActionEnvelope: envelope,
      externalActionExecution: execution });
    const request = { method, params, callerAuthority: 'present_user' as const, machineAdmission: admission,
      callerInputAuthorization: root, workspaceSyncSourceExecution: source };
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'worker', resolveInstallationId: () => 'worker-installation',
      resolveCustodianAccountId: async () => 'company', resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: async received => sameStrictJsonValue(received.workspaceSyncSourceExecution, source) };
    expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
    for (const machineAdmission of [{ ...admission, installationId: 'replacement' }, { ...admission, custodianAccountId: 'foreign' }]) {
      expect(await authorizeMachineRpcRequest({ ...request, machineAdmission }, boundary)).toMatchObject({ ok: false });
    }
  });
  it.each(['deploy', 'catalog create'] as const)('retains exact deployment child currentness for Home verification and RPC dispatch (%s root)', async rootKind => {
    const keys = installationKeyPairFixture();
    const controller = installationKeyPairFixture();
    const context = { actorAccountId: 'requester', custodianAccountId: 'company', machineId: 'member',
      installationId: 'member-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'member', actionId: 'deployments.deploy',
      machineId: context.machineId, installationId: context.installationId, deploymentId: 'receipt', actionOperationId: 'operation', phase: 'activate', selectedDeploymentId: 'receipt', input: { serverId: 'home',
        environmentId: 'environment', targetLinkId: 'link', expectedRevision: 1, expectedTargetLinkRevision: 1,
        requestKey: rootKind === 'catalog create' ? 'root-request' : 'deploy-request',
        contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 } });
    if (job.kind !== 'member') throw new Error('Expected member fixture');
    const target = { kind: 'machine' as const, machineId: 'controller' };
    const rootInput = rootKind === 'deploy' ? job.input : { serverId: 'home', projectSourceId: 'source',
      requestKey: 'catalog-allocation', name: 'Web', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
      definition: { from: 'catalogApp', templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
        ref: { kind: 'content', digest: `sha256:${'c'.repeat(64)}` } } } };
    const rootActionId = rootKind === 'deploy' ? job.actionId : 'deployments.environments.create';
    const originalActionEnvelope = { v: 1 as const, requestId: 'root-request', target, input: rootInput };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'retained-deployment-root', binding: {
      accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
      custodianAccountId: 'company', serverIdentityId: 'home', machineId: 'controller', installationId: 'controller-installation',
      actionId: rootActionId, requestId: originalActionEnvelope.requestId, target,
      deploymentChildRoot: true,
      ...(rootKind === 'catalog create' ? { deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(rootActionId, rootInput),
        // Home binds the catalog Create root's reviewed child plan at mint.
        deploymentReviewedChildPlan: selectDeploymentReviewedChildPlanV1({ actionId: rootActionId, deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(rootActionId, rootInput) }) } : {}),
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
    } });
    const method = `${context.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
    const requestId = '0123456789abcdef0123456789abcdef';
    const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, job, { method, callId: requestId });
    const deploymentChildRouting = projectDeploymentChildRoutingV1(job);
    const reviewedChild = rootKind === 'catalog create' ? { actionId: job.actionId, role: 'template.deploy',
      inputDigest: computeActionInputApprovalDigestV1(job.actionId, job.input) } : undefined;
    const workspaceSyncSourceExecution = WorkspaceSyncSourceExecutionV1Schema.parse({ method, requestId, params, originalActionEnvelope,
      externalActionExecution: { v: 1, authorization: root, effectActionId: job.actionId, target,
        installationId: root.binding.installationId, deploymentChildRouting, ...(reviewedChild ? { reviewedChild } : {}), machineSignature: signExternalActionMachineRpcRequestV1({
          authorizationToken: root.token, effectActionId: job.actionId, target, installationId: root.binding.installationId,
          method, requestId, params, deploymentChildRouting, ...(reviewedChild ? { reviewedChild } : {}), privateKey: controller.secretKey }) } });
    let status = 200;
    let expectedExecution = workspaceSyncSourceExecution;
    let expectedAuthorization = root;
    // Home HTTP is the external boundary; local packet admission and receiver signing stay real.
    const network = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      expect(url).toBe('https://home.invalid/v1/machines/member/admission/verify');
      const body = raw as { context: typeof context; method: string; callerInputAuthorization: typeof root;
        workspaceSyncSourceExecution: typeof workspaceSyncSourceExecution; proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      expect(body.context).toEqual(context);
      expect(body.workspaceSyncSourceExecution).toEqual(expectedExecution);
      expect(body.callerInputAuthorization).toEqual(expectedAuthorization);
      expect(verifyMachineInstallationProof({ payload: { version: 1, machineId: context.machineId,
        installationId: context.installationId, accountId: context.custodianAccountId,
        rpcAdmission: { context, method, callerInputAuthorization: expectedAuthorization, workspaceSyncSourceExecution: expectedExecution } },
        proof: body.proof, publicKey: keys.publicKey })).toBe(true);
      return { status, data: { v: 1, ok: true } };
    });
    const input = { context, method, callerInputAuthorization: root, workspaceSyncSourceExecution,
      privateKey: keys.secretKey, daemonToken: 'company-daemon', serverHttpBaseUrl: 'https://home.invalid' };
    try {
      const verified = await verifyMachineRpcAdmissionCurrent(input);
      expect({ verified, homeReads: network.mock.calls.length }).toEqual({ verified: true, homeReads: 1 });
      if (rootKind === 'catalog create') {
      const channel = await createRequesterCurrentnessSocketHarness();
      const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root,
        purpose: { kind: 'machine_rpc', method: RPC_METHODS.DAEMON_DEPLOYMENT_CHILD, params: job,
          recipient: { machineId: context.machineId, installationId: context.installationId } },
        credentials: { token: ({ token: 'requester-account', credentialProvenance: 'stored_session', encryption: null }).token }, accountProofKeys: resolveAccountProofKeys({ token: 'requester-account', credentialProvenance: 'stored_session', encryption: null }),
        ...installationRecipientFixture(keys), randomBytes: tweetnacl.randomBytes });
      expectedAuthorization = sealed;
      expectedExecution = { ...workspaceSyncSourceExecution, externalActionExecution: {
        ...workspaceSyncSourceExecution.externalActionExecution, authorization: sealed } };
      const installed = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
        installationId: context.installationId, createdAt: 1, publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'),
        privateKey: Buffer.from(keys.secretKey).toString('base64url') });
      const accountHttp = vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/profile') return { status: 200, data: { id: 'requester' } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        throw new Error('Unexpected requester HTTP read');
      });
      try {
      const boundary: MachineRpcAdmissionBoundary = { machineId: context.machineId,
        resolveInstallationId: () => context.installationId, resolveCustodianAccountId: async () => context.custodianAccountId,
        resolveHomeServerIdentityId: async () => 'home',
        verifyMachineAdmission: received => verifyMachineRpcAdmissionCurrent({ ...received,
          privateKey: keys.secretKey, daemonToken: input.daemonToken, serverHttpBaseUrl: input.serverHttpBaseUrl }) };
      const diagnostics: unknown[] = [];
      const rpc = new RpcHandlerManager({ scopePrefix: context.machineId, localMachineId: context.machineId,
        encryptionMode: 'plain', logger: (_message, data) => diagnostics.push(data),
        prepareRequesterAccountContext: input => prepareInstalledRequesterAccountActionContext({ ...input,
          purpose: input.purpose ?? { kind: 'external_action' },
          machineId: context.machineId, serverId: 'home', serverHttpBaseUrl: 'https://home.invalid',
          resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: context.machineId, serverIdentityId: 'home' }),
          createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()) }),
        authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, boundary, source) });
      rpc.registerHandler(RPC_METHODS.DAEMON_DEPLOYMENT_CHILD, async received => {
        expect(received).toEqual(job);
        return { deploymentId: job.deploymentId };
      });
      const result = await rpc.handleRequest({ method, params, requestId, callerAuthority: 'present_user',
        machineAdmission: context, callerInputAuthorization: sealed, workspaceSyncSourceExecution: expectedExecution, originalActionEnvelope });
      expect(await socketRpcCodec.decodeResult({ mode: 'plain' }, { ok: true, result }, requestId), JSON.stringify(diagnostics)).toEqual({ deploymentId: job.deploymentId });
      } finally { installed.mockRestore(); accountHttp.mockRestore(); await channel.close(); }
      }
      expectedExecution = workspaceSyncSourceExecution;
      expectedAuthorization = root;
      network.mockClear();
      status = 403;
      expect(await verifyMachineRpcAdmissionCurrent(input)).toBe(false);
      expect(network).toHaveBeenCalledTimes(1);
      network.mockClear();
      for (const refused of [
        { ...input, method: `another-member:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}` },
        { ...input, context: { ...context, actorAccountId: 'unrelated-account' } },
        { ...input, context: { ...context, installationId: 'replaced-installation' } },
        { ...input, workspaceSyncSourceExecution: { ...workspaceSyncSourceExecution, externalActionExecution: {
          ...workspaceSyncSourceExecution.externalActionExecution, effectActionId: 'deployments.rollback' as const } } },
      ]) expect(await verifyMachineRpcAdmissionCurrent(refused)).toBe(false);
      expect(network).not.toHaveBeenCalled();
    } finally { network.mockRestore(); }
  });

  it('admits cross-Machine deployments.deploy review child on a same-Account PQC E2EE peer and refuses foreign custodians', async () => {
    const seed = new Uint8Array(32).fill(41);
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(seed);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentRoot = new Uint8Array(32).fill(42);
    const controllerKeys = installationKeyPairFixture(new Uint8Array(32).fill(43));
    const peerKeys = installationKeyPairFixture(new Uint8Array(32).fill(44));
    const encryption = { type: 'dataKey' as const, machineKey, publicKey };
    const signIn = (sub: string, kind: 'account' | 'terminal', authority: 'present_user' | 'account_automation') =>
      `e30.${Buffer.from(JSON.stringify({ sub, provenance: { v: 1, kind, authority } })).toString('base64url')}.signature`;
    const requesterToken = signIn('bob', 'account', 'present_user');
    const encryptedSettings = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), kind: 'account_settings',
      material: { type: 'contentRoot', contentRoot }, payload: { workDepthLimit: 4 }, randomBytes: tweetnacl.randomBytes,
    });
    const target = { kind: 'machine' as const, machineId: 'controller-nl1' };
    const job = DeploymentChildRpcV1Schema.parse({
      v: 1, kind: 'review', actionId: 'deployments.deploy',
      machineId: 'peer-nl3', installationId: 'peer-nl3-installation',
      input: {
        serverId: 'home', environmentId: 'env-1', targetLinkId: 'link-1',
        expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'deploy-key-1',
        contentArtifactId: 'candidate-artifact-1', contentHeaderVersion: 1, contentBodyVersion: 1,
      },
    });
    const rootInput = { serverId: 'home', environmentId: 'env-1', targetLinkId: 'link-1', requestKey: 'deploy-key-1' };
    const originalActionEnvelope = { v: 1 as const, requestId: 'root-deploy-req', target, input: rootInput };
    const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'retained-deploy-root', binding: {
        accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
        custodianAccountId: 'bob', serverIdentityId: 'home', machineId: 'controller-nl1',
        installationId: 'controller-nl1-installation', actionId: 'deployments.deploy',
        requestId: originalActionEnvelope.requestId, target, environmentId: 'env-1', deploymentChildRoot: true,
        deploymentCandidatePublication: createDeploymentCandidatePublicationV1({
          accountId: 'bob', serverIdentityId: 'home', actionId: 'deployments.deploy',
          requestId: originalActionEnvelope.requestId, requestEnvelopeDigest, environmentId: 'env-1',
          source: { id: 'source-1', revision: 1 },
        }),
        requestEnvelopeDigest,
      },
    });
    const method = `peer-nl3:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
    const requestId = '1123456789abcdef0123456789abcdef';
    const deploymentChildRouting = projectDeploymentChildRoutingV1(job);
    const sealed = sealExternalActionRequesterAccountContextV1({
      authorization: root,
      purpose: { kind: 'machine_rpc', method: RPC_METHODS.DAEMON_DEPLOYMENT_CHILD, params: job,
        recipient: { machineId: 'peer-nl3', installationId: 'peer-nl3-installation' } },
      credentials: await encodeRequesterCredentials({ token: requesterToken, encryption }), accountProofKeys: resolveAccountProofKeys({ token: requesterToken, encryption }),
      ...installationRecipientFixture(peerKeys), randomBytes: tweetnacl.randomBytes,
    });
    const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, job, { method, callId: requestId });
    const execution = WorkspaceSyncSourceExecutionV1Schema.parse({
      method, requestId, params, originalActionEnvelope,
      externalActionExecution: {
        v: 1, authorization: sealed, effectActionId: 'deployments.deploy', target,
        installationId: root.binding.installationId, deploymentChildRouting,
        machineSignature: signExternalActionMachineRpcRequestV1({
          authorizationToken: sealed.token, requesterAccountContext: sealed.requesterAccountContext,
          effectActionId: 'deployments.deploy', target, installationId: root.binding.installationId,
          method, requestId, params, deploymentChildRouting, privateKey: controllerKeys.secretKey,
        }),
      },
    });
    const installed = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
      version: 1, installationId: 'peer-nl3-installation', createdAt: 1,
      publicKey: Buffer.from(peerKeys.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(peerKeys.secretKey).toString('base64url'),
    });
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { v: 1, ok: true } });
    const getSpy = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'bob' } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'encrypted', c: encryptedSettings }, version: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 1, accountScopedWriteV2At: 1, updatedAt: 1,
        signingKeyFingerprint: 'bob-signing', contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
      } };
      throw new Error(`Unexpected requester HTTP read ${url}`);
    });
    const channel = await createRequesterCurrentnessSocketHarness();
    try {
      const runPeer = async (peerCustodianAccountId: string, authenticatedOwnAccountId: string) => {
        const machineAdmission = {
          actorAccountId: 'bob', custodianAccountId: peerCustodianAccountId,
          machineId: 'peer-nl3', installationId: 'peer-nl3-installation',
          role: 'use' as const, encryptionMode: 'e2ee' as const,
        };
        const boundary: MachineRpcAdmissionBoundary = {
          machineId: 'peer-nl3', resolveInstallationId: () => 'peer-nl3-installation',
          resolveCustodianAccountId: async () => peerCustodianAccountId,
          resolveHomeServerIdentityId: async () => 'home',
          verifyMachineAdmission: received => verifyMachineRpcAdmissionCurrent({
            ...received, privateKey: peerKeys.secretKey, daemonToken: 'peer-daemon', serverHttpBaseUrl: 'https://home.invalid',
          }),
        };
        const rpc = new RpcHandlerManager({
          scopePrefix: 'peer-nl3', localMachineId: 'peer-nl3', encryptionMode: 'plain',
          prepareRequesterAccountContext: input => prepareInstalledRequesterAccountActionContext({
            ...input, purpose: input.purpose ?? { kind: 'external_action' },
            machineId: 'peer-nl3', serverId: 'home', serverHttpBaseUrl: 'https://home.invalid',
            ownCredentials: { token: signIn(authenticatedOwnAccountId, 'terminal', 'account_automation'), encryption: { ...encryption, contentRoot } },
            resolveAuthenticatedOwnAccountId: async () => authenticatedOwnAccountId,
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'peer-nl3', serverIdentityId: 'home' }),
            createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()),
          }),
          authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, boundary, source),
        });
        rpc.registerHandler(RPC_METHODS.DAEMON_DEPLOYMENT_CHILD, async received => ({ ok: true, reviewed: received }));
        const raw = await rpc.handleRequest({
          method, params, requestId, callerAuthority: 'present_user',
          machineAdmission, callerInputAuthorization: sealed, workspaceSyncSourceExecution: execution, originalActionEnvelope,
        });
        return socketRpcCodec.decodeResult({ mode: 'plain' }, { ok: true, result: raw }, requestId);
      };

      // Foreign peer custodian or mismatched local Account must still be refused (cross-person isolation).
      const notThisAccount = { effectAttempted: false, failureCause: { errorCode: 'target_not_local' } };
      await expect(runPeer('alice', 'bob')).resolves.toMatchObject(notThisAccount);
      await expect(runPeer('bob', 'alice')).resolves.toMatchObject(notThisAccount);

      // Same-Account peer Machine must retain its local contentRoot and admit the review child.
      await expect(runPeer('bob', 'bob')).resolves.toEqual({ ok: true, reviewed: job });
    } finally {
      installed.mockRestore(); postSpy.mockRestore(); getSpy.mockRestore(); await channel.close();
    }
  });

  it('keeps retained SOURCE roots bound to the exact current requester-owned TARGET admission', async () => {
    const machineAdmission = { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'target-child',
      installationId: 'target-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-retained-source-root', binding: {
      accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
      custodianAccountId: 'requester', serverIdentityId: 'home', machineId: 'source-child', installationId: 'source-installation',
      actionId: 'session.handoff', requestId: 'move-target', requestEnvelopeDigest: 'A'.repeat(43),
      target: { kind: 'machine', machineId: 'source-child' }, handoffAdmission: { sessionId: 'source-session',
        sourceMachineId: 'source-child', sourceInstallationId: 'source-installation',
        targetMachineId: machineAdmission.machineId, targetInstallationId: machineAdmission.installationId },
    } });
    const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1,
      sourceWriter: { machineId: 'source-controller', installationId: 'source-controller-installation' },
      source: { v: 1, phase: 'prepare', operationId: root.binding.requestId, accountServerId: 'home',
        sourceMachineId: 'source-child', sourceRootPath: '/source/workspace', sourceSessionId: 'source-session',
        sourceContext: { machineAdmission: { ...machineAdmission, machineId: 'source-child', installationId: 'source-installation' },
          callerAuthority: 'present_user', workspaceWrites: 'allow' } },
      target: { v: 1, phase: 'preflight', operationId: root.binding.requestId, accountServerId: 'home',
        targetMachineId: machineAdmission.machineId, targetRootPath: '/target/workspace' },
    });
    const request = { method: `${machineAdmission.machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`,
      params: { v: 1, operationId: root.binding.requestId, serverId: 'home', machineId: machineAdmission.machineId, targetPath: '/target/workspace' },
      callerAuthority: 'present_user' as const, machineAdmission, callerInputAuthorization: root, workspaceSyncSourceWriterTargetRouting: routing };
    let current = true;
    // Current Home verification is the network boundary; routing, signed-root
    // projection and requester identity remain the real admission owners.
    const boundary: MachineRpcAdmissionBoundary = { machineId: machineAdmission.machineId,
      resolveInstallationId: () => machineAdmission.installationId, resolveCustodianAccountId: async () => 'requester',
      resolveHomeServerIdentityId: async () => 'home', verifyMachineAdmission: async () => current };
    expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
    const rejectedCases = [
      ['missing writer-target route', { ...request, workspaceSyncSourceWriterTargetRouting: undefined }],
      ['foreign target Machine', { ...request, machineAdmission: { ...machineAdmission, machineId: 'foreign-target' } }],
      ['foreign installation', { ...request, machineAdmission: { ...machineAdmission, installationId: 'foreign-installation' } }],
      ['foreign actor', { ...request, machineAdmission: { ...machineAdmission, actorAccountId: 'foreign-actor' } }],
      ['foreign SOURCE root binding', { ...request, callerInputAuthorization: { ...root, binding: { ...root.binding, machineId: 'foreign-source' } } }],
      ['foreign target root', { ...request, workspaceSyncSourceWriterTargetRouting: { ...routing, target: { ...routing.target, targetRootPath: '/foreign-root' } } }],
      ['wrong native phase', { ...request, workspaceSyncSourceWriterTargetRouting: { ...routing, target: { ...routing.target, phase: 'prepare' as const } } }],
      ['raw file method with retained route', { ...request, method: `${machineAdmission.machineId}:${RPC_METHODS.READ_FILE}`, params: { path: '/private' } }],
    ] as const;
    const targetRpc = new RpcHandlerManager({ scopePrefix: machineAdmission.machineId,
      localMachineId: machineAdmission.machineId, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: incoming => authorizeMachineRpcRequest(incoming, boundary) });
    // Production registration remains real. No native service is installed:
    // malformed proof must be refused before any target effect can be reached.
    registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: targetRpc });
    registerReadFileHandler(targetRpc, { workingDirectory: '/target/workspace', accessPolicy: { kind: 'osUser' },
      getAdditionalAllowedReadDirs: () => [],
      effectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }) });
    for (const [index, [name, refused]] of rejectedCases.entries()) {
      expect(await targetRpc.handleRequest(refused), `Target admission negative ${index}: ${name}`)
        .toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    }
    // Physical target ownership belongs to its native Workspace mapper after
    // the exact routed Home proof; it cannot mint unrestricted file authority.
    const physicalTarget = { ...boundary, resolveCustodianAccountId: async () => 'company' };
    expect(await authorizeMachineRpcRequest(request, physicalTarget)).toEqual({ ok: true });
    for (const method of [RPC_METHODS.READ_FILE, RPC_METHODS.BASH]) {
      expect(await authorizeMachineRpcRequest({ ...request, method: `${machineAdmission.machineId}:${method}`,
        params: { path: '/private', command: 'pwd' } }, physicalTarget)).toMatchObject({ ok: false });
    }
    current = false;
    expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, admissionPredicate: 'machine_currentness' });
  });
  it('preserves owned Account automation and native owner-Agent terminal admission without granting raw Session deputies', async () => {
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine', resolveInstallationId: () => 'installation',
      resolveHomeServerIdentityId: async () => 'home', resolveCustodianAccountId: async () => 'owner',
      verifyMachineAdmission: async () => true };
    const caller = { kind: 'session' as const, sessionId: 'owner-agent', starterDepth: 0, turnDepth: 0 };
    // Native filesystem/transfer and MCP effects decide custody at their
    // registered owners: see the file/no-port test below and the installed
    // rpcHandlers.filesystem.memberIdentity / rpcHandlers.mcpServers.*composed suites.
    for (const method of [RPC_METHODS.SCM_STATUS_SNAPSHOT, RPC_METHODS.SCM_WORKSPACE_WATCH, RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST,
      RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE, RPC_METHODS.DAEMON_TERMINAL_ENSURE, RPC_METHODS.PREVIEW_ENV]) {
      const request = { method: `machine:${method}`, params: {}, machineAdmission, callerAuthority: 'account_automation' as const };
      expect(await authorizeMachineRpcRequest(request, boundary), method).toEqual({ ok: true });
      // Member terminal placement and isolation are decided by the registered
      // terminal owner (rpcHandlers.terminal.test.ts member Use refusals).
      const memberRefusal = method === RPC_METHODS.DAEMON_TERMINAL_ENSURE
        ? { ok: true }
        : { ok: false, errorCode: method === RPC_METHODS.PREVIEW_ENV ? RPC_ERROR_CODES.FORBIDDEN : 'agent_isolation_unavailable' };
      // A person's local repository read reaches the SCM owner, which runs it whole in their
      // member process; other source control needs Manage (MEMBER-SCM-READ-1114, SEC-FORKC-1115F).
      const memberUse = method === RPC_METHODS.SCM_STATUS_SNAPSHOT || method === RPC_METHODS.SCM_WORKSPACE_WATCH ? { ok: true }
        : method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST || method === RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE
          ? { ok: false, errorCode: 'machine_manage_required' } : memberRefusal;
      expect(await authorizeMachineRpcRequest({ ...request, machineAdmission: { ...machineAdmission, actorAccountId: 'member', role: 'use' } }, boundary), method)
        .toMatchObject(memberUse);
      const ownerAgent = await authorizeMachineRpcRequest({ ...request, localActionContext: { actionCaller: caller } }, boundary);
      // Coordination's D1 ruling admits only the owner's native terminal open;
      // the installed receiver still owns placement and all control custody.
      expect(ownerAgent, method).toMatchObject(method === RPC_METHODS.DAEMON_TERMINAL_ENSURE
        ? { ok: true } : memberRefusal);
      expect(await authorizeMachineRpcRequest({ ...request,
        machineAdmission: { ...machineAdmission, actorAccountId: 'member' }, localActionContext: { actionCaller: caller } }, boundary), method)
        .toMatchObject(memberRefusal);
    }
  });
  it('leaves native-finalized Project, Session and Manage Bash payloads to their registered owner, but refuses unowned deputies', async () => {
    const machineAdmission = { actorAccountId: 'member', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine', resolveInstallationId: () => 'installation',
      resolveHomeServerIdentityId: async () => 'home', resolveCustodianAccountId: async () => 'owner',
      verifyMachineAdmission: async () => true };
    const nativeMethods = [RPC_METHODS.DAEMON_COMPUTER_PERSONAL_ACTION_EXECUTE, ...Object.values(PROJECT_FINITE_ACTION_RPC_METHODS_V1),
      ...collectActionSpecRpcMethodsForScopes(ACTION_SPECS, [...SESSION_SPAWN_NEW_RPC_SCOPES, ...MACHINE_SESSION_LIFECYCLE_RPC_SCOPES])];
    for (const method of nativeMethods) expect(await authorizeMachineRpcRequest({ method: `machine:${method}`,
      params: { sessionId: 'session', parentSessionId: 'session', replay: { previousSessionId: 'session' } }, machineAdmission, callerAuthority: 'account_automation',
      ...(resolveSocketRpcSessionWriteAuthorizationMethod(`machine:${method}`)
        ? { authorization: { kind: 'session.write' as const, sessionId: 'session' } } : {}),
    }, boundary), method).toEqual({ ok: true });
    expect(await authorizeMachineRpcRequest({ method: `machine:${RPC_METHODS.BASH}`, params: {},
      machineAdmission: { ...machineAdmission, role: 'manage' }, callerAuthority: 'account_automation' }, boundary))
      .toEqual({ ok: true });
    // A Use member's local repository read, and their forge work with their own accounts (owner ruling 2026-11-26),
    // reach the SCM owner (member process); a comparison on this Machine's stored credentials stays refused.
    expect(await authorizeMachineRpcRequest({ method: `machine:${RPC_METHODS.SCM_STATUS_SNAPSHOT}`, params: {}, machineAdmission,
      callerAuthority: 'account_automation' }, boundary)).toEqual({ ok: true });
    expect(await authorizeMachineRpcRequest({ method: `machine:${RPC_METHODS.SCM_PULL_REQUEST_LIST}`, params: {}, machineAdmission,
      callerAuthority: 'account_automation' }, boundary)).toEqual({ ok: true });
    expect(await authorizeMachineRpcRequest({ method: `machine:${RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE}`, params: {}, machineAdmission,
      callerAuthority: 'account_automation' }, boundary)).toMatchObject({ ok: false, errorCode: 'machine_manage_required' });
    for (const method of Object.values(PRIVATE_SPAWN_SESSION_RPC_METHODS)) {
      const request = { method: `machine:${method}`, machineAdmission, callerAuthority: 'account_automation' as const };
      expect(await authorizeMachineRpcRequest({ ...request, params: { directory: '/workspace',
        type: 'resume-session', sessionId: 'session', backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } } }, boundary), method)
        .toEqual({ ok: true });
      expect(await authorizeMachineRpcRequest({ ...request, params: { directory: '/workspace',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } } }, boundary), method)
        .toMatchObject({ ok: false, errorCode: 'agent_isolation_unavailable' });
    }
  });
  it.each([RPC_METHODS.READ_FILE, RPC_METHODS.BASH, RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_FILE_READ])('keeps requester isolation for Agent-scoped unrouted %s after genuine current Home proof', async method => {
    const admission = { actorAccountId: 'requester', custodianAccountId: 'company', machineId: 'controller',
      installationId: 'controller-installation', role: method === RPC_METHODS.BASH ? 'manage' as const : 'use' as const,
      encryptionMode: 'plain' as const };
    const key = installationKeyPairFixture();
    const network = vi.spyOn(axios, 'post').mockImplementation(async (_url, raw) => {
      const body = raw as { context: typeof admission; method: string;
        proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      expect(verifyMachineInstallationProof({ payload: { version: 1, machineId: admission.machineId,
        installationId: admission.installationId, accountId: 'company',
        rpcAdmission: { context: body.context, method: body.method } }, proof: body.proof, publicKey: key.publicKey })).toBe(true);
      return { status: 200, data: { v: 1, ok: true } };
    });
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'controller', resolveInstallationId: () => admission.installationId,
      resolveCustodianAccountId: async () => 'company', resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: received => verifyMachineRpcAdmissionCurrent({ ...received, privateKey: key.secretKey,
        daemonToken: 'company-daemon', serverHttpBaseUrl: 'https://home.invalid' }) };
    try {
      const request = { method: `controller:${method}`, params: { path: '/private', command: 'pwd' },
        machineAdmission: admission, callerAuthority: 'present_user' as const,
        localActionContext: { actionCaller: { kind: 'session' as const, sessionId: 'requester-agent', starterDepth: 0, turnDepth: 0 } } };
      if (method === RPC_METHODS.READ_FILE || method === RPC_METHODS.BASH) {
        // Native filesystem and Bash owners consume the admitted identity.
        // Without their native port neither may fall back to daemon execution.
        const rpc = new RpcHandlerManager({ scopePrefix: 'controller', encryptionMode: 'plain', logger: () => {},
          authorizeRequest: incoming => authorizeMachineRpcRequest(incoming, boundary) });
        if (method === RPC_METHODS.BASH) registerBashHandler(rpc, '/private', { resolveHostHomeServerIdentityId: async () => 'home' });
        else registerReadFileHandler(rpc, { workingDirectory: '/private', accessPolicy: { kind: 'osUser' },
            getAdditionalAllowedReadDirs: () => [],
            effectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }) });
        // Host-private Agent context enters through local invocation, not wire DTO fields.
        expect(await rpc.invokeLocal(method, request.params, {
          rpcContext: { machineAdmission: admission, callerAuthority: request.callerAuthority },
          localActionContext: request.localActionContext,
        }))
          .toMatchObject({ success: false, errorCode: method === RPC_METHODS.BASH
            ? 'agent_isolation_unavailable' : 'filesystem_identity_custody_unavailable' });
      } else {
        expect(await authorizeMachineRpcRequest(request, boundary))
          .toMatchObject({ ok: false, errorCode: 'agent_isolation_unavailable' });
      }
    } finally { network.mockRestore(); }
  });
  it('admits owner and Manage raw commands and file reads while protecting Use and Agent custody', async () => {
    await withTempDir('workspace-native-control-raw-deputies-', async root => {
      const path = join(root, 'synthetic-daemon-private.txt');
      const marker = 'synthetic-daemon-private-marker';
      await writeFile(path, marker, { mode: 0o600 });
      const admission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
      let current = true;
      // Current Home access is the external boundary. The actual manager,
      // identity selector, registered file owner and process launch stay real.
      const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine', resolveInstallationId: () => 'installation',
        resolveCustodianAccountId: async () => 'owner', resolveHomeServerIdentityId: async () => 'home',
        verifyMachineAdmission: async () => current };
      const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
        authorizeRequest: request => authorizeMachineRpcRequest(request, boundary) });
      registerReadFileHandler(rpc, { workingDirectory: root, accessPolicy: { kind: 'osUser' },
        getAdditionalAllowedReadDirs: () => [],
        effectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }) });
      registerPathMutationHandlers(createFilesystemEffectRpcRegistrar(rpc,
        createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' })), {
        workingDirectory: root, accessPolicy: { kind: 'osUser' },
        getAdditionalAllowedReadDirs: () => [], getAdditionalAllowedWriteDirs: () => [],
      });
      registerBashHandler(rpc, root, { resolveHostHomeServerIdentityId: async () => 'home' });
      const requests = [
        { method: `machine:${RPC_METHODS.READ_FILE}`, params: { path } },
        { method: `machine:${RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE}`, params: { rootPath: root, path } },
        { method: `machine:${RPC_METHODS.BASH}`, params: { cwd: root, argv: [process.execPath, '-e',
          'process.stdout.write(require("node:fs").readFileSync(process.argv[1],"utf8"))', path] } },
      ];
      for (const request of requests) {
        const nativeFileRead = !request.method.endsWith(RPC_METHODS.BASH);
        const owner = await rpc.handleRequest({ ...request, machineAdmission: admission, callerAuthority: 'present_user' });
        expect(owner, request.method).toMatchObject(request.method.endsWith(RPC_METHODS.BASH)
          ? { success: true, stdout: marker } : { success: true, content: Buffer.from(marker).toString('base64') });
        for (const role of ['use', 'manage'] as const) {
          const member = await rpc.handleRequest({ ...request, machineAdmission: { ...admission, actorAccountId: 'member', role },
            callerAuthority: 'present_user' });
          expect(member).toMatchObject(role === 'manage'
            ? nativeFileRead ? { success: true, content: Buffer.from(marker).toString('base64') } : { success: true, stdout: marker }
            : nativeFileRead ? { success: false, errorCode: 'filesystem_identity_custody_unavailable' }
              : { errorCode: 'agent_isolation_unavailable' });
        }
        expect(await rpc.handleRequest({ ...request, machineAdmission: { ...admission, actorAccountId: 'member', role: 'use' } }))
          .toMatchObject(nativeFileRead ? { success: false, errorCode: 'filesystem_identity_custody_unavailable' }
            : { errorCode: 'agent_isolation_unavailable' });
        expect(await rpc.handleRequest({ ...request, machineAdmission: admission, callerAuthority: 'present_user',
          sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'owner-agent', starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'agent-private-deputy' } }))
          .toMatchObject({ errorCode: expect.stringMatching(/^(agent_isolation_unavailable|RPC_FORBIDDEN)$/u) });
      }
      expect(await rpc.handleRequest({ method: `machine:${RPC_METHODS.DAEMON_FILESYSTEM_DELETE}`,
        params: { rootPath: root, path, recursive: false },
        machineAdmission: { ...admission, actorAccountId: 'member', role: 'use' }, callerAuthority: 'present_user' }))
        .toMatchObject({ success: false, errorCode: 'filesystem_identity_custody_unavailable' });
      expect(await readFile(path, 'utf8')).toBe(marker);
      current = false;
      expect(await rpc.handleRequest({ ...requests[0]!, machineAdmission: admission, callerAuthority: 'present_user' }))
        .toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    });
  });
  it('consumes exact current Machine admission without weakening Session writes', async () => {
    const machineAdmission = { actorAccountId: 'alice', custodianAccountId: 'alice', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    let current = true;
    // The Home verification callback is the network boundary; local target,
    // installation, actor and method-scope checks remain real.
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine', resolveInstallationId: () => 'installation',
      resolveHomeServerIdentityId: async () => 'home',
      resolveCustodianAccountId: async () => 'alice', verifyMachineAdmission: async () => current };
    for (const method of [SESSION_RPC_METHODS.EXECUTION_RUN_STOP, SESSION_RPC_METHODS.EXECUTION_RUN_SEND,
      SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1]) {
      const request = { method: `machine:${method}`, params: { runId: 'run' }, machineAdmission };
      expect(await authorizeMachineRpcRequest(request, boundary), method).toEqual({ ok: true });
      for (const refused of [
        { ...request, machineAdmission: undefined },
        { ...request, method: `other-machine:${method}` },
        { ...request, machineAdmission: { ...machineAdmission, installationId: 'replaced-installation' } },
        { ...request, authorization: { kind: 'session.write' as const, sessionId: 'session' } },
      ]) expect(await authorizeMachineRpcRequest(refused, boundary), method).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      current = false;
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, admissionPredicate: 'machine_currentness' });
      current = true;
    }
    expect(await authorizeMachineRpcRequest({ method: `machine:${SESSION_RPC_METHODS.SESSION_GOAL_SET}`,
      params: { sessionId: 'session' }, machineAdmission }, boundary))
      .toMatchObject({ ok: false, admissionPredicate: 'session_authorization' });
    expect(await authorizeMachineRpcRequest({ method: `session:${SESSION_RPC_METHODS.EXECUTION_RUN_STOP}`,
      params: { sessionId: 'session', runId: 'run' }, authorization: { kind: 'session.write', sessionId: 'session' } }, boundary)).toEqual({ ok: true });
  });
  it('binds strict personal copy previews to either the controller or the physical target without widening other Machine requests', async () => {
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const params = { kind: 'preview', workspace: { serverId: 'home', refId: 'source' }, machineId: 'controller',
      targetMachineId: 'target', targetWorkspaceRefId: 'copy', expectedRelationship: {
        v: 1, relationshipId: 'copy-link', controllerMachineId: 'controller', alphaWorkspaceRefId: 'source',
        betaWorkspaceRefId: 'copy', mode: 'keep_synced', enabled: true, createdAtMs: 1, updatedAtMs: 2,
        contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      } };
    let current = true;
    for (const machineId of ['controller', 'target']) {
      const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId,
        installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
      const boundary: MachineRpcAdmissionBoundary = { machineId, resolveInstallationId: () => 'installation',
        resolveHomeServerIdentityId: async () => 'home',
        resolveCustodianAccountId: async () => 'owner', verifyMachineAdmission: async () => current };
      const request = { method: `${machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT}`, params, machineAdmission,
        callerAuthority: 'present_user' as const };
      expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
      for (const refused of [
        { ...request, machineAdmission: { ...machineAdmission, installationId: 'replaced-installation' } },
        { ...request, machineAdmission: { ...machineAdmission, custodianAccountId: 'foreign-owner' } },
        { ...request, method: `foreign-machine:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT}` },
      ]) expect(await authorizeMachineRpcRequest(refused, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      if (machineId === 'target') {
        for (const refused of [
          { ...request, params: { ...params, targetMachineId: 'foreign-target' } },
          { ...request, params: { ...params, expectedRelationship: undefined } },
          { ...request, params: { ...params, rootPath: '/caller-selected-root' } },
          { ...request, params: { ...params, kind: 'remove' } },
          { ...request, method: `${machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE}` },
          { ...request, method: `${machineId}:${RPC_METHODS.CAPABILITIES_DESCRIBE}` },
        ]) expect(await authorizeMachineRpcRequest(refused, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      }
      current = false;
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      current = true;
    }
  });
  it('distinguishes Home response, schema, transport and cancellation failures without logging credentials or payloads', async () => {
    const context = { actorAccountId: 'never-log-actor', custodianAccountId: 'never-log-owner', machineId: 'never-log-machine',
      installationId: 'never-log-installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const key = installationKeyPairFixture();
    const record = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const network = vi.spyOn(axios, 'post');
    const input = { context, method: `${context.machineId}:${RPC_METHODS.CAPABILITIES_DESCRIBE}`,
      privateKey: key.secretKey, daemonToken: 'never-log-token', serverHttpBaseUrl: 'https://never-log-home.invalid' };
    try {
      network.mockResolvedValueOnce({ status: 429, data: { error: 'never-log-body' } });
      expect(await verifyMachineRpcAdmissionCurrent(input)).toBe(false);
      expect(record).toHaveBeenLastCalledWith('[RPC] Machine admission verification failed', {
        method: RPC_METHODS.CAPABILITIES_DESCRIBE, stage: 'response_status', status: 429,
      });
      network.mockResolvedValueOnce({ status: 200, data: { v: 1, ok: true, unexpected: 'never-log-value' } });
      expect(await verifyMachineRpcAdmissionCurrent(input)).toBe(false);
      expect(record).toHaveBeenLastCalledWith('[RPC] Machine admission verification failed', {
        method: RPC_METHODS.CAPABILITIES_DESCRIBE, stage: 'response_schema', status: 200,
      });
      network.mockRejectedValueOnce(new Error('never-log-transport-secret'));
      expect(await verifyMachineRpcAdmissionCurrent(input)).toBe(false);
      expect(record).toHaveBeenLastCalledWith('[RPC] Machine admission verification failed', {
        method: RPC_METHODS.CAPABILITIES_DESCRIBE, stage: 'transport',
      });
      network.mockRejectedValueOnce(new axios.AxiosError('never-log-network-message', 'ECONNRESET'));
      expect(await verifyMachineRpcAdmissionCurrent({ ...input, method: 'never-log-machine:never-log-method' })).toBe(false);
      expect(record).toHaveBeenLastCalledWith('[RPC] Machine admission verification failed', {
        method: '<unregistered>', stage: 'transport', transportCode: 'ECONNRESET',
      });
      const controller = new AbortController();
      network.mockImplementationOnce(async () => {
        controller.abort();
        throw new axios.CanceledError('never-log-cancel-message');
      });
      expect(await verifyMachineRpcAdmissionCurrent({ ...input, signal: controller.signal })).toBe(false);
      expect(record).toHaveBeenLastCalledWith('[RPC] Machine admission verification failed', {
        method: RPC_METHODS.CAPABILITIES_DESCRIBE, stage: 'request_cancelled',
      });
      expect(JSON.stringify(record.mock.calls)).not.toContain('never-log');
    } finally { network.mockRestore(); record.mockRestore(); }
  });
  it('admits prepared Machine phases after current Home admission while retaining Session attachment admission', async () => {
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const signing = installationKeyPairFixture();
    // Only the Home HTTP boundary is substituted; the signing and admission owners remain real.
    const network = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { v: 1, ok: true },
      statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine', resolveInstallationId: () => 'installation',
      resolveHomeServerIdentityId: async () => 'home',
      resolveCustodianAccountId: async () => 'owner', verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({
        ...input, privateKey: signing.secretKey, daemonToken: 'daemon', serverHttpBaseUrl: 'https://home.invalid',
      }) };
    const request = { method: `machine:${RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT}`, machineAdmission,
      callerAuthority: 'account_automation' as const,
      params: { t: 'prepared_machine_transfer_v1', path: '/machine-transfers/direct/YmluYXJ5/open', httpMethod: 'POST',
        authorizationToken: 'prepared-token', recipientPublicKeyBase64: 'recipient' } };
    try {
      expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
      expect(await authorizeMachineRpcRequest({ ...request, params: { t: 'session_file_download_v1', path: '/private/file' } }, boundary))
        .toEqual({ ok: true });
      for (const refused of [
        { ...request, machineAdmission: undefined },
        { ...request, method: `machine:${RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK}` },
        { ...request, params: { t: 'session_attachment_download_v1', attachmentHandle: { sessionId: 'session' } } },
      ]) expect(await authorizeMachineRpcRequest(refused, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      network.mockResolvedValue({ status: 403, data: { v: 1, ok: false }, statusText: 'Forbidden',
        headers: {}, config: { headers: new AxiosHeaders() } });
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    } finally { network.mockRestore(); }
  });
  it.each([RPC_METHODS.SESSION_FORK, RPC_METHODS.SESSION_FORK_PROVIDER_SAFE, RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY])(
    'binds %s to the source Session in the decrypted request', async method => {
      const params = method === RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY
        ? { replay: { previousSessionId: 'source-session' } }
        : { parentSessionId: 'source-session', sessionId: 'untrusted-selector' };
      const request = { method: `machine:${method}`, params,
        authorization: { kind: 'session.write' as const, sessionId: 'source-session' } };
      expect(await authorizeMachineRpcRequest(request)).toEqual({ ok: true });
      expect(await authorizeMachineRpcRequest({ ...request, authorization: undefined }))
        .toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(await authorizeMachineRpcRequest({ ...request, authorization: { kind: 'session.write', sessionId: 'untrusted-selector' } }))
        .toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    },
  );
  it.each([RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, RPC_METHODS.DAEMON_PLUGIN_UI_ARTIFACT_BYTES_READ])(
    'admits %s through the connected Home regardless of caller-local labels, retaining Machine custody', async method => {
      const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
      let current = true;
      let installationId = 'installation';
      const boundary = { machineId: 'machine', resolveInstallationId: () => installationId,
        resolveHomeServerIdentityId: async () => 'home',
        resolveCustodianAccountId: async () => 'owner', verifyMachineAdmission: async () => current };
      const request = { method: `machine:${method}`, params: { serverId: 'browser-local-home', machineId: 'machine' }, machineAdmission };
      expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
      for (const refused of [
        { ...request, params: { ...request.params, machineId: 'another-machine' } },
        { ...request, machineAdmission: { ...machineAdmission, machineId: 'another-machine' } },
        { ...request, machineAdmission: { ...machineAdmission, custodianAccountId: 'another-owner' } },
      ]) expect(await authorizeMachineRpcRequest(refused, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      installationId = 'replacement';
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      installationId = 'installation';
      current = false;
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    },
  );
  it.each(['owner', 'requester'])('verifies physical TARGET preflight with parent custody independent of child Account %s', async childAccountId => {
    const machineAdmission = { actorAccountId: 'shared-actor', custodianAccountId: childAccountId, machineId: 'target-child',
      installationId: 'target-child-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const receiver = { machineId: 'parent', installationId: 'parent-installation', accountId: 'owner' };
    const workspaceSyncTargetRouting = { v: 1 as const, phase: 'preflight' as const, operationId: 'move-target',
      accountServerId: 'home-1', targetMachineId: 'target-child', targetRootPath: '/child/workspace', targetContext: {
        machineAdmission, callerAuthority: 'account_automation' as const, workspaceWrites: 'deny' as const,
      } };
    const method = `parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`;
    const params = { v: 1, operationId: 'move-target', serverId: 'home-1', machineId: 'target-child', targetPath: '/child/workspace' };
    const key = installationKeyPairFixture();
    let currentParentInstallation = receiver.installationId;
    const network = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      const signer = receiver;
      expect(url).toBe(`https://home.invalid/v1/machines/${signer.machineId}/admission/verify`);
      const body = raw as { context: typeof machineAdmission; method: string; workspaceSyncTargetRouting: typeof workspaceSyncTargetRouting;
        proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      expect(body.context).toEqual(machineAdmission);
      expect(body.workspaceSyncTargetRouting).toEqual(workspaceSyncTargetRouting);
      const payload = { version: 1 as const, machineId: signer.machineId, installationId: signer.installationId, accountId: signer.accountId,
        rpcAdmission: { context: body.context, method: body.method, workspaceSyncTargetRouting: body.workspaceSyncTargetRouting } };
      expect(verifyMachineInstallationProof({ payload, proof: body.proof, publicKey: key.publicKey })).toBe(true);
      expect(verifyMachineInstallationProof({ payload: { ...payload, rpcAdmission: { ...payload.rpcAdmission,
        workspaceSyncTargetRouting: { ...workspaceSyncTargetRouting, targetMachineId: 'foreign-child' } } },
        proof: body.proof, publicKey: key.publicKey })).toBe(false);
      return { status: currentParentInstallation === receiver.installationId ? 200 : 403, data: { v: 1, ok: true },
        statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
    });
    const boundary = { machineId: 'parent', resolveInstallationId: () => currentParentInstallation,
      resolveHomeServerIdentityId: async () => 'home',
      resolveCustodianAccountId: async () => 'owner', verifyMachineAdmission: async (received) => {
        const verification = { ...received, workspaceSyncTargetReceiver: receiver, privateKey: key.secretKey,
          daemonToken: 'parent-custodian-token', serverHttpBaseUrl: 'https://home.invalid' };
        return await verifyMachineRpcAdmissionCurrent(verification);
      } } satisfies MachineRpcAdmissionBoundary;
    try {
      const request = { method, params, machineAdmission, workspaceSyncTargetRouting };
      expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
      network.mockClear();
      for (const refused of [
        { ...request, workspaceSyncTargetRouting: undefined },
        { ...request, method: 'parent:spawn-happy-session' },
        { ...request, workspaceSyncTargetRouting: { ...workspaceSyncTargetRouting, operationId: 'foreign-operation' } },
        { ...request, workspaceSyncTargetRouting: { ...workspaceSyncTargetRouting, targetMachineId: 'foreign-child' } },
        { ...request, params: { ...params, serverId: 'foreign-home' } },
      ]) expect(await authorizeMachineRpcRequest(refused, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(network).not.toHaveBeenCalled();
      currentParentInstallation = 'replacement-installation';
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    } finally { network.mockRestore(); }
  });

  it('binds protected current-service admission to the current installation without substituting the custodian actor', async () => {
    const machineAdmission = { actorAccountId: 'bob', custodianAccountId: 'alice', machineId: 'machine-a',
      installationId: 'installation-a', role: 'use' as const, encryptionMode: 'e2ee' as const };
    let current = true;
    let installationId = 'installation-a';
    const boundary = { machineId: 'machine-a', resolveCustodianAccountId: async () => 'alice',
      resolveInstallationId: () => installationId, verifyMachineAdmission: async (input: {
        context: { actorAccountId: string; custodianAccountId: string };
      }) => current && input.context.actorAccountId === 'bob' && input.context.custodianAccountId === 'alice' };
    const request = { method: 'machine-a:daemon.localServices.preview.admission', params: { v: 1, kind: 'read' },
      machineAdmission, authorization: { kind: 'localServices.preview.admission.serverOrigin' as const } };
    expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
    const forgedRequest = { ...request, authorization: { ...request.authorization, forged: true } };
    expect(await authorizeMachineRpcRequest(forgedRequest, boundary))
      .toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    current = false;
    expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    current = true;
    installationId = 'replacement';
    expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });
  it('refuses current-service admission without protected origin and current Machine admission', async () => {
    const machineAdmission = { actorAccountId: 'bob', custodianAccountId: 'alice', machineId: 'machine-a',
      installationId: 'installation-a', role: 'use' as const, encryptionMode: 'e2ee' as const };
    const boundary = { machineId: 'machine-a', resolveCustodianAccountId: async () => 'alice',
      resolveInstallationId: () => 'installation-a', verifyMachineAdmission: async () => true };
    const request = { method: 'machine-a:daemon.localServices.preview.admission', params: { v: 1, kind: 'read' } };
    for (const refused of [request, { ...request, machineAdmission },
      { ...request, machineAdmission, authorization: MACHINE_ACCESS_LOSS_SERVER_ORIGIN },
      { ...request, method: RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_ADMISSION, machineAdmission,
        authorization: { kind: 'localServices.preview.admission.serverOrigin' as const } },
      { ...request, method: `machine-a:other:${RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_ADMISSION}`, machineAdmission,
        authorization: { kind: 'localServices.preview.admission.serverOrigin' as const } }]) {
      expect(await authorizeMachineRpcRequest(refused, boundary))
        .toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    }
    expect(await authorizeMachineRpcRequest({ ...request, machineAdmission,
      authorization: { kind: 'localServices.preview.admission.serverOrigin' } }))
      .toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });
  it('binds the strict access-loss subject to current Home verification', async () => {
    const machineAdmission = { actorAccountId: 'alice', custodianAccountId: 'alice', machineId: 'machine-a',
      installationId: 'installation-a', role: 'manage' as const, encryptionMode: 'plain' as const };
    const boundary = { machineId: 'machine-a', resolveCustodianAccountId: async () => 'alice',
      resolveInstallationId: () => 'installation-a',
      // The Home service admits only the exact subject whose structural access remains lost.
      verifyMachineAdmission: async (input: { custodySubjectAccountId?: string }) => input.custodySubjectAccountId === 'bob' };
    const request = { method: `machine-a:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`,
      params: { v: 1, subjectAccountId: 'bob' }, authorization: MACHINE_ACCESS_LOSS_SERVER_ORIGIN, machineAdmission };
    expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
    expect(await authorizeMachineRpcRequest({ ...request, params: { ...request.params, serverId: 'forged' } }, boundary))
      .toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });
  it('admits the handoff export origin only for a handoff export', async () => {
    const machineAdmission = { actorAccountId: 'alice', custodianAccountId: 'alice', machineId: 'machine-a',
      installationId: 'installation-a', role: 'manage' as const, encryptionMode: 'e2ee' as const };
    const boundary = { machineId: 'machine-a', resolveCustodianAccountId: async () => 'alice',
      resolveInstallationId: () => 'installation-a', verifyMachineAdmission: async () => true };
    const request = { method: `machine-a:${RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE}`, machineAdmission,
      authorization: HANDOFF_FINITE_EXPORT_SERVER_ORIGIN, params: {
        t: 'session_handoff_finite_export_v1', handoffId: 'handoff', sessionId: 'session', actorAccountId: 'alice',
        carrierGrantId: 'grant',
        exporter: { machineId: 'machine-a', installationId: 'installation-a', custodianAccountId: 'alice' },
        receiver: { machineId: 'machine-b', installationId: 'installation-b', custodianAccountId: 'alice' } } };
    expect(await authorizeMachineRpcRequest(request, boundary, 'authenticated_home_socket')).toMatchObject({ ok: true });
    for (const params of [
      { t: 'workspace_file_download_v1', workingDirectory: '/work', path: 'notes.md', asZip: false },
      { t: 'prompt_asset_download_v1', path: '/work/skill' },
    ]) {
      expect(await authorizeMachineRpcRequest({ ...request, params }, boundary, 'authenticated_home_socket'))
        .toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    }
  });
  it('keeps workspace SCM calls detached and accepts only the separately stamped Session scope', async () => {
    for (const method of ['scm.diffSummary.generate', 'scm.diffSummary.result.read']) {
      expect(await authorizeMachineRpcRequest({ method: `machine-1:${method}`, params: { sessionId: 'selector' } })).toEqual({ ok: true });
      expect(await authorizeMachineRpcRequest({ method: `machine-1:${method}`, params: {},
        authorization: { kind: 'session.write', sessionId: 'authorized-session' } })).toEqual({ ok: true });
      expect(await authorizeMachineRpcRequest({ method: `machine-1:${method}`, params: {},
        authorization: { kind: 'automation.replyHandoff.serverOrigin' } })).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    }
  });
  it('binds current verification to the custodian installation and exact original RPC method', async () => {
    const machineAdmission = { actorAccountId: 'bob', custodianAccountId: 'alice',
      machineId: 'alice-machine', installationId: 'alice-installation',
      role: 'use' as const, encryptionMode: 'e2ee' as const };
    const method = 'alice-machine:spawn-happy-session';
    const keyPair = installationKeyPairFixture();
    // Axios is the Home network boundary; signing and admission remain real.
    const network = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { v: 1, ok: true },
      statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
    try {
      expect(await verifyMachineRpcAdmissionCurrent({ context: machineAdmission, method,
        privateKey: keyPair.secretKey, daemonToken: 'alice-daemon-token', serverHttpBaseUrl: 'https://home.invalid' })).toBe(true);
      const body = network.mock.calls[0]?.[1];
      const parsed = body as { context: typeof machineAdmission; method: string;
        proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      const payload = { version: 1 as const, installationId: machineAdmission.installationId,
        machineId: machineAdmission.machineId, accountId: machineAdmission.custodianAccountId,
        rpcAdmission: { context: parsed.context, method: parsed.method } };
      expect(verifyMachineInstallationProof({ payload, proof: parsed.proof, publicKey: keyPair.publicKey })).toBe(true);
      expect(verifyMachineInstallationProof({ payload: { ...payload,
        rpcAdmission: { context: { ...parsed.context, actorAccountId: 'alice' }, method } },
        proof: parsed.proof, publicKey: keyPair.publicKey })).toBe(false);
      network.mockResolvedValueOnce({ status: 403, data: { v: 1, ok: false, code: 'access_denied' },
        statusText: 'Forbidden', headers: {}, config: { headers: new AxiosHeaders() } });
      expect(await verifyMachineRpcAdmissionCurrent({ context: machineAdmission, method,
        privateKey: keyPair.secretKey, daemonToken: 'alice-daemon-token', serverHttpBaseUrl: 'https://home.invalid' })).toBe(false);
    } finally { network.mockRestore(); }
  });
  it.each([
    { actionId: 'projects.open', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN, admitted: true },
    { actionId: 'projects.script.run', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN, admitted: true },
    { actionId: 'projects.trust.list', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN, admitted: false },
    { actionId: 'projects.trust.list', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN, admitted: false },
    { actionId: 'session.handoff', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN, admitted: false },
    { actionId: 'session.handoff', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN, admitted: false },
  ])('lets a source computer ask Home about $method only for a Project open or preparation, not $actionId: $admitted', async ({ actionId, method, admitted }) => {
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'source',
      installationId: 'source-installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const target = { kind: 'machine' as const, machineId: 'target' };
    const originalActionEnvelope = { v: 1 as const, requestId: 'root-request', target, input: { serverId: 'home', machineId: 'target' } };
    const callerInputAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-root', binding: {
      accountId: 'owner', custodianAccountId: 'owner', admittedMachineRole: 'manage', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'target', installationId: 'target-installation',
      actionId, requestId: originalActionEnvelope.requestId, target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
    } });
    // Axios is the Home network boundary. This Home agrees to everything, so only the computer's own check can refuse.
    const network = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { v: 1, ok: true },
      statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
    try {
      expect(await verifyMachineRpcAdmissionCurrent({ context: machineAdmission, method: `source:${method}`, callerInputAuthorization,
        workspaceSyncSourceRouting: { v: 1, phase: 'prepare', operationId: 'operation', accountServerId: 'home', sourceMachineId: 'source',
          sourceRootPath: '/source/repo', originalActionEnvelope, sourceContext: { machineAdmission, callerAuthority: 'present_user' } },
        // Without destinationMachineId: the source computer asks for itself.
        workspaceSyncSourceReceiver: { machineId: 'source', installationId: 'source-installation', accountId: 'owner' },
        privateKey: installationKeyPairFixture().secretKey, daemonToken: 'source-token', serverHttpBaseUrl: 'https://home.invalid' })).toBe(admitted);
      expect(network).toHaveBeenCalledTimes(admitted ? 1 : 0);
    } finally { network.mockRestore(); }
  });
  it('admits the authenticated actor on the exact custodian installation and refuses revoked admission', async () => {
    const machineAdmission = { actorAccountId: 'bob', custodianAccountId: 'alice',
      machineId: 'alice-machine', installationId: 'alice-installation',
      role: 'use' as const, encryptionMode: 'e2ee' as const };
    let current = true;
    const boundary = {
      machineId: 'alice-machine',
      resolveCustodianAccountId: async () => 'alice',
      resolveInstallationId: () => 'alice-installation',
      verifyMachineAdmission: async () => current,
    };
    const request = { method: `alice-machine:${RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_GET}`,
      params: { sessionId: 'bob-session' }, machineAdmission };
    await expect(authorizeMachineRpcRequest(request, boundary)).resolves.toEqual({ ok: true });
    current = false;
    await expect(authorizeMachineRpcRequest(request, boundary)).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    current = true;
    await expect(authorizeMachineRpcRequest({ ...request, machineAdmission: { ...machineAdmission, installationId: 'replacement' } }, boundary))
      .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    await expect(authorizeMachineRpcRequest({ ...request, machineAdmission: { ...machineAdmission, custodianAccountId: 'bob' } }, boundary))
      .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });

  it.each([RPC_METHODS.SESSION_CONTINUATION_INSPECT, RPC_METHODS.SESSION_CONTINUATION_INSPECT_BATCH,
    RPC_METHODS.SESSION_AGENT_TRANSITION_BRIEF_PREVIEW])('binds continuation read authority to the decrypted Session: %s', async method => {
    const sessionField = method === RPC_METHODS.SESSION_AGENT_TRANSITION_BRIEF_PREVIEW ? 'sessionId' : 'sourceSessionId';
    const request = { method: `machine-1:${method}`, params: { [sessionField]: 'own-session' } };
    expect(await authorizeMachineRpcRequest(request)).toMatchObject({ ok: false, admissionPredicate: 'session_authorization' });
    expect(await authorizeMachineRpcRequest({ ...request, authorization: { kind: 'session.write', sessionId: 'own-session' } }))
      .toMatchObject({ ok: false, admissionPredicate: 'session_authorization' });
    expect(await authorizeMachineRpcRequest({ ...request, authorization: { kind: 'session.read', sessionId: 'other-session' } }))
      .toMatchObject({ ok: false, admissionPredicate: 'session_target' });
    expect(await authorizeMachineRpcRequest({ ...request, authorization: { kind: 'session.read', sessionId: 'own-session' } }))
      .toEqual({ ok: true });
  });

  it('allows machine RPC methods that do not require session-write authorization', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_GET}`,
      params: { sessionId: 'sess_1' },
      authorization: undefined,
    })).resolves.toEqual({ ok: true });
  });

  it('never spends a Session read proof on a mutation', async () => {
    expect(await authorizeMachineRpcRequest({ method: `machine-1:${RPC_METHODS.STOP_SESSION}`,
      params: { sessionId: 'own-session' }, authorization: { kind: 'session.read', sessionId: 'own-session' } }))
      .toMatchObject({ ok: false, admissionPredicate: 'session_authorization' });
  });

  it('rejects session-write RPCs without authorization', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART}`,
      params: { sessionId: 'sess_1' },
      authorization: undefined,
    })).resolves.toEqual({
      ok: false,
      error: RPC_ERROR_MESSAGES.FORBIDDEN,
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
      admissionPredicate: 'session_authorization',
    });
  });

  it('accepts the released server-v0.2.1 Stop shape without a server authorization envelope', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.STOP_SESSION}`,
      params: { sessionId: 'sess_1' },
      authorization: undefined,
      transportResponseEnvelopeVersion: undefined,
    })).resolves.toEqual({ ok: true });
  });

  it('keeps current Stop requests fail-closed when the server authorization proof is absent', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.STOP_SESSION}`,
      params: { sessionId: 'sess_1' },
      authorization: undefined,
      transportResponseEnvelopeVersion: 1,
    })).resolves.toEqual({
      ok: false,
      error: RPC_ERROR_MESSAGES.FORBIDDEN,
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
      admissionPredicate: 'session_authorization',
    });
  });

  it('requires the same session-write authorization for recovery restart V2', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_V2}`,
      params: { sessionId: 'sess_1' },
      authorization: undefined,
    })).resolves.toEqual({
      ok: false,
      error: RPC_ERROR_MESSAGES.FORBIDDEN,
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
      admissionPredicate: 'session_authorization',
    });
  });

  it('rejects session-write RPCs when decrypted params target another session', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART}`,
      params: { sessionId: 'sess_2' },
      authorization: {
        kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
        sessionId: 'sess_1',
      },
    })).resolves.toEqual({
      ok: false,
      error: RPC_ERROR_MESSAGES.FORBIDDEN,
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
      admissionPredicate: 'session_target',
    });
  });

  it('allows session-write RPCs when authorization and decrypted params target the same session', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART}`,
      params: { sessionId: 'sess_1' },
      authorization: {
        kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
        sessionId: 'sess_1',
      },
    })).resolves.toEqual({ ok: true });
  });

  it.each([
    'session.permission.remote.grants.list',
    'session.permission.remote.grants.revoke',
  ])('binds %s to the Session of the trusted owner channel', async (action) => {
    const method = `sess_1:${action}`;
    const authorization = resolveSocketRpcSameAccountSessionAuthorizationV1(method, 'sess_1');
    expect(authorization).toEqual({ kind: 'session.write', sessionId: 'sess_1', authority: 'sessionOwner' });
    await expect(authorizeMachineRpcRequest({
      method,
      params: { sessionId: 'sess_1' },
      authorization: undefined,
    })).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    await expect(authorizeMachineRpcRequest({
      method,
      params: { sessionId: 'sess_1' },
      authorization: authorization ?? undefined,
    })).resolves.toEqual({ ok: true });
    await expect(authorizeMachineRpcRequest({
      method,
      params: { sessionId: 'sess_2' },
      authorization: authorization ?? undefined,
    })).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });

  it('rejects a Session Agent transition with no server-provided edit proof', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.SESSION_AGENT_TRANSITION}`,
      params: { sessionId: 'sess_1' },
      authorization: undefined,
    })).resolves.toEqual({
      ok: false,
      error: RPC_ERROR_MESSAGES.FORBIDDEN,
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
      admissionPredicate: 'session_authorization',
    });
  });

  it('rejects a Session Agent transition whose edit proof names another Session', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.SESSION_AGENT_TRANSITION}`,
      params: { sessionId: 'sess_2' },
      authorization: {
        kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
        sessionId: 'sess_1',
      },
    })).resolves.toEqual({
      ok: false,
      error: RPC_ERROR_MESSAGES.FORBIDDEN,
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
      admissionPredicate: 'session_target',
    });
  });

  it('allows a Session Agent transition whose edit proof matches the decrypted request', async () => {
    await expect(authorizeMachineRpcRequest({
      method: `machine-1:${RPC_METHODS.SESSION_AGENT_TRANSITION}`,
      params: { sessionId: 'sess_1' },
      authorization: {
        kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
        sessionId: 'sess_1',
      },
    })).resolves.toEqual({ ok: true });
  });

  it('binds derived Git seed ids to the admitted handoff or Project Open target prepare', async () => {
    const buildHandoffSeed = (options?: Readonly<{
      targetCustodian?: string;
      sourceRole?: 'use' | 'manage';
      bindingRole?: 'use' | 'manage' | 'omit';
      operationId?: string;
    }>) => {
      const targetCustodian = options?.targetCustodian ?? 'guest';
      const sourceRole = options?.sourceRole ?? 'use';
      const bindingRole = options?.bindingRole ?? sourceRole;
      const sourceOperationId = options?.operationId ?? 'handoff-op';
      const sourceAdmission = {
        actorAccountId: 'guest',
        custodianAccountId: 'owner',
        machineId: 'source-machine',
        installationId: 'source-installation',
        role: sourceRole,
        encryptionMode: 'plain' as const,
      };
      const targetAdmission = {
        actorAccountId: 'guest',
        custodianAccountId: targetCustodian,
        machineId: 'target-machine',
        installationId: 'target-installation',
        role: targetCustodian === 'guest' ? 'manage' as const : 'use' as const,
        encryptionMode: 'plain' as const,
      };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'handoff-root',
        binding: {
          accountId: 'guest',
          custodianAccountId: 'owner',
          ...(bindingRole !== 'omit' ? { admittedMachineRole: bindingRole } : {}),
          authentication: { kind: 'account', tokenEpoch: 1 },
          accountEncryptionMode: 'plain',
          serverIdentityId: 'home',
          machineId: 'source-machine',
          installationId: 'source-installation',
          actionId: 'session.handoff',
          requestId: sourceOperationId,
          requestEnvelopeDigest: 'A'.repeat(43),
          target: { kind: 'machine', machineId: 'source-machine' },
          handoffAdmission: {
            sessionId: 'guest-session',
            sourceMachineId: 'source-machine',
            sourceInstallationId: 'source-installation',
            targetMachineId: 'target-machine',
            targetInstallationId: 'target-installation',
          },
        },
      });
      const source = {
        v: 1 as const,
        phase: 'prepare' as const,
        operationId: sourceOperationId,
        accountServerId: 'home',
        sourceSessionId: 'guest-session',
        sourceMachineId: 'source-machine',
        sourceRootPath: '/source/repo',
        sourceContext: { machineAdmission: sourceAdmission, callerAuthority: 'present_user' as const },
      };
      const targetPhase = {
        v: 1 as const,
        phase: 'prepare' as const,
        operationId: sourceOperationId,
        accountServerId: 'home',
        targetMachineId: 'target-machine',
        targetRootPath: '/guest/repo',
      };
      const sourceWriterTarget = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({
        v: 1,
        source,
        sourceWriter: { machineId: 'source-machine', installationId: 'source-installation' },
        target: targetPhase,
      });
      const target = {
        ...targetPhase,
        targetContext: { machineAdmission: targetAdmission, callerAuthority: 'present_user' as const },
      };
      const seed = WorkspaceSyncSeedRoutingV1Schema.parse({ v: 1, sourceWriterTarget, target });
      return { authorization, seed, sourceWriterTarget, target };
    };

    const own = buildHandoffSeed();
    const derivedRelId = deriveWorkspaceSyncRelationshipId('handoff-op');
    // session.handoff Keep-updated + git_worktree uses derived relationshipId as seed operationId.
    expect(doesWorkspaceSyncSeedRootMatchRouting(own.authorization, own.seed, undefined, derivedRelId)).toBe(true);
    expect(doesWorkspaceSyncSeedRootMatchRouting(own.authorization, own.seed, undefined, 'handoff-op')).toBe(true);

    // callWorkspaceSyncSeedExport passes the routing gate with derived relationshipId and rejects mismatched operationId.
    const physicalSpy = vi.fn(async () => ({ success: true, transferId: derivedRelId }));
    const stubClient = Object.assign(Object.create(ApiMachineClient.prototype), {
      machine: { id: 'target-machine' },
      callWorkspaceSyncPhysicalMachineRpc: physicalSpy,
    }) as ApiMachineClient;
    const content = {
      v: 1 as const,
      selection: 'git_worktree' as const,
      extraIgnorePatterns: [] as string[],
      extraIncludePatterns: [] as string[],
    };
    const contentPolicy = {
      ...content,
      policyDigest: computeWorkspaceSyncPolicyDigest(content),
    };
    const seedContext = {
      signal: new AbortController().signal,
      authority: 'present_user' as const,
      machineAdmission: own.target.targetContext.machineAdmission,
      callerInputAuthorization: own.authorization,
      workspaceSyncSourceWriterTargetRouting: own.sourceWriterTarget,
      workspaceSyncTargetRouting: own.target,
    };
    await expect(stubClient.callWorkspaceSyncSeedExport({
      machineId: 'source-machine',
      credentials: { token: 'guest-token', encryption: null },
      context: seedContext as never,
      request: {
        t: 'workspace_sync_seed_v1',
        operationId: derivedRelId,
        sourceWorkspaceRefId: 'source-ref',
        targetMachineId: 'target-machine',
        seedRequestKey: 'a'.repeat(64),
        contentPolicy,
      },
    })).resolves.toEqual({ success: true, transferId: derivedRelId });
    expect(physicalSpy).toHaveBeenCalledTimes(1);
    expect(physicalSpy).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'source-machine',
      method: RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
      routing: { workspaceSyncSeedRouting: own.seed },
    }));

    // Negative falsifier 1: mismatched raw or derived operationId is refused at both predicate and ApiMachineClient.
    expect(doesWorkspaceSyncSeedRootMatchRouting(own.authorization, own.seed, undefined, 'other-op')).toBe(false);
    expect(doesWorkspaceSyncSeedRootMatchRouting(own.authorization, own.seed, undefined, deriveWorkspaceSyncRelationshipId('other-op'))).toBe(false);
    await expect(stubClient.callWorkspaceSyncSeedExport({
      machineId: 'source-machine',
      credentials: { token: 'guest-token', encryption: null },
      context: seedContext as never,
      request: {
        t: 'workspace_sync_seed_v1',
        operationId: deriveWorkspaceSyncRelationshipId('other-op'),
        sourceWorkspaceRefId: 'source-ref',
        targetMachineId: 'target-machine',
        seedRequestKey: 'a'.repeat(64),
        contentPolicy,
      },
    })).rejects.toMatchObject({ code: 'peer_unavailable' });
    expect(physicalSpy).toHaveBeenCalledTimes(1);

    // Negative falsifier 2: cross-Account Use guest targeting foreign Machine or forging role='manage' still fails for derived relationshipId.
    const foreign = buildHandoffSeed({ targetCustodian: 'other-owner' });
    expect(doesWorkspaceSyncSeedRootMatchRouting(foreign.authorization, foreign.seed, undefined, derivedRelId)).toBe(false);
    const forgedManage = buildHandoffSeed({ targetCustodian: 'other-owner', sourceRole: 'manage', bindingRole: 'use' });
    expect(doesWorkspaceSyncSeedRootMatchRouting(forgedManage.authorization, forgedManage.seed, undefined, derivedRelId)).toBe(false);

    // Negative falsifier 3: projects.open (seedProof === 'project_source') still rejects derived relationshipId while accepting exact source.operationId.
    const openAdmission = {
      actorAccountId: 'owner',
      custodianAccountId: 'owner',
      machineId: 'source-machine',
      installationId: 'source-installation',
      role: 'manage' as const,
      encryptionMode: 'plain' as const,
    };
    const openTargetAdmission = {
      actorAccountId: 'owner',
      custodianAccountId: 'target-host-owner',
      machineId: 'target-machine',
      installationId: 'target-installation',
      role: 'use' as const,
      encryptionMode: 'plain' as const,
    };
    const openEnvelope = {
      v: 1 as const,
      requestId: 'open-op',
      target: { kind: 'machine' as const, machineId: 'target-machine' },
      input: { serverId: 'home', machineId: 'target-machine' },
    };
    const openAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'open-root',
      binding: {
        accountId: openTargetAdmission.actorAccountId,
        custodianAccountId: openTargetAdmission.custodianAccountId,
        admittedMachineRole: openTargetAdmission.role,
        authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain',
        serverIdentityId: 'home',
        machineId: 'target-machine',
        installationId: 'target-installation',
        actionId: 'projects.open',
        requestId: openEnvelope.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(openEnvelope),
        target: openEnvelope.target,
      },
    });
    const openKey = installationKeyPairFixture();
    const openMethod = `source-machine:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`;
    const openSourceExec = WorkspaceSyncSourceExecutionV1Schema.parse({
      method: openMethod,
      requestId: 'open-req',
      params: 'sealed-params',
      externalActionExecution: {
        v: 1,
        authorization: openAuthorization,
        effectActionId: 'projects.open',
        target: openAuthorization.binding.target,
        installationId: 'target-installation',
        machineSignature: signExternalActionMachineRpcRequestV1({
          authorizationToken: openAuthorization.token,
          effectActionId: 'projects.open',
          target: openAuthorization.binding.target,
          installationId: 'target-installation',
          method: openMethod,
          requestId: 'open-req',
          params: 'sealed-params',
          privateKey: openKey.secretKey,
        }),
      },
    });
    const openSource = {
      v: 1 as const,
      phase: 'prepare' as const,
      operationId: 'open-op',
      accountServerId: 'home',
      sourceMachineId: 'source-machine',
      sourceRootPath: '/source/repo',
      originalActionEnvelope: openEnvelope,
      sourceContext: { machineAdmission: openAdmission, callerAuthority: 'present_user' as const },
    };
    const openTargetPhase = {
      v: 1 as const,
      phase: 'prepare' as const,
      operationId: 'open-op',
      accountServerId: 'home',
      targetMachineId: 'target-machine',
      targetRootPath: '/target/repo',
    };
    const openSeed = WorkspaceSyncSeedRoutingV1Schema.parse({
      v: 1,
      sourceWriterTarget: {
        v: 1,
        source: openSource,
        sourceWriter: { machineId: 'source-machine', installationId: 'source-installation' },
        target: openTargetPhase,
      },
      target: {
        ...openTargetPhase,
        targetContext: { machineAdmission: openTargetAdmission, callerAuthority: 'present_user' as const },
      },
    });
    expect(doesWorkspaceSyncSeedRootMatchRouting(openAuthorization, openSeed, openSourceExec, 'open-op')).toBe(true);
    expect(doesWorkspaceSyncSeedRootMatchRouting(openAuthorization, openSeed, openSourceExec, deriveWorkspaceSyncRelationshipId('other-op'))).toBe(false);

    // A Project Open relationship prepare is signed with the operation or with the link it makes.
    // Its reverse export names the link in both cases, and no other target phase stands in for it.
    const relationshipId = deriveWorkspaceSyncRelationshipId('open-op');
    expect(doesWorkspaceSyncSeedRootMatchRouting(openAuthorization, openSeed, openSourceExec, relationshipId)).toBe(true);
    const otherTarget = { ...openSeed.target, operationId: 'other-op' };
    const otherSeed = WorkspaceSyncSeedRoutingV1Schema.parse({ ...openSeed, target: otherTarget,
      sourceWriterTarget: { ...openSeed.sourceWriterTarget, target: { ...openTargetPhase, operationId: 'other-op' } } });
    expect(doesWorkspaceSyncSeedRootMatchRouting(openAuthorization, otherSeed, openSourceExec, relationshipId)).toBe(false);
    const relationshipTarget = { ...openSeed.target, operationId: relationshipId };
    const relationshipSeed = WorkspaceSyncSeedRoutingV1Schema.parse({ ...openSeed, target: relationshipTarget,
      sourceWriterTarget: { ...openSeed.sourceWriterTarget, target: { ...openTargetPhase, operationId: relationshipId } } });
    expect(doesWorkspaceSyncSeedRootMatchRouting(openAuthorization, relationshipSeed, openSourceExec, 'other-relationship')).toBe(false);
    expect(doesWorkspaceSyncSeedRootMatchRouting(openAuthorization, relationshipSeed, undefined, relationshipId)).toBe(false);
    expect(doesWorkspaceSyncSeedRootMatchRouting(openAuthorization, relationshipSeed, openSourceExec, relationshipId)).toBe(true);

    const sendSeedRpc = vi.fn(async (_request: unknown) => ({ success: true, transferId: relationshipId,
      sizeBytes: 12, manifestHash: 'manifest', endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:3000/seed',
        authorizationToken: 'seed-fixture', expiresAt: Date.now() + 60_000 }] }));
    const openMachine = Object.assign(Object.create(ApiMachineClient.prototype), {
      machine: { id: 'target-machine' },
      callWorkspaceSyncPhysicalMachineRpc: sendSeedRpc,
    }) as ApiMachineClient;
    const publicKey = Buffer.from(installationKeyPairFixture().publicKey).toString('base64url');
    async function dialSeedCarrier(input: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'file_transfer' }>): Promise<FiniteTransferMachineTunnel>;
    async function dialSeedCarrier(input: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'workspace_sync' }>): Promise<WorkspaceSyncMachineTunnel>;
    async function dialSeedCarrier(input: WorkspaceSyncMachineTunnelOpenInput): Promise<FiniteTransferMachineTunnel | WorkspaceSyncMachineTunnel> {
      if (input.flow !== 'file_transfer' || !input.prepareAdmittedFiniteTransfer) throw new Error('Expected the admitted seed carrier');
      await input.prepareAdmittedFiniteTransfer(publicKey);
      return { localPort: 43210, observedPath: 'direct',
        finiteAdmission: { homeId: 'home', accountId: openTargetAdmission.actorAccountId, grantId: 'seed-grant' }, close: async () => {} };
    }
    const credentials = { token: 'target-fixture', encryption: null };
    const getTargetPhaseContext = () => ({ signal: new AbortController().signal, machineAdmission: openTargetAdmission,
      callerAuthority: 'present_user' as const, callerInputAuthorization: openAuthorization, workspaceSyncSourceExecution: openSourceExec,
      workspaceSyncSourceWriterTargetRouting: relationshipSeed.sourceWriterTarget });
    const prepareSeed = createPrivateWorkspaceSyncSourceSeedPreparation({ targetMachineId: 'target-machine', credentials,
      getTargetPhaseContext }, {
      openMachineCarrierTunnel: dialSeedCarrier,
      callMachineRpc: async () => ({ success: true }),
      callWorkspaceSeedExport: (descriptor, context) => openMachine.callWorkspaceSyncSeedExport({ ...descriptor, credentials,
        context: buildActionExecutorContextForRpc({ ...context, serverId: 'home' }) }),
    });
    const seedRequest = { operationId: relationshipId, sourceMachineId: 'source-machine', sourceWorkspaceRefId: 'source-ref',
      seedRequestKey: 'a'.repeat(64), contentPolicy };
    const prepared = await prepareSeed(seedRequest);
    expect(prepared.transferId).toBe(relationshipId);
    expect(sendSeedRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'source-machine', seedCarrier: expect.objectContaining({ publicKey }),
      routing: { workspaceSyncSeedRouting: relationshipSeed },
    }));
    await prepared.dispose();

    const failureCause = { phase: 'workspace.seed.export', errorClass: 'Error', errorCode: 'relationship_not_ready', httpStatus: null } as const;
    const failedSeed = createPrivateWorkspaceSyncSourceSeedPreparation({ targetMachineId: 'target-machine', credentials,
      getTargetPhaseContext }, {
      openMachineCarrierTunnel: dialSeedCarrier,
      callMachineRpc: async () => ({ success: true }),
      callWorkspaceSeedExport: async () => { throw new RpcError('Source operation ended', 'relationship_not_ready', failureCause); },
    });
    await expect(failedSeed(seedRequest)).rejects.toMatchObject({ code: 'relationship_not_ready', data: { failureCause } });
  });


  it('admits signed H02 use-guest target bootstrap release at TARGET M2 for raw operationId and derived relationshipId while rejecting mismatched operationId, target, method, or unsigned cross-account release', async () => {
    const targetAdmission = {
      actorAccountId: 'guest-b', custodianAccountId: 'guest-b', machineId: 'target-m2',
      installationId: 'target-installation', role: 'manage' as const, encryptionMode: 'plain' as const,
    };
    const sourceAdmission = {
      actorAccountId: 'guest-b', custodianAccountId: 'owner-a', machineId: 'source-m1',
      installationId: 'source-installation', role: 'use' as const, encryptionMode: 'plain' as const,
    };
    const handoffRoot = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'h02-guest-handoff-root',
      binding: {
        accountId: 'guest-b', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        custodianAccountId: 'owner-a', admittedMachineRole: 'use', serverIdentityId: 'home',
        machineId: 'source-m1', installationId: 'source-installation',
        actionId: 'session.handoff', requestId: 'handoff-op-1', requestEnvelopeDigest: 'A'.repeat(43),
        target: { kind: 'machine', machineId: 'source-m1' },
        handoffAdmission: {
          sessionId: 'session-1', sourceMachineId: 'source-m1', sourceInstallationId: 'source-installation',
          targetMachineId: 'target-m2', targetInstallationId: 'target-installation',
        },
      },
    });
    const buildReleaseRequest = (overrides?: Readonly<{
      targetOperationId?: string;
      bootstrapOperationId?: string;
      targetMachineId?: string;
      method?: string;
      machineAdmission?: typeof targetAdmission;
      callerInputAuthorization?: typeof handoffRoot | undefined;
    }>) => {
      const targetOpId = overrides?.targetOperationId ?? handoffRoot.binding.requestId;
      const bootstrapOpId = overrides?.bootstrapOperationId ?? targetOpId;
      const targetMachineId = overrides?.targetMachineId ?? 'target-m2';
      const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({
        v: 1,
        sourceWriter: { machineId: 'source-m1', installationId: 'source-installation' },
        source: {
          v: 1, phase: 'prepare', operationId: handoffRoot.binding.requestId, accountServerId: 'home',
          sourceMachineId: 'source-m1', sourceRootPath: '/source/workspace', sourceSessionId: 'session-1',
          sourceContext: { machineAdmission: sourceAdmission, callerAuthority: 'present_user' },
        },
        target: {
          v: 1, phase: 'release', operationId: targetOpId, accountServerId: 'home',
          targetMachineId, targetRootPath: '/target/workspace',
        },
      });
      return {
        method: overrides?.method ?? `target-m2:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE}`,
        params: { v: 1, bootstrapOperationId: bootstrapOpId, targetWorkspaceRefId: 'target-ref', reason: 'abort' },
        callerAuthority: 'present_user' as const,
        machineAdmission: overrides?.machineAdmission ?? targetAdmission,
        ...('callerInputAuthorization' in (overrides ?? {})
          ? (overrides?.callerInputAuthorization ? { callerInputAuthorization: overrides.callerInputAuthorization } : {})
          : { callerInputAuthorization: handoffRoot }),
        workspaceSyncSourceWriterTargetRouting: routing,
      };
    };

    const boundary: MachineRpcAdmissionBoundary = {
      machineId: 'target-m2',
      resolveInstallationId: () => 'target-installation',
      resolveCustodianAccountId: async () => 'guest-b',
      resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: async () => true,
    };

    // Positive: raw operationId (copy_once abort/commit) and derived relationshipId (create_relationship abort/commit)
    expect(await authorizeMachineRpcRequest(buildReleaseRequest(), boundary, 'authenticated_home_socket')).toEqual({ ok: true });
    const derivedId = deriveWorkspaceSyncRelationshipId(handoffRoot.binding.requestId);
    expect(await authorizeMachineRpcRequest(buildReleaseRequest({ targetOperationId: derivedId, bootstrapOperationId: derivedId }), boundary, 'authenticated_home_socket')).toEqual({ ok: true });
    expect(await authorizeMachineRpcRequest(buildReleaseRequest({ targetOperationId: handoffRoot.binding.requestId, bootstrapOperationId: derivedId }), boundary, 'authenticated_home_socket')).toEqual({ ok: true });

    // Negatives: wrong operationId, wrong target machine, wrong method, foreign actor, unsigned cross-account release
    expect(await authorizeMachineRpcRequest(buildReleaseRequest({ targetOperationId: 'unrelated-op', bootstrapOperationId: 'unrelated-op' }), boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
    expect(await authorizeMachineRpcRequest(buildReleaseRequest({ targetMachineId: 'bystander-m3' }), boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
    expect(await authorizeMachineRpcRequest(buildReleaseRequest({ method: `target-m2:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}` }), boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
    expect(await authorizeMachineRpcRequest(buildReleaseRequest({ machineAdmission: { ...targetAdmission, actorAccountId: 'stranger' } }), boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
    expect(await authorizeMachineRpcRequest(buildReleaseRequest({ callerInputAuthorization: undefined }), boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
  });
});

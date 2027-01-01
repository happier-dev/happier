import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1, projectSessionSpawnNewApiRequest } from '@happier-dev/protocol/actions/actionSpecs';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import {
  API_TOKEN_FULL_GRANT_V1,
  computeExternalActionRequestEnvelopeDigestV1,
  EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
  parseExternalActionDaemonDispatchResultV1,
  type ExternalActionDaemonDispatchRequest,
  type ExternalActionDaemonDispatchRequestV1,
  createActionExecutor,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol';
import { projectApiTokenSessionSpawnAdmissionV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import tweetnacl from 'tweetnacl';
import {
  ACTION_API_SERVER_ORIGIN,
  isSocketRpcActionApiServerOriginAuthorizationContext,
} from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { MACHINE_CAPABILITIES_DETECT_ACTION_ID } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { describe, expect, it, vi } from 'vitest';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';

import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderConnectionV1Schema } from '@happier-dev/protocol/providers/connections/v1';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { sealExternalActionRequestV2, openExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { parseExternalActionDaemonDispatchResult } from '@happier-dev/protocol/actions/externalActionApi';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { createPersonalSavedSecretActionExecuteV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { createSignedRootActionApprovalAcknowledgement } from '@/daemon/externalActions/signedRootActionApproval';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol';

import {
  registerExternalActionRpcHandler,
} from './externalAction';
import { testAccountActionCustody, authorizedDispatch } from './externalAction.testkit';
import type {
  ExternalActionExecutor,
  ResolveExternalActionTarget,
} from '@/daemon/externalActions/executeExternalAction';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createFilesystemEffectAdmission } from './fileSystem/accessPolicy/filesystemEffectAdmission';
import { createReadFileRpcActionExecutor } from './fileSystem/readFileHandler';

const SESSION_SPAWN_PENDING_RESULT = {
  type: 'pending',
  retryWithSameCreationKey: true,
  outcome: 'accepted',
} as const;
const installationIdentity = tweetnacl.sign.keyPair();
const currentInstallationBoundary = {
  resolveInstallationId: () => 'installation-1',
  verifyExecutionAuthorization: async () => true,
};

/** A full API token proves itself by sealing with the keys this computer's own sign-in holds. */
function installedAccountKeys(material: Readonly<{ type: 'dataKey'; machineKey: Uint8Array }>) {
  return { ...material, publicKey: tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey };
}

function registerHandlerForTest() {
  const handlers = new Map<string, RpcHandler>();
  const registrar: RpcHandlerRegistrar = {
    registerHandler(method, handler) {
      handlers.set(method, handler);
    },
  };
  return { handlers, registrar };
}

function expectPreparedRelayResponse(raw: unknown, response: unknown): void {
  const parsed = parseExternalActionDaemonDispatchResultV1(raw);
  expect(parsed?.kind).toBe('response');
  if (!parsed || parsed.kind !== 'response') throw new Error('expected a prepared relay response');
  expect(parsed.prepared.response).toEqual(response);
  expect(parsed.prepared.body).toBe(JSON.stringify(parsed.prepared.response));
}

describe('registerExternalActionRpcHandler', () => {
  it.each(['plain', 'e2ee'] as const)('reports a new %s Action as offline when shutdown has begun', async mode => {
    const { handlers, registrar } = registerHandlerForTest();
    const admission = createDaemonAdmissionDrain();
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const actionId = 'daemon.filesystem.readFile';
    const principal = { accountId: 'account-1', authentication: { kind: 'account' as const, tokenEpoch: 1 },
      authority: 'present_user' as const };
    const serverIdentityId = 'srv_shutdown_dispatch';
    function dispatch(requestId: string) {
      const input = { rootPath: '/workspace', path: 'report.txt' };
      const envelope = mode === 'plain' ? { v: 1 as const, target, requestId, input }
        : sealExternalActionRequestV2({
          writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
          binding: { accountId: principal.accountId, authentication: principal.authentication,
            actionId, requestId, target, serverIdentityId },
          material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(17) },
          input, randomBytes: tweetnacl.randomBytes,
        });
      const admitted = authorizedDispatch({ actionId, envelope, principal,
        placement: { machineId: target.machineId, target } });
      return { ...admitted, executionAuthorization: { ...admitted.executionAuthorization,
        binding: { ...admitted.executionAuthorization.binding, serverIdentityId, accountEncryptionMode: mode } } };
    }
    const account = Promise.withResolvers<string | null>();
    const resolvingAccount = Promise.withResolvers<void>();
    registerExternalActionRpcHandler(registrar, {
      machineId: target.machineId, currentServerId: 'server-reserved-rpc',
      receivingCustody: testAccountActionCustody, ...currentInstallationBoundary,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      isFinalShutdown: admission.isFinalShutdown,
      resolveAccountId: () => { resolvingAccount.resolve(); return account.promise; },
      resolveTarget: async () => { throw new Error('Retired identity must prevent target IO'); },
      executor: { execute: async () => { throw new Error('Retired identity must prevent execution'); } },
    });
    const receive = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!;
    const context = { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal };
    const admittedBeforeStop = receive(dispatch('before-shutdown'), context);
    await resolvingAccount.promise;
    admission.beginShutdown();
    account.resolve(null);

    expect(parseExternalActionDaemonDispatchResult(await receive(dispatch('during-shutdown'), context))).toEqual({
      kind: 'invalid_request', requestId: 'during-shutdown', errorCode: 'target_unavailable',
      machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
    });
    expect(parseExternalActionDaemonDispatchResult(await admittedBeforeStop)).not.toMatchObject({
      kind: 'invalid_request', errorCode: 'target_unavailable',
    });
  });

  it('returns an encrypted PAT saved-query approval and settles the original save after a person approves', async () => {
    const { handlers, registrar } = registerHandlerForTest();
    const approvalAcknowledgement = createSignedRootActionApprovalAcknowledgement();
    const caller = new AbortController();
    const action = { pluginId: 'happier.database', localId: 'queries/save' };
    const artifactId = 'save-query-approval';
    const input = {
      label: 'Surface QA read marker', sql: 'SELECT 1 AS answer', parameters: [],
      connectionRef: { ownerAccountId: 'account-1', connectionId: 'owned-sqlite-connection' },
    };
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const principal = { accountId: 'account-1', principalId: 'principal-1', credentialId: '00000000-0000-4000-8000-000000000001',
      grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' as const };
    const actionId = ACTION_INVOKE_ACTION_ID_V1;
    const binding = { serverIdentityId: 'srv_saved_query', accountId: principal.accountId, credentialId: principal.credentialId,
      actionId, requestId: 'qa-saved-query', target };
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(24) };
    const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding, material, input: { action, input }, randomBytes: tweetnacl.randomBytes });
    const admitted = authorizedDispatch({ actionId, envelope, principal, placement: { machineId: target.machineId, target } });
    const dispatch = { ...admitted, executionAuthorization: { ...admitted.executionAuthorization,
      binding: { ...admitted.executionAuthorization.binding, serverIdentityId: binding.serverIdentityId } } };
    const writes: unknown[] = [];
    let approval: TargetActionApprovalRequestV1 | undefined;
    let published!: () => void;
    const publication = new Promise<void>(resolve => { published = resolve; });
    const read = async () => approval && structuredClone(approval) || null;
    const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
      if (!approval) throw new Error('Missing approval');
      const transition = admitTargetActionApprovalTransition(approval, request);
      if (transition.ok) approval = request;
      return transition;
    };
    // Persist the real approval through an in-memory Artifact boundary and
    // record the original operands at the plugin's write boundary.
    const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
      read, update,
      create: async (request, onReady) => {
        approval = request;
        const created = { artifactId, request };
        onReady?.(created);
        published();
        return created;
      },
    });
    const runtime = createExternalActionRuntime('global', action.pluginId, undefined, undefined,
      () => ({ machineId: target.machineId, serverId: 'home-profile', serverIdentityId: binding.serverIdentityId }),
      undefined, undefined, 'writesRemote', undefined,
      { localId: action.localId, surfaces: ['cli', 'mcp', 'agent'],
        confirmationWhen: { presentUserUi: false }, secretInputPaths: ['sql', 'parameters.[].defaultValue.value'],
        onInput: value => writes.push(value) });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      invokeContributedAction: createCommittedContributedActionInvoker({
        daemonHoldsApprovalWaiter: true,
        acquireRuntimeRegistryLease: async () => ({ registry: runtime, source: 'active', durableRevision: 0, release: async () => {} }),
        requestCurrentIntent,
      }),
      targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }),
    });
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: target.machineId, currentServerId: 'home-profile', currentServerHttpBaseUrl: 'https://home.test',
      resolveAccountId: async () => principal.accountId, ...currentInstallationBoundary,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      resolveEncryption: async () => ({ serverIdentityId: binding.serverIdentityId, material, accountContentEncryption: installedAccountKeys(material) }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'fixture', encryption: null } }),
      approvalAcknowledgement, executor,
    });
    const pending = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!(dispatch, {
      authorization: ACTION_API_SERVER_ORIGIN, signal: caller.signal,
    });
    try {
      const premature = await Promise.race([publication.then(() => undefined), pending]);
      if (premature !== undefined) {
        const response = parseExternalActionDaemonDispatchResult(premature);
        const outcome = response?.kind === 'response' && response.prepared.response.v === 2
          ? openExternalActionResponseV2({ envelope: response.prepared.response, binding, request: envelope, material })
          : response ?? premature;
        throw new Error(`The Action returned before publishing the approval: ${JSON.stringify(outcome)}`);
      }
      expect(approval).toMatchObject({ status: 'open', approvalInputCustody: 'live_only' });
      expect(JSON.stringify(approval)).not.toContain(input.sql);
      expect(writes).toEqual([]);
      const observed = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve(null)))]);
      const response = parseExternalActionDaemonDispatchResult(observed);
      expect(response?.kind, 'the persisted approval must settle the encrypted RPC before the decision').toBe('response');
      if (response?.kind !== 'response' || response.prepared.response.v !== 2) throw new Error('Missing encrypted approval response');
      expect(openExternalActionResponseV2({ envelope: response.prepared.response, binding, request: envelope, material }))
        .toEqual({ ok: true, result: { kind: 'approval_request_created', artifactId, actionId } });
      caller.abort();

      await expect(executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
        { surface: 'ui', authority: 'present_user', runtimeAccountId: principal.accountId, serverId: 'home-profile' }))
        .resolves.toMatchObject({ ok: true });
      await expect.poll(() => approval?.status).toBe('executed');
      expect(writes).toEqual([input]);
    } finally {
      caller.abort();
      await Promise.allSettled([pending, approvalAcknowledgement.close()]);
    }
  });

  it.each([
    { disconnect: 'before', outcome: 'cancels an encrypted PAT Saved Secret Action when the caller disconnects before approval persistence' },
    { disconnect: 'after', outcome: 'returns an encrypted PAT Saved Secret approval before the person decides and retains the original write' },
  ] as const)('$outcome', async ({ disconnect }) => {
    const { handlers, registrar } = registerHandlerForTest();
    const approvalAcknowledgement = createSignedRootActionApprovalAcknowledgement();
    const coordinator = createBlockingApprovalCoordinator();
    const caller = new AbortController();
    const actionId = 'secrets.create';
    const artifactId = 'saved-secret-approval';
    const syntheticValue = 'synthetic-private-sdk-secret';
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const principal = { accountId: 'account-1', principalId: 'principal-1', credentialId: '00000000-0000-4000-8000-000000000001',
      grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' as const };
    const binding = { serverIdentityId: 'srv_saved_secret', accountId: principal.accountId, credentialId: principal.credentialId,
      actionId, requestId: 'saved-secret-create', target };
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(24) };
    const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding, material, input: { name: 'SDK private fixture', kind: 'apiKey', value: syntheticValue }, randomBytes: tweetnacl.randomBytes });
    const admitted = authorizedDispatch({ actionId, envelope, principal, placement: { machineId: target.machineId, target } });
    const dispatch = { ...admitted, executionAuthorization: { ...admitted.executionAuthorization,
      binding: { ...admitted.executionAuthorization.binding, serverIdentityId: binding.serverIdentityId } } };
    const writes: unknown[] = [];
    let approval: ApprovalRequestV2 | undefined;
    let waiting!: () => void;
    const waiterReady = new Promise<void>(resolve => { waiting = resolve; });
    let opening!: () => void;
    const encryptionStarted = new Promise<void>(resolve => { opening = resolve; });
    let resumeEncryption!: () => void;
    const encryptionPaused = new Promise<void>(resolve => { resumeEncryption = resolve; });
    // The test substitutes Home verification and storage, while both real
    // Action owners and the encrypted daemon ingress admit the request.
    const savedSecrets = createPersonalSavedSecretActionExecuteV1({
      list: async () => [], update: async () => ({ revision: 2 }), delete: async () => {},
      create: async input => {
        writes.push(input);
        return { secretId: 'saved-secret', secretRef: 'resource:saved-secret' };
      },
    });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      actionAutomations: createEmptyActionAutomationPort(principal.accountId),
      personalSavedSecretActionExecute: ({ actionId, input }) => savedSecrets(actionId, input),
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }) => {
        if (!approval) throw new Error('Missing approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(approval, next);
        if (!transition.ok) return transition;
        approval = next;
        return { ok: true };
      },
      approvalsWaitForDecision: args => {
        const pending = coordinator.waitForDecision(args);
        waiting();
        return pending.then(decision => ({ ...decision, request: ApprovalRequestV2Schema.parse(decision.request) }));
      },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      // The computer that holds the waiting call decides here.
      admitOpenApprovalDecision: ({ artifactId: waitingId }) => coordinator.getLiveWaiterCount(waitingId) > 0 ? { kind: 'local' } : null,
      isApprovalExecutionOriginCurrent: async () => true,
    });
    registerExternalActionRpcHandler(registrar, { receivingCustody: testAccountActionCustody, machineId: target.machineId, currentServerId: 'home-profile', currentServerHttpBaseUrl: 'https://home.test',
      resolveAccountId: async () => principal.accountId, ...currentInstallationBoundary,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      resolveEncryption: async () => {
        opening();
        if (disconnect === 'before') await encryptionPaused;
        return { serverIdentityId: binding.serverIdentityId, material, accountContentEncryption: installedAccountKeys(material) };
      },
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'fixture', encryption: null } }),
      approvalAcknowledgement, executor,
    });
    const pending = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!(dispatch, {
      authorization: ACTION_API_SERVER_ORIGIN, signal: caller.signal,
    });
    try {
      if (disconnect === 'before') {
        await Promise.race([encryptionStarted, pending]);
        caller.abort();
        resumeEncryption();
        const cancelled = await Promise.race([pending, waiterReady.then(() => null)]);
        expect(cancelled).toMatchObject({ kind: 'invalid_request', errorCode: 'cancelled' });
        expect(approval).toBeUndefined();
        expect(writes).toEqual([]);
        return;
      }
      const premature = await Promise.race([waiterReady.then(() => undefined), pending]);
      if (premature !== undefined) {
        const reply = parseExternalActionDaemonDispatchResult(premature);
        const outcome = reply?.kind === 'response' && reply.prepared.response.v === 2
          ? openExternalActionResponseV2({ envelope: reply.prepared.response, binding, request: envelope, material })
          : reply ?? premature;
        throw new Error(`The Action returned before reaching the approval wait: ${JSON.stringify(outcome)}`);
      }
      expect(approval).toMatchObject({ status: 'open', approval: { flow: 'blocking' }, actionId });
      expect(JSON.stringify(approval)).not.toContain(syntheticValue);
      expect(writes).toEqual([]);
      const observed = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve(null)))]);
      const response = parseExternalActionDaemonDispatchResult(observed);
      expect(response?.kind, 'the persisted approval must settle the encrypted RPC before the decision').toBe('response');
      if (response?.kind !== 'response') throw new Error('Missing encrypted approval response');
      expect(response.prepared.response.v).toBe(2);
      expect(response.prepared.body).not.toContain(syntheticValue);
      expect(openExternalActionResponseV2({ envelope: response.prepared.response, binding, request: envelope, material }))
        .toEqual({ ok: true, result: { kind: 'approval_request_created', artifactId, actionId } });
      caller.abort();

      const decision = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: principal.accountId, serverId: 'home-profile' });
      expect(decision).toMatchObject({ ok: true, result: { status: 'approved' } });
      await expect.poll(() => approval?.status).toBe('executed');
      expect(writes).toEqual([{ name: 'SDK private fixture', kind: 'apiKey', value: syntheticValue }]);
      expect(approval).toMatchObject({ status: 'executed', execution: { ok: true, result: { secretId: 'saved-secret' } } });
      expect(JSON.stringify(approval)).not.toContain(syntheticValue);
    } finally {
      caller.abort();
      resumeEncryption();
      coordinator.dispose();
      await pending;
      await approvalAcknowledgement.close();
    }
  });

  it('admits a Home capture watch with the same Machine custody as its finite read', async () => {
    const machineId = 'machine-1';
    const accountId = 'account-1';
    const installationId = currentInstallationBoundary.resolveInstallationId();
    const target = { kind: 'machine' as const, machineId };
    const input = { action: parseQualifiedPluginActionId(DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1)!,
      input: { source: { kind: 'worktree', serverId: 'server-reserved-rpc', machineId,
        projectId: 'billing-api', workspaceId: 'checkout' }, page: { limit: 5 } } };
    const resource = { hostRead: 'telemetry.capture' as const, input, windowMs: 60_000 };
    const boundary = { machineId, resolveInstallationId: currentInstallationBoundary.resolveInstallationId,
      resolveCustodianAccountId: async () => accountId,
      verifyMachineAdmission: async () => { throw new Error('An admitted Action must keep its existing custody'); } };
    const common = { authorization: ACTION_API_SERVER_ORIGIN,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId, installationId,
        role: 'manage' as const, encryptionMode: 'plain' as const } };
    const request = (mode: 'read' | 'watch') => ({
      ...common,
      method: `${machineId}:${mode === 'read' ? EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 : RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW}`,
      params: authorizedDispatch({
        actionId: ACTION_INVOKE_ACTION_ID_V1,
        principal: { accountId, authentication: { kind: 'account', tokenEpoch: 1 }, authority: 'present_user' },
        placement: { machineId, target },
        envelope: { v: 1, requestId: `capture-${mode}`, target, input,
          resourceContinuation: mode === 'read'
            ? { method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, params: { machineId, resource } }
            : { method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, params: { machineId, resource, subscriptionId: 'capture-watch' } },
        },
      }),
    });
    const watch = request('watch');
    await expect(authorizeMachineRpcRequest(request('read'), boundary, 'authenticated_home_socket')).resolves.toEqual({ ok: true });
    await expect(authorizeMachineRpcRequest(watch, boundary, 'authenticated_home_socket')).resolves.toEqual({ ok: true });
    await expect(authorizeMachineRpcRequest(watch, boundary)).resolves.toMatchObject({
      ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
    });
    for (const edit of [{ machineId: 'neighbor' }, { actorAccountId: 'neighbor-account' }, { installationId: 'retired' }]) {
      await expect(authorizeMachineRpcRequest({ ...watch, machineAdmission: { ...watch.machineAdmission, ...edit } },
        boundary, 'authenticated_home_socket')).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    }
    await expect(authorizeMachineRpcRequest({ ...watch, method: `${machineId}:${RPC_METHODS.MACHINES_SERVICE_LIST}` },
      boundary, 'authenticated_home_socket'))
      .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });

  it.each(['owner', 'foreign_manage', 'unstamped_transport'] as const)(
    'admits a relayed C74 Session capability check only from the owning Account (%s)', async caller => {
      const custodianAccountId = 'account-owner';
      const accountId = caller === 'foreign_manage' ? 'foreign-account' : custodianAccountId;
      const machineId = 'guest-machine';
      const installationId = currentInstallationBoundary.resolveInstallationId();
      const serverIdentityId = 'srv_c74_home';
      const actionId = MACHINE_CAPABILITIES_DETECT_ACTION_ID;
      const target = { kind: 'machine' as const, machineId };
      const authentication = { kind: 'account' as const, tokenEpoch: 1 };
      const origin = { v: 1 as const, caller: { kind: 'session' as const, sessionId: 'controller-session', starterDepth: 0, turnDepth: 0 },
        callerPermissionMode: 'default' as const, sourceTurnId: 'controller-turn', requestId: 'c74-root' };
      const binding = { accountId, authentication, serverIdentityId, actionId, requestId: origin.requestId, target };
      const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(26) };
      const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding, material, input: { serverId: serverIdentityId, machineId }, randomBytes: tweetnacl.randomBytes });
      const dispatch = {
        actionId, envelope, placement: { machineId, target },
        principal: { accountId, authority: 'account_automation' as const, authentication, sessionActionOrigin: origin },
        executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-c74', binding: {
          ...binding, machineId, custodianAccountId, installationId, accountEncryptionMode: 'e2ee',
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          sessionActionOrigin: origin, sessionActionSource: { machineId: 'controller-machine', installationId: 'controller-install' },
        } }),
      } satisfies ExternalActionDaemonDispatchRequest;

      // Home is the authenticated transport and signature-verification boundary.
      // Keep Machine admission, the relay handler, envelope crypto and Action policy real.
      const machineBoundary = { machineId, resolveCustodianAccountId: async () => custodianAccountId,
        resolveInstallationId: currentInstallationBoundary.resolveInstallationId,
        verifyMachineAdmission: async () => { throw new Error('The admitted root must not acquire a new Machine grant'); } };
      const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
        authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, machineBoundary, source) });
      const detector = vi.fn(async () => ({ status: 'completed' as const }));
      registerExternalActionRpcHandler(rpc, {
        receivingCustody: testAccountActionCustody,
        machineId, currentServerId: serverIdentityId, resolveAccountId: async () => custodianAccountId,
        ...currentInstallationBoundary, externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
        resolveEncryption: async () => ({ serverIdentityId, material }),
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'fixture', encryption: null } }),
        executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), machinePageAction: detector }),
      });
      const raw = await rpc.handleRequest({ method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
        requestId: 'c74-relay', params: dispatch, authorization: ACTION_API_SERVER_ORIGIN,
        callerAuthority: 'account_automation', sessionActionOrigin: origin,
        machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId, installationId, role: 'manage', encryptionMode: 'e2ee' },
      }, undefined, caller === 'unstamped_transport' ? undefined : 'authenticated_home_socket');

      if (caller !== 'owner') {
        expect(raw).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false,
          failureCause: { phase: 'rpc.admission.session_action_origin' } });
        expect(detector).not.toHaveBeenCalled();
        return;
      }
      const received = parseExternalActionDaemonDispatchResult(raw);
      expect(received?.kind, JSON.stringify(raw)).toBe('response');
      if (received?.kind !== 'response') throw new Error('Expected an admitted C74 response');
      expect(openExternalActionResponseV2({ envelope: received.prepared.response, binding, request: envelope, material }))
        .toEqual({ ok: true, result: { status: 'completed' } });
      expect(detector).toHaveBeenCalledOnce();
    });

  it.each(['placement', 'custodian', 'installation', 'requester_context'] as const)(
    'retains the content-free receiving %s phase on a protected target refusal', async branch => {
      const { handlers, registrar } = registerHandlerForTest();
      const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
      const target = { kind: 'machine' as const, machineId: 'machine-1' };
      const principal = { accountId: 'account-1', principalId: 'principal-1', credentialId: '00000000-0000-4000-8000-000000000001',
        grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' as const };
      const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: { serverIdentityId: 'srv_reserved',
        accountId: principal.accountId, credentialId: principal.credentialId, actionId: 'action.spec.get',
        requestId: 'phase-request', target }, material, input: { id: 'private-target-canary' }, randomBytes: tweetnacl.randomBytes });
      const request = authorizedDispatch({ actionId: 'action.spec.get', envelope, principal,
        placement: { machineId: target.machineId, target } });
      registerExternalActionRpcHandler(registrar, {
        receivingCustody: testAccountActionCustody,
        machineId: branch === 'placement' ? 'other-machine' : target.machineId, currentServerId: 'home-profile',
        resolveAccountId: async () => ['custodian', 'requester_context'].includes(branch) ? 'other-account' : principal.accountId,
        resolveInstallationId: () => branch === 'installation' ? 'other-installation' : 'installation-1',
        verifyExecutionAuthorization: async () => true, externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
        resolveTarget: async () => { throw new Error('Refusal must precede target IO'); },
        executor: { execute: async () => { throw new Error('Refusal must precede execution'); } },
      });
      const dispatch = branch === 'requester_context' ? { ...request, executionAuthorization: {
        ...request.executionAuthorization, binding: { ...request.executionAuthorization.binding, custodianAccountId: 'other-account' },
      } } : request;
      const result = await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(dispatch, {
        authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal,
      });
      expect(parseExternalActionDaemonDispatchResult(result)).toEqual({ kind: 'invalid_request',
        errorCode: branch === 'requester_context' ? 'requester_account_context_unavailable' : 'target_not_local',
        requestId: envelope.requestId,
        phase: `target_${branch}` });
      expect(JSON.stringify(result)).not.toContain('private-target-canary');
    });

  it('retains original verified file custody across receipt-free Action RPC and refuses proof substitutions', async () => {
    await withTempDir('external-action-custody-', async directory => {
      const path = join(directory, 'private.txt');
      const expectedContent = Buffer.from('synthetic-private-file-custody').toString('base64');
      await writeFile(path, Buffer.from(expectedContent, 'base64'), { mode: 0o600 });
      let reads = 0;
      let current = true;
      let withdrawAtEffect = false;
      const admission = createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: async () => 'server-reserved-rpc',
        resolveHostIdentity: async () => {
          if (withdrawAtEffect) current = false;
          return { custodianAccountId: 'account-1', machineId: 'machine-1', installationId: 'installation-1' };
        },
      });
      const reader = createReadFileRpcActionExecutor({ workingDirectory: directory,
        accessPolicy: { kind: 'osUser' }, getAdditionalAllowedReadDirs: () => [] });
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        filesystemActionExecute: async request => {
          const failure = await admission.action(request.context);
          if (failure) return { ok: false, ...failure };
          reads++;
          const result = await reader.execute(request.actionId, request.input, request.context);
          return result.ok ? result.result : result;
        },
      });
      const { handlers, registrar } = registerHandlerForTest();
      registerExternalActionRpcHandler(registrar, {
        receivingCustody: testAccountActionCustody,
        machineId: 'machine-1', currentServerId: 'server-reserved-rpc',
        resolveAccountId: async () => 'account-1', resolveInstallationId: () => 'installation-1',
        verifyExecutionAuthorization: async verification => {
          expect(verification.effectActionId).toBe('daemon.filesystem.readFile');
          expect(verification.target).toEqual({ kind: 'machine', machineId: 'machine-1' });
          return current;
        },
        externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'boundary-token', encryption: null } }),
        executor,
      });
      const handler = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!;
      const target = { kind: 'machine' as const, machineId: 'machine-1' };
      const envelope = { v: 1 as const, requestId: 'custody-read', target, input: { rootPath: directory, path } };
      const request = authorizedDispatch({ actionId: 'daemon.filesystem.readFile', envelope,
        principal: { accountId: 'account-1', authentication: { kind: 'account' as const, tokenEpoch: 1 },
          authority: 'present_user' as const }, placement: { machineId: 'machine-1', target } });
      const ingress = { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal };
      const succeeds = (raw: unknown) => {
        const parsed = parseExternalActionDaemonDispatchResultV1(raw);
        if (parsed?.kind !== 'response' || parsed.prepared.response.v !== 1) return false;
        const execution = parsed.prepared.response.execution;
        return execution.ok && execution.result !== null && typeof execution.result === 'object'
          && 'content' in execution.result && execution.result.content === expectedContent;
      };
      const refusalCode = (raw: unknown) => {
        const parsed = parseExternalActionDaemonDispatchResultV1(raw);
        if (parsed?.kind !== 'response' || parsed.prepared.response.v !== 1) return null;
        const execution = parsed.prepared.response.execution;
        return execution.ok ? null : execution.errorCode;
      };
      const first = await handler(request, ingress);
      const firstParsed = parseExternalActionDaemonDispatchResultV1(first);
      const firstExecution = firstParsed?.kind === 'response' && firstParsed.prepared.response.v === 1
        ? firstParsed.prepared.response.execution : null;
      expect(succeeds(first), JSON.stringify({ kind: firstParsed?.kind,
        code: firstExecution && !firstExecution.ok ? firstExecution.errorCode
          : first && typeof first === 'object' && 'errorCode' in first ? first.errorCode : undefined, reads })).toBe(true);
      expect(succeeds(await handler({ ...request, principal: { ...request.principal, authority: 'account_automation' } }, ingress))).toBe(true);
      expect(reads).toBe(2);

      const mismatch = { actorAccountId: 'other', custodianAccountId: 'account-1', machineId: 'machine-1',
        installationId: 'installation-1', role: 'manage' as const, encryptionMode: 'plain' as const };
      expect(refusalCode(await handler(request, { ...ingress, machineAdmission: mismatch })))
        .toBe('filesystem_identity_custody_unavailable');
      const origin = { v: 1 as const, caller: { kind: 'session' as const, sessionId: 'owner-agent', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'agent-turn', callerPermissionMode: null, requestId: request.envelope.requestId };
      const agentRequest = { ...request, principal: { ...request.principal, authority: 'account_automation' as const, sessionActionOrigin: origin },
        executionAuthorization: { ...request.executionAuthorization, binding: { ...request.executionAuthorization.binding,
          sessionActionOrigin: origin, sessionActionSource: { machineId: 'machine-1', installationId: 'installation-1' } } } };
      expect(refusalCode(await handler(agentRequest, ingress))).toBe('filesystem_identity_custody_unavailable');
      expect(reads).toBe(2);

      withdrawAtEffect = true;
      expect(succeeds(await handler(request, ingress))).toBe(true);
      expect(reads).toBe(3);
      current = false;
      withdrawAtEffect = false;
      expect(refusalCode(await handler(request, ingress))).toBe('not_authenticated');
      expect(reads).toBe(3);
      const local = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: request.actionId, envelope,
        principal: { authority: 'present_user' }, currentMachineId: 'machine-1', currentServerId: 'server-reserved-rpc',
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'boundary-token', encryption: null } }), executor });
      expect(local.kind === 'response' && local.response.v === 1 && !local.response.execution.ok
        ? local.response.execution.errorCode : null).toBe('filesystem_identity_custody_unavailable');
      expect(reads).toBe(3);
    });
  });
  it.each(['plain', 'e2ee'] as const)('creates and reads recipient confirmation on a non-hub Machine over %s Action RPC', async mode => {
    const { handlers, registrar } = registerHandlerForTest();
    const peer = 'peer-machine';
    const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_peer', role: 'named', displayName: 'Gateway',
      displayNameMode: 'custom', source: { kind: 'contribution', contributionKey: 'happier.provider.cliproxyapi/cliproxyapi' },
      deployment: { kind: 'managedLocal' }, gatewayPlacement: { kind: 'machine', machineId: 'hub-machine' },
      revision: 2, createdAt: 1, updatedAt: 1 });
    let catalog: ProviderConnectionsCatalogV1 = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [connection] };
    let catalogRevision = 1;
    let approval: ApprovalRequestV2 | null = null;
    // Account-row and Artifact persistence plus Home proof verification are the
    // boundaries. RPC registration, ingress, policy, crypto and semantics stay real.
    const account = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 100,
      readCatalog: async () => ({ status: 'ready', catalog, revision: catalogRevision }), readDefinitions: async () => [],
      writeCatalog: async write => { expect(write.expectedRevision).toBe(catalogRevision);
        catalog = write.catalog; catalogRevision++; return { status: 'updated' }; },
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      actionAutomations: createEmptyActionAutomationPort('account-1'),
      isApprovalExecutionOriginCurrent: async () => true,
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'peer-approval' }; },
      approvalsGet: async () => approval && structuredClone(approval),
      approvalsUpdate: async ({ request }) => {
        if (!approval) throw new Error('Missing approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(approval, next);
        if (!transition.ok) return transition;
        approval = next; return { ok: true }; },
      providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {}, account,
        rpc: async () => { throw new Error('Provider connections are Account-owned; hub RPC must not execute it'); },
        setDefault: async () => ({ status: 'applied' }) }),
    });
    const target = { kind: 'machine' as const, machineId: peer };
    const actionId = 'providers.connections.delete';
    const input = { action: 'delete', connectionId: connection.id };
    const authentication = { kind: 'account' as const, tokenEpoch: 1 };
    const binding = { serverIdentityId: 'srv_peer_confirmation', accountId: 'account-1', authentication,
      actionId, requestId: 'peer-confirm', target };
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(24) };
    const envelope = mode === 'e2ee' ? sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material, input, randomBytes: tweetnacl.randomBytes })
      : { v: 1 as const, requestId: binding.requestId, target, input };
    const admittedDispatch = authorizedDispatch({ actionId, envelope,
      principal: { accountId: 'account-1', authentication, authority: 'account_automation' },
      placement: { machineId: peer, target: { kind: 'machine', machineId: peer } },
    });
    const dispatch = { ...admittedDispatch, executionAuthorization: { ...admittedDispatch.executionAuthorization,
      binding: { ...admittedDispatch.executionAuthorization.binding, serverIdentityId: binding.serverIdentityId,
        accountEncryptionMode: mode } } };
    registerExternalActionRpcHandler(registrar, { receivingCustody: testAccountActionCustody, machineId: peer, currentServerId: 'home-profile',
      resolveAccountId: async () => 'account-1', ...currentInstallationBoundary,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      resolveEncryption: async () => ({ serverIdentityId: binding.serverIdentityId, material }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'fixture', encryption: null } }), executor,
    });
    const response = parseExternalActionDaemonDispatchResult(await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!(dispatch,
      { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal }));
    expect(response?.kind).toBe('response');
    if (!response || response.kind !== 'response') throw new Error('Missing peer RPC response');
    const opened = envelope.v === 2 ? openExternalActionResponseV2({ envelope: response.prepared.response, binding, request: envelope, material })
      : response.prepared.response.v === 1 ? response.prepared.response.execution : null;
    expect(opened).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'peer-approval', actionId } });
    expect(catalog.connections).toEqual([connection]);
    const decided = await executor.execute('approval.request.decide', { artifactId: 'peer-approval', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home-profile' });
    expect(decided).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(catalog.connections).toEqual([]);
    expect(ApprovalRequestV2Schema.parse(approval).execution).toMatchObject({ ok: true,
      result: { status: 'success', deletedConnectionId: connection.id } });
  });
  it('refuses a replaced installation during the final awaited Home check', async () => {
    const { handlers, registrar } = registerHandlerForTest();
    const sessionSpawnNew = vi.fn(async () => SESSION_SPAWN_PENDING_RESULT);
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), sessionSpawnNew });
    const execute = vi.spyOn(executor, 'execute');
    let installationId = 'installation-1';
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: 'machine-1', currentServerId: 'home-profile',
      resolveAccountId: async () => 'account-1', resolveInstallationId: () => installationId,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'daemon-token', encryption: null } }),
      executor,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      // Home verification is the network boundary. Installation replacement
      // while it is awaited must still prevent the reached host effect.
      verifyExecutionAuthorization: async () => { installationId = 'replacement'; return true; },
    });
    const request = authorizedDispatch({
      actionId: 'session.spawn_new', envelope: { v: 1, requestId: 'installation-replaced',
        target: { kind: 'machine', machineId: 'machine-1' },
        input: { creationKey: 'own-start', agentTarget: { kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, directory: { kind: 'managed' } } },
      principal: { accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' },
      placement: { machineId: 'machine-1', target: { kind: 'machine', machineId: 'machine-1' } },
    });
    const result = await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(request, {
      authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal,
    });
    expectPreparedRelayResponse(result, { v: 1, actionId: 'session.spawn_new', requestId: 'installation-replaced',
      execution: { ok: false, effectAttempted: false, errorCode: 'not_authenticated', error: 'not_authenticated' } });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a foreign Account root without private requester custody even with a current Home proof', async () => {
    const { handlers, registrar } = registerHandlerForTest();
    const executor = createActionExecutor(createUnavailableActionTransportDeps());
    const execute = vi.spyOn(executor, 'execute');
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: 'machine-1', currentServerId: 'home-profile',
      resolveAccountId: async () => 'alice', resolveInstallationId: () => 'alice-installation',
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'alice-daemon-token', encryption: null } }),
      executor,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      verifyExecutionAuthorization: async () => true,
    });
    const request = authorizedDispatch({
      actionId: 'session.spawn_new', envelope: { v: 1, requestId: 'bob-start',
        target: { kind: 'machine', machineId: 'machine-1' },
        input: { creationKey: 'shared-start', agentTarget: { kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, directory: { kind: 'managed' } } },
      principal: { accountId: 'bob', principalId: 'bob', credentialId: 'bob-pat',
        grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' },
      placement: { machineId: 'machine-1', target: { kind: 'machine', machineId: 'machine-1' } },
    });
    const dispatch = { ...request, executionAuthorization: { ...request.executionAuthorization,
      binding: { ...request.executionAuthorization.binding, custodianAccountId: 'alice', installationId: 'alice-installation' } } };
    const result = await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(dispatch, {
      authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal,
    });
    expectPreparedRelayResponse(result, { v: 1, actionId: 'session.spawn_new', requestId: 'bob-start',
      execution: { ok: false, errorCode: 'requester_account_context_unavailable', error: 'Not available on someone else’s computer yet. Nothing was sent.', details: { phase: 'target_requester_context' } } });
    const wrongInstallation = { ...dispatch, executionAuthorization: { ...dispatch.executionAuthorization,
      binding: { ...dispatch.executionAuthorization.binding, installationId: 'replacement' } } };
    const replaced = await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(wrongInstallation, {
      authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal,
    });
    expectPreparedRelayResponse(replaced, { v: 1, actionId: 'session.spawn_new', requestId: 'bob-start',
      execution: { ok: false, errorCode: 'target_not_local', error: 'target_not_local', details: { phase: 'target_installation' } } });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a Preset start the owner did not offer to the Team', actionId: 'session.spawn_new', mode: 'plain', delegated: false },
    { name: 'a Preset start from an encrypted Account', actionId: 'session.spawn_new', mode: 'e2ee', delegated: true },
    { name: 'a review', actionId: 'review.start', mode: 'e2ee', delegated: undefined },
  ] as const)("still refuses $name on another person's Machine", async ({ actionId, mode, delegated }) => {
    const { handlers, registrar } = registerHandlerForTest();
    const executor = createActionExecutor(createUnavailableActionTransportDeps());
    const execute = vi.spyOn(executor, 'execute');
    const controller = { machineId: 'machine-1', installationId: 'alice-installation' };
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: controller.machineId, currentServerId: 'home-profile',
      resolveAccountId: async () => 'alice', resolveInstallationId: () => controller.installationId,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'alice-daemon-token', encryption: null } }),
      executor, externalActionMachineRequestPrivateKey: installationIdentity.secretKey, verifyExecutionAuthorization: async () => true,
    });
    const homeId = 'server-reserved-rpc';
    const target = { kind: 'machine', machineId: controller.machineId } as const;
    const acquisition = { selection: { kind: 'preset' as const, homeId, id: 'team-preset', revision: 1 }, controller };
    const spawn = projectSessionSpawnNewApiRequest({ creationKey: 'bob-preset-start',
      executionTarget: { serverId: homeId, machineId: controller.machineId }, directory: { kind: 'managed' },
      sessionPlacement: { kind: 'preset', homeId, presetId: 'team-preset' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
    const request = authorizedDispatch({ actionId, envelope: { v: 1, requestId: 'bob-start', target,
      input: projectNativeJsonValueForTransport(spawn.input),
      ...(delegated === undefined ? {} : { sessionSpawnAdmission: projectApiTokenSessionSpawnAdmissionV1(spawn.input, { managedPresetAcquisition: acquisition }) }) },
      principal: { accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 }, authority: 'present_user' },
      placement: { machineId: controller.machineId, target } });
    const launch = { provider: { pluginId: 'acme.cloud', localId: 'box' }, schemaVersion: 1, name: 'Team computer', choices: {} };
    const result = await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({ ...request, executionAuthorization: {
      ...request.executionAuthorization, binding: { ...request.executionAuthorization.binding, custodianAccountId: 'alice',
        installationId: controller.installationId, accountEncryptionMode: mode, restrictedTarget: true,
        ...(delegated === undefined ? {} : { sessionPresetAcquisition: { ...acquisition, admission: { delegated,
          preset: { id: 'team-preset', homeId, revision: 1, owner: { kind: 'team', teamId: 'team' }, controller,
            teamAcquireDelegated: delegated, contentEncryptionMode: 'plain' },
          presetContent: sealManagedMachinePresetContentV1({ presetId: 'team-preset', mode: 'plain', content: { v: 1, name: launch.name, launch } }),
        } } }) } } }, { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal });
    expectPreparedRelayResponse(result, { v: 1, actionId, requestId: 'bob-start', execution: { ok: false,
      errorCode: 'requester_account_context_unavailable', error: 'Not available on someone else’s computer yet. Nothing was sent.',
      details: { phase: 'target_requester_context' } } });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['Restricted bearer', 'Full Team installation'] as const)(
    'admits the signed foreign Plain birth only on the exact %s', async receivingInstallation => {
    const { handlers, registrar } = registerHandlerForTest();
    const sessionSpawnNew = vi.fn(async () => SESSION_SPAWN_PENDING_RESULT);
    let automationIndexAvailable = false;
    const automationPort = createEmptyActionAutomationPort('bob');
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      get actionAutomations() { return automationIndexAvailable ? automationPort : undefined; },
      sessionSpawnNew,
    });
    const target = { kind: 'machine', machineId: 'machine-1' } as const;
    const scope = { v: 1, homeId: 'server-reserved-rpc', machineId: target.machineId, installationId: 'alice-installation' } as const;
    const fullTeamInstallation = receivingInstallation === 'Full Team installation';
    let currentScope: (Omit<typeof scope, 'installationId'> & { installationId: string }) | undefined =
      fullTeamInstallation ? undefined : scope;
    let currentInstallation: string = scope.installationId;
    let currentHomeAuthorization = true;
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: target.machineId, currentServerId: scope.homeId,
      resolveAccountId: async () => 'alice', resolveInstallationId: () => currentInstallation,
      resolveRestrictedMachineScope: () => currentScope,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'alice-daemon-token', encryption: null } }),
      executor, externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      verifyExecutionAuthorization: async () => currentHomeAuthorization,
    });
    const spawn = projectSessionSpawnNewApiRequest({ creationKey: 'foreign-birth',
      executionTarget: { serverId: scope.homeId, machineId: scope.machineId }, directory: { kind: 'path', path: '/workspace' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
    const request = authorizedDispatch({ actionId: 'session.spawn_new', envelope: { v: 1, requestId: 'foreign-birth',
      target, input: projectNativeJsonValueForTransport(spawn.input) },
      principal: { accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 }, authority: 'present_user' },
      placement: { machineId: scope.machineId, target } });
    const dispatch = { ...request, executionAuthorization: { ...request.executionAuthorization, binding: {
      ...request.executionAuthorization.binding, custodianAccountId: 'alice', installationId: scope.installationId,
      accountEncryptionMode: 'plain',
      ...(fullTeamInstallation ? { restrictedTarget: true as const } : {}),
    } } };
    const send = () => handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!(dispatch, {
      authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal,
    });
    if (!fullTeamInstallation) {
      const refusedWithoutAdmission = parseExternalActionDaemonDispatchResultV1(await send());
      expect(refusedWithoutAdmission).toMatchObject({ kind: 'response', prepared: { response: { execution: {
        ok: false, errorCode: 'target_unavailable',
        failureCause: { phase: 'action.automations.admission', nativeErrorReason: 'action_automation_owner_unavailable' },
      } } } });
      expect(sessionSpawnNew).not.toHaveBeenCalled();
      automationIndexAvailable = true;
    }
    // Home marks a start that carries no sign-in. The member's own Before rules ran where they started it,
    // so this computer starts it without an Automation index of its own.
    expectPreparedRelayResponse(await send(), { v: 1, actionId: 'session.spawn_new', requestId: 'foreign-birth',
      execution: { ok: true, result: SESSION_SPAWN_PENDING_RESULT } });
    currentHomeAuthorization = false;
    expect(parseExternalActionDaemonDispatchResultV1(await send())).toMatchObject({
      kind: 'response', prepared: { response: { execution: { ok: false, errorCode: 'not_authenticated' } } },
    });
    currentHomeAuthorization = true;
    if (fullTeamInstallation) currentInstallation = 'replacement-installation';
    else currentScope = { ...scope, installationId: 'retired-installation' };
    const refusalCode = fullTeamInstallation ? 'target_not_local' : 'requester_account_context_unavailable';
    expectPreparedRelayResponse(await send(), { v: 1, actionId: 'session.spawn_new', requestId: 'foreign-birth',
      execution: { ok: false, errorCode: refusalCode,
        error: fullTeamInstallation ? refusalCode : 'Not available on someone else’s computer yet. Nothing was sent.',
        details: { phase: fullTeamInstallation ? 'target_installation' : 'target_requester_context' } } });
    expect(sessionSpawnNew).toHaveBeenCalledTimes(1);
  });

  it('admits the signed requester of a plain Run with a Restricted grant on a Full installation', async () => {
    const { handlers, registrar } = registerHandlerForTest();
    const target = { kind: 'machine', machineId: 'machine-1' } as const;
    const run = { runId: 'guest-run', callId: 'call', sidechainId: 'sidechain', status: 'succeeded',
      intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', startedAtMs: 1 } as const;
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      executionRunGet: async () => ({ run }),
    });
    let homeVerification = true;
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: target.machineId, currentServerId: 'server-reserved-rpc',
      resolveAccountId: async () => 'custodian', resolveInstallationId: () => 'installation-1',
      resolveRestrictedMachineScope: () => undefined,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'custodian-daemon-token', encryption: null } }),
      executor, externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      verifyExecutionAuthorization: async () => homeVerification,
    });
    const request = authorizedDispatch({ actionId: 'execution.run.get', envelope: { v: 1, requestId: 'guest-read',
      target, input: { sessionId: null, runId: run.runId } },
      principal: { accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 }, authority: 'present_user' },
      placement: { machineId: target.machineId, target } });
    const send = () => handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({ ...request, executionAuthorization: {
      ...request.executionAuthorization, binding: { ...request.executionAuthorization.binding, custodianAccountId: 'custodian',
        restrictedTarget: true },
    } }, { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal });
    const admitted = parseExternalActionDaemonDispatchResultV1(await send());
    expect(admitted, JSON.stringify(admitted)).toMatchObject({
      kind: 'response', prepared: { response: { execution: { ok: true, result: { run } } } },
    });
    homeVerification = false;
    expect(parseExternalActionDaemonDispatchResultV1(await send())).toMatchObject({
      kind: 'response', prepared: { response: { execution: { ok: false, errorCode: 'not_authenticated' } } },
    });
  });

  it('admits only the server-stamped exact-machine dispatch into the canonical ingress', async () => {
    const { handlers, registrar } = registerHandlerForTest();
    // Session creation is the process boundary. Target selection, public input
    // binding and full Action admission run through their production owners.
    const sessionSpawnNew = vi.fn(async () => SESSION_SPAWN_PENDING_RESULT);
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      actionAutomations: createEmptyActionAutomationPort('account-1'), sessionSpawnNew });
    const execute = vi.spyOn(executor, 'execute');
    const spawn = projectSessionSpawnNewApiRequest({
      creationKey: 'canonical-ingress-start',
      executionTarget: { serverId: 'server-reserved-rpc', machineId: 'machine-1' },
      directory: { kind: 'managed' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    });
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: 'machine-1',
      currentServerId: 'server-reserved-rpc',
      resolveAccountId: async () => 'account-1',
      ...currentInstallationBoundary,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'daemon-token', encryption: null } }),
      executor,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
    });
    const handler = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1);
    expect(handler).toBeDefined();

    const signal = new AbortController().signal;
    expect(isSocketRpcActionApiServerOriginAuthorizationContext(ACTION_API_SERVER_ORIGIN)).toBe(true);
    const request: ExternalActionDaemonDispatchRequestV1 = {
      actionId: 'session.spawn_new',
      envelope: {
        v: 1,
        requestId: 'request-1',
        target: spawn.target,
        input: projectNativeJsonValueForTransport(spawn.input),
      },
      principal: {
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
        authority: 'account_automation',
      },
      placement: {
        machineId: 'machine-1',
        target: { kind: 'machine', machineId: 'machine-1' },
      },
    };
    expectPreparedRelayResponse(await handler?.(authorizedDispatch(request), {
      authorization: ACTION_API_SERVER_ORIGIN,
      signal,
    }), {
      v: 1,
      actionId: 'session.spawn_new',
      requestId: 'request-1',
      execution: { ok: true, result: SESSION_SPAWN_PENDING_RESULT },
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('session.spawn_new', spawn.input, expect.objectContaining({
      surface: 'api',
      authority: 'account_automation',
      serverId: 'server-reserved-rpc',
      signal,
    }));
    expect(sessionSpawnNew).toHaveBeenCalledTimes(1);
  });

  it('preserves a verified Session envelope target through the reserved server-origin ingress', async () => {
    const { handlers, registrar } = registerHandlerForTest();
    const resolveTarget = vi.fn<ResolveExternalActionTarget>(async ({ target }) => target ?? null);
    const execute = vi.fn<ExternalActionExecutor['execute']>(async () => (
      { ok: true, result: { invoked: true } }
    ));
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: 'machine-1',
      currentServerId: 'server-reserved-rpc',
      resolveAccountId: async () => 'account-1',
      ...currentInstallationBoundary,
      resolveTarget,
      executor: { execute },
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
    });
    const signal = new AbortController().signal;
    const request: ExternalActionDaemonDispatchRequestV1 = {
      actionId: 'action.invoke',
      envelope: {
        v: 1,
        target: { kind: 'session', sessionId: 'session-1' },
        input: {
          action: { pluginId: 'acme.external', localId: 'inspect' },
          input: { sessionId: 'nested-plugin-payload' },
        },
      },
      principal: {
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
        authority: 'account_automation',
      },
      placement: {
        machineId: 'machine-1',
        target: { kind: 'machine', machineId: 'machine-1' },
      },
    };

    expectPreparedRelayResponse(await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(authorizedDispatch(request), {
      authorization: ACTION_API_SERVER_ORIGIN,
      signal,
    }), {
      v: 1,
      actionId: 'action.invoke',
      execution: { ok: true, result: { invoked: true } },
    });

    expect(resolveTarget).toHaveBeenCalledWith({
      actionId: 'action.invoke',
      actionInput: request.envelope.input,
      target: { kind: 'session', sessionId: 'session-1' },
      currentMachineId: 'machine-1',
      onAdmittedSessionMachine: expect.any(Function),
      onSharedSession: expect.any(Function),
      context: { surface: 'api', actionCaller: undefined },
      signal,
    });
    expect(execute).toHaveBeenCalledWith(
      'action.invoke',
      request.envelope.input,
      expect.objectContaining({
        surface: 'api',
        authority: 'account_automation',
        defaultSessionId: 'session-1',
        externalActionTarget: { kind: 'session', sessionId: 'session-1' },
        signal,
      }),
    );
  });

  it.each([
    undefined,
    { kind: 'action.api.serverOrigin', forged: true },
    { kind: 'session.serverStart.serverOrigin' },
  ])('rejects a missing or forged server-origin stamp', async (authorization) => {
    const { handlers, registrar } = registerHandlerForTest();
    const execute = vi.fn<ExternalActionExecutor['execute']>();
    const executor = { execute } satisfies ExternalActionExecutor;
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: 'machine-1',
      currentServerId: 'server-reserved-rpc',
      resolveAccountId: async () => 'account-1',
      ...currentInstallationBoundary,
      resolveTarget: async () => ({ kind: 'machine', machineId: 'machine-1' }),
      executor,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
    });
    const request: ExternalActionDaemonDispatchRequestV1 = {
      actionId: 'session.spawn_new',
      envelope: { v: 1, input: { sessionId: 'session-1' } },
      principal: {
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
        authority: 'account_automation',
      },
      placement: {
        machineId: 'machine-1',
        target: { kind: 'machine', machineId: 'machine-1' },
      },
    };
    const response = await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(request, {
      signal: new AbortController().signal,
      ...(authorization ? {
        // This negative fixture deliberately crosses the typed registrar
        // boundary so the receiver's runtime authorization check is exercised.
        authorization: authorization as unknown as NonNullable<RpcHandlerContext['authorization']>,
      } : {}),
    });

    expect(response).toEqual({ error: 'Forbidden', errorCode: 'RPC_FORBIDDEN' });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('preserves an opaque server action id until canonical external ingress rejects it', async () => {
    const { handlers, registrar } = registerHandlerForTest();
    const resolveTarget = vi.fn<ResolveExternalActionTarget>();
    const execute = vi.fn<ExternalActionExecutor['execute']>();
    const executor = { execute } satisfies ExternalActionExecutor;
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: 'machine-1',
      currentServerId: 'server-reserved-rpc',
      resolveAccountId: async () => 'account-1',
      ...currentInstallationBoundary,
      resolveTarget,
      executor,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
    });

    await expect(handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(authorizedDispatch({
      actionId: 'not-a-public-action',
      envelope: { v: 1, input: {} },
      principal: {
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
        authority: 'account_automation',
      },
      placement: {
        machineId: 'machine-1',
        target: { kind: 'machine', machineId: 'machine-1' },
      },
    }), {
      authorization: ACTION_API_SERVER_ORIGIN,
      signal: new AbortController().signal,
    })).resolves.toEqual({
      kind: 'invalid_request',
      errorCode: 'invalid_action',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('never turns a protected pre-open placement rejection into a V1 Action envelope', async () => {
    const { handlers, registrar } = registerHandlerForTest();
    const execute = vi.fn<ExternalActionExecutor['execute']>();
    registerExternalActionRpcHandler(registrar, {
      receivingCustody: testAccountActionCustody,
      machineId: 'machine-1',
      currentServerId: 'server-reserved-rpc',
      resolveAccountId: async () => 'account-1',
      ...currentInstallationBoundary,
      resolveTarget: async () => ({ kind: 'machine', machineId: 'machine-1' }),
      executor: { execute },
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
    });
    const request: ExternalActionDaemonDispatchRequest = {
      actionId: 'session.message.send',
      envelope: {
        v: 2,
        requestId: 'rpc-wrong-placement',
        target: { kind: 'machine', machineId: 'machine-2' },
        payload: { t: 'encrypted', c: 'opaque' },
      },
      principal: {
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
        authority: 'account_automation',
      },
      placement: {
        machineId: 'machine-2',
        target: { kind: 'machine', machineId: 'machine-2' },
      },
    };

    await expect(handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(request, {
      authorization: ACTION_API_SERVER_ORIGIN,
      signal: new AbortController().signal,
    })).resolves.toEqual({
      kind: 'invalid_request',
      errorCode: 'target_not_local',
      requestId: 'rpc-wrong-placement',
      phase: 'target_placement',
    });
    expect(execute).not.toHaveBeenCalled();
  });
});

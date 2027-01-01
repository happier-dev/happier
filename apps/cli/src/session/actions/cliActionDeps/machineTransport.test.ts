import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignIn, createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import axios from 'axios';
import nacl from 'tweetnacl';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { RpcHandlerContext } from '@/api/rpc/types';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createCliMachineActionTransport } from './machineTransport';
import { createCliMachineActionDeps } from './machine';
import { createCombinedMachineSetupActionDeps } from '@/machines/setup/composeMachineSetup';
import type { MachineActionDirectTargetTransport } from '../createCliActionDeps';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AGENT_SIGN_IN_STATUS_RPC_METHOD } from '@happier-dev/protocol/daemon/agentSignIn';
import { buildActionExecutorContextForRpc, type RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { PluginAgentContributionV2Schema, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { readAgentTargetReadinessV1 } from '@happier-dev/protocol/actions/executor/agents/agentBackendReadiness';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { buildReviewEngineInventory } from '../inventory/buildReviewEngineInventoryItems';
import { createCliActionInventoryDeps } from './createCliActionInventoryDeps';
import { createCliMachineInventoryActionDeps } from './machineInventory';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { invokeHostAdmittedSignedReviewedChildV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { prepareSessionAgentReadiness } from '@/session/creation/prepareSessionAgentReadiness';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { CapabilitiesDetectRequest } from '@happier-dev/protocol/capabilities';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { retainVerifiedExternalActionRequester, selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createCliActionDeps } from '../createCliActionDeps';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { readRunDatabaseCreation, requireWorkflowServiceInvocation } from '@/daemon/local/services/launch/runDatabase';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { assertProjectSecretReferenceRequirements } from '@/settings/secrets/secretReferenceOverlay';
import { projectInvocationEnvironmentRequirements } from '@/workspaces/projectSetup/projectSetupRequesterInputs';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { createLocalServicesDaemonRuntimeActionExecutor } from '@/daemon/local/services/actions/runtimeActionExecutor';
import { createLocalServicesDaemonFeatureGate } from '@/daemon/local/services/featureGate';
import { createCliLocalServiceActionDeps } from './localServices';
import { readMachineTargetedActionRpcInputV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { ProjectScriptRunInputV1Schema } from '@happier-dev/protocol/actions/projectScriptRunInputV1';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

afterEach(() => vi.restoreAllMocks());

it('keeps spawn mode choices with the admitted Session requester and refuses a different Account', async () => {
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex'], scopedActionRuntime: {
      credentials: null, actionsSettingsProvider: createActionSettingsProvider(),
    } },
  });
  try {
    const target = { kind: 'machine' as const, machineId: 'installed-machine' };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'options-proof', binding: {
      accountId: 'requester', custodianAccountId: 'custodian',
      authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'action.options.resolve',
      requestId: 'modes-options', machineId: target.machineId, installationId: 'installation',
      target, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const isCurrent = async () => true;
    const authorization = retainVerifiedExternalActionRequester({ authorization: root, isCurrent });
    const machineAdmission = {
      actorAccountId: 'requester', custodianAccountId: 'custodian', machineId: target.machineId,
      installationId: 'installation', role: 'use', encryptionMode: 'plain',
    } as const;
    const actionCaller = { kind: 'session' as const, sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 };
    const context: RpcActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', serverId: 'home',
      actionCaller,
      approvalProfileId: null,
      externalActionExecutionAuthorization: authorization,
      externalActionTarget: target,
      verifyMachineAdmissionCurrent: isCurrent,
      verifiedExternalActionRequester: { authorization, isCurrent },
      machineAdmission,
    };
    const network = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new RpcError('Machine access refused', 'permission_denied'));
    // Stub the native mode observation and remote transport. The local receiving
    // boundary uses the same requester identity selector as the native handler.
    const invoke: MachineActionDirectTargetTransport['invoke'] = async (method, request, options) => {
      expect(method).toBe(RPC_METHODS.CAPABILITIES_INVOKE);
      expect(request).toMatchObject({ id: 'cli.codex', method: 'probeModes' });
      const receiving = options?.rpcContext;
      if (receiving) {
        expect(receiving.callerInputAuthorization).toBe(authorization);
        expect(options?.localActionContext?.actionCaller).toEqual(actionCaller);
      }
      const identity = selectHostRequesterExecutionIdentity({
        hostHomeServerIdentityId: 'home', hostCustodianAccountId: 'custodian',
        hostExecutionTarget: { machineId: target.machineId, installationId: 'installation' },
        ...(receiving ? { rpcContext: { ...receiving, signal: new AbortController().signal,
          localActionContext: options?.localActionContext } } : {}),
      });
      if (receiving && (identity.kind !== 'isolated' || identity.requester.accountId !== 'requester')) {
        return { ok: false, error: { code: 'permission_denied', message: 'Requester custody refused' } };
      }
      return { ok: true, result: { agentId: 'codex', source: 'dynamic', availableModes: receiving
        ? [{ id: 'plan', name: 'Plan' }] : [{ id: 'custodian-only', name: 'Custodian only' }] } };
    };
    const credentials = { token: 'custodian', encryption: null, credentialProvenance: 'stored_session' as const };
    const executor = createActionExecutor(createCliActionDeps({
      token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://options-home.test',
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: target.machineId, invoke },
    }));
    const input = {
      actionId: 'session.spawn_new', fieldPath: 'agentModeId', optionsSourceId: 'agents.session_modes.available',
      draftInput: {
        executionTarget: { serverId: 'home', machineId: target.machineId },
        directory: { kind: 'path', path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      },
    };
    const admitted = await executor.execute('action.options.resolve', input, context);
    expect(admitted, JSON.stringify(admitted)).toMatchObject({
      ok: true, result: { options: [{ value: 'plan', label: 'Plan' }] },
    });
    expect(network).not.toHaveBeenCalled();

    await expect(executor.execute('action.options.resolve', input, {
      ...context,
      machineAdmission: { ...machineAdmission, actorAccountId: 'other-account' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(network).not.toHaveBeenCalled();
  } finally {
    await runtime.dispose();
  }
});

it.each([true, false])('keeps App recap on its admitted in-process handoff (recap=%s)', async recap => {
  const target = { kind: 'machine' as const, machineId: 'owner-machine' };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'handoff-admission', binding: {
    accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'e2ee', serverIdentityId: 'home', actionId: 'session.handoff', requestId: 'move',
    machineId: target.machineId, installationId: 'owner-installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    handoffAdmission: { sessionId: 'session', sourceMachineId: target.machineId, sourceInstallationId: 'owner-installation',
      targetMachineId: 'friend-machine', targetInstallationId: 'friend-installation', ...(recap ? { recap: true } : {}) },
  } });
  const invoke: MachineActionDirectTargetTransport['invoke'] = async (_method, _request, options) => {
    const received = buildActionExecutorContextForRpc({ ...options?.rpcContext, actionId: 'session.handoff',
      localActionContext: options?.localActionContext });
    const continuation = received.continueHandoffRecap;
    if (!continuation) return { ok: true, result: { outcome: 'native' } };
    const reply = await continuation({ phase: 'leave' });
    return { ok: true, result: { outcome: reply.ok ? 'left' : 'refused' } };
  };
  vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new Error('Handoff must stay on the admitted source'));
  const transport = createCliMachineActionTransport({
    credentials: { token: 'owner', encryption: null, credentialProvenance: 'stored_session' },
    serverId: 'home', serverIdentityId: 'home', externalActionMachineInstallationId: 'owner-installation',
    externalActionMachineRequestPrivateKey: new Uint8Array(64),
    machineActionDirectTargetTransport: { machineId: target.machineId, invoke },
  });
  await expect(transport.callMachineAction({
    machineId: target.machineId, method: RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3, effectActionId: 'session.handoff',
    request: { sessionId: 'session', sourceMachineId: target.machineId, targetMachineId: 'friend-machine' },
    context: { surface: 'ui', authority: 'present_user', serverId: 'home',
      externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: target.machineId,
        installationId: 'owner-installation', role: 'manage', encryptionMode: 'e2ee' },
      continueHandoffRecap: async () => ({ ok: true }),
    },
  })).resolves.toMatchObject({ ok: true, result: { outcome: recap ? 'left' : 'native' } });
});

describe('retained own-Machine requester native phases', () => {
  const machineId = 'installed-machine';
  type Target = { kind: 'machine'; machineId: string } | { kind: 'session'; sessionId: string };
  const root = (actionId: string, target: Target = { kind: 'machine', machineId }) => retainVerifiedExternalActionRequester({
    isCurrent: async () => true,
    authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `${actionId}-proof`, binding: {
      accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'retained-root',
      machineId, installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } }),
  });
  const inventory = { method: RPC_METHODS.CAPABILITIES_INVOKE, request: { id: 'cli.opencode', method: 'probeModels', params: {} },
    effectActionId: 'agents.models.list' };
  const resume = (method: string, request: Record<string, unknown> = { type: 'resume-session', sessionId: 'retained-session', directory: '/work' }) =>
    ({ method, request, effectActionId: 'session.open' });
  const call = async (authorization: ReturnType<typeof root>, phase: { method: string; request: Record<string, unknown>; effectActionId: string }) => {
    const calls: { identity: ReturnType<typeof selectHostRequesterExecutionIdentity> }[] = [];
    // Only the installed receiver is substituted; it runs the real requester identity selector.
    const invoke: MachineActionDirectTargetTransport['invoke'] = async (method, request, options) => {
      expect(method).toBe(phase.method);
      expect(request).toMatchObject(phase.request);
      expect(options?.localActionContext?.externalActionExecutionAuthorization).toBe(authorization);
      const identity = selectHostRequesterExecutionIdentity({
        hostHomeServerIdentityId: 'home', hostCustodianAccountId: 'custodian',
        hostExecutionTarget: { machineId, installationId: 'installation' },
        ...(options?.rpcContext ? { rpcContext: { ...options.rpcContext, signal: new AbortController().signal,
          localActionContext: options.localActionContext } } : {}),
      });
      calls.push({ identity });
      return { ok: true, result: { agentId: 'opencode', source: 'dynamic', availableModels: [{ id: 'zen/model', name: 'Zen' }] } };
    };
    const network = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new RpcError('Machine access refused', 'permission_denied'));
    const transport = createCliMachineActionTransport({
      credentials: { token: 'custodian', encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://retained-home.test',
      externalActionMachineInstallationId: 'installation', machineActionDirectTargetTransport: { machineId, invoke },
    });
    const result = await transport.callMachineAction({ machineId, serverId: 'home', method: phase.method,
      request: phase.request, effectActionId: phase.effectActionId,
      // The daemon's signed Action context: Home's receiving admission plus the verified original root.
      context: { surface: 'agent', authority: 'account_automation', serverId: 'home',
        actionCaller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
        externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'custodian', machineId,
          installationId: 'installation', role: 'use', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
        verifiedExternalActionRequester: { authorization, isCurrent: async () => true } },
    }).catch((error: unknown) => error);
    expect(network).not.toHaveBeenCalled();
    return { result, calls };
  };

  const query = (kind: string, effectActionId = 'code.format.apply') => ({
    method: RPC_METHODS.DAEMON_LSP_QUERY,
    request: { kind, rootPath: '/work', path: 'crewday.go', languageId: 'go', text: 'disk' },
    effectActionId,
  });

  it('spends a signed Format preview on the requester’s own installation', async () => {
    const { result, calls } = await call(root('code.format.apply'), query('formatting'));
    expect(result).toMatchObject({ ok: true });
    expect(calls.map(({ identity }) => identity)).toEqual([
      expect.objectContaining({ kind: 'isolated', requester: expect.objectContaining({ accountId: 'requester' }) }),
    ]);
  });

  it.each([
    query('organizeImports'),
    query('formatting', 'code.imports.organize'),
  ])('refuses another Action’s query kind or effect id ($request.kind, $effectActionId)', async phase => {
    const { result, calls } = await call(root('code.format.apply'), phase);
    expect(result).toMatchObject({ code: 'machine_target_not_current', reason: 'child_not_derived' });
    expect(calls).toHaveLength(0);
  });

  it('spends the signed inventory root on its own installation under the requester identity', async () => {
    const { result, calls } = await call(root('agents.models.list'), inventory);
    expect(result).toMatchObject({ ok: true, result: { availableModels: [{ id: 'zen/model' }] } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.identity).toMatchObject({ kind: 'isolated', requester: { accountId: 'requester' } });
  });

  it.each([
    { name: 'the resolve phase', phase: resume(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE, { sessionId: 'retained-session' }) },
    { name: 'the resume spawn', phase: resume(RPC_METHODS.SPAWN_HAPPY_SESSION) },
  ])('spends a signed Session Open root on $name of its own retained Session', async ({ phase }) => {
    const { result, calls } = await call(root('session.open', { kind: 'session', sessionId: 'retained-session' }), phase);
    expect(result).toMatchObject({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.identity).toMatchObject({ kind: 'isolated', requester: { accountId: 'requester' } });
  });

  it.each([
    { name: 'another inventory root', authorization: () => root('agents.session_modes.list'), phase: inventory },
    { name: 'a root aimed at another Machine', authorization: () => root('agents.models.list', { kind: 'machine', machineId: 'other-person-machine' }),
      phase: inventory },
    { name: 'a fresh spawn under a Session Open root',
      authorization: () => root('session.open', { kind: 'session', sessionId: 'retained-session' }),
      phase: resume(RPC_METHODS.SPAWN_HAPPY_SESSION, { directory: '/work' }) },
    { name: 'a Resume under an inventory root', authorization: () => root('agents.models.list'),
      phase: resume(RPC_METHODS.SPAWN_HAPPY_SESSION) },
  ])('refuses $name before the native receiver', async ({ authorization, phase }) => {
    const { result, calls } = await call(authorization(), phase);
    expect(result).toBeInstanceOf(machineRpc.MachineRpcTargetNotCurrentError);
    expect(result).toMatchObject({ reason: 'child_not_derived' });
    expect(calls).toHaveLength(0);
  });
});

it('sends a linked cloud transcript read with the CLI requester sealed to its exact receiver', async () => {
  const { EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID: actionId } = await import('@happier-dev/protocol/actions/actionIds');
  const { prepareExternalActionResponseEnvelopeV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
  const { openExternalActionRequesterAccountContextV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
  const machineId = 'installed-cloud-reader';
  const installationId = 'cloud-reader-installation';
  const serverIdentityId = 'cloud-reader-home';
  const target = { kind: 'session' as const, sessionId: 'linked-external-session' };
  const input = { machineId, agentId: 'cursor', source: { kind: 'cursorCloud', accountId: 'selected-connected-account' },
    remoteSessionId: 'cloud-session', cursor: 'last-page-tail' };
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const installation = installationKeyPairFixture();
  const postUrls: string[] = [];
  let receivedAuthorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
  const delta = { ok: true, items: [], nextCursor: 'new-tail', hasMore: false, truncated: false };
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    expect(path).toBe(`/v1/machines/${machineId}`);
    return { status: 200, data: { machine: {
      id: machineId, active: true, installationId, installationPublicKey: Buffer.from(installation.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(installation.publicKey).toString('base64url'),
      kind: 'persistent', managedMachineRef: null, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: process.platform, happyCliVersion: '0.0.0-test' }),
      metadataVersion: 1, daemonState: null, daemonStateVersion: 0, revokedAt: null, replacedByMachineId: null,
      access: { custodian: { accountId: 'installed', displayName: 'Installed' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
    } } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const otherComputerSignIn = answerOtherComputerSignIn(String(url), body, config);
    if (otherComputerSignIn) return otherComputerSignIn;
    const path = new URL(String(url)).pathname;
    postUrls.push(path);
    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
    if (!parsed.success) return { status: 409, data: { error: 'invalid_request', code: 'session_machine_unresolved', requestId: 'cloud-read' } };
    const { envelope, executionAuthorization } = parsed.data;
    expect(parsed.data.machineId).toBe(machineId);
    expect(envelope).toMatchObject({ v: 1, requestId: 'cloud-read', target, input });
    if (path.endsWith('/execution-authorization')) {
      const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-signed', installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: {
        accountId: 'requester', custodianAccountId: 'installed', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId, actionId, requestId: 'cloud-read', machineId, installationId,
        target, admittedMachineRole: 'use', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      return { status: 200, data: signed };
    }
    receivedAuthorization = executionAuthorization;
    return { status: 200, data: prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId: 'cloud-read',
      execution: { ok: true, result: delta } }).response };
  });
  const transport = createCliMachineActionTransport({ credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
    serverId: 'home', serverIdentityId, serverHttpBaseUrl: 'https://cloud-reader.example.test' });
  const result = await transport.dispatchOriginalAccountMachineAction({ actionId, machineId, sessionTarget: target, input,
    context: { surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId, actionRequestId: 'cloud-read' },
  });
  expect(postUrls[0]).toBe(`/v1/actions/${actionId}/execution-authorization`);
  expect(result).toEqual({ ok: true, result: delta });
  expect(receivedAuthorization?.requesterAccountContext).toBeDefined();
  if (!receivedAuthorization) throw new Error('Home did not receive the signed authorization');
  expect(openExternalActionRequesterAccountContextV1({
    authorization: receivedAuthorization, purpose: { kind: 'external_action' }, includeInvocation: true,
    machineId, installationId, serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey),
  })).toMatchObject({ credentials: { token: createOtherComputerSignInToken('requester', machineId) },
    invocation: { surface: 'cli', caller: { kind: 'host' } } });
  expect(postUrls).toEqual([`/v1/actions/${actionId}/execution-authorization`, `/v1/actions/${actionId}`]);
});


it.each([
  { accessClass: 'full', custodianAccountId: 'requester', role: 'manage' },
  { accessClass: 'full', custodianAccountId: 'owner', role: 'use' },
  { accessClass: 'restricted', custodianAccountId: 'owner', role: 'use' },
  { accessClass: 'restricted', custodianAccountId: 'owner', role: 'use', detached: true },
] as const)('reads a Review inventory with $accessClass access on $custodianAccountId’s computer (without a Session: $detached)', async ({ accessClass, custodianAccountId, role, ...start }) => {
  const detached = 'detached' in start;
  const { REVIEW_ENGINES_LIST_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/actions/actionIds');
  const { ExternalActionRequestEnvelopeSchema, prepareExternalActionResponseEnvelopeV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
  const { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } = await import('@happier-dev/protocol/actions/externalActionEncryption');
  const { projectExternalActionMachineRuntimeDemandV1 } = await import('@happier-dev/protocol/actions/actionSpecs');
  const { openManagedControllerActionCodecV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
  const machineId = 'review-computer';
  const installationId = 'review-installation';
  const serverIdentityId = 'srv_review_home';
  const sessionId = 'requester-session';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const installation = installationKeyPairFixture();
  const restricted = accessClass === 'restricted';
  const target = restricted && !detached ? { kind: 'session' as const, sessionId } : { kind: 'machine' as const, machineId };
  const expectedInput = restricted && !detached ? { sessionId } : { sessionId: null, machineId };
  const execution = { ok: true as const, result: { items: [] } };
  const dispatches: unknown[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    expect(path).toBe(`/v1/machines/${machineId}`);
    return { status: 200, data: { machine: {
      id: machineId, active: true, installationId, installationPublicKey: Buffer.from(installation.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(installation.publicKey).toString('base64url'),
      kind: 'persistent', managedMachineRef: null, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: process.platform, happyCliVersion: '0.0.0-test' }),
      metadataVersion: 1, daemonState: null, daemonStateVersion: 0, revokedAt: null, replacedByMachineId: null,
      accessClass, access: { custodian: { accountId: custodianAccountId, displayName: 'Custodian' }, role,
        resourceMode: 'plain', accessState: 'ready', ...(restricted ? { sessionStart: 'scoped' } : {}) },
    } } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const otherComputerSignIn = answerOtherComputerSignIn(String(url), body, config);
    if (otherComputerSignIn) return otherComputerSignIn;
    const path = new URL(String(url)).pathname;
    const wrapped = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
    const envelope = wrapped.success ? wrapped.data.envelope : ExternalActionRequestEnvelopeSchema.parse(body);
    expect(envelope).toMatchObject({ v: restricted ? 2 : 1, target });
    if (!envelope.requestId) throw new Error('Review request needs its request id');
    const binding = { accountId: 'requester', custodianAccountId, authentication: { kind: 'account' as const, tokenEpoch: 0 },
      accountEncryptionMode: 'plain' as const, serverIdentityId, actionId, requestId: envelope.requestId, machineId, installationId,
      target, admittedMachineRole: role, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      ...(restricted ? { restrictedTarget: true as const } : {}) };
    if (path.endsWith('/execution-authorization')) {
      expect(wrapped.success && wrapped.data.machineId).toBe(machineId);
      return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-signed', binding,
        installationRecipient: installationRecipientAnswerFixture(installation, installationId) }) };
    }
    const authorization = wrapped.success ? wrapped.data.executionAuthorization : undefined;
    if (envelope.v === 1) {
      if (custodianAccountId !== 'requester') expect(authorization?.requesterAccountContext).toBeDefined();
      dispatches.push(envelope.input);
      return { status: 200, data: prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId: binding.requestId,
        execution }).response };
    }
    const material = openManagedControllerActionCodecV1({ authorization, machineId, installationId, serverIdentityId,
      installationXWing: installationXWingFixture(installation.secretKey) });
    if (!material) throw new Error('The receiving installation could not open the admitted Review inventory request');
    const encryptionBinding = projectExternalActionEncryptionBindingV2(binding);
    dispatches.push(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope, binding: encryptionBinding, material })?.input);
    return { status: 200, data: prepareExternalActionResponseV2({ binding: encryptionBinding, request: envelope, material,
      executedMachineId: machineId, execution, randomBytes: nacl.randomBytes }).response };
  });
  const transport = createCliMachineActionTransport({ credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
    serverId: 'home', serverIdentityId, serverHttpBaseUrl: 'https://review.example.test' });
  const deps = createCliActionInventoryDeps({ token, mode: 'plain', ctx: null, sessionId,
    readCurrentSessionMetadata: async () => ({ machineId }),
    dispatchOriginalAccountMachineAction: transport.dispatchOriginalAccountMachineAction });
  if (detached) {
    expect(await transport.dispatchOriginalAccountMachineAction({ actionId, machineId, input: expectedInput,
      context: { surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId, actionRequestId: 'reviewers' } })).toEqual(execution);
  } else {
    expect(await deps.reviewEnginesList!({ sessionId }, { surface: 'cli', authority: 'present_user' })).toEqual({ items: [] });
  }
  expect(dispatches).toEqual([expect.objectContaining(expectedInput)]);
});


it.each([
  { runActionId: 'review.new_round', rootActionId: 'review.new_round',
    rootInput: { runId: 'retained-review', target: { kind: 'detached' }, fresh: true } },
  { runActionId: 'review.follow_up', rootActionId: 'execution.run.action',
    rootInput: { runId: 'retained-review', sessionId: null, actionId: 'review.follow_up', input: { fresh: true } } },
])('admits the original detached $runActionId under its semantic root', async ({ runActionId, rootActionId, rootInput }) => {
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'member', tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const key = installationKeyPairFixture().publicKey;
  // Home HTTP is the system boundary. Keep the original requester projection,
  // Machine selection and admission issuer real, and retain Home's typed refusal.
  vi.spyOn(axios, 'get').mockImplementation(async url => String(url).endsWith('/v1/account/encryption')
    ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
    : { status: 200, data: { machine: {
      id: 'machine', active: true, installationId: 'installation', installationMlDsa65PublicKey: Buffer.from(key).toString('base64url'),
      kind: 'persistent', managedMachineRef: null, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: process.platform,
        happyCliVersion: '0.0.0-test', homeDir: '/home/member', happyHomeDir: '/home/member/.happier' }),
      metadataVersion: 1, daemonState: null, daemonStateVersion: 0, revokedAt: null, replacedByMachineId: null,
      access: { custodian: { accountId: 'member', displayName: 'Member' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    } } });
  let observed: { url: string; body: unknown } | undefined;
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    observed = { url: String(url), body };
    return { status: 403, data: { error: 'invalid_request', code: 'credential_scope_denied', requestId: 'new-round' } };
  });
  const transport = createCliMachineActionTransport({ credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test' });
  const result = await transport.callMachineAction({ machineId: 'machine', method: SESSION_RPC_METHODS.EXECUTION_RUN_ACTION,
    effectActionId: 'execution.run.action', request: { runId: 'retained-review', sessionId: null,
      actionId: runActionId, input: { fresh: true } },
    context: { surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', actionRequestId: 'new-round' },
  }).catch(error => error);
  expect(result).toMatchObject({ rpcErrorCode: 'credential_scope_denied' });
  expect(observed).toMatchObject({ url: `https://home.example.test/v1/actions/${rootActionId}/execution-authorization`,
    body: { machineId: 'machine', envelope: { requestId: 'new-round', target: { kind: 'machine', machineId: 'machine' }, input: rootInput } } });
});

it.each(['owner', 'member'] as const)('prepares a signed Session with %s Machine facts without a serialized self-RPC', async accountId => {
  const target = { kind: 'machine' as const, machineId: 'machine' };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'spawn-admission', binding: {
    accountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'session.spawn_new', requestId: 'spawn',
    machineId: 'machine', installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  const context: RpcActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: 'home',
    machineAdmission: { actorAccountId: accountId, custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'use', encryptionMode: 'plain' },
    externalActionExecutionAuthorization: authorization, externalActionTarget: target };
  const methods: string[] = [];
  // Only installed RPC and network transport are substituted. The signed child,
  // public Action, inventory projection and pre-birth decision remain real.
  const invoke: MachineActionDirectTargetTransport['invoke'] = async (method, _request, options) => {
    methods.push(method);
    expect(options?.rpcContext?.machineAdmission?.actorAccountId).toBe(accountId);
    expect(options?.localActionContext?.externalActionExecutionAuthorization).toBe(authorization);
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
      protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
        codex: { id: 'codex', title: 'Codex', capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } },
      } },
    };
    if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
      'cli.codex': { ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
        platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } },
    } };
    throw new Error(`Unexpected readiness method: ${method}`);
  };
  const network = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new RpcError('Self-RPC must not repeat requester preparation', 'permission_denied'));
  const params = { credentials: { token: 'custodian', encryption: null, credentialProvenance: 'stored_session' as const },
    serverId: 'home', serverIdentityId: 'home',
    externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
    machineActionDirectTargetTransport: { machineId: 'machine', invoke } };
  const transport = createCliMachineActionTransport(params);
  const inventoryDeps = createCliActionInventoryDeps({ ...params, token: 'custodian', sessionId: '', mode: 'plain', ctx: null });
  const machineDeps = createCliMachineInventoryActionDeps(params, { inventoryDeps, callMachineAction: transport.callMachineAction });
  const executor = createActionExecutor({ machinesAgentsList: machineDeps.machinesAgentsList });
  const result = await prepareSessionAgentReadiness({ machineId: 'machine', serverId: 'home', agentId: 'codex',
    invoke: async (actionId, input) => invokeHostAdmittedSignedReviewedChildV1({ context,
      child: { actionId, role: SESSION_AGENT_READINESS_CHILDREN_V1.inventory.role,
        inputDigest: computeActionInputApprovalDigestV1(actionId, input), input: projectNativeJsonValueForTransport(input) },
      execute: (childInput, childContext) => executor.execute(actionId, childInput, childContext),
    }),
  });
  expect(result).toBeNull();
  expect(methods).toEqual([RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, RPC_METHODS.CAPABILITIES_DETECT]);
  expect(network).not.toHaveBeenCalled();
});

it.each(['admitted', 'missing-proof', 'wrong-role', 'foreign-machine', 'foreign-installation', 'foreign-account', 'unrelated-method'] as const)(
  'retains authenticated transport for a readiness child with %s', async control => {
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'spawn-admission', binding: {
      accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'session.spawn_new', requestId: 'spawn',
      machineId: 'machine', installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const context: RpcActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: 'home',
      machineAdmission: { actorAccountId: control === 'foreign-account' ? 'other-member' : 'member',
        custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation', role: 'use', encryptionMode: 'plain' },
      externalActionExecutionAuthorization: authorization, externalActionTarget: target };
    const local = vi.fn<MachineActionDirectTargetTransport['invoke']>().mockResolvedValue({ localAdmission: true });
    const network = vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue({ authenticatedTransport: true });
    const transport = createCliMachineActionTransport({ credentials: { token: 'member', encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home', serverIdentityId: 'home',
      externalActionMachineInstallationId: control === 'foreign-installation' ? 'other-installation' : 'installation',
      externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: local } });
    const child = SESSION_AGENT_READINESS_CHILDREN_V1.inventory;
    const input = { machineId: 'machine', serverId: 'home', agentId: 'codex', refresh: true };
    const call = (childContext: RpcActionExecutorContext) => transport.callMachineAction({
      serverId: 'home',
      machineId: control === 'foreign-machine' ? 'other-machine' : 'machine',
      method: control === 'unrelated-method' ? RPC_METHODS.STOP_SESSION : RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
      effectActionId: child.action, request: { machineId: 'machine', selection: 'agents' }, context: childContext,
    });
    const result = control === 'missing-proof' ? await call(context)
      : await invokeHostAdmittedSignedReviewedChildV1({ context, child: { actionId: child.action,
        role: control === 'wrong-role' ? 'forged' : child.role,
        inputDigest: computeActionInputApprovalDigestV1(child.action, input), input }, execute: (_input, childContext) => call(childContext) });
    expect(result).toEqual(control === 'admitted' ? { localAdmission: true } : { authenticatedTransport: true });
    expect(local).toHaveBeenCalledTimes(control === 'admitted' ? 1 : 0);
    expect(network).toHaveBeenCalledTimes(control === 'admitted' ? 0 : 1);
  },
);

it('delivers the reviewed Agent install operand to Home and retains the receiving installer failure', async () => {
  const target = { kind: 'machine' as const, machineId: 'machine' };
  const actionId = 'machines.agents.install';
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'parent-proof', binding: {
    accountId: 'member', custodianAccountId: 'member', authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'plain', serverIdentityId: 'srv_home', actionId: 'machines.setup.apply', requestId: 'apply',
    machineId: target.machineId, installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  const requestId = 'run/invocation/0';
  const input = { machineId: target.machineId, agentId: 'pi', intent: 'install' as const,
    waitForTerminal: true, consent: { vendorRecipe: true } };
  const context: RpcActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'srv_home',
    actionRequestId: requestId, executionRunWorkflowRunId: 'run', externalActionExecutionAuthorization: authorization,
    externalActionTarget: target, actionCaller: { kind: 'workflowRun', runId: 'run', authorization: {
      principal: { kind: 'host' }, admittedPermissionCeiling: 'default', externalActionExecutionAuthorization: authorization,
    } } };
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'member', tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const outcome = { kind: 'failed' as const, code: 'rate_limited', message: 'The registry is rate limited.' };
  const execution = { ok: false, errorCode: 'native_effect_failed', error: outcome.message,
    details: { jobId: 'job', outcome } };
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
    expect(request.envelope).toMatchObject({ requestId, target, input });
    if (!String(url).endsWith('/execution-authorization')) {
      return { status: 200, data: { v: 1, actionId, requestId, execution } };
    }
    expect(request.workflowActionOrigin).toMatchObject({ runId: 'run', requestId });
    expect(request.installationProof).toBeDefined();
    return { status: 200, data: { v: 1, token: 'child-proof', binding: {
      ...authorization.binding, actionId, requestId, workflowActionOrigin: request.workflowActionOrigin,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
    } } };
  });
  // Home and generic Machine RPC are transport boundaries. The latter cannot
  // spend a parent Apply proof as a separate native install invocation.
  vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new Error('No receiving child admission'));
  const params = { token, credentials: { token, encryption: null, credentialProvenance: 'stored_session' as const },
    serverId: 'srv_home', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example.test',
    externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey,
    machineActionDirectTargetTransport: { machineId: target.machineId, invoke: vi.fn() } };
  const deps = createCliMachineActionDeps(params, { ...createCliMachineActionTransport(params),
    resolveServerRequestHeaders: () => ({}) });
  await expect(deps.machineAgentInstallStart!({ ...input, serverId: params.serverId, context, effectActionId: actionId }))
    .rejects.toMatchObject(execution);
  expect(post).toHaveBeenCalledTimes(2);
});

describe('Machine capability observation during unsigned approval replay', () => {
  it.each([
    { signed: false, includeDisabled: true, selectedIndex: undefined },
    { signed: false, includeDisabled: undefined, selectedIndex: undefined },
    { signed: true, includeDisabled: true, selectedIndex: undefined },
    { signed: true, includeDisabled: undefined, selectedIndex: undefined },
    { signed: false, includeDisabled: true, selectedIndex: 0 },
    { signed: true, includeDisabled: true, selectedIndex: 1 },
    { signed: false, includeDisabled: true, selectedIndex: 0, external: true },
  ])('probes only demanded Review engines through Machine readiness (signed=$signed, selected=$selectedIndex, external=$external)', async ({ signed, includeDisabled, selectedIndex, external }) => {
    const agents = ['coderabbit', 'deepsec'].map(id => projectManifestAgentContribution({
      pluginId: `${external ? 'acme.review' : 'happier.review'}.${id}`, provenance: external ? 'external' : 'first_party',
      source: external ? { kind: 'path' } : { kind: 'bundled' },
      definition: PluginAgentContributionV2Schema.parse({ id, title: id, primary: 'executionRuns', runtime: { kind: 'custom' },
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
    }));
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'review.engines.list', requestId: 'review-inventory',
      machineId: 'machine', installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const context = { surface: signed ? 'ui' : 'cli', authority: 'present_user',
      ...(signed ? { actionRequestId: 'review-inventory',
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
          installationId: 'installation', role: 'use', encryptionMode: 'plain' },
        externalActionExecutionAuthorization: authorization, externalActionTarget: target } : {}),
    } satisfies RpcActionExecutorContext;
    const methods: string[] = [];
    const detectedAgentIds: string[] = [];
    // Installed Machine RPC is the boundary. Keep the Action, transport,
    // Machine projection and Review readiness producers real beneath it.
    const invoke: MachineActionDirectTargetTransport['invoke'] = async (method, request) => {
      methods.push(method);
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: Object.fromEntries(agents.map(agent =>
          [agent.id, { id: agent.identity?.localId ?? agent.id, title: agent.id, capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }])) },
      };
      if (method === RPC_METHODS.CAPABILITIES_DETECT) {
        // Installed RPC is the wire boundary; record each requested executable probe.
        detectedAgentIds.push(...((request as CapabilitiesDetectRequest).requests ?? []).map(probe => probe.id));
        return { protocolVersion: 1, results: Object.fromEntries(agents.map(agent =>
        [`cli.${agent.id}`, { ok: true, checkedAt: 1, data: { installed: false, version: null, latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
          platform: { supported: true }, install: { available: true, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] } }])) };
      }
      throw new Error(`Unexpected native inventory method: ${method}`);
    };
    vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async input => {
      if (input.externalAction) throw new RpcError('A receiving Action proof cannot be spent as a fresh native RPC.', 'permission_denied');
      return invoke(input.method, input.request);
    });
    const params = { credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' as const },
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: 'machine', invoke } };
    const transport = createCliMachineActionTransport(params);
    const inventoryDeps = createCliActionInventoryDeps({ ...params, token: 'fixture', sessionId: '', mode: 'plain', ctx: null });
    const catalog = { status: 'ready', revision: 1, record: { v: 1, definitions: [] } } satisfies AcpCatalogSnapshotV1;
    const machineDeps = createCliMachineInventoryActionDeps(params, { inventoryDeps, callMachineAction: transport.callMachineAction });
    const executor = createActionExecutor({ reviewEnginesList: async ({ machineId, includeDisabled, engineIds }, actionContext) =>
      buildReviewEngineInventory({ acpCatalogSnapshot: catalog, includeDisabled, engineIds,
        registrySnapshot: { agentDefinitionsById: new Map(agents.map(agent => [agent.id, agent])), executionRunProfiles: [] },
        readReadiness: targets => readAgentTargetReadinessV1({ machinesAgentsList: (args, ctx) => machineDeps.machinesAgentsList(args, ctx, catalog) },
          machineId ?? 'machine', targets.map(parseBackendTargetKeyV2), actionContext ?? {}),
      }),
    });
    const result = await executor.execute('review.engines.list', {
      ...(signed ? { sessionId: null, machineId: 'machine' } : { sessionId: 'source-session' }),
      ...(includeDisabled !== undefined ? { includeDisabled } : {}),
      ...(selectedIndex === undefined ? {} : { engineIds: [agents[selectedIndex]!.id] }),
    }, context);
    const demandedAgents = selectedIndex === undefined ? agents : [agents[selectedIndex]!];
    expect(result).toMatchObject({ ok: true, result: { items: demandedAgents.map(agent => ({ engineId: agent.id,
      available: false, enabled: false, readiness: 'notInstalled', unavailableCode: 'notInstalled' })) } });
    expect(detectedAgentIds).toEqual([
      ...demandedAgents.map(agent => `cli.${agent.id}`),
      ...(selectedIndex === undefined ? ['tool.acpAgentInventory'] : []),
    ]);
    expect(methods).toEqual([RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, RPC_METHODS.CAPABILITIES_DETECT]);
  });
  it('preserves a confirmed original-account refusal through thrown Action normalization', async () => {
    // Legacy token provenance can select the bridge, but the receiving admission
    // owner refuses it before any HTTP request or effect.
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.fixture`;
    const transport = createCliMachineActionTransport({ credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home', serverHttpBaseUrl: 'https://home.example.test' });
    let thrown: unknown;
    try {
      await transport.callMachineAction({ machineId: 'machine', method: 'fixture.stop', effectActionId: 'localServices.actions.stopManaged', request: {},
        context: { surface: 'cli', authority: 'present_user', actionRequestId: 'stop-request' } });
    } catch (error) { thrown = error; }
    expect(normalizeActionExecutorThrownError(thrown)).toMatchObject({ errorCode: 'admission_unavailable', effectAttempted: false });
  });
  it('preserves which combined target refused planning and its original typed cause', async () => {
    const params = { token: 'fixture', credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' as const },
      serverId: 'home', serverIdentityId: 'home' };
    const deps = createCliMachineActionDeps(params, { ...createCliMachineActionTransport(params),
      resolveServerRequestHeaders: (context, effectActionId, request) => requireExternalActionHeaders(
        resolveExternalActionServerRequestHeaders({ context, effectActionId, ...request, daemonToken: params.token })) });
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(new RpcError('Machine access was refused.', 'permission_denied'));
    const combined = createCombinedMachineSetupActionDeps({ readDeps: () => deps, targetPlan: deps.machineSetupPlan!,
      readHostFacts: async () => ({ machines: [{ machineId: 'second', online: true }] }), orchestrationDirectory: '.',
      startCombined: async () => { throw new Error('Plan cannot start a Run'); },
      waitForRun: async () => { throw new Error('Plan cannot wait for a Run'); },
      readInvocations: async () => { throw new Error('Plan cannot read a Run'); },
    });
    await expect(combined.machineSetupPlan!({ input: { homeId: 'home', machineId: 'controller',
      targets: [{ homeId: 'home', machineId: 'second' }] },
      context: { surface: 'cli', authority: 'present_user', serverId: 'home' } })).resolves.toMatchObject({
        review: { machineId: null },
        targets: [{
          homeId: 'home', machineId: 'second', status: 'unavailable', reason: 'refused', errorCode: 'permission_denied',
          failure: {
            ok: false, errorCode: 'permission_denied', error: 'Machine access was refused.',
            failureCause: { errorCode: 'permission_denied', phase: 'machines.setup.plan' },
            details: { target: { homeId: 'home', machineId: 'second' } },
          },
        }],
      });
  });
  it.each([
    ['machines.agents.list', RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, true],
    ['machines.agents.list', RPC_METHODS.CAPABILITIES_DETECT, true],
    ['review.engines.list', RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, true],
    ['review.engines.list', RPC_METHODS.CAPABILITIES_DETECT, true],
    ['agents.models.list', RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, true],
    ['agents.config_options.list', RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, false],
    ['machines.agents.signIn.status', AGENT_SIGN_IN_STATUS_RPC_METHOD, true],
    ['machines.command.run', RPC_METHODS.BASH, true],
    ['machines.agents.list', 'undeclared.fixture.read', false],
  ] as const)('spends the admitted %s root only on its declared method %s', async (actionId, method, local) => {
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission', binding: {
      accountId: 'guest', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'root-read',
      machineId: 'machine', installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home', actionRequestId: 'root-read',
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'use', encryptionMode: 'plain' },
      externalActionExecutionAuthorization: authorization, externalActionTarget: target } satisfies RpcActionExecutorContext;
    // Only the installed Machine RPC boundary is substituted. Root classification
    // and private admission/identity propagation use the real transport.
    const invoke = vi.fn<MachineActionDirectTargetTransport['invoke']>(async (_method, _request, options) => ({
      role: options?.rpcContext?.machineAdmission?.role,
      actor: options?.rpcContext?.machineAdmission?.actorAccountId,
    }));
    const transport = createCliMachineActionTransport({ serverId: 'home', serverIdentityId: 'home',
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: 'machine', invoke } });
    const result = transport.callMachineAction({ machineId: 'machine', method, effectActionId: actionId, request: {}, context });
    if (local) await expect(result).resolves.toEqual({ role: 'use', actor: 'guest' });
    else {
      await expect(result).rejects.toMatchObject({ rpcErrorCode: 'not_authenticated' });
      expect(invoke).not.toHaveBeenCalled();
    }
  });

  it('passes the caller context signal to the installed workspace-sync preflight owner', async () => {
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission', binding: {
      accountId: 'guest', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'workspace.sync.relationship.create', requestId: 'root-sync',
      machineId: 'machine', installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const caller = new AbortController();
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home', actionRequestId: 'root-sync',
      signal: caller.signal,
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'use', encryptionMode: 'plain' },
      externalActionExecutionAuthorization: authorization, externalActionTarget: target } satisfies RpcActionExecutorContext;
    // Only the installed preflight owner is substituted; the real transport routes to it.
    const workspaceSyncPreflightTarget = vi.fn<NonNullable<MachineActionDirectTargetTransport['workspaceSyncPreflightTarget']>>(
      async () => ({ type: 'not_required' as const }));
    const transport = createCliMachineActionTransport({ serverId: 'home', serverIdentityId: 'home',
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: vi.fn(), workspaceSyncPreflightTarget } });
    await transport.callMachineAction({ machineId: 'machine', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT,
      effectActionId: 'workspace.sync.relationship.create', context,
      request: { v: 1, serverId: 'home', machineId: 'machine', operationId: 'op-1', targetPath: '/work/target' } });
    expect(workspaceSyncPreflightTarget).toHaveBeenCalledTimes(1);
    expect(workspaceSyncPreflightTarget.mock.calls[0]?.[1].signal).toBe(caller.signal);
  });

  it.each([RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES, RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ,
    RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY,
    RPC_METHODS.DAEMON_BROWSER_PROFILE_PASSKEYS_APPLY,
  ])('keeps native credential %s on authenticated Machine ingress', async method => {
      const local = vi.fn<MachineActionDirectTargetTransport['invoke']>();
      const admitted = vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue({ status: 'unavailable', code: 'permission_denied' });
      const transport = createCliMachineActionTransport({
        credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
        serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example.test',
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: local },
      });
      expect(await transport.callMachineAction({ machineId: 'machine', method, request: {} }))
        .toEqual({ status: 'unavailable', code: 'permission_denied' });
      expect(local).not.toHaveBeenCalled();
      expect(admitted).toHaveBeenCalledOnce();
    });
  it.each(['current', 'foreign_requester'] as const)(
    'uses receiving Home admission rather than an unadmitted local hop (%s)', async control => {
      const admission = createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: async () => 'srv_home',
        resolveHostIdentity: async () => ({ custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation' }),
      });
      const ingress: RpcHandlerContext = {
        signal: new AbortController().signal,
        callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: control === 'foreign_requester' ? 'member' : 'owner',
          custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation', role: 'use', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => !ingress.signal.aborted,
      };
      const observed = { results: { 'tool.executionRuns': { ok: true, data: { backends: {}, features: {} } } } };
      // Only the authenticated RPC boundary is substituted. Its native-effect
      // admission is the real owner, including local cancellation and Account identity.
      const detect = async (context?: RpcHandlerContext) => {
        const refused = await admission.rpc(context);
        if (refused) throw new RpcError(refused.error, refused.errorCode);
        return observed;
      };
      const homeRead = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async () => detect(ingress));
      const localRead = vi.fn<MachineActionDirectTargetTransport['invoke']>(async (_method, _request, options) => detect(options?.rpcContext
        ? { ...options.rpcContext, signal: options.signal ?? ingress.signal } : undefined));
      const transport = createCliMachineActionTransport({
        credentials: { token: 'fixture-owner', encryption: null, credentialProvenance: 'stored_session' },
        serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example.test',
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: localRead },
      });
      const read = transport.callMachineAction({ machineId: 'machine', method: RPC_METHODS.CAPABILITIES_DETECT,
        request: { requests: [{ id: 'tool.executionRuns' }] } });
      if (control === 'current') await expect(read).resolves.toEqual(observed);
      else await expect(read).rejects.toMatchObject({ rpcErrorCode: 'filesystem_identity_custody_unavailable' });
      expect(homeRead).toHaveBeenCalledOnce();
      expect(localRead).not.toHaveBeenCalled();
    },
  );

  it.each([
    { mode: 'authenticated-local-root', expected: 'forwarded' },
    { mode: 'admitted-local-machine-admission', expected: 'forwarded' },
    { mode: 'admitted-local-action', expected: 'forwarded' },
    { mode: 'unadmitted-local', expected: 'omitted' },
    { mode: 'foreign-local-custody', expected: 'omitted' },
    { mode: 'foreign-external-action', expected: 'remote' },
  ] as const)(
    'forwards scmPullRequestComparisonRead only for admitted local SCM diff-summary captures (%s)',
    async ({ mode, expected }) => {
      const target = { kind: 'machine' as const, machineId: 'machine' };
      const scmPullRequestComparisonRead = {
        sourceAction: {
          action: { pluginId: 'happier.scm-github', localId: 'triage/list-changes' },
          input: { v: 1, entryRef: { kindId: 'pull-request', entryId: '170' } },
        },
        readPage: vi.fn(async () => ({
          kind: 'changedFiles' as const,
          rows: [],
          omittedRowCount: 0,
          projectionTruncated: false,
        })),
      };
      const machineAdmission = {
        actorAccountId: 'owner',
        custodianAccountId: 'owner',
        machineId: 'machine',
        installationId: 'installation',
        role: 'manage' as const,
        encryptionMode: 'plain' as const,
      };
      const authorizationFor = (machineId: string) => ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'fixture-admission',
        binding: {
          accountId: 'owner',
          custodianAccountId: 'owner',
          authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: 'plain',
          serverIdentityId: 'srv_home',
          actionId: RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
          requestId: 'pr-review-capture',
          machineId,
          installationId: 'installation',
          target: { kind: 'machine', machineId },
          requestEnvelopeDigest: 'a'.repeat(43),
        },
      });
      const context: RpcActionExecutorContext = mode === 'authenticated-local-root'
        ? {
            surface: 'plugin',
            authority: 'present_user',
            serverId: 'home-profile',
            authenticatedLocalRootCustody: {
              serverIdentityId: 'srv_home',
              accountId: 'owner',
              machineId: 'machine',
              installationId: 'installation',
            },
          }
        : mode === 'admitted-local-machine-admission'
          ? {
              surface: 'plugin',
              authority: 'present_user',
              serverId: 'home-profile',
              machineAdmission,
            }
          : mode === 'admitted-local-action'
            ? {
                surface: 'plugin',
                authority: 'present_user',
                serverId: 'home-profile',
                actionRequestId: 'pr-review-capture',
                machineAdmission,
                externalActionExecutionAuthorization: authorizationFor('machine'),
                externalActionTarget: target,
              }
            : mode === 'unadmitted-local'
              ? {
                  surface: 'plugin',
                  authority: 'present_user',
                  serverId: 'home-profile',
                }
              : mode === 'foreign-local-custody'
                ? {
                    surface: 'plugin',
                    authority: 'present_user',
                    serverId: 'home-profile',
                    authenticatedLocalRootCustody: {
                      serverIdentityId: 'srv_home',
                      accountId: 'owner',
                      machineId: 'other-machine',
                      installationId: 'installation',
                    },
                  }
                : {
                    surface: 'plugin',
                    authority: 'present_user',
                    serverId: 'home-profile',
                    actionRequestId: 'pr-review-capture',
                    externalActionExecutionAuthorization: authorizationFor('other-machine'),
                    externalActionTarget: { kind: 'machine', machineId: 'other-machine' },
                  };
      const local = vi.fn<MachineActionDirectTargetTransport['invoke']>().mockResolvedValue({ success: true });
      const remote = vi.spyOn(machineRpc, 'callExactMachineRpc').mockResolvedValue({ success: true });
      const transport = createCliMachineActionTransport({
        credentials: { token: 'fixture-owner', encryption: null, credentialProvenance: 'stored_session' },
        serverId: 'home-profile',
        serverIdentityId: 'srv_home',
        serverHttpBaseUrl: 'https://home.example.test',
        externalActionMachineInstallationId: 'installation',
        externalActionMachineRequestPrivateKey: new Uint8Array(64),
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: local },
      });
      await transport.callMachineAction({
        machineId: 'machine',
        serverId: 'home-profile',
        method: RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
        effectActionId: RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
        exactMachine: true,
        context,
        scmPullRequestComparisonRead,
        request: { cwd: '/repo' },
      });
      if (expected === 'remote') {
        expect(local).not.toHaveBeenCalled();
        expect(remote).toHaveBeenCalledOnce();
        return;
      }
      expect(remote).not.toHaveBeenCalled();
      expect(local).toHaveBeenCalledOnce();
      const forwarded = local.mock.calls[0]?.[2]?.localActionContext?.scmPullRequestComparisonRead;
      if (expected === 'forwarded') {
        expect(forwarded).toBe(scmPullRequestComparisonRead);
      } else {
        expect(forwarded).toBeUndefined();
      }
    },
  );
});


it.each([
  { target: 'this Machine', machineId: 'machine', method: RPC_METHODS.SPAWN_HAPPY_SESSION, carried: true },
  { target: 'this Machine, for another command', machineId: 'machine', method: RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, carried: false },
  { target: 'another Machine', machineId: 'other-machine', method: RPC_METHODS.SPAWN_HAPPY_SESSION, carried: false },
])('hands a Preset opened at admission to the Session start on $target only: $carried', async ({ machineId, method, carried }) => {
  const admittedPresetSecretBindingsV1 = { requirements: [{ name: 'TOKEN', required: true }], bindings: { TOKEN: { ref: 'admitted-secret-reference' } } };
  const local = vi.fn<MachineActionDirectTargetTransport['invoke']>().mockResolvedValue({ type: 'success', sessionId: 'started' });
  const remote = vi.spyOn(machineRpc, 'callExactMachineRpc').mockResolvedValue({ type: 'success', sessionId: 'started' });
  const transport = createCliMachineActionTransport({
    credentials: { token: 'fixture-owner', encryption: null, credentialProvenance: 'stored_session' },
    serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example.test',
    externalActionMachineInstallationId: 'installation',
    machineActionDirectTargetTransport: { machineId: 'machine', invoke: local },
  });
  await transport.callMachineAction({ machineId, serverId: 'home', method, effectActionId: 'session.spawn_new', exactMachine: true,
    context: { surface: 'cli', authority: 'present_user', serverId: 'home', admittedPresetSecretBindingsV1 }, request: { directory: '/repo' } });
  expect(local.mock.calls[0]?.[2]?.localActionContext?.admittedPresetSecretBindingsV1).toEqual(carried ? admittedPresetSecretBindingsV1 : undefined);
  expect(JSON.stringify([local.mock.calls.map(call => call[1]), remote.mock.calls])).not.toContain('admitted-secret-reference');
});

it('does not eagerly re-resolve Action specs on every createCliMachineActionTransport construction', async () => {
  const actionSpecs = await import('@happier-dev/protocol/actions/actionSpecs');
  const getSpecSpy = vi.spyOn(actionSpecs, 'getActionSpec');
  try {
    for (let i = 0; i < 5; i += 1) {
      createCliMachineActionTransport({ credentials: { token: 't', encryption: null, credentialProvenance: 'stored_session' } });
    }
    expect(getSpecSpy).not.toHaveBeenCalled();
  } finally {
    getSpecSpy.mockRestore();
  }
});

describe('claimed Workflow database invocation over direct Machine Actions', () => {
  const runId = 'database-run';
  const invocationId = 'database-invocation';
  const machineId = 'machine';
  const context = {
    ...buildWorkflowActionContext({
      runId, invocationRecordId: invocationId,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    }),
    serverId: 'home', actionRequestId: 'database-step-request',
    machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'custodian',
      machineId, installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
  } satisfies RpcActionExecutorContext;
  function directTransport(invoke: MachineActionDirectTargetTransport['invoke']) {
    return createCliMachineActionTransport({
      serverId: 'home', serverIdentityId: 'home',
      machineActionDirectTargetTransport: { machineId, invoke },
    });
  }

  it('lets the creating step start its database and refuses an ordinary host caller', async () => {
    const transport = directTransport(async (_method, _request, options) => requireWorkflowServiceInvocation(
      buildActionExecutorContextForRpc({ ...options?.rpcContext, localActionContext: options?.localActionContext }),
    ));
    const request = { machineId, method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START,
      effectActionId: LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, request: { runDatabase: { variable: 'DATABASE_URL' } } };
    await expect(transport.callMachineAction({ ...request, context })).resolves.toEqual({ runId, invocationId });
    await expect(transport.callMachineAction({ ...request, context: { ...context, actionCaller: { kind: 'host' } } }))
      .rejects.toMatchObject({ code: 'action_forbidden' });
  });

  it.each(['db:migrate', 'db:seed'])('admits only a Workflow invocation database binding for %s', async (name) => {
    const transport = directTransport(async (_method, request, options) => {
      const receiving = buildActionExecutorContextForRpc({ ...options?.rpcContext, localActionContext: options?.localActionContext });
      const { environmentBindings } = ProjectScriptRunInputV1Schema.parse(request);
      const requirements = projectInvocationEnvironmentRequirements([], environmentBindings, receiving);
      assertProjectSecretReferenceRequirements(requirements, environmentBindings);
      return requirements;
    });
    const request = {
      machineId, method: RPC_METHODS.DAEMON_PROJECTS_SCRIPT_RUN, effectActionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1,
      request: {
        workspace: { serverId: 'home', workspaceId: 'workspace', machineId, rootPath: '/project' },
        selection: { kind: 'named', name },
        environmentBindings: { v: 1, bindings: { DATABASE_URL: { ref: formatSharedSavedSecretRefV1('database-secret'), revision: 1 } } },
      },
    };
    await expect(transport.callMachineAction({ ...request, context }))
      .resolves.toEqual([{ name: 'DATABASE_URL', kind: 'secret', required: true }]);
    await expect(transport.callMachineAction({ ...request, context: { ...context, actionCaller: { kind: 'host' } } }))
      .rejects.toMatchObject({ code: 'project_environment_binding_unavailable' });
  });

  it('looks up the creating step through the receiving Stop executor and refuses a missing creation', async () => {
    // At the Run store boundary, no creation exists under this reference.
    const workflowAction = vi.fn(async () => ({ ok: false as const, errorCode: 'not_found', error: 'not_found' }));
    const featureGate = createLocalServicesDaemonFeatureGate({ env: {}, resolveServerFeaturesSnapshot: () => ({
      status: 'ready', features: FeaturesResponseSchema.parse({ features: {
        localServices: { enabled: true, inventory: { enabled: true }, actions: { enabled: true }, managed: { enabled: true }, launcher: { enabled: true } },
      }, capabilities: {} }),
    }) });
    await featureGate.refresh();
    const executor = createActionExecutor({
      workflowAction,
      runtimeActionExecute: createLocalServicesDaemonRuntimeActionExecutor({
        featureGate,
        routes: { launcherRoutes: {
          getSnapshot: async () => { throw new Error('Stop must not read the launcher snapshot'); },
          stopRunDatabase: async (correlation, _machineId, _ingress, receiving) => {
            await readRunDatabaseCreation(correlation, receiving);
          },
        } },
      }),
    });
    const machineActionDirectTargetTransport = { machineId, invoke: async (...[method, request, options]: Parameters<MachineActionDirectTargetTransport['invoke']>) => {
      expect(method).toBe(RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_STOP_MANAGED);
      return executor.execute(LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1, readMachineTargetedActionRpcInputV1(request),
        buildActionExecutorContextForRpc({
          ...options?.rpcContext, localActionContext: { ...options?.localActionContext, bypassApprovals: true },
        }));
    } } satisfies MachineActionDirectTargetTransport;
    const transport = createCliMachineActionTransport({
      serverId: 'home', serverIdentityId: 'home', machineActionDirectTargetTransport,
    });
    const localServices = createCliLocalServiceActionDeps({ serverId: 'home', machineActionDirectTargetTransport }, {
      callMachineAction: transport.callMachineAction,
      projectHomeId: 'home',
      projectHomeAdmission: async () => null,
      withProjectHome: operation => operation(),
      executionRunActionFailure: (code, message) => ({ ok: false, errorCode: code, error: message ?? code }),
    });
    const correlation = { runId, invocationId: 'create-database-step' };
    await expect(localServices.runtimeActionExecute({
      actionId: LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1, input: { machineId, correlation }, context,
    })).resolves.toMatchObject({ ok: false, errorCode: 'target_mismatch' });
    expect(workflowAction).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'workflow.run.invocations.get', input: correlation,
    }));
  });
});

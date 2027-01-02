import { MACHINE_TERMINAL_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineTerminalActionIdsV1';
import { MACHINE_VITALS_GET_ACTION_ID_V1, isWorkflowMachineVitalsReadActionIdV1 } from '@happier-dev/protocol/actions/specs/machineVitalsActionIdsV1';
import { readRestrictedSessionShellTargetV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { isActionRefusedWithoutRequesterSignInV1, isRestrictedProjectScriptBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { NATIVE_INVENTORY_ACTION_BY_CAPABILITY_PROBE_V1, readProjectExecutionOutputMachineAdmissionMethodV1, readSessionAgentReadinessChildActionV1, resolveCapabilityInvocationExternalActionEffectV1, resolveMachineRpcExternalActionEffectV1, resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { readReviewedMachineRpcChildFamilyV1 } from '@happier-dev/protocol/machines/peer/mediation/rpc/reviewedChildFamilyV1';
import { readHostAdmittedReviewedChildV1, readHostReviewedChildOriginalAuthorizationV1, readHostReviewedChildReceivingAdmissionV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { projectReviewNewRoundRunInvocationV1 } from '@happier-dev/protocol/actions/executor/executionRuns';
import { LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import type { CliActionDepsParams } from './types';
import { readExternalActionHandoffControllerV1, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { ACTION_ID_FAMILIES_V1, ActionIdSchema, ACTION_INVOKE_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_ROLLBACK_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, isWorkspaceSyncRelationshipWriteActionId, isLocalServiceStopActionIdV1, isReviewScmPreparationEffectV1, isCodeIntelligenceQueryKindForAction } from '@happier-dev/protocol/actions/actionIds';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1, ACTION_OPERATION_GET_ACTION_ID_V1, ACTION_OPERATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { isProjectWorkspaceSyncOpenActionV1, SESSION_CHECKOUT_REMOVAL_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { HandoffTargetReplacementPreflightV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { isMachineSetupCombinedActionIdV1, isOrdinaryMachineSetupNativeActionIdV1, SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { isManagedControllerCodecActionV1, projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readMachineTargetedActionRpcInputV1, TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { ConnectedAccountControlCommandRequestSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { decodeJwtPayload, readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/methodsV1';
import type { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import type { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import type { RpcLocalActionContext } from '@/api/rpc/types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { resolveSocketRpcSessionAuthorization } from '@happier-dev/protocol/socketRpc';
import type { ActionExecuteResult, ActionExecutorContext } from '@happier-dev/protocol';
import { doesExternalActionConsumeRequesterAccountContentV1, getActionSpec, isWorkflowStepActionSpecV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { readWorkflowTokenApprovalSurface } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { evaluateApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { configuration } from '@/configuration';
import { isMachineCliSignIn } from '@/persistence';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { dispatchOriginalAccountAction, resolveApprovedProposalAccount } from '@/api/externalActionExecutionAuthorization';
import type { callExactMachineRpc, callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { executionRunAuthorityCeiling } from '@/session/transport/rpc/machineRpc';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD, CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { EXECUTION_RUN_CAPABILITY_ID } from '@happier-dev/protocol/execution/runs/protocolSupport';
import { createRunSignInRequiredFailure, readContextRetainedVerifiedExternalActionRequester, readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { canUseAuthenticatedLocalRequesterForScmRpc } from '@/scm/actions/placement';
import { readAcceptedWorkflowRunId } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { isPressedMachineSetupStepV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

import { EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, isScopedDetachedRunActionIdV1 } from '@happier-dev/protocol/actions/actionIds';

export { executionRunAuthorityCeiling } from '@/session/transport/rpc/machineRpc';

/** A fresh Workflow native child is observed only after its signed ingress. */
export function requiresWorkflowMachineActionAdmission(actionId: string, context?: Pick<ActionExecutorContext,
  'actionCaller' | 'actionRequestId' | 'externalActionExecutionAuthorization'>): boolean {
  const caller = context?.actionCaller;
  if (caller?.kind !== 'workflowRun') return false;
  const binding = context?.externalActionExecutionAuthorization?.binding;
  // The Home already signed this step for the person who started the Run; the computer's owner never signs it again.
  if (binding && binding.actionId === actionId && isPressedMachineSetupStepV1(binding)
    && binding.enrolledWorkflowRunStep?.runId === caller.runId) return false;
  const origin = binding?.workflowActionOrigin;
  const parent = caller.authorization.reviewedChild?.actionId
    ?? caller.authorization.externalActionExecutionAuthorization?.binding.actionId;
  const setupInstall = actionId === SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action
    && parent !== undefined && isMachineSetupCombinedActionIdV1(parent);
  return (isOrdinaryMachineSetupNativeActionIdV1(actionId) || setupInstall || isWorkflowMachineVitalsReadActionIdV1(actionId))
    && (!origin || origin.runId !== caller.runId || origin.requestId !== context?.actionRequestId);
}

/** An admitted options read may ask its own Machine for the Agent choices and volumes those options list. */
function isOptionsInventoryProbe(rootActionId: string | undefined, method: string, request: unknown, effectActionId: string | undefined): boolean {
  if (rootActionId !== 'action.options.resolve') return false;
  if (method === RPC_METHODS.MACHINES_VITALS_GET) return effectActionId === MACHINE_VITALS_GET_ACTION_ID_V1;
  if (method !== RPC_METHODS.CAPABILITIES_INVOKE
    || !request || typeof request !== 'object' || !('method' in request)) return false;
  const probe = Object.entries(NATIVE_INVENTORY_ACTION_BY_CAPABILITY_PROBE_V1).find(([name]) => name === request.method);
  return probe !== undefined && probe[1] === effectActionId;
}

export type CliMachineActionCall = (input: Readonly<{
    processEnvironmentRead?: RpcLocalActionContext['processEnvironmentRead'];
    serviceHistoryEnvironmentRead?: RpcLocalActionContext['serviceHistoryEnvironmentRead'];
    scmSessionWorkspace?: RpcLocalActionContext['scmSessionWorkspace'];
    scmReviewReplayPlacement?: RpcLocalActionContext['scmReviewReplayPlacement'];
    scmPullRequestComparisonRead?: RpcLocalActionContext['scmPullRequestComparisonRead'];
    machineId: string;
    authority?: ActionExecutorContext['authority'];
    serverId?: string;
    method: string;
    request: unknown;
    workflowActionInput?: unknown;
    authorization?: Parameters<typeof callMachineRpc>[0]['authorization'];
    signal?: AbortSignal;
    timeoutMs?: number | null;
    waitForResultOnCancel?: boolean;
    requestId?: string;
    reattachOnReconnect?: Parameters<typeof callMachineRpc>[0]['reattachOnReconnect'];
    exactMachine?: true;
    requireCurrentMachine?: true;
    context?: RpcActionExecutorContext;
    effectActionId?: string;
  }>) => Promise<unknown>;
export type CliOriginalAccountMachineActionDispatch = (input: Readonly<{
    actionId: string;
    machineId: string;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    /** `run_content`: only a Run whose Discussion key or account goes along to somebody else's computer. */
    foreignTargetOnly?: true | 'run_content';
    runResumeReceipt?: string;
    detachedWorkObservation?: Parameters<typeof dispatchOriginalAccountAction>[0]['detachedWorkObservation'];
    withMachineDelivery?: Parameters<typeof dispatchOriginalAccountAction>[0]['withMachineDelivery'];
    /** Signed Session routes already resolved the linked Machine for transport placement. */
    sessionTarget?: Readonly<{ kind: 'session'; sessionId: string }>;
    reviewEngineDiscoverySessionId?: string;
  }>) => Promise<ActionExecuteResult | null>;
export type CliMachineActionServerScopeCurrent = (input: Readonly<{
    serverId?: string | null;
    machineId?: ActionExecutorContext['executionRunTargetMachineId'];
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<boolean>;

/**
 * The native phases a signed root may spend on its own Machine, for an issued
 * Session root and for retained requester custody alike.
 */
function isOwnMachineRootNativePhase(binding: ExternalActionExecutionAuthorizationV1['binding'], method: string,
  request: unknown): boolean {
  const actionId = binding.actionId;
  const body = request !== null && typeof request === 'object' ? request as Record<string, unknown> : null;
  if (method === RPC_METHODS.DAEMON_LSP_QUERY) {
    return isCodeIntelligenceQueryKindForAction(actionId, body?.kind);
  }
  if (actionId === SESSION_OPEN_ACTION_ID_V1) {
    // A managing Session's headless Resume of its child.
    return method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE
      || (method === RPC_METHODS.SPAWN_HAPPY_SESSION || method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)
        && body?.type === 'resume-session';
  }
  if (actionId === 'sessions.spawn.mcp_servers.preview' || actionId === 'sessions.spawn.capabilities.preview') {
    return method === RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW;
  }
  return method === RPC_METHODS.CAPABILITIES_INVOKE && typeof body?.method === 'string'
    && resolveCapabilityInvocationExternalActionEffectV1(body.method, binding) === actionId;
}

/** Only a person signed in to the Account may Resume here from a Machine root; an API key or an agent keeps its own limits. */
export function isPresentPersonResumeRoot(binding: ExternalActionExecutionAuthorizationV1['binding'],
  context: Pick<ActionExecutorContext, 'authority'> | undefined): boolean {
  return binding.actionId === SESSION_OPEN_ACTION_ID_V1 && binding.accountId === binding.custodianAccountId
    && 'authentication' in binding && binding.authentication.kind === 'account'
    && readExternalActionBindingAuthority(binding) === 'present_user' && context?.authority === 'present_user';
}

/** The inner steps of an admitted sign-in to one of the person's MCP servers, or of the sign-out before it is removed; each handler checks what its step carries. */
const MCP_SERVER_SIGN_IN_PHASE_METHODS: Readonly<Partial<Record<string, readonly string[]>>> = {
  'mcp.servers.signIn.start': [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
    CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
    CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD],
  'mcp.servers.delete': [CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD],
};

function isConnectedAccountControlPhase(actionId: string, input: Parameters<CliMachineActionCall>[0]): boolean {
  if (input.method !== CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD) return false;
  const parsed = ConnectedAccountControlCommandRequestSchema.safeParse(input.request);
  if (!parsed.success || parsed.data.machineId !== input.machineId) return false;

  const { command } = parsed.data;
  switch (command.operation) {
    case 'describeService':
      return actionId === CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1 && command.requiredOperation === 'quota_refresh';
    case 'readConfiguration':
      return actionId === 'connectedServices.configuration.get' && command.target.kind === 'account';
    case 'replaceConfiguration':
      return actionId === 'connectedServices.configuration.replace' && command.target.kind === 'account';
    case 'testConnection':
      return actionId === 'connectedServices.accounts.testConnection';
    default:
      return false;
  }
}

export function createCliMachineActionServerScopeCurrent(
  params: Pick<CliActionDepsParams, 'serverId' | 'serverIdentityId' | 'serverHttpBaseUrl' | 'machineActionDirectTargetTransport'>,
): CliMachineActionServerScopeCurrent {
  return async input => {
    if (!input.serverId) return true;
    const context = input.context;
    const replayHomeIdentityId = input.machineId && context?.bypassApprovals
      && context.serverId === input.serverId && context.serverIdentityId
      && context.executionRunTargetMachineId === input.machineId
      && params.machineActionDirectTargetTransport?.machineId === input.machineId
      ? context.serverIdentityId : null;
    if (params.serverIdentityId) {
      // A pinned Home needs no local profile, but two profiles claiming it leave the target ambiguous.
      const { isServerProfileHomeIdentityAmbiguous } = await import("@/server/serverProfiles");
      if (await isServerProfileHomeIdentityAmbiguous(params.serverIdentityId)) return false;
      const profileId = params.serverId ?? configuration.activeServerId;
      return areServerProfileIdentifiersEquivalent(profileId, input.serverId, identifier =>
        identifier === profileId || identifier === params.serverIdentityId ? params.serverIdentityId
          : identifier === context?.serverId ? replayHomeIdentityId : undefined);
    }
    const [{ isServerProfileHomeIdentity }, { createCurrentMachineExecutionOriginContextResolver }] = await Promise.all([import("@/server/serverProfiles"), import("@/api/machine/resolveCurrentMachineExecutionOriginContext")]);
    if (await isServerProfileHomeIdentity(params.serverId ?? configuration.activeServerId, input.serverId)) return true;
    // Exact daemon replay retains the creator's profile label in its signed
    // proposal. Only that verified origin's current Home/Machine can interpret
    // the label; another input, Home or target is not a routing alias.
    if (!replayHomeIdentityId) return false;
    const current = await createCurrentMachineExecutionOriginContextResolver({
      serverUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
      resolveCurrentMachineId: () => params.machineActionDirectTargetTransport?.machineId ?? null,
    })(input.signal);
    return current?.machineId === input.machineId && current?.serverIdentityId === replayHomeIdentityId;
  };
}

let cachedBaseAuthenticatedMachineIngressMethods: ReadonlySet<string> | null = null;
let cachedCredentialedAuthenticatedMachineIngressMethods: ReadonlySet<string> | null = null;

// Resource handlers require current Machine admission even on this daemon.
// Derive every Action method from the canonical families once lazily per process;
// watches share that ingress.
function getAuthenticatedMachineIngressMethods(hasCredentials: boolean): ReadonlySet<string> {
  if (!cachedBaseAuthenticatedMachineIngressMethods) {
    const base = new Set<string>([
      // Marker disclosure uses the caller stamped by Machine admission, including on this daemon.
      getActionSpec('machines.runs.list').bindings!.rpcMethod!,
      RPC_METHODS.MACHINES_SECURITY_INSPECT,
      ...[
        ...ACTION_ID_FAMILIES_V1.machine_agent_isolation,
        ...ACTION_ID_FAMILIES_V1.machine_admin_access,
        ...ACTION_ID_FAMILIES_V1.machine_work_summary,
        ...ACTION_ID_FAMILIES_V1.machine_vitals,
        ...ACTION_ID_FAMILIES_V1.machine_resources,
        ...ACTION_ID_FAMILIES_V1.machine_reachability,
        ...ACTION_ID_FAMILIES_V1.machine_processes,
        ...ACTION_ID_FAMILIES_V1.machine_storage,
        ...ACTION_ID_FAMILIES_V1.machine_guard,
        ...ACTION_ID_FAMILIES_V1.machine_reboot,
        ...ACTION_ID_FAMILIES_V1.usage_sources,
      ].flatMap(actionId => {
        const method = getActionSpec(actionId).bindings?.rpcMethod;
        return method ? [method] : [];
      }),
      // The command Action's installed transport uses the legacy shell method.
      RPC_METHODS.BASH,
      // Session folder preflight selects native requester custody. An owner
      // Workflow's local Action context carries no receiving Machine admission.
      RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH,
      RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS,
      RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_CHOICES,
      RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_SET,
      RPC_METHODS.DAEMON_SESSION_START_TOOL_SERVERS_READ,
      // Native account reads use the daemon custodian’s Account. Enter Home's
      // custodian-only route unless the exact receiver admission is retained.
      CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD,
      CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
      // Native browser stores belong to the OS user. Always spend authenticated
      // Machine ingress so a shared-Machine Use requester cannot bypass Manage locally.
      RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES,
      RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ,
      RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY,
      RPC_METHODS.DAEMON_BROWSER_PROFILE_PASSKEYS_APPLY,
      RPC_METHODS.DAEMON_VITALS_WATCH, RPC_METHODS.DAEMON_PROCESSES_WATCH, RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1,
      RPC_METHODS.DAEMON_STORAGE_WATCH, RPC_METHODS.DAEMON_GUARD_WATCH,
      // Issuer-side approval has no receiving Machine stamp. Open's ordinary
      // Account replay must pass authenticated ingress, like resource effects.
      RPC_METHODS.PROJECTS_OPEN,
    ]);
    cachedBaseAuthenticatedMachineIngressMethods = base;
    cachedCredentialedAuthenticatedMachineIngressMethods = new Set<string>([
      ...base,
      // Configured-Agent jobs require receiving Machine admission, which local
      // approval replay does not carry. Direct-only hosts can still install
      // bundled tools; configured definitions remain refused without admission.
      // Entry history spends Home's installed Machine admission, including on
      // the caller's own daemon where a direct Action otherwise lacks that stamp.
      RPC_METHODS.SCM_HISTORY_ENTRIES,
      // Workflow materialization also observes the same Machine after durable
      // approval replay. Native detection needs fresh Home admission, not the
      // unadmitted direct hop available to this host-local executor.
      RPC_METHODS.CAPABILITIES_DETECT,
      RPC_METHODS.DAEMON_AGENTS_INSTALL_START,
      RPC_METHODS.DAEMON_AGENTS_INSTALL_READ,
      RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST,
      RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL,
    ]);
  }
  return hasCredentials ? cachedCredentialedAuthenticatedMachineIngressMethods! : cachedBaseAuthenticatedMachineIngressMethods;
}

export function createCliMachineActionTransport(
  params: Pick<CliActionDepsParams, 'credentials' | 'serverId' | 'serverIdentityId' | 'serverHttpBaseUrl' | 'machineActionDirectTargetTransport' | 'externalActionMachineRequestPrivateKey' | 'externalActionMachineInstallationId'>,
): Readonly<{ callMachineAction: CliMachineActionCall; dispatchOriginalAccountMachineAction: CliOriginalAccountMachineActionDispatch;
  isMachineActionServerScopeCurrent: CliMachineActionServerScopeCurrent }> {
  const isMachineActionServerScopeCurrent = createCliMachineActionServerScopeCurrent(params);
  // An original (not received) Account caller delivers the whole Action to its Machine:
  // Home admits the requester and the receiving daemon executes. Null: not this caller's route.
  const dispatchOriginalAccountMachineAction: CliOriginalAccountMachineActionDispatch = async (input) => {
    const context = input.context;
    if (!params.credentials || context.externalActionExecutionAuthorization || context.externalActionCredential
      || context.rpcSessionAuthorization || context.causalPermissionAuthority) return null;
    const caller = context.actionCaller ?? { kind: 'host' as const };
    const installedMachineId = params.machineActionDirectTargetTransport?.machineId;
    const accountId = readAccountIdFromToken(params.credentials.token);
    const workflowRunControl = caller.kind === 'workflowRun' && caller.authorization.principal.kind === 'host'
      && !params.credentials.heldWorkflowRun && !params.credentials.pressedWorkflowRun
      && (!context.expectedAccountId || context.expectedAccountId === accountId)
      && input.foreignTargetOnly === 'run_content' && !input.sessionTarget
      && installedMachineId !== undefined && installedMachineId !== input.machineId
      && isScopedDetachedRunActionIdV1(input.actionId) && input.actionId !== EXECUTION_RUN_START_ACTION_ID_V1
      && input.actionId !== EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1;
    if (!workflowRunControl && caller.kind !== 'host' && caller.kind !== 'plugin') return null;
    // The local Workflow already admitted this step. The remote Account route
    // receives it under the automation ceiling used by that step.
    const invocationContext = workflowRunControl
      ? { ...context, actionCaller: { kind: 'host' as const }, authority: 'account_automation' as const }
      : { ...context, actionCaller: caller };
    const reviewRun = projectReviewNewRoundRunInvocationV1(input.actionId, input.input, context);
    if (reviewRun) input = { ...input, ...reviewRun };
    const target = input.sessionTarget ?? { kind: 'machine' as const, machineId: input.machineId };
    const serverId = context.serverId ?? params.serverId;
    const serverIdentityId = context.serverIdentityId ?? params.serverIdentityId;
    const provenance = readAuthTokenProvenance(decodeJwtPayload(params.credentials.token), { allowLegacyHome: true });
    const authentication = provenance?.provenance.kind;
    if (input.foreignTargetOnly && !isMachineCliSignIn(params.credentials)) return null;
    const invocation = accountId && serverId && (authentication === 'account' || authentication === 'terminal')
      ? projectExternalActionRequesterInvocationV1({ actionId: input.actionId,
        context: invocationContext,
        account: { accountId, serverId, ...(serverIdentityId ? { serverIdentityId } : {}) }, target,
        authentication: { kind: authentication } }) : null;
    if (!invocation || !context.actionRequestId) {
      return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
    }
    return await dispatchOriginalAccountAction({ actionId: input.actionId, input: input.input,
      requestId: context.actionRequestId, target,
      ...(input.sessionTarget ? { sessionMachineId: input.machineId } : {}),
      ...(input.reviewEngineDiscoverySessionId ? { reviewEngineDiscoverySessionId: input.reviewEngineDiscoverySessionId } : {}),
      credentials: params.credentials, serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
      ...(serverIdentityId ? { serverIdentityId } : {}), authority: invocation.authority, invocation,
      ...(input.foreignTargetOnly ? { foreignTargetOnly: input.foreignTargetOnly } : {}),
      ...(context.reviewNewRoundChoicesReceipt ? { reviewNewRoundChoicesReceipt: context.reviewNewRoundChoicesReceipt } : {}),
      ...(input.runResumeReceipt ? { runResumeReceipt: input.runResumeReceipt } : {}),
      ...(input.detachedWorkObservation ? { detachedWorkObservation: input.detachedWorkObservation } : {}),
      ...(input.withMachineDelivery ? { withMachineDelivery: input.withMachineDelivery } : {}),
      ...(input.signal ? { signal: input.signal } : {}) });
  };
  const callMachineAction: CliMachineActionCall = async (input) => {
    if (!await isMachineActionServerScopeCurrent(input)) {
      throw new RpcError('server_scope_mismatch', 'server_scope_mismatch');
    }
    const originalContext = input.context;
    const originalAccountAction = isLocalServiceStopActionIdV1(input.effectActionId)
      || input.effectActionId === SESSION_CHECKOUT_REMOVAL_ACTION_IDS_V1[0]
      || isProjectWorkspaceSyncOpenActionV1(input.effectActionId)
      || input.effectActionId === 'execution.run.action'
        && doesExternalActionConsumeRequesterAccountContentV1({ actionId: input.effectActionId, input: input.request });
    if (originalContext && originalAccountAction
      && (!originalContext.actionCaller || originalContext.actionCaller.kind === 'host')) {
      const wrapped = TargetedActionRpcRequestV1Schema.safeParse(input.request);
      const execution = await dispatchOriginalAccountMachineAction({ actionId: input.effectActionId!, machineId: input.machineId,
        input: wrapped.success ? wrapped.data.input : input.request, context: originalContext,
        ...(input.signal ? { signal: input.signal } : {}) });
      if (execution) {
        if (!execution.ok) throw Object.assign(new RpcError(execution.error, execution.errorCode), execution);
        return execution.result;
      }
    }
    if (input.context && input.effectActionId && requiresWorkflowMachineActionAdmission(input.effectActionId, input.context)
      && (!isWorkflowMachineVitalsReadActionIdV1(input.effectActionId) || input.workflowActionInput !== undefined)) {
      const publisherMachineId = params.machineActionDirectTargetTransport?.machineId;
      if (!params.credentials || !publisherMachineId || !params.serverIdentityId
        || !params.externalActionMachineRequestPrivateKey || !params.externalActionMachineInstallationId
        || !input.context.actionRequestId) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
      const execution = await dispatchOriginalAccountAction({ actionId: input.effectActionId,
        input: input.workflowActionInput ?? input.request, requestId: input.context.actionRequestId, target: { kind: 'machine', machineId: input.machineId },
        credentials: params.credentials, serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        serverIdentityId: params.serverIdentityId, authority: 'account_automation',
        installedWorkflow: { context: input.context, machineId: publisherMachineId,
          installationId: params.externalActionMachineInstallationId, privateKey: params.externalActionMachineRequestPrivateKey },
        ...(input.signal ? { signal: input.signal } : {}) });
      if (!execution.ok) throw Object.assign(new RpcError(execution.error, execution.errorCode), execution);
      return execution.result;
    }
    const externalRequest = input.context?.externalActionCredential !== undefined
      || input.context?.externalActionExecutionAuthorization !== undefined;
    // A reviewed child retains its ingress identity through the private issuer.
    // The receiver decides this method's access; the transport does not classify
    // which native effects may use that identity.
    const retainedRequester = readContextRetainedVerifiedExternalActionRequester(input.context);
    const retainedLocalRequester = Boolean(retainedRequester
      && retainedRequester.authorization.binding.machineId === input.machineId
      // These routes always invoke the receiving identity authorizer. Other
      // methods keep their incumbent transport and admission requirements.
      && (resolveMachineRpcRoutePolicy(input.method).requesterExecutionIsolationRequired === true
        || retainedRequester.openedOperationCancelAddress !== undefined
          && input.effectActionId === ACTION_OPERATION_CANCEL_ACTION_ID_V1
          && input.method === ACTION_OPERATION_RPC_METHODS_V1.cancel));
    // A remote operation can attach output on the local Machine. Retain
    // requester Account admission for the attachment's read as well.
    const requesterOutputRead = !externalRequest && input.context?.actionCaller?.kind === 'session'
      && input.effectActionId && readProjectExecutionOutputMachineAdmissionMethodV1(input.effectActionId);
    const direct = requesterOutputRead ? undefined : params.machineActionDirectTargetTransport;
    if (externalRequest && !retainedLocalRequester && (!params.externalActionMachineRequestPrivateKey || !params.externalActionMachineInstallationId
      || !input.effectActionId || !input.context?.externalActionExecutionAuthorization || !input.context.externalActionTarget)) {
      throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
    }
    // Opened requester custody is host-private. Sending it back through a
    // serialized self-RPC drops its private readers; spend it at this installed owner.
    const [{ readRequesterAccountActionContext, readRequesterAccountActionTransportContext }, { readProvenLimitedApiToken }, { callExactMachineRpc, callMachineRpc, MachineRpcTargetNotCurrentError }] = await Promise.all([import("@/daemon/sessionEncryption/requesterAccountActionContext"), import("@/daemon/sessionEncryption/requesterAccountActionProjection"), import("@/session/transport/rpc/machineRpc")]);
    const requester = readRequesterAccountActionContext(input.context?.externalActionExecutionAuthorization);
    const normalSyncRoot = input.context?.externalActionExecutionAuthorization;
    if (direct?.workspaceSyncPreflightTarget && input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT
      && normalSyncRoot && isWorkspaceSyncRelationshipWriteActionId(normalSyncRoot.binding.actionId)
      && normalSyncRoot.binding.machineId === direct.machineId && input.context) {
      return direct.workspaceSyncPreflightTarget(HandoffTargetReplacementPreflightV1Schema.parse(input.request), {
        signal: input.signal ?? input.context.signal ?? new AbortController().signal,
        machineAdmission: input.context.machineAdmission,
        verifyMachineAdmissionCurrent: input.context.verifyMachineAdmissionCurrent,
        callerAuthority: input.authority ?? input.context.authority,
        callerInputAuthorization: normalSyncRoot, originalActionEnvelope: input.context.originalActionEnvelope,
        callerInputConstraints: input.context.callerInputConstraints, sessionActionOrigin: input.context.sessionActionOrigin,
        localActionContext: { ...input.context,
          executionRunTargetMachineId: input.context.executionRunTargetMachineId ?? undefined,
          executionRunWorkflowRunId: input.context.executionRunWorkflowRunId ?? undefined },
      });
    }
    // The exact approval already opened its Run's private requester; this
    // passive descriptor read uses the same native transport as the Start. So does a limited token's proven call: it
    // gets no Account keys, and asking this computer through Home would need them.
    const admittedWorkflowPreflight = direct?.machineId === input.machineId
      && input.context && input.method === RPC_METHODS.CAPABILITIES_DESCRIBE
      && input.request !== null && typeof input.request === 'object'
      && 'capabilityId' in input.request && input.request.capabilityId === EXECUTION_RUN_CAPABILITY_ID
      && (direct.hasWorkflowApprovalRequester?.(input.context)
        || readProvenLimitedApiToken(input.context.externalActionExecutionAuthorization) !== undefined);
    const admittedLocalRequester = requester?.authorization.binding.machineId === input.machineId;
    const admittedLocalRequesterAction = admittedLocalRequester
      && requester?.authorization.binding.actionId === input.effectActionId;
    const executionAuthorization = input.context?.externalActionExecutionAuthorization;
    const managedBinding = executionAuthorization?.binding;
    const managedAdmission = input.context?.machineAdmission;
    const boundToThisMachine = Boolean(managedBinding && managedAdmission
      && managedBinding.machineId === input.machineId && managedAdmission.machineId === input.machineId
      && managedBinding.installationId === managedAdmission.installationId
      && managedBinding.accountId === managedAdmission.actorAccountId
      && managedBinding.custodianAccountId === managedAdmission.custodianAccountId);
    // The receiving signed Action already owns this native invocation. Delegate
    // its exact method with that private context: a serialized self-RPC loses
    // operation acceptance and cannot reuse an Action-envelope proof as an RPC proof.
    // Role/target authorization for this method was decided once by Home's Action
    // admission (machineAccess method policy); invokeLocal spends that receiving
    // Machine admission and does not re-authorize the role.
    const admittedMoveStatusRead = Boolean(boundToThisMachine && managedBinding
      && managedBinding.actionId === 'projects.service.relocate'
      && input.effectActionId === managedBinding.actionId
      && input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST
      && managedBinding.workspaceSyncAdmission?.source.machineId === input.machineId
      && managedBinding.workspaceSyncAdmission.source.installationId === params.externalActionMachineInstallationId);
    const originalRequester = input.context?.verifiedExternalActionRequester;
    // The requester operation spends its verified Account scope inside the installed
    // operation store. Its carrier has no authority on the general RPC route.
    const admittedRequesterOperation = managedBinding?.requesterOperationRead
      && (input.effectActionId === ACTION_OPERATION_GET_ACTION_ID_V1 && input.method === ACTION_OPERATION_RPC_METHODS_V2.get
        || input.effectActionId === ACTION_OPERATION_LIST_ACTION_ID_V1 && input.method === ACTION_OPERATION_RPC_METHODS_V2.list
        || input.effectActionId === ACTION_OPERATION_CANCEL_ACTION_ID_V1 && input.method === ACTION_OPERATION_RPC_METHODS_V1.cancel)
      && readRetainedVerifiedExternalActionRequester(executionAuthorization) !== undefined;
    const reviewedChild = readHostAdmittedReviewedChildV1(input.context) ?? undefined;
    // A Session start that reached this computer from another one of the person's keeps that computer's root.
    // This computer already admitted the start; its folder check and Agent readiness spend that admission here.
    const receivingAdmission = readHostReviewedChildReceivingAdmissionV1(input.context);
    const receivedFamily = receivingAdmission && managedBinding && managedBinding.machineId !== input.machineId
      && receivingAdmission.machineId === input.machineId
      && receivingAdmission.installationId === params.externalActionMachineInstallationId
      && receivingAdmission.actorAccountId === managedBinding.accountId
      ? readReviewedMachineRpcChildFamilyV1({ binding: managedBinding, effectActionId: input.effectActionId,
        method: input.method, reviewedChild }) : null;
    const receivedSessionStart = receivedFamily === 'creation' || receivedFamily === 'readiness' ? receivingAdmission : null;
    // Guard Undo's way back is a host child on this same Machine: the Activity
    // owner selected it from its own receipt (or its installation-signed Ask
    // replays it). It spends the receiving Manage admission of the Undo on the
    // child's own native method; a self-RPC through Home would carry an Undo
    // root that does not imply the child's family.
    const effectSpec = input.effectActionId ? ActionIdSchema.safeParse(input.effectActionId) : undefined;
    const guardUndoWayBack = managedBinding?.actionId === 'machines.guard.activity.undo' && effectSpec?.success === true
      && effectSpec.data !== managedBinding.actionId && getActionSpec(effectSpec.data).bindings?.rpcMethod === input.method;
    // The receiving Action opens the exact operand before invoking its native phase.
    // Reuse its Machine admission here without granting the generic control RPC to the signed root.
    const admittedOwnMachineRoot = boundToThisMachine && managedBinding
      && managedBinding.accountId === managedBinding.custodianAccountId
      && managedBinding.target.kind === 'machine' && managedBinding.target.machineId === input.machineId
      ? managedBinding : undefined;
    const admittedConnectedAccountControl = admittedOwnMachineRoot !== undefined
      && admittedOwnMachineRoot.actionId === input.effectActionId
      && isConnectedAccountControlPhase(admittedOwnMachineRoot.actionId, input);
    const admittedMcpServerSignIn = admittedOwnMachineRoot !== undefined
      && MCP_SERVER_SIGN_IN_PHASE_METHODS[admittedOwnMachineRoot.actionId]?.includes(input.method) === true;
    const signedRollbackWake = externalRequest && input.effectActionId === SESSION_ROLLBACK_ACTION_ID_V1;
    const rollbackSessionId = managedBinding?.target.kind === 'session' ? managedBinding.target.sessionId : undefined;
    // Both resume phases run on the Machine that already admitted this Session
    // Action. The resume owner derives and verifies the nonce for this Session.
    const admittedRollbackWake = signedRollbackWake && boundToThisMachine && direct?.machineId === input.machineId
      && managedBinding?.actionId === SESSION_ROLLBACK_ACTION_ID_V1
      && managedBinding.installationId === params.externalActionMachineInstallationId
      && rollbackSessionId !== undefined && input.authorization?.kind === 'session.write'
      && input.authorization.sessionId === rollbackSessionId
      && (input.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE
        || (input.method === RPC_METHODS.SPAWN_HAPPY_SESSION || input.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)
          && input.request !== null && typeof input.request === 'object'
          && 'type' in input.request && input.request.type === 'resume-session'
          && 'sessionId' in input.request && input.request.sessionId === rollbackSessionId);
    // An issued own-Machine Session root: Home admitted this Action for the calling
    // Session on this exact installation. The Session issuer carries only its
    // transport requester context, so a serialized self-RPC through Home cannot
    // spend it. Its declared native phase runs here on the receiving admission.
    const admittedIssuedSessionRoot = externalRequest && boundToThisMachine && direct?.machineId === input.machineId
      && managedBinding?.actionId !== undefined && input.effectActionId === managedBinding.actionId
      && managedBinding.sessionActionOrigin !== undefined && input.context?.actionCaller?.kind === 'session'
      && managedBinding.sessionActionOrigin.caller.sessionId === input.context.actionCaller.sessionId
      && isOwnMachineRootNativePhase(managedBinding, input.method, input.request);
    // The verified machine root resolved to an exact Session at ingress.
    // Spend its native Resume here with the receiving admission.
    const resumeTarget = input.context?.externalActionTarget;
    const admittedLocalResume = managedBinding !== undefined && isPresentPersonResumeRoot(managedBinding, input.context)
      && input.effectActionId === SESSION_OPEN_ACTION_ID_V1
      && originalRequester?.authorization === executionAuthorization
      && managedBinding.target.kind === 'machine' && managedBinding.target.machineId === input.machineId
      && resumeTarget?.kind === 'session'
      && isOwnMachineRootNativePhase(managedBinding, input.method, input.request)
      && (input.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE
        || input.request !== null && typeof input.request === 'object'
          && 'sessionId' in input.request && input.request.sessionId === resumeTarget.sessionId);
    if (signedRollbackWake && !admittedRollbackWake) {
      throw new RpcError('The admitted rollback Session Machine is unavailable.', 'target_unavailable');
    }
    const admittedLocalSessionShell = managedBinding && readRestrictedSessionShellTargetV1(managedBinding)
      && effectSpec?.success && getActionSpec(effectSpec.data).bindings?.rpcMethod === input.method;
    const admittedRecapController = managedBinding?.handoffAdmission?.recap
      ? readExternalActionHandoffControllerV1(managedBinding.handoffAdmission)
      : undefined;
    const admittedLocalRecap = input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3
      && managedBinding?.actionId === 'session.handoff' && !managedBinding.handoffPreflight && !managedBinding.handoffContinuation
      && managedBinding.accountId === managedBinding.custodianAccountId
      && admittedRecapController?.machineId === input.machineId
      && admittedRecapController.installationId === managedBinding.installationId
      && Boolean(input.context?.continueHandoffRecap);
    const admittedLocalProjectScriptOutput = managedBinding?.actionId === MACHINE_TERMINAL_READ_ACTION_ID_V1
      && isRestrictedProjectScriptBindingV1(managedBinding) && input.method === RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES;
    const admittedLocalAction = receivedSessionStart || Boolean(boundToThisMachine && managedBinding
      && managedBinding.installationId === params.externalActionMachineInstallationId
      && (guardUndoWayBack || admittedMcpServerSignIn || (managedBinding.actionId === input.effectActionId
        || readSessionAgentReadinessChildActionV1(managedBinding, reviewedChild) === input.effectActionId)
      && (managedBinding.requesterOperationRead ? admittedRequesterOperation
        : admittedLocalSessionShell || admittedLocalProjectScriptOutput || admittedMoveStatusRead || admittedConnectedAccountControl || admittedRollbackWake || admittedIssuedSessionRoot || admittedLocalResume || admittedLocalRecap
          || resolveMachineRpcExternalActionEffectV1(input.method, managedBinding, undefined, reviewedChild) === input.effectActionId)));
    // This in-process admission was installed only after opening the exact
    // controller codec at Home. Reuse it for the two scoped reads; serializing
    // a self-RPC would lose that private receiver authority. A foreign requester
    // reaches only the effects named here, so the allowlist stays.
    const admittedLocalManaged = Boolean(boundToThisMachine && managedBinding
      && isManagedControllerCodecActionV1(managedBinding)
      && managedBinding.managedAdmission?.actionId === input.effectActionId
      && managedBinding.actionId === input.effectActionId
      && (input.effectActionId === 'action.operations.list' && input.method === ACTION_OPERATION_RPC_METHODS_V2.list
        || input.effectActionId === 'action.operations.get' && input.method === ACTION_OPERATION_RPC_METHODS_V2.get));
    // Options admission already authorized discovery at this installed Machine.
    // Keep that original proof through the native effect gate, rather than
    // re-entering Account HTTP under the child's ungranted inventory Action.
    const admittedLocalDiscovery = Boolean(boundToThisMachine && input.context?.externalActionCredential && managedBinding
      && isOptionsInventoryProbe(managedBinding.actionId, input.method, input.request, input.effectActionId)
      && originalRequester && originalRequester.authorization === input.context.externalActionExecutionAuthorization
      && managedBinding.installationId === params.externalActionMachineInstallationId);
    const admittedProcessRead = (admittedLocalRequester || admittedLocalAction) && input.processEnvironmentRead !== undefined
      && [RPC_METHODS.MACHINES_PROCESSES_LIST, RPC_METHODS.MACHINES_PROCESSES_GET, RPC_METHODS.MACHINES_PROCESSES_CHECK]
        .some(method => method === input.method);
    // Session-scoped SCM evidence needs verified ingress. This local adapter
    // cannot synthesize it; preserve already-admitted private requester custody
    // and let the canonical protocol map classify ordinary SCM callers.
    // An approved Workflow step holds its Run's requester custody and no signed root. Home's Session
    // relay would drop that requester and the admitted page reader, so its comparison stays here.
    // The requester's own read resolved this Session; the receiver still checks the Run's Machine role.
    const runAdmission = input.context?.machineAdmission;
    const admittedRunComparison = input.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
      && input.effectActionId === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE && input.scmSessionWorkspace !== undefined
      && Boolean(input.context?.executionRunWorkflowRunId) && runAdmission?.machineId === input.machineId
      && input.context?.requesterSessionBootstrap?.attribution.accountId === runAdmission.actorAccountId;
    const workflowCaller = input.context?.actionCaller;
    const pressedStep = managedBinding?.enrolledWorkflowRunStep;
    const admittedPressedComparison = boundToThisMachine && managedBinding && pressedStep?.pressed
      && workflowCaller?.kind === 'workflowRun' && pressedStep.runId === workflowCaller.runId
      && direct?.workflowRunId === workflowCaller.runId && managedBinding.installationId === params.externalActionMachineInstallationId
      && input.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE && input.effectActionId === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
      && isReviewScmPreparationEffectV1(managedBinding.actionId, input.effectActionId)
      && input.scmSessionWorkspace?.access === 'owner';
    const requiresScmSessionIngress = input.authorization && !admittedLocalRequester && !retainedLocalRequester
      && !admittedRunComparison && !admittedPressedComparison
      && input.method.startsWith('scm.') && resolveSocketRpcSessionAuthorization(input.method) !== null;
    // Native command delegation retains its host-private receiving admission;
    // the installed receiver still owns target/currentness and execution identity.
    const admittedLocalCommand = input.method === RPC_METHODS.BASH && input.effectActionId === 'machines.command.run'
      && input.context?.machineAdmission?.machineId === input.machineId;
    // The Workflow executor admitted the leaf under its stored grant. Its
    // installed claim carries the requester to the native Machine owner.
    const startedThisTokenRun = (start: typeof executionAuthorization): boolean => boundToThisMachine && start !== undefined
      && workflowCaller?.kind === 'workflowRun' && workflowCaller.authorization.principal.kind === 'api'
      && direct?.workflowRunId === workflowCaller.runId && readAcceptedWorkflowRunId(start) === workflowCaller.runId;
    const claimedTokenRun = startedThisTokenRun(executionAuthorization);
    // A step runs its Action's declared method here, as in a signed-in Run, if the token allows that Action on this computer.
    // Work that outlives its step, and what a step starts, hold a further copy of the Run's start. Look through it only here,
    // where the token's grant decides this very Action.
    const grantedStart = claimedTokenRun || startedThisTokenRun(readHostReviewedChildOriginalAuthorizationV1(input.context));
    const stepSpec = grantedStart && effectSpec?.success ? getActionSpec(effectSpec.data) : undefined;
    const tokenGrant = input.context?.externalActionCredential?.grant;
    const grantedStepMethod = stepSpec !== undefined && tokenGrant !== undefined && isWorkflowStepActionSpecV1(stepSpec)
      && stepSpec.executionPlacement === 'machine' && stepSpec.bindings?.rpcMethod === input.method
      && evaluateApiTokenGrantV1({ grant: tokenGrant, actionId: stepSpec.id, surface: readWorkflowTokenApprovalSurface(input.context),
        target: { kind: 'machine', machineId: input.machineId }, targetMachineId: input.machineId }).ok;
    // The command and the file search run under another method than the one their Action declares. No grant is asked
    // here, so only the step's own start counts for them.
    const admittedLocalWorkflowAction = grantedStepMethod || claimedTokenRun && (admittedLocalCommand
      || input.method === RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH && input.effectActionId === 'workspace.files.search');
    // The local receiver still authorizes the directory preflight. Reuse the
    // receiving Machine's admission only for the custodian's exact Start target.
    const directoryAdmission = input.context?.machineAdmission;
    const admittedLocalDirectoryPreflight = input.exactMachine === true
      && input.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT
      && input.effectActionId === 'session.spawn_new'
      && (input.authority ?? input.context?.authority) === 'present_user'
      && directoryAdmission?.machineId === input.machineId
      && directoryAdmission.installationId === params.externalActionMachineInstallationId
      && directoryAdmission.actorAccountId === directoryAdmission.custodianAccountId
      && input.context?.verifyMachineAdmissionCurrent !== undefined;
    // A Run's Machine assignment is independent of the target Session. Enter
    // the ordinary Home Stop admission with the starter's credentials.
    const requiresWorkflowStopIngress = input.method === RPC_METHODS.STOP_SESSION
      && input.context?.actionCaller?.kind === 'workflowRun';
    // Both host automation and a signed local MCP preview can arrive without a
    // receiving Machine admission. The preview needs the custodian admitted by
    // Home before reading the private catalog, even on its own installation.
    const caller = input.context?.actionCaller?.kind ?? 'host';
    const authority = input.authority ?? input.context?.authority;
    const localRootCustody = input.context?.authenticatedLocalRootCustody;
    const ownAccountAutomation = authority === 'account_automation' && (caller === 'host' || caller === 'plugin');
    const signedCustodianPreview = input.method === RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW
      && authority === 'present_user' && caller === 'host'
      && localRootCustody?.machineId === input.machineId
      && localRootCustody.serverIdentityId === params.serverIdentityId
      && localRootCustody.installationId === params.externalActionMachineInstallationId;
    const canInvokeDirect = !requiresScmSessionIngress && !requiresWorkflowStopIngress
      && direct?.machineId === input.machineId && (!externalRequest || admittedWorkflowPreflight || retainedLocalRequester
        || admittedLocalRequesterAction || admittedProcessRead || admittedLocalManaged || admittedLocalDiscovery || admittedLocalAction
        || admittedLocalWorkflowAction || admittedPressedComparison)
      && (!getAuthenticatedMachineIngressMethods(Boolean(params.credentials)).has(input.method) || admittedProcessRead || admittedLocalCommand
        || admittedLocalDirectoryPreflight || admittedLocalDiscovery || admittedLocalAction || admittedPressedComparison);
    const needsOwnAccountAdmission = canInvokeDirect && !externalRequest
      && (ownAccountAutomation || signedCustodianPreview)
      && resolveMachineRpcRoutePolicy(input.method).requesterExecutionIsolationRequired === true
      && !input.context?.machineAdmission && !retainedLocalRequester && !admittedLocalAction
      && !(localRootCustody?.machineId === input.machineId && canUseAuthenticatedLocalRequesterForScmRpc(input.method));
    const runtimeAccountId = needsOwnAccountAdmission && params.credentials ? readAccountIdFromToken(params.credentials.token) : null;
    const requiresOwnAccountIngress = runtimeAccountId !== null
      && (ownAccountAutomation || localRootCustody?.accountId === runtimeAccountId)
      && await (await import('@/daemon/lifecycle/requesterWorkAttribution')).canUseLocalRuntimeAccount(input.context,
        runtimeAccountId, input.serverId ?? input.context?.serverId ?? undefined,
        { requireOriginatingAttribution: caller === 'plugin' });
    // A claimed Run calls its own computer in this process, so the Home never sees the method. Its captured
    // admission holds a guest to the role the Home asks for: the Action's own declaration, else the method's policy.
    // Methods with their own requester admission are decided at the receiver.
    const guestRunAdmission = canInvokeDirect && (!externalRequest || admittedLocalWorkflowAction) && workflowCaller?.kind === 'workflowRun'
      && input.context?.machineAdmission && !isCustodianMachineAdmission(input.context.machineAdmission)
      ? input.context.machineAdmission : undefined;
    const methodPolicy = resolveMachineRpcRoutePolicy(input.method);
    if (guestRunAdmission && methodPolicy.requesterExecutionIsolationRequired !== true) {
      const required = (effectSpec?.success ? getActionSpec(effectSpec.data).originalExecution?.machineAdmission : undefined)
        ?? methodPolicy.sharedMachineAccess;
      const errorCode = required === 'custodian_only' ? 'custodian_only'
        : (required === 'manage' || required === 'requester_manage') && guestRunAdmission.role !== 'manage' ? 'access_denied' : null;
      if (errorCode) throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, effectAttempted: false });
    }
    if (canInvokeDirect && retainedLocalRequester && retainedRequester && !admittedLocalAction) {
      const retainedRoot = retainedRequester.authorization.binding;
      const nativeEffect = resolveMachineRpcExternalActionEffectV1(input.method, retainedRoot,
        { machineId: input.machineId, installationId: retainedRoot.installationId }, reviewedChild)
        ?? (isOwnMachineRootNativePhase(retainedRoot, input.method, input.request) ? retainedRoot.actionId : null);
      const reviewedActionId = readHostReviewedChildOriginalAuthorizationV1(input.context) === retainedRequester.authorization
        ? reviewedChild?.actionId : undefined;
      const issuedEffect = reviewedActionId !== undefined && (reviewedActionId === input.effectActionId
        || input.effectActionId !== undefined && isReviewScmPreparationEffectV1(reviewedActionId, input.effectActionId));
      const rootReviewScmPreparation = input.effectActionId !== undefined
        && isReviewScmPreparationEffectV1(retainedRoot.actionId, input.effectActionId);
      // The installed SCM owner enforces the concrete Session and workspace.
      // A native Review can spend its declared preparation effects. A reviewed
      // invocation can also spend its issued SCM child on that exact method.
      const admittedReviewScmEffect = (rootReviewScmPreparation
        || retainedRoot.actionId === ACTION_INVOKE_ACTION_ID_V1 && issuedEffect)
        && (input.method === RPC_METHODS.SCM_STATUS_SNAPSHOT || input.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)
        && effectSpec?.success === true && getActionSpec(effectSpec.data).bindings?.rpcMethod === input.method;
      // A plugin's Action that starts a Session does so as its admitted child, on that Start's own methods:
      // the new worktree it works in, then the launch.
      const admittedSessionStart = retainedRoot.actionId === ACTION_INVOKE_ACTION_ID_V1 && issuedEffect
        && reviewedActionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        && (input.method === RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE
          || input.method === RPC_METHODS.SPAWN_HAPPY_SESSION || input.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE);
      // The person allowed this very Action when they approved the proposal its root asked for.
      const approvedProposal = input.effectActionId !== undefined
        && resolveApprovedProposalAccount({ context: input.context, effectActionId: input.effectActionId })?.ok === true;
      // Retained requester custody supplies identity, not authority for another
      // Action. Spend only this root or the existing issuer's admitted child.
      if (!approvedProposal && !isOptionsInventoryProbe(retainedRoot.actionId, input.method, input.request, input.effectActionId)
        && ((!admittedReviewScmEffect && !admittedSessionStart && nativeEffect !== input.effectActionId)
          || retainedRoot.actionId !== input.effectActionId && !issuedEffect && !rootReviewScmPreparation)) {
        throw new MachineRpcTargetNotCurrentError(input.machineId, 'child_not_derived');
      }
    }
    if (canInvokeDirect && !requiresOwnAccountIngress) {
      const localExecutionAuthorization = retainedLocalRequester
        ? retainedRequester?.authorization
        : input.context?.externalActionExecutionAuthorization;
      const host = input.context;
      const authenticatedLocalRequester = host?.authenticatedLocalRootCustody?.machineId === input.machineId
        && !externalRequest && canUseAuthenticatedLocalRequesterForScmRpc(input.method);
      const admittedLocalPrComparisonRead = retainedLocalRequester || admittedLocalRequesterAction || admittedLocalAction
        || authenticatedLocalRequester || (!externalRequest && host?.machineAdmission?.machineId === input.machineId);
      const localActionContext: RpcLocalActionContext = {
        ...(input.context?.presentUserApproval ? { presentUserApproval: input.context.presentUserApproval } : {}),
        ...(admittedLocalAction && input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3
          && managedBinding?.handoffAdmission?.recap && host?.continueHandoffRecap
          ? { continueHandoffRecap: host.continueHandoffRecap } : {}),
        ...(input.context?.handoffTargetReplacementApproval
          ? { handoffTargetReplacementApproval: input.context.handoffTargetReplacementApproval } : {}),
        ...(input.context?.originalActionEnvelope
          ? { originalActionEnvelope: input.context.originalActionEnvelope } : {}),
        ...(input.context?.authenticatedLocalRootCustody
          ? { authenticatedLocalRootCustody: input.context.authenticatedLocalRootCustody } : {}),
        ...(input.context?.admittedHostWorkflowRequester
          ? { admittedHostWorkflowRequester: input.context.admittedHostWorkflowRequester } : {}),
        ...(admittedProcessRead ? { processEnvironmentRead: input.processEnvironmentRead } : {}),
        ...((admittedLocalRequester || admittedLocalAction) && input.method === RPC_METHODS.MACHINES_VITALS_HISTORY_GET
          && input.serviceHistoryEnvironmentRead ? { serviceHistoryEnvironmentRead: input.serviceHistoryEnvironmentRead } : {}),
        ...(input.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE && input.scmReviewReplayPlacement
          && input.scmReviewReplayPlacement.machineId === input.machineId
          ? { scmReviewReplayPlacement: input.scmReviewReplayPlacement } : {}),
        ...((retainedLocalRequester || admittedPressedComparison) && input.scmSessionWorkspace
          ? { scmSessionWorkspace: input.scmSessionWorkspace } : {}),
        ...(admittedLocalPrComparisonRead && input.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE && input.scmPullRequestComparisonRead
          ? { scmPullRequestComparisonRead: input.scmPullRequestComparisonRead } : {}),
        ...((admittedLocalRequester || admittedIssuedSessionRoot) && input.effectActionId === 'session.open'
          && input.context?.actionCaller?.kind === 'session' && input.request
          && typeof input.request === 'object' && 'type' in input.request && input.request.type === 'resume-session'
          ? { resumeActionContext: input.context } : {}),
        ...(input.context?.surface ? { surface: input.context.surface } : {}),
        ...((retainedLocalRequester || admittedLocalRequester || admittedLocalManaged || admittedLocalDiscovery || admittedLocalAction || admittedPressedComparison) && localExecutionAuthorization
          ? { externalActionExecutionAuthorization: localExecutionAuthorization } : {}),
        ...((input.authority ?? input.context?.authority) ? { authority: input.authority ?? input.context?.authority } : {}),
        ...(input.context?.actionCaller ? { actionCaller: input.context.actionCaller } : {}),
        // A Goal can wait for a Review, which its receiver reads for the person this call names, if the work is theirs.
        ...(input.method.startsWith(RPC_METHODS.DAEMON_SESSION_GOAL_SET) && input.context?.runtimeAccountId ? {
          runtimeAccountId: input.context.runtimeAccountId,
          ...(input.context.actionRequestAttributionV1 ? { actionRequestAttributionV1: input.context.actionRequestAttributionV1 } : {}),
        } : {}),
        // Recovery spends the Workflow Run's existing authority on this exact local Stop.
        ...(input.effectActionId === LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1
          && input.context?.actionCaller?.kind === 'workflowRun' && input.context.bypassApprovals
          ? { bypassApprovals: true } : {}),
        ...(input.context?.callerPermissionMode !== undefined ? { callerPermissionMode: input.context.callerPermissionMode } : {}),
        ...(input.context?.causalPermissionAuthority !== undefined ? { causalPermissionAuthority: input.context.causalPermissionAuthority } : {}),
        ...(input.context?.callerInputConstraints ? { callerInputConstraints: input.context.callerInputConstraints } : {}),
        ...(input.context?.agentStartContext ? { agentStartContext: input.context.agentStartContext } : {}),
        ...(input.context?.agentStartWorkDepth !== undefined ? { agentStartWorkDepth: input.context.agentStartWorkDepth } : {}),
        ...(input.context?.agentStartWorkspaceWrites !== undefined ? { agentStartWorkspaceWrites: input.context.agentStartWorkspaceWrites } : {}),
        ...(input.context?.sessionAgentSpawnPolicyV1 !== undefined ? { sessionAgentSpawnPolicyV1: input.context.sessionAgentSpawnPolicyV1 } : {}),
        ...(input.context?.actionRequestId ? { actionRequestId: input.context.actionRequestId } : {}),
        ...(input.context?.executionRunWorkflowRunId ? { executionRunWorkflowRunId: input.context.executionRunWorkflowRunId } : {}),
        ...(host?.workflowSessionInput?.purpose === 'invocation' ? { workflowSessionInput: host.workflowSessionInput } : {}),
        ...(input.context?.executionRunWorkflowScope ? { executionRunWorkflowScope: input.context.executionRunWorkflowScope } : {}),
        ...(input.context?.executionRunTargetMachineId ? { executionRunTargetMachineId: input.context.executionRunTargetMachineId } : {}),
        ...(input.context?.operationProgress ? { operationProgress: input.context.operationProgress } : {}),
        ...(input.context?.operationOwnerUpdate ? { operationOwnerUpdate: input.context.operationOwnerUpdate } : {}),
        ...(input.context?.operationAcceptance ? { operationAcceptance: input.context.operationAcceptance } : {}),
        ...(input.context?.operationCancellation ? { operationCancellation: input.context.operationCancellation } : {}),
        ...(input.context?.operationReview ? { operationReview: input.context.operationReview } : {}),
        ...(input.context?.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: input.context.requesterWorkAttributionV1 } : {}),
        // A Session start uses the Preset its admission opened; only this process may hold that result.
        ...(input.context?.admittedPresetSecretBindingsV1 && (input.method === RPC_METHODS.SPAWN_HAPPY_SESSION
          || input.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)
          ? { admittedPresetSecretBindingsV1: input.context.admittedPresetSecretBindingsV1 } : {}),
        // A package-script open/restart spends its reviewed script child in this process.
        ...(input.context?.hostReviewedChild && (input.method === RPC_METHODS.DAEMON_TERMINAL_ENSURE
          || input.method === RPC_METHODS.DAEMON_TERMINAL_RESTART) ? { hostReviewedChild: input.context.hostReviewedChild } : {}),
      };
      const hasLocalActionContext = Object.keys(localActionContext).length > 0;
      // A host child keeps the receiving hop's admission. Local Action authority
      // alone cannot stand in for that fact (interactive terminals require both).
      // Keep the receiver's restriction on the exact native operation handoff.
      const unlistedOperationRequester = (admittedRequesterOperation || admittedLocalManaged)
        && retainedRequester?.ownerShareUnlisted === true ? retainedRequester.authorization : undefined;
      const rpcContext = host && (host.machineAdmission || retainedLocalRequester || authenticatedLocalRequester) ? {
        machineAdmission: host.machineAdmission,
        verifyMachineAdmissionCurrent: host.verifyMachineAdmissionCurrent,
        callerAuthority: input.authority ?? host.authority,
        callerInputAuthorization: (admittedLocalAction && admittedLocalSessionShell ? host.externalActionExecutionAuthorization : undefined)
          ?? unlistedOperationRequester ?? host.callerInputAuthorization
          ?? (retainedLocalRequester ? retainedRequester?.authorization : undefined)
          ?? (admittedPressedComparison || admittedLocalDiscovery || admittedMoveStatusRead || admittedRequesterOperation && input.effectActionId !== ACTION_OPERATION_GET_ACTION_ID_V1
            ? host.externalActionExecutionAuthorization : undefined),
        callerInputConstraints: host.callerInputConstraints,
        sessionActionOrigin: host.sessionActionOrigin,
        originalActionEnvelope: host.originalActionEnvelope,
        requesterSessionBootstrap: host.requesterSessionBootstrap,
        ...(receivedSessionStart ? { reviewedChildActionContext: host } : {}),
      } : undefined;
      return readMachineActionRpcResult(await direct.invoke(
        input.method,
        // The wrapper carries a reserved launch between computers. In this process the context holds it.
        input.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT
          ? readMachineTargetedActionRpcInputV1(input.request) : input.request,
        input.signal || hasLocalActionContext || rpcContext ? {
          ...(input.signal ? { signal: input.signal } : {}),
          ...(hasLocalActionContext ? { localActionContext } : {}),
          ...(rpcContext ? { rpcContext } : {}),
          // SCM has no native requester identity owner, and a Sync link places
          // the requester's own work by Machine policy. Keep their exact local
          // custody, but let the receiving authorizer select or refuse that
          // identity instead of treating Action admission as execution identity.
          ...(receivedSessionStart ? { admissionResult: { ok: true as const, machineAdmission: receivedSessionStart } }
            : admittedLocalAction && !input.method.startsWith('scm.')
            && input.method !== RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE
            ? { admissionResult: { ok: true as const } } : {}),
        } : undefined,
      ));
    }
    const invoke = input.exactMachine ? callExactMachineRpc : callMachineRpc;
    const requestId = input.requestId ?? input.context?.actionRequestId;
    if (requestId && originalContext?.surface === 'cli' && originalContext.authority === 'present_user'
      && (!originalContext.actionCaller || originalContext.actionCaller.kind === 'host')
      && input.method === RPC_METHODS.STOP_SESSION && input.effectActionId === 'session.stop'
      && input.authorization?.kind === 'session.write') {
      // The requester already attempted the person's hold. The installed
      // guest executes the physical stop with the same requester's custody.
      const execution = await dispatchOriginalAccountMachineAction({ actionId: input.effectActionId, machineId: input.machineId,
        input: { sessionId: input.authorization.sessionId, stopIntent: 'lifecycle_control' },
        context: { ...originalContext, actionRequestId: requestId }, foreignTargetOnly: true,
        ...(input.signal ? { signal: input.signal } : {}) });
      // That Machine runs their Sessions without this sign-in. Its process record admits the ordinary Stop below.
      if (execution && !isActionRefusedWithoutRequesterSignInV1(execution)) return execution.ok ? execution.result : execution;
    }
    const transportRequester = readRequesterAccountActionTransportContext(input.context?.externalActionExecutionAuthorization);
    // Reviewed children the owner names spend the original requester's Account
    // transport; the other families keep this host's own credentials.
    const childFamily = readReviewedMachineRpcChildFamilyV1({ binding: transportRequester?.authorization.binding,
      effectActionId: input.effectActionId, method: input.method,
      reviewedChild: readHostAdmittedReviewedChildV1(input.context) ?? undefined });
    // This computer takes these Actions only with the person's own signature, which no token's Run has.
    if (grantedStepMethod && !childFamily && getAuthenticatedMachineIngressMethods(Boolean(params.credentials)).has(input.method)) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'credential_scope_denied',
        error: createRunSignInRequiredFailure().error, effectAttempted: false });
    }
    const credentials = childFamily === 'creation' || childFamily === 'setup_plan' || childFamily === 'readiness'
      || childFamily === 'backup_receiver_setup' || childFamily === 'session_project_files_source' || childFamily === 'session_workspace_return_capture'
      || childFamily === 'fleet_vitals' || childFamily === 'registry_agent_install'
      ? transportRequester?.credentials : params.credentials;
    if (!credentials) throw new RpcError('An authenticated Machine transport is required.', 'not_authenticated');
    const context = input.context;
    const root = context?.externalActionExecutionAuthorization?.binding;
    const placement = context?.externalActionTarget;
    // The Run's project target scopes the SCM payload. Both its Machine lookup
    // and RPC proof spend the original Machine-only Review admission.
    const signingContext = input.effectActionId
      && root?.target.kind === 'machine' && !root.target.project
      && root.target.machineId === input.machineId && root.machineId === input.machineId
      && root.installationId === params.externalActionMachineInstallationId
      && placement?.kind === 'machine' && placement.machineId === input.machineId
      && placement.project?.machineId === input.machineId
      && isReviewScmPreparationEffectV1(root.actionId, input.effectActionId)
      ? { ...context, externalActionTarget: root.target } : context;
    return readMachineActionRpcResult(await invoke({
      credentials,
      serverUrl: params.serverHttpBaseUrl,
      machineId: input.machineId,
      method: input.method,
      request: input.request,
      ...(input.requireCurrentMachine ? { requireCurrentMachine: true } : {}),
      ...(requestId ? { requestId } : {}),
      ...(input.reattachOnReconnect ? { reattachOnReconnect: input.reattachOnReconnect } : {}),
      ...(externalRequest && signingContext && input.effectActionId && params.externalActionMachineInstallationId
        && params.externalActionMachineRequestPrivateKey ? { externalAction: { context: signingContext, effectActionId: input.effectActionId,
          installationId: params.externalActionMachineInstallationId, privateKey: params.externalActionMachineRequestPrivateKey } } : {}),
      ...(input.authorization ? { authorization: input.authorization } : {}),
      ...executionRunAuthorityCeiling({ authority: input.authority ?? input.context?.authority }),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      ...(input.waitForResultOnCancel ? { waitForResultOnCancel: true } : {}),
    }));
  };
  return { callMachineAction, dispatchOriginalAccountMachineAction, isMachineActionServerScopeCurrent };
}


import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { McpServer } from "@/mcp/sdk/server";
import { randomUUID } from 'node:crypto';

import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { asksAgentButNotConnectedAssistantByDefaultV1 } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { resolveVoiceConversationListSessionScopeFailure } from '@happier-dev/protocol/actions/executor/sessionListAccess';
import { getActionSpec, hasDeclaredActionDaemonIngress, SignedRootActionIdSchema } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, isWorkspaceSyncRelationshipWriteActionId, PROJECT_SERVICE_RELOCATE_ACTION_ID_V1, WorkflowActionIdV1Schema } from '@happier-dev/protocol/actions/actionIds';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { TeamCredentialQuotaReadResultSchema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { REGISTRY_ACTION_IDS_V1 } from '@happier-dev/protocol/registries';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { ExternalActionTargetV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readExternalActionSessionSelectionV1 } from '@happier-dev/protocol/actions/externalActionTargetSelectors';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workflowActionAddressesRepositoryV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { readDaemonState, type StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { applyAccountSettingsV2Update, refreshActiveAccountSettingsFromServer } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { normalizeAccountSettingsVersionHint } from '@/settings/accountSettings/accountSettingsVersion';
import { createMcpActionSettingsProvider } from '@/mcp/server/createMcpActionEnablementCore';
import { assembleExternalMcpServer, createExternalPatMcpServer } from './createExternalPatMcpServer';
import { executeAgentShellAction, readAgentShellSignInRefusal } from '@/session/actions/agentShellAction';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createHostApprovalOriginCurrentness } from '@/session/actions/approvals/hostOriginCurrentness';
import { readControllerDeploymentDispatch } from '@/session/actions/controllerDeploymentDispatch';
import { dispatchOriginalAccountAction, prepareOriginalAccountPresetAcquire, readExternalActionRequesterInvocation, resolveOriginalAccountActionPlacement } from '@/api/externalActionExecutionAuthorization';
import { resolveSessionMetadataCryptoFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { readCliActionBoundSessionId } from '@/session/actions/cliActionBoundSession';
import { resolveCliActionCallerSession, resolveCliActionCallerWorkflowTarget } from '@/session/actions/resolveCliActionCallerSession';
import { resolveReviewCommentAgentActor, type ReviewCommentAgentActor } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { createDaemonPluginActionExecutor, readsDaemonNotificationCatalog, type PluginActionExecutionRequestOwner } from '@/session/actions/createDaemonPluginActionExecutor';
import { executeAccountPluginAction } from '@/session/actions/executeAccountPluginAction';
import {
  requestDaemonPluginActionExecution,
  requestDaemonSignedRootActionExecution,
} from '@/daemon/controlClient';
import type { resolveLiveDaemonControlTargetForServer } from '@/daemon/multiDaemon';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createSessionFollowActionDeps } from '@/api/sessionFollowActionDeps';
import { reconcileExternalActionTarget, requiresManagedMachineDaemonIngress, resolveManagedControlControllerTarget, resolveSelectedExternalActionMachineTarget } from '@/daemon/externalActions/reconcileExternalActionTarget';
import { createDiscussionActionDeps } from '@/discussions/discussionActionDeps';
import { isWorkspaceSyncStopAction, prepareWorkspaceSyncStopPlacement } from '@/workspaces/sync/resolveWorkspaceSyncStopController';
import {
  resolveServerHttpBaseUrl,
  runWithServerHttpBaseUrl,
} from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createServerUrlServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import { createSessionFollowSourceKeyPreparationAfterSet } from '@/agent/runtime/session/follow/createSessionFollowSourceKeyPreparationAfterSet';
import { createCliPersonalSavedSecretActionExecute } from '@/settings/secrets/personalSavedSecretActionHost';
import { logger } from '@/ui/logger';

const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

const REGISTRY_ACTION_ID_SET: ReadonlySet<string> = new Set(REGISTRY_ACTION_IDS_V1);
function relaySignedRootApproval(observer: ActionExecutorContext['operationOwnerUpdate']) {
  if (!observer) return;
  return (approval: ActionApprovalRequestCreatedResult) => {
    observer.update({ progress: { phase: 'waiting_for_approval', approval } });
  };
}

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

export function createExternalMcpServer(params: Readonly<{
  credentials: StoredCredentials;
  defaultSessionId?: string | null;
  /** Current device Machine identity used by the existing durable approval replay owner. */
  machineId?: string | null;
  defaultSessionWorkspace?: WorkspaceAddressV1 | null;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  /**
   * `undefined` preserves the ordinary ambient daemon lifecycle owner. A
   * concrete target pins an explicit Home; `null` means that Home has no live
   * daemon and must never fall back to another lifecycle scope.
   */
  daemonControlTarget?: Awaited<ReturnType<typeof resolveLiveDaemonControlTargetForServer>>;
  /** Exact authenticated Home feature projection captured by the command owner. */
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>): Readonly<{ mcp: McpServer; toolNames: string[] }> {
  if (params.credentials.credentialProvenance === 'api_token') {
    return createExternalPatMcpServer(params);
  }
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  const machineId = normalizeId(params.machineId);
  const serverId = configuration.activeServerId;
  const serverIdentityId = params.serverFeaturesSnapshot?.status === 'ready'
    ? normalizeServerIdentityIdCapability(
        params.serverFeaturesSnapshot.features.capabilities.serverIdentity?.serverIdentityId,
      ) ?? null
    : null;
  const toolSurface = 'mcp' as const;
  const homeFeatures = createServerUrlServerFeaturesSnapshotStore({
    serverUrl: serverHttpBaseUrl,
    token: params.credentials.token,
    onError: error => { throw error; },
  });
  const resolveServerFeaturesSnapshot = async () => {
    if (params.serverFeaturesSnapshot?.status === 'ready') return params.serverFeaturesSnapshot;
    const snapshot = homeFeatures.getSnapshot();
    return snapshot?.status === 'ready' ? snapshot : await homeFeatures.refresh();
  };
  const pluginToolCatalog = params.pluginToolCatalog;
  const actionsSettingsProvider = createMcpActionSettingsProvider({ credentials: params.credentials });

  const startupSessionId = normalizeId(params.defaultSessionId);
  const startupSessionAddress = startupSessionId ? { serverId, sessionId: startupSessionId } : null;
  let defaultSessionAddress: Readonly<{ serverId: string; sessionId: string }> | null = startupSessionAddress;
  // Every Action call asks for its Session's Agent, so each Session is admitted once and held.
  const admittedReviewActors = new Map<string, Promise<ReviewCommentAgentActor | null>>();
  const admitReviewActor = (sessionId: string) => resolveCliActionCallerSession({
      context: { defaultSessionId: sessionId }, credentials: params.credentials, boundSessionId: sessionId,
      resolveTransportForSession: (idOrPrefix, signal) => runWithServerHttpBaseUrl(serverHttpBaseUrl, async () =>
        resolveSessionTransportContext({ reason: 'session-action', credentials: params.credentials, idOrPrefix, exact: true,
          serverFeaturesSnapshot: await resolveServerFeaturesSnapshot(), ...(signal ? { signal } : {}) })),
    }).then(session => session?.backendTarget ? resolveReviewCommentAgentActor(session.backendTarget, sessionId) : null, error => {
      logger.warnLocalFile('[happierMCP] Bound Session admission failed', {
        sessionId, code: error instanceof Error && 'code' in error ? String(error.code) : 'unknown' });
      return null;
    });
  const resolveReviewCommentActor = (defaultSessionId: string | undefined) => {
    const sessionId = readCliActionBoundSessionId(defaultSessionId ?? '');
    if (!sessionId) return null;
    const held = admittedReviewActors.get(sessionId);
    if (held) return held;
    const admitted = admitReviewActor(sessionId);
    admittedReviewActors.set(sessionId, admitted);
    // Only an admitted Agent is held; a refused or failed binding is admitted again on the next call.
    void admitted.then(actor => { if (!actor) admittedReviewActors.delete(sessionId); });
    return admitted;
  };
  const daemonRelayUnavailable = (actionId: string, cause: 'target_absent' | 'request_failed') => {
    logger.warnLocalFile('[happierMCP] Action daemon relay unavailable', {
      actionId,
      serverId,
      ...(defaultSessionAddress ? { sessionId: defaultSessionAddress.sessionId } : {}),
      cause,
    });
    return { ok: false as const, errorCode: 'daemon_unavailable', error: 'daemon_unavailable' };
  };
  const executor = (() => {
        const cryptoContext = resolveSessionMetadataCryptoFromCredentials(params.credentials);
        // The command captured these credentials; each Action's signal owns cancellation.
        const isCredentialCurrent = async () => true;
        const { projectWorkerAction: projectWorkerAccountAction, ...accountServerActionPorts } = createAccountServerActionDeps({
          token: params.credentials.token,
          credentials: params.credentials,
          isCredentialCurrent,
          serverId,
          serverHttpBaseUrl,
          ...(serverIdentityId ? { serverIdentityId } : {}),
          resolveServerFeaturesSnapshot,
          ...(machineId ? {
            readTeamCredentialQuotaOnMachine: async ({ resourceId, sessionId, signal }) => {
              const result = await callExactMachineRpc({
                credentials: params.credentials, machineId, serverUrl: serverHttpBaseUrl,
                method: RPC_METHODS.DAEMON_TEAM_CREDENTIAL_QUOTA_READ, request: { resourceId, sessionId },
                requireCurrentMachine: true, signal,
              });
              const parsed = TeamCredentialQuotaReadResultSchema.safeParse(result);
              return parsed.success ? parsed.data : { ok: false, reasonCode: 'broker_unavailable' };
            },
          } : {}),
        });
        const followDeps = createSessionFollowActionDeps({
          token: params.credentials.token,
          credentials: params.credentials,
          isCredentialCurrent,
          serverId,
          serverHttpBaseUrl,
          ...(serverIdentityId ? { serverIdentityId } : {}),
          prepareSourceKeyAfterSet: createSessionFollowSourceKeyPreparationAfterSet({
            credentials: params.credentials,
            serverHttpBaseUrl,
            ...(serverIdentityId ? { serverIdentityId } : {}),
            resolveServerFeaturesSnapshot,
          }),
        });
        const host = {
          ...cryptoContext,
          actionsSettingsProvider,
          token: params.credentials.token,
          credentials: params.credentials,
          isCredentialCurrent,
          serverId,
          ...(serverIdentityId ? { serverIdentityId } : {}),
          serverHttpBaseUrl,
          sessionId: 'cli-global',
          resolveServerFeaturesSnapshot,
          ...(projectWorkerAccountAction ? { projectWorkerAccountAction } : {}),
        };
        const { executor: baseExecutor, deps, resolveContext } = createCliActionExecutorHarness(
          host,
          {
            invokeContributedAction: async (request) => pluginExecutor.invokeContributedAction(request),
            ...accountServerActionPorts,
            ...(accountServerActionPorts.homeDomainAction ? {
              personalSavedSecretActionExecute: createCliPersonalSavedSecretActionExecute({
                credentials: params.credentials,
                home: accountServerActionPorts.homeDomainAction,
                serverIdentityId: serverIdentityId ?? undefined,
                serverHttpBaseUrl,
                isCredentialCurrent,
              }),
            } : {}),
            ...followDeps,
            isApprovalExecutionOriginCurrent: createHostApprovalOriginCurrentness({ credentials: params.credentials,
              serverId, serverApiUrl: serverHttpBaseUrl, resolveServerFeaturesSnapshot }),
            ...createDiscussionActionDeps({
              credentials: params.credentials,
              serverId,
              serverHttpBaseUrl,
              ...(serverIdentityId ? { serverIdentityId } : {}),
              resolveServerFeaturesSnapshot,
            }),
          },
        );
        const pinnedBaseExecutor = {
          execute: async (...args: Parameters<typeof baseExecutor.execute>) =>
            await runWithServerHttpBaseUrl(
              serverHttpBaseUrl,
              async () => await baseExecutor.execute(...args),
            ),
        };
        const daemonControlTarget = params.daemonControlTarget;
        const signedAccountId = readAccountIdFromToken(params.credentials.token);
        const requestPluginActionExecution: PluginActionExecutionRequestOwner = async (request, options, invocation) => {
          const action = invocation ? parseQualifiedPluginActionId(invocation.actionId) : null;
          const usesSignedRoot = !request.requiredDangerLevel && (action || request.actionId === ACTION_INVOKE_ACTION_ID_V1);
          const notificationOptions = await readsDaemonNotificationCatalog(request.actionId, request.input);
          if (usesSignedRoot || notificationOptions) {
            const target = daemonControlTarget === undefined ? await readDaemonState() : daemonControlTarget;
            if (!target?.httpPort) return { matched: true, result: daemonRelayUnavailable(invocation?.actionId ?? request.actionId, 'target_absent') };
            // The local root belongs to this signed Account and the exact published Machine.
            if (!signedAccountId || target.accountId !== signedAccountId || !target.controlToken
              || !target.machineId || target.machineId !== params.machineId) {
              return { matched: true, result: { ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' } };
            }
            if (notificationOptions) return await requestDaemonPluginActionExecution(request, { ...options, target });
            const context = invocation?.context;
            const sessionId = readCliActionBoundSessionId(request.defaultSessionId ?? '');
            const actionTarget = context?.externalActionTarget ?? (sessionId
              ? { kind: 'session' as const, sessionId }
              : { kind: 'machine' as const, machineId: target.machineId });
            const result = await requestDaemonSignedRootActionExecution({
              actionId: ACTION_INVOKE_ACTION_ID_V1,
              input: action ? { action, input: request.input, ...(request.expectedContributorOccurrenceId
                ? { expectedContributorOccurrenceId: request.expectedContributorOccurrenceId } : {}) } : request.input,
              surface: 'mcp', target: actionTarget,
              ...(request.actionRequestId ? { actionRequestId: request.actionRequestId } : {}),
            }, { ...options, target, onApprovalRequested: relaySignedRootApproval(context?.operationOwnerUpdate) });
            return { matched: true, result };
          }
          if (daemonControlTarget === null) return { matched: true, result: daemonRelayUnavailable(request.actionId, 'target_absent') };
          return await requestDaemonPluginActionExecution(request, { ...options, ...(daemonControlTarget ? { target: daemonControlTarget } : {}) });
        };
        const pluginExecutor = createDaemonPluginActionExecutor({
          base: pinnedBaseExecutor,
          executeInCurrentProcess: (actionId, input, context) => executeAccountPluginAction({
            host, deps, resolveContext, actionId, input,
            ...(context ? { context: {
              ...context,
              defaultSessionId: readCliActionBoundSessionId(context.defaultSessionId ?? '') ?? undefined,
            } } : {}),
          }),
          requestPluginActionExecution,
        });
        return {
          execute: async (...args: Parameters<typeof baseExecutor.execute>) => {
            const [actionId, input, context] = args;
            // An Agent can keep this server running across turns, so each call asks whose turn it is.
            const refusal = await readAgentShellSignInRefusal(params.credentials);
            if (refusal) return { ok: false as const, errorCode: 'access_denied', error: `${refusal} Use this Session's own Happier tools.` };
            // An Agent that calls through this server is asked what an Agent is asked: its own Session takes the call.
            const calledActionId = ActionIdSchema.safeParse(actionId);
            if (calledActionId.success && asksAgentButNotConnectedAssistantByDefaultV1(getActionSpec(calledActionId.data))) {
              const asked = await executeAgentShellAction(actionId, input, context);
              if (asked) return asked;
            }
            if (actionId === 'machines.managed.acquire') {
              const invocation = readExternalActionRequesterInvocation({ ...context,
                surface: 'mcp', authority: context?.authority ?? 'account_automation' });
              if (!invocation) return { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
              const selected = await prepareOriginalAccountPresetAcquire({ actionId, input,
                requestId: context?.actionRequestId ?? randomUUID(), credentials: params.credentials,
                serverHttpBaseUrl, ...(serverIdentityId ? { serverIdentityId } : {}), ...(machineId ? { requestingMachineId: machineId } : {}),
                invocation, authority: invocation.authority, ...(context?.signal ? { signal: context.signal } : {}) });
              if (selected) return await selected();
            }
            const controllerDeployment = readControllerDeploymentDispatch({ credentials: params.credentials }, actionId, input, {
              ...context,
              surface: toolSurface,
            });
            if (controllerDeployment?.caller === 'host') {
              // The canonical controller-dispatch owner prepares and admits the
              // original intent through the Environment/workspace controller
              // before any local Ask or ambient daemon ingress.
              return await pluginExecutor.execute(actionId, input, {
                ...context,
                surface: toolSurface,
                authority: context?.authority ?? 'account_automation',
                actionRequestId: context?.actionRequestId ?? randomUUID(),
              });
            }
            if (isWorkspaceSyncStopAction(actionId)) {
              const placement = await prepareWorkspaceSyncStopPlacement({ rawInput: input,
                credentials: params.credentials, serverId: serverIdentityId ?? serverId, serverHttpBaseUrl,
                ...(machineId ? { machineId } : {}), target: context?.externalActionTarget, signal: context?.signal,
              });
              if (!placement) return await pluginExecutor.execute(actionId, input, context);
              if (!placement.ok) return placement;
              return await pluginExecutor.execute(actionId, placement.input, { ...context, externalActionTarget: placement.target });
            }
            const builtInActionId = ActionIdSchema.safeParse(actionId);
            if (isWorkspaceSyncRelationshipWriteActionId(actionId) || actionId === PROJECT_SERVICE_RELOCATE_ACTION_ID_V1) {
              const { readSourceWorkspaceWrite, resolveAccountWorkspaceMachine } = await import('@/session/actions/patPublicActionExecutor');
              const sourceWrite = readSourceWorkspaceWrite(actionId, input, serverIdentityId ?? serverId);
              if (sourceWrite !== undefined) {
                if (!sourceWrite) return { ok: false as const, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
                const source = await resolveAccountWorkspaceMachine({ credentials: params.credentials,
                  workspace: sourceWrite.workspace, serverId,
                  ...(serverIdentityId ? { serverIdentityId } : {}), serverApiUrl: serverHttpBaseUrl,
                  ...(context?.signal ? { signal: context.signal } : {}) });
              if (!source.ok) return source;
              const target = context?.externalActionTarget;
              if (target && (target.kind !== 'machine' || target.machineId !== source.machineId)) {
                return { ok: false as const, errorCode: 'target_mismatch', error: 'target_mismatch' };
              }
              const invocation = readExternalActionRequesterInvocation({ ...context,
                surface: 'mcp', authority: context?.authority ?? 'account_automation' });
              if (!invocation) return { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
              // Home admits the original requester before the source daemon
              // creates Ask; approval and Move's worker children retain that root.
              return await dispatchOriginalAccountAction({ actionId: sourceWrite.actionId, input: sourceWrite.input,
                requestId: context?.actionRequestId ?? randomUUID(), target: { kind: 'machine', machineId: source.machineId },
                credentials: params.credentials, serverHttpBaseUrl,
                  ...(serverIdentityId ? { serverIdentityId } : {}), invocation, authority: invocation.authority,
                  ...(context?.signal ? { signal: context.signal } : {}) });
              }
            }
            const builtInSpec = builtInActionId.success ? getActionSpec(builtInActionId.data) : null;
            const placement = builtInSpec ? resolveOriginalAccountActionPlacement(builtInSpec, input, {
              actionCaller: context?.actionCaller, surface: toolSurface,
            }) : null;
            if (placement && !placement.ok) return placement;
            const executionPlacement = placement?.placement ?? null;
            // A linked Session's source daemon owns the Agent source-key resolver. A read that names only the Machine goes to that Machine.
            const linkedSourceSession = builtInActionId.success && builtInSpec?.originalExecution?.sessionReceiver === 'linked_source_machine'
              && (executionPlacement !== 'machine' || context?.externalActionTarget?.kind === 'session'
                || readExternalActionSessionSelectionV1(builtInActionId.data, readRecord(input)).kind !== 'none');
            const workflowActionId = WorkflowActionIdV1Schema.safeParse(actionId);
            const repositoryWorkflow = workflowActionId.success && workflowActionAddressesRepositoryV1(workflowActionId.data, input);
            const controlControllerTarget = await resolveManagedControlControllerTarget({ actionId, rawInput: input,
              credentials: params.credentials, serverHttpBaseUrl, ...(context?.signal ? { signal: context.signal } : {}) });
            const sessionId = readCliActionBoundSessionId(context?.defaultSessionId ?? '');
            let requestedTarget: ExternalActionTargetV1 | undefined = context?.externalActionTarget ?? controlControllerTarget ?? undefined;
            if ((actionId === 'workflow.run.start' || actionId === 'machines.command.run' || repositoryWorkflow) && sessionId
              && !(requestedTarget?.kind === 'machine' && requestedTarget.project)) {
              // Focus supplies placement only; it never authenticates the MCP
              // caller as this Session or grants present-user authority.
              const focusedTarget = await resolveCliActionCallerWorkflowTarget({
                context: { ...context, defaultSessionId: sessionId }, credentials: params.credentials,
                boundSessionId: sessionId, ...(requestedTarget ? { target: requestedTarget } : {}),
                resolveTransportForSession: (idOrPrefix, signal) => runWithServerHttpBaseUrl(serverHttpBaseUrl, async () =>
                  resolveSessionTransportContext({ reason: 'session-action', credentials: params.credentials, idOrPrefix,
                    serverFeaturesSnapshot: await resolveServerFeaturesSnapshot(), ...(signal ? { signal } : {}) })),
              });
              if (!focusedTarget) {
                const errorCode = actionId === 'machines.command.run' ? 'command_target_required' : 'target_unavailable';
                return { ok: false as const, errorCode, error: errorCode };
              }
              requestedTarget = focusedTarget;
            }
            if (!builtInActionId.success || !builtInSpec || (
              executionPlacement !== 'client'
              && !linkedSourceSession
              && !(hasDeclaredActionDaemonIngress(builtInSpec, 'cli')
                && (!workflowActionId.success || executionPlacement !== 'account')
                && (daemonControlTarget !== null || builtInSpec.originalExecution?.accountRoot !== 'allowed'))
              && !requiresManagedMachineDaemonIngress(builtInActionId.data, executionPlacement, controlControllerTarget)
              && !REGISTRY_ACTION_ID_SET.has(builtInActionId.data)
            )) {
              return await pluginExecutor.execute(actionId, input, {
                ...context,
                authority: context?.authority ?? 'account_automation',
                actionRequestId: context?.actionRequestId ?? randomUUID(),
                ...(actionId === 'machines.command.run' && requestedTarget
                  ? { externalActionTarget: requestedTarget } : {}),
              });
            }
            // The local MCP Session scope ends at the daemon relay.
            const scopeRefusal = resolveVoiceConversationListSessionScopeFailure(actionId, input, startupSessionAddress
              ? { sessionListAccess: 'current_session', defaultSessionId: startupSessionAddress.sessionId } : context);
            if (scopeRefusal) return scopeRefusal;
            // Delegate before local admission: this exact Home's daemon owns
            // client delivery and the admitted plugin registry occurrence.
            if (daemonControlTarget === null) return daemonRelayUnavailable(actionId, 'target_absent');
            const admittedActionId = SignedRootActionIdSchema.safeParse(actionId);
            if (!admittedActionId.success) return { ok: false as const, errorCode: 'unsupported_action', error: 'unsupported_action' };
            const reconciliation = reconcileExternalActionTarget({
              actionId: admittedActionId.data,
              rawInput: input,
              target: requestedTarget ?? (params.machineId ? { kind: 'machine', machineId: params.machineId } : undefined),
              currentMachineId: params.machineId ?? '',
              ...(linkedSourceSession && sessionId && !requestedTarget ? { selectedSessionId: sessionId } : {}),
              context: { actionCaller: context?.actionCaller, surface: toolSurface },
            });
            if (reconciliation.kind === 'rejected') return reconciliation.execution;
            // The same ingress owner selects explicit parsed Session targets.
            // A primary-target clear addresses the client, not the old cursor.
            const target = executionPlacement !== 'client' || reconciliation.target?.kind === 'session'
              || context?.externalActionTarget || actionId === 'session.target.primary.set' || !sessionId
              ? reconciliation.target : { kind: 'session' as const, sessionId };
            const result = await requestDaemonSignedRootActionExecution({
              actionId: admittedActionId.data,
              input,
              surface: 'mcp',
              ...(target ? { target } : {}),
              ...(context?.actionRequestId ? { actionRequestId: context.actionRequestId } : {}),
            }, {
              ...(daemonControlTarget ? { target: daemonControlTarget } : {}),
              ...(context?.signal ? { signal: context.signal } : {}),
              onApprovalRequested: relaySignedRootApproval(context?.operationOwnerUpdate),
            });
            if (actionId === 'session.target.primary.set' && result.ok) {
              const cursor = result.result;
              // This cursor is caller context only. Observe the canonical UI
              // target owner's accepted result; never execute its mutation here.
              if (cursor && typeof cursor === 'object' && !Array.isArray(cursor)
                && 'ok' in cursor && cursor.ok === true && 'status' in cursor && cursor.status === 'ok'
                && 'sessionId' in cursor && 'serverId' in cursor) {
                if (cursor.sessionId === null && cursor.serverId === null) defaultSessionAddress = null;
                else if (typeof cursor.serverId === 'string' && await isServerProfileHomeIdentity(serverId, cursor.serverId)
                  && typeof cursor.sessionId === 'string' && cursor.sessionId.trim()) {
                  defaultSessionAddress = { serverId, sessionId: cursor.sessionId.trim() };
                }
              }
            }
            return !result.ok && result.errorCode === 'daemon_unavailable'
              ? daemonRelayUnavailable(actionId, 'request_failed') : result;
          },
        };
      })();
  const accountId = readAccountIdFromToken(params.credentials.token);
  const observation = accountId ? acquireRequesterAccountEncryptionCurrentness({
    accountId,
    token: params.credentials.token,
    serverBaseUrl: serverHttpBaseUrl,
  }) : null;
  const settingsLifetime = new AbortController();
  const shouldCommit = () => !settingsLifetime.signal.aborted;
  observation?.subscribeAccountSettings(event => {
    if (event.kind === 'disconnected') return;
    const update = event.kind === 'settings' ? accountSettingsV2Answer.safeParse(event.update) : null;
    void runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
      if (update?.success) {
        await applyAccountSettingsV2Update({ credentials: params.credentials, update: update.data, shouldCommit });
      } else {
        await refreshActiveAccountSettingsFromServer({
          credentials: params.credentials,
          minSettingsVersion: event.kind === 'hint' ? normalizeAccountSettingsVersionHint(event.version) : null,
          signal: settingsLifetime.signal,
          shouldCommit,
        });
      }
    }).catch(() => {
      if (shouldCommit()) logger.warnLocalFile('[happierMCP] Account settings update failed');
    });
  });

  return assembleExternalMcpServer({
    credentials: params.credentials,
    machineId: params.machineId,
    defaultSessionWorkspace: params.defaultSessionWorkspace,
    pluginToolCatalog,
    serverFeaturesSnapshot: params.serverFeaturesSnapshot,
    actionsSettingsProvider,
    usesApiToken: false,
    executor,
    getDefaultSessionAddress: () => defaultSessionAddress,
    reviewCommentSessionId: startupSessionAddress?.sessionId,
    resolveReviewCommentActor,
    onClose: async () => {
      settingsLifetime.abort();
      await observation?.dispose();
    },
  });
}

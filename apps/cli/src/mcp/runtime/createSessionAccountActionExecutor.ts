import { readTurnSourceInput } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';
import { deriveActionRequestPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { projectSessionMessageTurnFailureV1, SessionInputSourceSessionV1Schema,
  type SessionInputSourceSessionV1, type SessionMessageSendResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { SessionTurnPublicationRejectedError } from '@happier-dev/agent-session-host/sessionTurnPublication';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { SESSION_PLAN_OFFER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionTargetUnavailable as sessionActionTargetUnavailable } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createHash, randomUUID } from 'node:crypto';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { ACTION_ID_FAMILIES_V1, ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, isPluginDevLoopActionIdV1, isSessionListActionId, isSessionUsageLimitDaemonControlActionIdV1, SECRET_REQUEST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_WAKE_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { getActionSpec, SessionSendMessageInputSchema } from '@happier-dev/protocol/actions/actionSpecs';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { BrowserAutomationActionRequestV1Schema, BrowserAutomationSecretFillRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { resolveOriginalAccountActionPlacement } from '@/api/externalActionExecutionAuthorization';
import { isHostExternalSessionActionId } from '@happier-dev/protocol/actions/executor/actionFamilies';
import { isSessionActionRpcMethodV1 } from '@happier-dev/protocol/socketRpc';
import { WaitActionInputV1Schema } from '@happier-dev/protocol/actions/specs/wait';
import { projectUnsupportedWaitObservationV1 } from '@happier-dev/protocol/actions/executor/waitAction';
import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { isSessionFieldLeftToOwnProcessV1, isSessionStateFieldActionId, type SessionStateFieldActionId } from '@happier-dev/protocol/actions/sessionStateFieldActions';
import { isDiscussionActionIdV1 } from '@happier-dev/protocol/discussions/actionIds';
import { isActionRefusedWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import { configuration } from '@/configuration';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { dispatchAgentRuntimeDaemonServiceRequestForCurrentRunner,
  isCurrentRunnerAgentRuntimeDaemonServiceAuthorityTransition } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { NATIVE_AGENT_SESSION_EFFECT_OUTCOME_UNKNOWN_CODE } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { WorkflowProjectTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { requiresExplicitScmMachineTarget } from '@happier-dev/protocol/actions/actionSpecs';
import { readContributedActionExecutionPlacement } from '@/session/actions/readContributedActionExecutionPlacement';
import { readActionSessionTargetField } from '@happier-dev/protocol/actions/executor/sessionTargets';
import { normalizeSessionTargetV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { CurrentProcessPluginActionExecutionAttempt, OccurrenceBoundActionExecutorContext } from '@/session/actions/createDaemonPluginActionExecutor';
import { isSessionToolsBootstrapAction } from '@/agent/tools/happierTools/actionToolCatalog';
import { SKILL_READ_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionIdsV1';

type ActionExecutor = Readonly<{
  execute(actionId: ActionId, input: unknown, context?: OccurrenceBoundActionExecutorContext): Promise<ActionExecuteResult>;
}>;

export { sessionActionTargetUnavailable };

const uncertain = (): ActionExecuteResult => ({ ok: false, errorCode: 'outcome_uncertain', error: 'outcome_uncertain' });

// These readers use the bound host's live Session RPC/catalog, including in a
// daemonless host. Reading another Session still needs credentialed transport.
const BOUND_SESSION_RPC_READS: ReadonlySet<ActionId> = new Set([
  'session.work_state.get', 'session.goal.get',
  'session.vendor_plugin_catalog.list', 'session.skill_catalog.list',
]);

// The Session MCP composition supplies these ports from its bound runtime.
// Memory retains the Session corpus, Runs retain the live host, and contributed
// Actions without a daemon-bound placement retain their local catalog owner.
const BOUND_HOST_MACHINE_ACTIONS: ReadonlySet<ActionId> = new Set([
  ...ACTION_ID_FAMILIES_V1.memory,
  ...ACTION_ID_FAMILIES_V1.execution_run_control,
  'action.invoke',
]);

/** Account credentials stay in the daemon; identity comes from its existing Session capability. */
export function createSessionAccountActionExecutor(params: Readonly<{
  base: ActionExecutor;
  client: HappyMcpSessionClient;
  /** Local Account ports do not replace the Session's daemon admission. */
  hasAccountAuthority?: boolean;
  /** The source host's own Home sign-in can read an already admitted Ask. */
  replyCredentials?: StoredCredentials;
  /** Actions served by the host's admitted Session reader. */
  sessionReader?: 'list' | 'list_and_targets';
  executeInCurrentProcess?(actionId: ActionId, input: unknown, context?: ActionExecutorContext): Promise<CurrentProcessPluginActionExecutionAttempt>;
  /** Saves a field of this Session with the Session's own key, after the daemon admitted the Action. */
  writeOwnSessionField?(actionId: SessionStateFieldActionId, input: unknown, context?: ActionExecutorContext): Promise<ActionExecuteResult>;
}>): ActionExecutor {
  const execute = async (actionId: ActionId, input: unknown, context?: OccurrenceBoundActionExecutorContext,
    routingDescriptorRead = false): Promise<ActionExecuteResult> => {
      const voiceRun = params.client.getRunActionInvocation?.()?.surface === 'voice';
      const local = voiceRun ? undefined : await params.executeInCurrentProcess?.(actionId, input, context);
      if (local?.matched) return local.result;
      const path = sessionProcessEnvironment()[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY];
      const useDaemonDescriptor = Boolean(path && (actionId === 'action.spec.search'
        || actionId === 'action.spec.get' && input
          && typeof input === 'object' && 'id' in input && parseQualifiedPluginActionId(input.id)));
      // Search and qualified descriptors share the daemon's requester Account
      // catalog. Daemonless hosts retain their own catalog; Voice uses its App route.
      if (!voiceRun && !routingDescriptorRead && !useDaemonDescriptor
        && (actionId === 'action.spec.search' || actionId === 'action.spec.get')) {
        return await params.base.execute(actionId, input, context);
      }
      // Around combines the runner's admitted Home reader with its live Run host.
      if (!voiceRun && actionId === 'session.list' && 'around' in readRecord(input)
        && (params.sessionReader || params.hasAccountAuthority)) {
        return await params.base.execute(actionId, input, context);
      }
      // The bound runtime owns reads of its admitted Session corpus.
      if (!voiceRun && context?.sessionListAccess === 'current_session' && params.sessionReader
        && (isSessionListActionId(actionId) || (params.sessionReader === 'list_and_targets' && actionId === 'session.targets.resolve'))) {
        return await params.base.execute(actionId, input, context);
      }
      // Contributed ids remain with the existing plugin catalog/execution owner.
      const builtIn = ActionIdSchema.safeParse(actionId);
      const spec = builtIn.success ? getActionSpec(builtIn.data) : null;
      if (!voiceRun && requiresExplicitScmMachineTarget(actionId)) return await params.base.execute(actionId, input, context);
      const placement = spec ? resolveOriginalAccountActionPlacement(spec, input, {
        actionCaller: context?.actionCaller, surface: context?.surface ?? 'agent',
      }) : null;
      if (placement && !placement.ok) return placement;
      const executionPlacement = placement?.placement ?? null;
      // An already-formed invocation can go directly to the bound daemon. Its
      // placement read shares admission with execution. A named tool may still
      // need its definition here to bind the host's tool arguments.
      let daemonContributedAction = !voiceRun && Boolean(path) && actionId === ACTION_INVOKE_ACTION_ID_V1;
      const qualifiedAction = path && !builtIn.success ? parseQualifiedPluginActionId(actionId) : null;
      const needsContributedPlacement = actionId === ACTION_INVOKE_ACTION_ID_V1
        ? !daemonContributedAction && !params.hasAccountAuthority : qualifiedAction !== null;
      if (!voiceRun && needsContributedPlacement) {
        let invocation = qualifiedAction ? { action: qualifiedAction, input,
          ...(context?.expectedContributorOccurrenceId
            ? { expectedContributorOccurrenceId: context.expectedContributorOccurrenceId } : {}),
        } : input;
        // The existing Session capability exposes the daemon's exact descriptor.
        // The receiving Action owner applies Home admission when executing it.
        const actual = await readContributedActionExecutionPlacement(invocation,
          request => execute('action.spec.get', request, context, true));
        if (!actual) return await params.base.execute(actionId, input, context);
        if (!actual.ok) return actual.failure;
        if (qualifiedAction && context?.prepareContributedToolInput) {
          const { prepareContributedToolInput, ...boundContext } = context;
          const prepared = prepareContributedToolInput(actual.definition);
          if (!prepared.ok) return prepared;
          input = prepared.input;
          invocation = { action: qualifiedAction, input,
            ...(boundContext.expectedContributorOccurrenceId
              ? { expectedContributorOccurrenceId: boundContext.expectedContributorOccurrenceId } : {}) };
          context = boundContext;
        }
        // The daemon delivers a client Action to the person's App and decides with
        // this turn's admitted requester. Only the Session's own channel carries it.
        daemonContributedAction = actual.placement === 'account' || actual.placement === 'machine'
          || (actual.placement === 'client' && Boolean(path));
        if (daemonContributedAction) {
          actionId = 'action.invoke';
          input = invocation;
        }
      }
      const requestedSessionId = input && typeof input === 'object' && 'sessionId' in input
        && typeof input.sessionId === 'string' ? input.sessionId.trim() : params.client.sessionId;
      // A delivered skill belongs to the current native Session or Run plan.
      // A protected attached Run's reader carries its host-selected item to
      // the daemon. The regular reader holds the Account operation in-process.
      if (actionId === SKILL_READ_ACTION_ID_V1 && requestedSessionId === params.client.sessionId
        && (params.client.readAdmittedSkill || (!voiceRun && params.hasAccountAuthority && params.client.getCurrentSessionSkillItems))) {
        return await params.base.execute(actionId, input, context);
      }
      let needsSessionTargetTransport = false;
      if ((!params.hasAccountAuthority || path) && spec?.sessionTarget && input && typeof input === 'object' && !Array.isArray(input)) {
        const operand = readActionSessionTargetField(input as Readonly<Record<string, unknown>>, spec.sessionTarget.field);
        // The local Send needs Account credentials. Without them, input to the
        // bound Session, named or omitted, takes the daemon's requester admission.
        const boundSendNeedsDaemon = !params.hasAccountAuthority && actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1;
        if (operand === undefined) {
          needsSessionTargetTransport = boundSendNeedsDaemon;
        } else {
          try {
            // A daemon-bound runner's input bridge is scoped to its own Session,
            // even when that runner also holds Account credentials.
            // Selector expansion and other Sessions retain credentialed admission.
            needsSessionTargetTransport = normalizeSessionTargetV1(operand) !== params.client.sessionId || boundSendNeedsDaemon;
          } catch { /* The canonical Action validator reports malformed operands. */ }
        }
        // A Run without a local Machine port sends through its occurrence-bound daemon admission.
        needsSessionTargetTransport ||= actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
          && context?.runtimeRunOccurrenceId !== undefined
          && !params.client.getMachineAdmissionTransport?.();
      }
      // The bound host owns its Board key, wake schedules and admitted MCP profile.
      // Other Session readers use the credentialed owner, including reads of children.
      const boundRead = requestedSessionId === params.client.sessionId
        && (BOUND_SESSION_RPC_READS.has(actionId)
          || ACTION_ID_FAMILIES_V1.session_board.some(id => id === actionId)
          || ACTION_ID_FAMILIES_V1.subagent_registry.some(id => id === actionId)
          || ACTION_ID_FAMILIES_V1.session_permissions.some(id => id === actionId)
          || SESSION_WAKE_ACTION_IDS_V1.some(id => id === actionId)
          || isSessionToolsBootstrapAction(actionId));
      const sessionRead = executionPlacement === 'session' && !boundRead && spec?.sideEffectClass === 'read';
      // These effects use the daemon's Session transport or live Session custody.
      // The credentialed executor retains current-Session scope and approval policy.
      const daemonExternalSessionAction = builtIn.success && isHostExternalSessionActionId(builtIn.data)
        && (context?.surface === 'mcp' ? spec?.surfaces.mcp : spec?.surfaces.agent);
      const daemonSessionEffect = executionPlacement === 'session'
        && (actionId === 'session.stop' || actionId === 'session.archive' || actionId === 'session.unarchive'
          || actionId === 'session.fork' || actionId === 'session.open' || actionId === SECRET_REQUEST_ACTION_ID_V1
          || daemonExternalSessionAction || isSessionUsageLimitDaemonControlActionIdV1(actionId));
      // Direct and dependent native inventories need the daemon's Machine
      // transport and launch environment, not the restricted runner's process.
      const nativeInventoryRead = !params.hasAccountAuthority
        && (actionId === 'action.options.resolve' || actionId === 'agents.backends.list'
          || actionId === 'agents.models.list' || actionId === 'agents.config_options.list'
          || actionId === 'agents.session_modes.list');
      // Machine placement requires the daemon's credentialed exact-target owner.
      // Account credentials in the Session host do not supply an admitted
      // Machine role. Use its existing daemon issuer for canonical placement.
      const machineAction = executionPlacement === 'machine'
        && !BOUND_HOST_MACHINE_ACTIONS.has(actionId);
      // Origin-required RPCs use the existing source-daemon custody channel,
      // including cross-Session question answers. Own questions stay with the
      // bound request store and its same canonical host-witness origin.
      const sessionOriginRpc = spec && isSessionActionRpcMethodV1(spec.bindings?.rpcMethod ?? actionId)
        && !((actionId === 'session.needs_you.raise' || actionId === SESSION_PLAN_OFFER_ACTION_ID_V1)
          && requestedSessionId === params.client.sessionId);
      if (!voiceRun && !daemonContributedAction && !useDaemonDescriptor && (!builtIn.success || (executionPlacement !== 'account'
        && executionPlacement !== 'client'
        && !sessionRead && !daemonSessionEffect && !nativeInventoryRead && !machineAction && !sessionOriginRpc && !needsSessionTargetTransport
        && builtIn.data !== 'session.spawn_new'
        // Admission inspects the executing Machine's workspace and plugin
        // runtime before sealing Account storage; a Session runner has neither.
        && builtIn.data !== 'workflow.run.start'
        // SCM uses the target daemon's admitted backends. Restricted runners
        // reach the credentialed shared adapter through this existing capability.
        && !(builtIn.data.startsWith('scm.') && !params.hasAccountAuthority)
        // Machine plugin policy and lifecycle belong to the daemon's canonical
        // plugin-change owner, never to the restricted Session runner.
        && !(isPluginDevLoopActionIdV1(builtIn.data) && executionPlacement === 'machine')))) {
        return await params.base.execute(actionId, input, context);
      }
      // This daemon Action channel returns one result, not a passive snapshot
      // feed. Never drop the sink and turn watch into a blocking condition wait.
      if (!voiceRun && actionId === 'wait' && context?.onWaitSnapshot) {
        const request = WaitActionInputV1Schema.safeParse(input);
        if (!request.success) return { ok: false, errorCode: 'invalid_action_input', error: 'invalid_action_input' };
        const target = request.data.target;
        // The live host already owns its Session/Run observation transport.
        // Keep that passive sink in-process; the one-result daemon Action
        // channel cannot carry it. Other targets retain their refusal below.
        if ((target.kind === 'session' || target.kind === 'execution_run')
          && target.sessionId === params.client.sessionId
          && await isServerProfileHomeIdentity(params.client.getServerBinding().serverId, target.serverId)) {
          return await params.base.execute(actionId, input, context);
        }
        return { ok: true, result: projectUnsupportedWaitObservationV1(request.data, context.signal) };
      }
      const hostWitness = params.client.getActiveTurnAdmissionWitness?.();
      const signals = [context?.signal, params.client.getRuntimeLifetimeSignal?.(), hostWitness?.signal]
        .filter((signal): signal is AbortSignal => signal != null);
      const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
      if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      if (!path) return sessionActionTargetUnavailable('authority_path_absent');
      if (!hostWitness) return sessionActionTargetUnavailable('turn_witness_absent');
      const binding = params.client.getSessionActionConfirmationBinding?.();
      const executionRun = binding?.run;
      if (binding && executionRun) {
        if (binding.turnId !== hostWitness.turnId) return sessionActionTargetUnavailable('execution_run_turn_mismatch');
        if (!binding.isCurrent()) return sessionActionTargetUnavailable('execution_run_not_current');
      }
      const location = actionId.startsWith('scm.') ? params.client.getCurrentSessionLocation?.() : null;
      const scmWorkspace = actionId.startsWith('scm.')
        ? WorkflowProjectTargetV1Schema.safeParse({ machineId: location?.machineId, directory: location?.path }) : null;
      if (scmWorkspace && !scmWorkspace.success) return sessionActionTargetUnavailable('scm_workspace_invalid');
      let witness;
      try { witness = projectAgentRuntimeDaemonServiceTurnWitnessV1(hostWitness); }
      catch { return sessionActionTargetUnavailable('turn_witness_projection_invalid'); }
      // A spawn retry belongs to the admitted parent and public creation key,
      // independently of the MCP connection, tool call, turn or runner lifetime.
      // Hash the tuple because creation keys have no private-envelope id bound.
      const creationKey = actionId === 'session.spawn_new'
        ? SessionCreationKeyV1Schema.safeParse(input && typeof input === 'object' && 'creationKey' in input
          ? input.creationKey : undefined)
        : null;
      const toolCallId = context?.approvalOrigin?.kind === 'transcript_tool_call'
        ? context.approvalOrigin.toolCallId : undefined;
      const browserRequest = !toolCallId && ACTION_ID_FAMILIES_V1.browser_automation.some(id => id === actionId)
        ? BrowserAutomationActionRequestV1Schema.safeParse(input)
        : null;
      const verification = hostWitness.causalPermissionAuthority?.reviewVerification;
      const reviewId = verification?.tryIt && 'reviewId' in verification ? verification.reviewId : undefined;
      const privateFill = actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 && reviewId
        ? BrowserAutomationSecretFillRequestV1Schema.safeParse(input).data : undefined;
      // The existing Artifact owner binds the original operands and rejoins an
      // identical Ask. A changed purpose or submit choice cannot replace it.
      const privateFillRequestId = privateFill && createHash('sha256').update(JSON.stringify([
        actionId, params.client.sessionId, reviewId, privateFill.machineId, privateFill.browserSessionId, privateFill.viewId,
        privateFill.tabId, privateFill.frameId, privateFill.documentId, privateFill.navigationGeneration, privateFill.field.fieldId,
      ])).digest('hex');
      // The Agent's Browser request can be repeated across MCP connections and
      // turns. The admitted Session and Run occurrence own that request.
      const requestId = creationKey?.success
        ? createHash('sha256').update(JSON.stringify(['session.spawn_new', params.client.sessionId, creationKey.data])).digest('hex')
        : browserRequest?.success
          ? createHash('sha256').update(JSON.stringify([actionId, params.client.sessionId,
            executionRun?.runId, executionRun?.occurrenceId, browserRequest.data.automationRequestId,
            computeActionInputApprovalDigestV1(actionId, browserRequest.data)])).digest('hex')
          : privateFillRequestId ?? context?.actionRequestId ?? randomUUID();
      if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
        const publication = params.client.readTurnStartPublication?.(hostWitness.turnId);
        if (publication) {
          try {
            await raceWithAbort(publication, signal);
            if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
          } catch (error) {
            if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            if (error instanceof SessionTurnPublicationRejectedError) {
              return { ok: false, errorCode: error.failureCause.code, error: error.message, details: error.failureCause };
            }
            return { ok: false, errorCode: 'session_input_source_authority_mismatch', error: 'session_input_source_authority_mismatch' };
          }
        }
      }
      const authority = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
        path, sessionId: params.client.sessionId };
      const send = !executionRun && actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
        ? SessionSendMessageInputSchema.safeParse(input) : undefined;
      const recoverLostReply = async (): Promise<ActionExecuteResult> => {
        if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        const credentials = params.replyCredentials;
        const request = send?.success && send.data;
        const publishObservation = params.client.mutateSessionMessageReply?.bind(params.client);
        if (!credentials || !publishObservation || params.client.hasOwnerMetadataAuthority?.() !== true || !request
          || !('reply' in request) || request.reply !== 'wait' || !('sessionId' in request)
          || typeof request.sessionId !== 'string' || request.recipient || request.sessionSelection
          || request.idempotencyKey || request.source || witness.discussionAddressing || voiceRun) return uncertain();
        const { serverId, serverUrl } = params.client.getServerBinding();
        const target = SessionIdSchema.safeParse(request.sessionId);
        if (!target.success) return uncertain();
        const sessionId = target.data;
        const attribution = witness.actionRequestAttributionV1;
        if (attribution && (!attribution.requester || attribution.requester.accountId !== readAccountIdFromToken(credentials.token)
          || !await isServerProfileHomeIdentity(serverId, attribution.requester.serverId))) return uncertain();

        const source = SessionInputSourceSessionV1Schema.safeParse({ sourceSessionId: params.client.sessionId,
          sourceTurnId: witness.turnId, ...readTurnSourceInput(witness), via: 'action' });
        if (!source.success) return uncertain();
        const localId = deriveActionRequestPendingLocalId(requestId);
        if (request.localId !== undefined && request.localId !== localId) return uncertain();
        try {
          const result = await runWithServerHttpBaseUrl({ serverId, serverApiUrl: serverUrl }, () => readAdmittedReply({
            credentials, serverId, sessionId, localId, source: source.data,
            alreadySettledOnly: request.timeoutSeconds !== undefined, signal,
            publishObservation,
          }));
          if (result) return { ok: true, result };
        } catch { /* An unreadable reply cannot resolve an ambiguous Action. */ }
        return signal?.aborted ? { ok: false, errorCode: 'cancelled', error: 'cancelled' } : uncertain();
      };
      let stopRequest: Promise<unknown> | undefined;
      const waitsForReply = send?.success && 'reply' in send.data && send.data.reply === 'wait';
      // The daemon can't open another person's Session to settle the reply, so their own process does.
      const settleReply = waitsForReply && params.client.hasOwnerMetadataAuthority?.() === false
        ? params.client.mutateSessionMessageReply?.bind(params.client) : undefined;
      const releaseReplyWait = waitsForReply
        ? params.client.observeSessionReplyWait?.(witness.turnId, () => {
          stopRequest ??= dispatchAgentRuntimeDaemonServiceRequestForCurrentRunner({
            authority,
            createRequest: token => ({ v: 1, context: { token, sessionId: params.client.sessionId },
              operation: { kind: SESSION_RPC_METHODS.SESSION_MESSAGE_REPLY_OBSERVE_V1, operation: 'stop',
                requestId, turnId: witness.turnId },
            }),
          }).catch(() => undefined); // An older daemon can refuse the new operation.
        }) : undefined;
      const actionLifetime = releaseReplyWait && signal ? new AbortController() : undefined;
      const abortAction = () => {
        if (stopRequest) void stopRequest.then(() => actionLifetime?.abort(signal?.reason));
        else actionLifetime?.abort(signal?.reason);
      };
      if (actionLifetime) signal?.addEventListener('abort', abortAction, { once: true });
      const actionSignal = actionLifetime?.signal ?? signal;
      try {
        const response = await dispatchAgentRuntimeDaemonServiceRequestForCurrentRunner({
          authority,
          // The Action owns its lifetime; waiting for its user approval has no subordinate deadline.
          timeoutMs: null,
          ...(actionSignal ? { signal: actionSignal } : {}),
          createRequest: (capability) => ({ v: 1,
            context: { token: capability, sessionId: params.client.sessionId },
            operation: { kind: 'action.execute', requestId, actionId, input, witness,
              ...(context?.agentStartWorkCapacityV1 ? { workCapacityV1: context.agentStartWorkCapacityV1 } : {}),
              ...(scmWorkspace?.success ? { scmWorkspace: scmWorkspace.data } : {}),
              ...(context?.reviewCommentPrincipal ? { reviewCommentPrincipal: context.reviewCommentPrincipal } : {}),
              ...(executionRun ? { executionRun: { runId: executionRun.runId, occurrenceId: executionRun.occurrenceId } } : {}),
              surface: context?.surface === 'mcp' ? 'mcp' : 'agent',
              ...(settleReply ? { observesReply: true as const } : {}),
              ...(toolCallId ? { toolCallId } : {}) },
          }),
        });
        if (!response) return sessionActionTargetUnavailable('runner_authority_refused');
        if (response.ok) {
          if (response.result.kind !== 'action.execution' || response.result.requestId !== requestId) return uncertain();
          const { outcome, replyObservation } = response.result;
          if (settleReply && replyObservation) {
            const { requestSessionId, requestLocalId, operation } = replyObservation;
            const settled = await settleReply({ requestSessionId, requestLocalId, operation: { kind: operation } }, signal ? { signal } : {})
              .catch(() => ({ ok: false as const, error: signal?.aborted ? 'cancelled' : 'session_reply_unavailable' }));
            // Without the Home's confirmation the answer is not delivered; a failed release keeps the Action's own result.
            return settled.ok || operation === 'release' ? outcome : { ok: false, errorCode: settled.error, error: settled.error,
              details: { admission: { status: 'accepted', localId: requestLocalId } } };
          }
          const stateField = isSessionStateFieldActionId(actionId);
          if (isSessionStateFieldActionId(actionId) && params.writeOwnSessionField && isSessionFieldLeftToOwnProcessV1(outcome)) return await params.writeOwnSessionField(actionId, input, context);
          // Without its person's sign-in the daemon only knows what they switched off or want to be asked about.
          // The process applies its own rules to its own Session, and to the Discussions it takes part in.
          const ownToProcess = stateField ? requestedSessionId === params.client.sessionId
            : isDiscussionActionIdV1(actionId) && params.client.getSignedSession?.() !== undefined;
          if (!executionRun && ownToProcess && isActionRefusedWithoutRequesterSignInV1(outcome)) {
            const own = await params.base.execute(actionId, input, context);
            // Nobody can be asked here: the daemon's answer says what the person can do.
            return own.ok || own.errorCode !== 'approvals_not_supported' ? own : outcome;
          }
          return outcome;
        }
        return response.error.code === NATIVE_AGENT_SESSION_EFFECT_OUTCOME_UNKNOWN_CODE ? await recoverLostReply() : {
          ok: false, errorCode: response.error.code, error: response.error.message,
          ...(response.error.cause ? { details: response.error.cause } : {}),
          ...(response.error.failureCause ? { failureCause: response.error.failureCause } : {}),
        };
      } catch (error) {
        if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        if (isCurrentRunnerAgentRuntimeDaemonServiceAuthorityTransition(error)) return await recoverLostReply();
        throw error;
      } finally {
        signal?.removeEventListener('abort', abortAction);
        releaseReplyWait?.();
      }
    };
  return { execute: (actionId, input, context) => execute(actionId, input, context) };
}

/** Rejoin observation of one durable Action input after losing its daemon response. */
async function readAdmittedReply(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  sessionId: string;
  localId: string;
  source: SessionInputSourceSessionV1;
  alreadySettledOnly: boolean;
  signal?: AbortSignal;
  publishObservation: NonNullable<HappyMcpSessionClient['mutateSessionMessageReply']>;
}>): Promise<SessionMessageSendResultV1 | null> {
  const { readSessionMessageReply, mutateSessionMessageReplyObservation, projectObservedSessionMessageReplyOutcome } =
    await import('@/session/services/sessionMessageReply');
  const { credentials, sessionId, localId, signal, source } = params;
  const address = { credentials, sessionId, localId, signal };
  const original = await readSessionMessageReply(address);
  if (original.status !== 'available' || original.recipient || original.returnRecipient
    || original.awaitsPersonReview || original.sidechainId) return null;
  const { progress } = original;
  const route = progress.sourceSession;
  if (!route || route.sourceSessionId !== source.sourceSessionId || route.sourceTurnId !== source.sourceTurnId
    || route.sourceInputId !== source.sourceInputId || route.requestLocalId !== source.requestLocalId
    || route.via !== source.via || route.discussionAddressing || progress.discussion || progress.workflow || progress.humanOrigin
    || progress.mode !== 'wait' || (progress.disposition !== 'observing' && progress.disposition !== 'inline')
    || (params.alreadySettledOnly && !progress.outcome)) return null;

  const { waitForSessionInputResult } = await import('@/session/services/sendSessionMessage');
  const observed = await waitForSessionInputResult({ credentials, serverId: params.serverId, idOrPrefix: sessionId, localId,
    signal, observeReply: true, observeThroughHomeReplyWait: true,
    // Preserve a bounded caller's original budget. A settled reply needs only a snapshot.
    observation: progress.outcome ? { kind: 'snapshot', atMs: Date.now() } : { kind: 'no_deadline' } });
  if (!observed.ok || observed.sessionId !== sessionId) return null;
  const outcome = projectObservedSessionMessageReplyOutcome(observed);
  if (!outcome) return null;
  const consumed = await mutateSessionMessageReplyObservation({ ...address, operation: 'inline',
    sourceSession: { mutateSessionMessageReply: params.publishObservation } });
  if (!consumed.ok) return null;
  if (outcome.kind === 'failed') return projectSessionMessageTurnFailureV1(outcome, localId);
  return { status: 'replied', localId, outcome,
    ...(observed.inputMessageRef ? { inputMessageRef: observed.inputMessageRef } : {}) };
}

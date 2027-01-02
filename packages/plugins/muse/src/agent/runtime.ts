import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { canonicalAbsolutePathsEqual } from '@happier-dev/plugin-sdk/fs';
import { classifyJsonRpcSubmissionFailure, readJsonRpcApplicationRejection } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import type { AgentExecutionRunConversationSendOptionsV1, AgentPermissionIntent, AgentRuntime, AgentSessionCatalogControl, AgentSessionConfigurationUpdate, AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext,
  AgentSessionHostServices, AgentSessionCompactResult, AgentSessionCancelResult, AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1, AgentExecutionRunConversationRuntimeV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentInputImageUnavailableError, AgentRuntimeJsonValueSchema, readDistinctNativeForkChildSessionId, STEER_REQUIRES_OWN_TURN } from '@happier-dev/plugin-sdk/agents/runtime';
import { ACTIVITY_SESSION_SYSTEM_RECORD_KINDS, SESSION_SYSTEM_RECORD_ACTIVITY_NAMESPACE,
  buildWorkflowRunSystemRecordLocalId, createWorkflowActivityPublisher, SessionWorkflowRunSnapshotV1Schema,
  type SessionWorkflowRunSnapshotV1 } from '@happier-dev/plugin-sdk/sessions/work-state';
import { createMuseCatalog, type MuseCatalog } from './catalog.js';
import { MUSE_AGENT } from './definition.js';
import { createMuseEventProjection, readMuseRecord } from './events.js';
import { isMuseMspSessionNotFound, isMuseMspSteerTurnEnded, openMuseMsp, readMuseMspErrorKind, type MuseMsp } from './msp.js';
import { createMuseInteractions } from './interactions.js';
import { createMuseManagedHooks } from './managedHooks.js';
import { museNativeSkillCatalogItem, readMuseNativeSkills, resolveMuseTurnInput } from './inputs.js';
import { describeOpenedMuseTranscriptSource, readMuseHistoryItems, replayMusePagedHistory } from './externalSessions.js';
import { reconcileMuseHistoryNotification } from './historyRecovery.js';
import { recordMuseUsageObservation } from './accountUsage.js';
import { readMuseUsageRefreshFailure } from '../connectedAccounts/observations.js';
import { META_API_KEY_ENV_KEY } from '../connectedAccounts/declarations.js';

// Muse 1.4.14 permissionProfile/list and the exported MSP ApprovalMode contract.
// Plan has no Muse behavior mode; like the host normalization it stays read-only.
const MUSE_PERMISSIONS = {
  default: { permissionProfile: ':ask-me', approvalMode: 'promptUnmatched' },
  'read-only': { permissionProfile: ':read-only', approvalMode: 'promptUnmatched' },
  plan: { permissionProfile: ':read-only', approvalMode: 'promptUnmatched' },
  'safe-yolo': { permissionProfile: ':ask-me', approvalMode: 'onRequest' },
  yolo: { permissionProfile: ':unrestricted', approvalMode: 'allowAll' },
} as const satisfies Record<NonNullable<AgentSessionConfigurationUpdate['permissionIntent']['value']>,
  { permissionProfile: string; approvalMode: string }>;



type MusePermissionConfiguration = Pick<AgentSessionConfigurationUpdate, 'permissionIntent' | 'workspaceWrites' | 'nativeSandbox'>;

function musePermissions(configuration: MusePermissionConfiguration | undefined) {
  const writes = configuration?.workspaceWrites;
  const intent = configuration?.permissionIntent.value ?? 'default';
  const selected = MUSE_PERMISSIONS[writes === 'deny' ? 'read-only'
    : writes === 'ask' && (intent === 'yolo' || intent === 'safe-yolo') ? 'default' : intent];
  return selected.permissionProfile === ':read-only' || writes === 'ask' || configuration?.nativeSandbox === undefined ? selected
    : { ...selected, permissionProfile: configuration.nativeSandbox === 'off' ? ':unrestricted' : ':ask-me' };
}

function museStartupConfigurationError(message: string) {
  return new PluginError({ code: 'agent_startup_invalid_state', retryable: false, message,
    details: { failureCause: { code: 'agent_startup_invalid_state', phase: 'client_start',
      failureReason: 'unclassified_provider_error', providerErrorMessage: message } },
  });
}

async function releaseMuseForkForConfiguration(msp: MuseMsp, sessionId: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let commandId: string | undefined;
  let resolveRelease!: () => void;
  let rejectRelease!: (error: unknown) => void;
  const released = new Promise<void>((resolve, reject) => { resolveRelease = resolve; rejectRelease = reject; });
  const observation = msp.client.onNotificationReceived(message => {
    if (message.method !== 'session/leaveCompleted') return;
    const params = readMuseRecord(message.params);
    if (params.sessionId !== sessionId || params.commandId !== commandId) return;
    if (params.outcome === 'released') resolveRelease();
    else rejectRelease(museStartupConfigurationError('Native Muse could not release the fork for MCP configuration.'));
  });
  const onAbort = () => rejectRelease(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  void msp.wait().then(() => rejectRelease(museStartupConfigurationError(
    'Native Muse ended before its fork configuration was ready.')), rejectRelease);
  try {
    await Promise.all([
      msp.command('session/leave', { sessionId }, { signal, onCommandId: id => { commandId = id; } })
        .then(result => {
          if (readMuseRecord(result).status !== 'accepted') throw museStartupConfigurationError(
            'Native Muse did not accept the fork configuration release.');
        }),
      released,
    ]);
  } finally {
    signal.removeEventListener('abort', onAbort);
    await observation.dispose();
  }
}

async function openMuseConversation<SessionId extends string | undefined>(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  sessionId: SessionId,
) {
  const sessionServices = 'executionRun' in context ? undefined : context.session.services;
  const scopeServices = 'executionRun' in context ? context.executionRun.services : context.session.services;
  const resumeId = request.kind === 'resume'
    ? 'checkpointId' in request ? request.checkpointId : request.providerSessionId : undefined;
  if (request.kind === 'fork' && !('source' in request)) throw new PluginError({ code: 'unsupported', message: 'Native Muse Run fork is unavailable on this launch path.' });
  if (request.kind === 'fork' && 'source' in request
    && !canonicalAbsolutePathsEqual(request.cwd, request.source.cwd)) {
    throw new PluginError({ code: 'unsupported', message: 'Native Muse fork requires the source workspace directory.' });
  }
  if ('startupInstructions' in request && request.startupInstructions) throw new PluginError({ code: 'agent_session_startup_instructions_unsupported', retryable: false });
  if ('modelSelection' in request && request.modelSelection?.providerConnectionId !== undefined
    && request.modelSelection.providerConnectionId !== null) {
    throw new PluginError({ code: 'unsupported', message: 'This native Muse model binding is unavailable.' });
  }
  const requestedModelId = request.configuration?.model.value
    ?? ('modelSelection' in request ? request.modelSelection?.modelId : undefined);
  if (request.skills?.items.length) {
    throw new PluginError({ code: 'unsupported', message: 'The selected native Muse skill delivery is unavailable on this launch path.' });
  }
  const selectedMcp = Object.entries(request.mcpServers ?? {});
  // MSP has no tool-filter or per-tool policy field. Preserve the host's
  // selection by refusing shapes that cannot be represented before any effect.
  if (request.configuration?.allowedTools !== undefined || request.configuration?.unlistedTools !== undefined
    || selectedMcp.some(([, server]) => server.enabledTools !== undefined)
    || Object.keys(request.mcpToolPolicy ?? {}).length) {
    throw new PluginError({ code: 'unsupported', message: 'Native Muse cannot enforce the selected tool filter or policy.' });
  }
  const permissions = musePermissions(request.configuration);
  const explicitNativeProfile = request.configuration?.permissionIntent.value != null
    || request.configuration?.workspaceWrites === 'deny' || request.configuration?.workspaceWrites === 'ask';
  const explicitPermissions = explicitNativeProfile || request.configuration?.nativeSandbox !== undefined;
  if (request.configuration?.mode.value) throw new PluginError({ code: 'unsupported', message: 'Native Muse behavior modes are unavailable.' });
  const workflowSnapshots = new Map<string, SessionWorkflowRunSnapshotV1>();
  const workflowAddress = (runId: string) => ({ owner: 'host' as const,
    namespace: SESSION_SYSTEM_RECORD_ACTIVITY_NAMESPACE, kind: ACTIVITY_SESSION_SYSTEM_RECORD_KINDS[0],
    localId: buildWorkflowRunSystemRecordLocalId({ runId }) });
  const workflowPublisher = sessionServices ? createWorkflowActivityPublisher({ backendId: MUSE_AGENT.id, agentId: MUSE_AGENT.id,
    async readCommittedRunSnapshot(runId) {
      const record = await context.services.sessions.current?.readSystemRecord({ address: workflowAddress(runId) });
      return record ? SessionWorkflowRunSnapshotV1Schema.parse(record.content) : null;
    },
    async commitRecord(snapshot) {
      const current = context.services.sessions.current;
      if (!current) throw new PluginError({ code: 'unsupported', message: 'Session workflow records are unavailable.' });
      await current.upsertSystemRecord({ address: workflowAddress(snapshot.runId), content: AgentRuntimeJsonValueSchema.parse(snapshot) });
    },
    async writeHeadlines(bundle) { await sessionServices.workflowActivity.publishHeadlines(AgentRuntimeJsonValueSchema.parse(bundle)); },
  }) : undefined;
  let activity: 'active' | 'idle' | 'unknown' = 'unknown';
  let closing = false;
  let ended = false;
  let inputBinding: ReturnType<AgentSessionHostServices['activeInput']['bind']> | undefined;
  let lastSteerAvailability: boolean | undefined;
  const readSteerTurn = (hostTurnId?: string) => closing || ended ? undefined : projection.readOwningTurn(hostTurnId);
  const canSteer = () => readSteerTurn() !== undefined;
  const publishSteerAvailability = () => {
    if (!inputBinding || !sessionServices) return;
    const steerAvailable = canSteer();
    if (steerAvailable === lastSteerAvailability) return;
    lastSteerAvailability = steerAvailable;
    try {
      sessionServices.activeInput.publishStatus({
        steerAvailable,
        steerUnavailableReason: steerAvailable ? null : 'turn_settling',
        stateUpdatedAtMs: Date.now(),
        terminalComposerDraftPresent: false,
        terminalComposerClearSupported: false,
        inFlightConfigurationApplySupported: false,
        pendingInputInterruptAndRunLocalId: null,
        pendingInputInterruptAndRunStateAt: null,
      });
    } catch {
      // Publication can retire before the native process reports its terminal event.
      context.services.logger.debug('Muse active-input status publication unavailable');
    }
  };
  const readiness = new Set<Readonly<{ resolve(): void; reject(error: unknown): void }>>();
  const retireReadiness = () => {
    const error = new PluginError({ code: 'PLUGIN_EXEC_FAILED', message: 'Native Muse input is unavailable because the runtime ended.' });
    for (const waiter of readiness) waiter.reject(error);
    readiness.clear();
  };
  let catalogSource: MuseCatalog | undefined;
  const projection = createMuseEventProjection({ sessionId,
    mcpServerNames: new Set(selectedMcp.map(([name]) => name)),
    resolveModelId: id => catalogSource?.resolveModelId(id) ?? null,
    async onHostPromptEcho(localId) {
      await sessionServices?.transcripts.markSourceFactConsumed?.({ localId, reason: 'host_prompt_echo' });
    },
    onActivity(state) {
      activity = state;
      publishSteerAvailability();
      if (state === 'idle') {
        for (const waiter of readiness) waiter.resolve();
        readiness.clear();
      }
    },
    async onChild(observation) { await sessionServices?.subagents.observe(observation); },
    async onWorkflow(snapshot) {
      workflowSnapshots.set(snapshot.runId, snapshot);
      await workflowPublisher?.publish({ snapshots: workflowSnapshots, changedRunIds: [snapshot.runId] });
    },
  });
  const end = (cause: 'processExited' | 'connectionLost' | 'protocolError') => {
    if (closing || ended) return;
    ended = true;
    publishSteerAvailability();
    retireReadiness();
    projection.publish({ kind: 'runtime-ended', cause, retryable: true });
  };
  const interactions = createMuseInteractions({ context,
    ...('executionRun' in context ? { permissions: context.executionRun.services.permissions } : {}),
    command: (method, params, options) => msp.command(method, params, options),
    readNativeChildOrigin: projection.readNativeChildOrigin,
    onError(error, params) {
      if (params) projection.presentNativeInteraction(params, { nativeInteraction: 'unavailable',
        code: error instanceof PluginError ? error.code : 'unavailable' });
    },
    onNativeQuestionSettlement(params) {
      projection.presentNativeInteraction(params, { nativeQuestionSettlement: {
        outcome: params.outcome ?? 'unknown', ...(params.answers === undefined ? {} : { answers: params.answers }),
        ...(params.clarification === undefined ? {} : { clarification: params.clarification }),
        ...(params.reason === undefined ? {} : { reason: params.reason }),
      } });
    },
  });
  let catalogSessionId: string | undefined;
  const msp: MuseMsp = await openMuseMsp({ exec: context.services.exec,
    // Muse 1.4.15 withholds selected MCP servers in an untrusted stdio host.
    // Trust is process-local; native tool approvals still use the selected profile.
    launch: { executable: { kind: 'systemTool', id: 'muse-cli' }, cwd: request.cwd, env: request.launchEnvironment?.values,
      ...(selectedMcp.length ? { args: ['--trust-workspace'] } : {}) },
    signal: context.signal, nativeLaunch: scopeServices.nativeLaunch,
    initialize: { capabilities: { experimentalApi: true,
      ...(selectedMcp.length ? { requestedCapabilities: ['sessionMcp', 'sessionMcpCallPolicy'] } : {}) } },
    onRequest: interactions.onRequest,
    async onNotification(message) {
      if (message.method === 'usage/changed' && sessionServices && sessionId) {
        await recordMuseUsageObservation({ params: message.params, accountUsage: sessionServices.accountUsage,
          sessionId, env: request.launchEnvironment?.values, signal: context.signal, logger: context.services.logger });
      }
      if (catalogSessionId) await reconcileMuseHistoryNotification(message, {
        msp, nativeSessionId: catalogSessionId, projection, context,
      });
      if (!interactions.observe(message)) {
        await projection.observe(message);
        if (message.method === 'turn/started' || message.method === 'turn/completed') publishSteerAvailability();
      }
      if (catalogSessionId) catalogSource?.observeConfiguration(message, catalogSessionId);
      if (message.method === 'session/closed' && catalogSessionId
        && readMuseRecord(message.params).sessionId === catalogSessionId) end('connectionLost');
    },
  }).catch(error => { interactions.dispose(); projection.dispose(); throw error; });
  const catalog = catalogSource = createMuseCatalog(msp.client);
  let modelsBinding: ReturnType<AgentSessionHostServices['models']['bind']> | undefined;
  void msp.wait().then(() => end('processExited'), () => end('protocolError'));
  try {
    const granted = readMuseRecord(msp.initializeResult).grantedCapabilities;
    const grantedCapabilities = Array.isArray(granted) ? granted : [];
    if (selectedMcp.length && !grantedCapabilities.includes('sessionMcp')) {
      throw new PluginError({ code: 'unsupported', message: 'Native Muse did not grant session MCP configuration.' });
    }
    const hasMcpCallPolicy = grantedCapabilities.includes('sessionMcpCallPolicy');
    const nativeMcpServers = Object.fromEntries(selectedMcp.map(([name, server]) => [name, {
      transport: 'stdio', command: server.command,
      ...(server.args === undefined ? {} : { args: [...server.args] }),
      ...(server.env === undefined ? {} : { env: { ...server.env } }),
      mode: request.mcpServersStrictMode === false ? 'optional' : 'required',
      // Only Happier's own tools wait for a person. 86400 seconds is the longest call Muse allows.
      ...(hasMcpCallPolicy && name === 'happier' ? { toolTimeoutSec: 86400 } : {}),
    }]));
    const nativeMcpConfig: Readonly<Record<string, JsonValue>> = selectedMcp.length ? { config: { mcpServers: nativeMcpServers } } : {};
    modelsBinding = sessionServices?.models.bind(catalog);
    const selectedId = request.kind === 'create' ? requestedModelId : undefined;
    let selected: ReturnType<typeof catalog.resolveModelSelection> = { status: 'nativeDefault' };
    if (selectedId) {
      await catalog.refresh({ signal: context.signal });
      selected = catalog.resolveModelSelection(selectedId);
      if (selected.status === 'unavailable') throw new PluginError({ code: 'model_selection_required', retryable: false,
        message: 'The selected Muse model is unavailable in the native catalog.' });
    }
    let opened = readMuseRecord(await (request.kind === 'fork' && 'source' in request
      ? msp.command('session/fork', { sessionId: request.source.providerSessionId,
        ...(request.source.target ? { cutPoint: request.source.target.providerCheckpoint } : {}),
        excludeItems: false }, { signal: context.signal })
      : request.kind === 'resume'
      ? msp.command('session/resume', { sessionId: resumeId!, excludeItems: false,
        // Omission retains native authority; explicit selections use the same launch mapping.
        ...(explicitNativeProfile ? { permissionProfile: permissions.permissionProfile } : {}),
        ...nativeMcpConfig }, { signal: context.signal })
      : msp.command('session/start', { workspaceRoot: request.cwd,
        ...permissions,
        ...nativeMcpConfig,
        ...(selected.status === 'selected' ? { providerId: selected.providerId, modelId: selected.modelId } : {}),
      }, { signal: context.signal })));
    let native = readMuseRecord(opened.session);
    if (typeof native.sessionId !== 'string') throw new PluginError({ code: 'PLUGIN_EXEC_PROTOCOL_ERROR', message: 'Muse did not return a native Session identity.' });
    if (request.kind === 'fork' && 'source' in request && !readDistinctNativeForkChildSessionId(native.sessionId, request.source.providerSessionId)) {
      throw new PluginError({ code: 'PLUGIN_EXEC_PROTOCOL_ERROR', message: 'Muse did not return a distinct native fork Session identity.' });
    }
    if (request.kind === 'resume' && native.sessionId !== resumeId) {
      throw new PluginError({ code: 'PLUGIN_EXEC_PROTOCOL_ERROR', message: 'Muse returned a different native Session identity during resume.' });
    }
    const nativeSessionId = native.sessionId;
    if (sessionServices && sessionId && !request.launchEnvironment?.values[META_API_KEY_ENV_KEY]) {
      // OAuth-only hosts can refresh their empty cache. A selected key overrides
      // native login and makes this mint unavailable (-32081); do not retry or poll.
      // Optional allowance data must not delay readiness or the first turn.
      void msp.client.request('usage/refresh', {}, { signal: context.signal })
        .then(params => recordMuseUsageObservation({ params, accountUsage: sessionServices.accountUsage,
          sessionId, env: request.launchEnvironment?.values, signal: context.signal, logger: context.services.logger }))
        .catch(error => {
          if (!context.signal.aborted && !closing && !ended) context.services.logger.warn('Muse initial usage refresh was unavailable', readMuseUsageRefreshFailure(error));
        });
    }
    if (request.kind === 'fork' && (selectedMcp.length || explicitNativeProfile)) {
      // Fork inherits its profile and omits MCP bindings. Both launch selections
      // use the existing construction-only release/resume path.
      await releaseMuseForkForConfiguration(msp, nativeSessionId, context.signal);
      opened = readMuseRecord(await msp.command('session/resume', {
        sessionId: nativeSessionId, excludeItems: false, ...nativeMcpConfig,
        ...(explicitNativeProfile ? { permissionProfile: permissions.permissionProfile } : {}),
      }, { signal: context.signal }));
      native = readMuseRecord(opened.session);
      if (native.sessionId !== nativeSessionId) throw new PluginError({ code: 'PLUGIN_EXEC_PROTOCOL_ERROR',
        message: 'Muse returned a different native Session identity during fork configuration.' });
    }
    const nativeProfile = readMuseRecord(native.permissionState).profileId;
    let currentProfile: string | undefined = explicitNativeProfile || request.kind === 'create'
      ? permissions.permissionProfile : typeof nativeProfile === 'string' ? nativeProfile : undefined;
    const nativeApproval = readMuseRecord(native.approvalMode).mode;
    let currentApproval: string | undefined = request.kind === 'create' ? permissions.approvalMode
      : typeof nativeApproval === 'string' ? nativeApproval : undefined;
    let currentNativeSandbox = request.configuration?.nativeSandbox;
    const applyPermissions = async (configuration: MusePermissionConfiguration,
      options?: { signal?: AbortSignal }) => {
      const hasPermissionIntent = configuration.permissionIntent.value !== null || configuration.workspaceWrites === 'deny' || configuration.workspaceWrites === 'ask';
      const nativeSandbox = configuration.nativeSandbox ?? currentNativeSandbox;
      if (!hasPermissionIntent && nativeSandbox === undefined) {
        return { status: 'applied' as const, changed: [] };
      }
      const selected = !hasPermissionIntent && currentProfile === ':read-only'
        ? MUSE_PERMISSIONS['read-only'] : musePermissions({ ...configuration, nativeSandbox });
      // A sandbox-only resume retains the approval mode returned by native Muse.
      const approvalMode = hasPermissionIntent ? selected.approvalMode : currentApproval;
      if (selected.permissionProfile === currentProfile && approvalMode === currentApproval) {
        currentNativeSandbox = nativeSandbox;
        return { status: 'applied' as const, changed: [] };
      }
      let method = 'session/setPermissionProfile';
      try {
        if (selected.permissionProfile !== currentProfile) {
          const result = readMuseRecord(await msp.command(method, {
            sessionId: nativeSessionId, profileId: selected.permissionProfile,
          }, { signal: options?.signal ?? context.signal }));
          const profileId = readMuseRecord(result.permissionState).profileId;
          const outcome = { method, sessionId: nativeSessionId, status: typeof result.status === 'string' ? result.status : null,
            applyOutcome: typeof result.applyOutcome === 'string' ? result.applyOutcome : null,
            requestedProfileId: selected.permissionProfile,
            effectiveProfileId: typeof profileId === 'string' ? profileId : null };
          context.services.logger.debug('Muse permission profile outcome', outcome);
          // Muse's open outcome vocabulary currently defines completed/noop as
          // successes. Keep any unfamiliar outcome without claiming it applied.
          if (outcome.status !== 'accepted' || (outcome.applyOutcome !== 'completed' && outcome.applyOutcome !== 'noop')
            || outcome.effectiveProfileId !== selected.permissionProfile) {
            // The response did not confirm the requested effect. Invalidate the
            // local projection so a later explicit choice cannot falsely no-op.
            currentProfile = undefined;
            currentApproval = undefined;
            return { status: 'unavailable' as const,
              diagnostic: { code: 'PLUGIN_EXEC_PROTOCOL_ERROR', severity: 'error' as const,
                message: 'Muse did not confirm the requested permission profile.', details: outcome } };
          }
          currentProfile = selected.permissionProfile;
          // Profile selection changes native permission policy. Reapply the mapping's
          // separate approval axis rather than assuming the prior override survived.
          currentApproval = undefined;
        }
        if (approvalMode !== undefined) {
          method = 'session/setApprovalMode';
          const result = readMuseRecord(await msp.command('session/setApprovalMode', {
            sessionId: nativeSessionId, mode: approvalMode,
          }, { signal: options?.signal ?? context.signal }));
          if (result.status !== 'accepted' || readMuseRecord(result.effectiveMode).mode !== approvalMode) {
            return { status: 'rejected' as const, retryable: false,
              diagnostic: { code: 'provider_request_rejected', severity: 'error' as const } };
          }
          currentApproval = approvalMode;
        }
        currentNativeSandbox = nativeSandbox;
        return { status: 'applied' as const, changed: [
          ...(hasPermissionIntent ? ['permissionIntent' as const] : []),
          ...(configuration.nativeSandbox === undefined ? [] : ['nativeSandbox' as const]),
        ] };
      } catch (error) {
        const failure = classifyJsonRpcSubmissionFailure(error, { method, effectObserved: false });
        const data = error instanceof Error && 'data' in error ? error.data : undefined;
        const nativeReason = data && typeof data === 'object' && 'reason' in data ? data.reason : undefined;
        // Only native permission-profile reason identifiers escape; arbitrary provider
        // prose/data may contain content and is not a diagnostic carrier.
        const reason = nativeReason === 'permission_profile_ephemeral_fixed'
          || nativeReason === 'permission_profile_unknown' || nativeReason === 'permission_profile_unavailable'
          || nativeReason === 'permission_profile_reviewer_unavailable' ? nativeReason : undefined;
        if (method === 'session/setPermissionProfile') context.services.logger.debug('Muse permission profile outcome', {
          method, sessionId: nativeSessionId, status: failure.kind === 'rejected_before_effect' ? 'rejected' : 'unavailable', applyOutcome: null,
          requestedProfileId: selected.permissionProfile,
          ...(failure.kind === 'rejected_before_effect' && failure.details.providerErrorCode !== undefined
            ? { providerErrorCode: failure.details.providerErrorCode } : {}), ...(reason ? { reason } : {}),
        });
        return { status: failure.kind === 'rejected_before_effect' ? 'rejected' as const : 'unavailable' as const,
          diagnostic: { code: failure.kind === 'rejected_before_effect' ? 'provider_request_rejected' : 'PLUGIN_EXEC_FAILED',
            severity: 'error' as const, ...(reason ? { message: reason } : {}),
            ...(failure.kind === 'rejected_before_effect' ? { details: { ...failure.details, ...(reason ? { reason } : {}) } } : {}) } };
      }
    };
    const applyInputPermissionIntent = (intent: AgentPermissionIntent, options?: { signal?: AbortSignal }) =>
      applyPermissions({
        permissionIntent: { value: intent, updatedAtMs: 0 },
        workspaceWrites: request.configuration?.workspaceWrites,
      }, options);
    if (request.kind !== 'create' && explicitPermissions && request.configuration) {
      const result = await applyPermissions(request.configuration, { signal: context.signal });
      if (result.status !== 'applied') throw new PluginError({ code: result.diagnostic.code, retryable: false,
        message: 'Muse could not apply the selected approval mode.' });
    }
    catalogSessionId = nativeSessionId;
    projection.observeSession(opened.session);
    async function stopTurnTasks(turnId: string): Promise<void> {
      const signal = context.signal;
      const logger = context.services.logger;
      const method = 'task/list';
      const result = await msp.client.request(method, { sessionId: nativeSessionId }, { signal })
        .catch(error => {
          logger.debug('Muse interrupted-turn task list', {
            method, refusalCode: readJsonRpcApplicationRejection(error)?.providerErrorCode ?? 'unavailable',
          });
          return undefined;
        });
      const { tasks } = readMuseRecord(result);
      if (!Array.isArray(tasks)) return;
      const stop = 'task/stop';
      for (const [taskId, task] of projection.readTurnTaskStopTargets(turnId, tasks)) {
        // Each request proceeds independently of admission or terminal items for other tasks.
        void msp.command(stop, { sessionId: nativeSessionId, taskId }, { signal }).then(result => {
          logger.debug('Muse interrupted-turn task stop', { method: stop, ...task,
            ...(readMuseRecord(result).status === 'accepted' ? { accepted: true } : { refusalCode: 'not_accepted' }),
          });
        }, error => {
          logger.debug('Muse interrupted-turn task stop', { method: stop, ...task,
            refusalCode: readJsonRpcApplicationRejection(error)?.providerErrorCode ?? 'unavailable',
          });
        });
      }
    }

    async function waitForSteerTurn(hostTurnId: string, previous: string | undefined, signal: AbortSignal | undefined) {
      // An accepted steer can outlive an interrupt of the preceding native
      // turn. Follow its native start or the host turn's terminal outcome.
      const readSuccessor = () => {
        const current = projection.readOwningTurn(hostTurnId);
        return current !== previous ? current : undefined;
      };
      const successor = readSuccessor();
      if (successor || !projection.readTurnAwaitingSteer(hostTurnId)) return successor;
      let wake = () => {};
      const handoff = new Promise<void>(resolve => { wake = resolve; });
      const observation = projection.watch(() => {
        if (ended || readSuccessor() || !projection.readTurnAwaitingSteer(hostTurnId)) wake();
      });
      signal?.addEventListener('abort', wake, { once: true });
      try {
        if (!signal?.aborted) await Promise.race([handoff, msp.wait()]);
        return signal?.aborted || closing || ended ? undefined : readSuccessor();
      } finally {
        observation.dispose();
        signal?.removeEventListener('abort', wake);
      }
    }

    async function interruptTurn(hostTurnId?: string, options?: Readonly<{ signal?: AbortSignal }>,
      reason: Parameters<NonNullable<AgentSessionRuntime['cancel']>>[0]['reason'] = 'user'): Promise<AgentSessionCancelResult> {
      const signal = options?.signal ?? context.signal;
      const steerTurnId = projection.readTurnAwaitingSteer(hostTurnId);
      let turnId = projection.readOwningTurn(hostTurnId);
      let interrupted: string | undefined;
      try {
        if (!turnId && steerTurnId) turnId = await waitForSteerTurn(steerTurnId, undefined, signal);
        while (turnId) {
          signal?.throwIfAborted();
          const awaitingSteer = projection.readTurnAwaitingSteer(hostTurnId);
          // Native terminal notifications can arrive before the interrupt acknowledgement.
          projection.setCancellationCause(turnId, reason);
          const result = readMuseRecord(await msp.command('turn/interrupt', { sessionId: nativeSessionId, turnId },
            { signal }));
          if (result.status !== 'accepted') {
            projection.setCancellationCause(turnId, undefined);
            return { status: 'unavailable', diagnostic: { code: 'PLUGIN_EXEC_PROTOCOL_ERROR', severity: 'error' } };
          }
          interrupted ??= turnId;
          // Stop and send abandons the same old turn. Only that turn's native item IDs are eligible.
          void stopTurnTasks(turnId);
          turnId = awaitingSteer ? await waitForSteerTurn(awaitingSteer, turnId, signal) : undefined;
        }
        signal?.throwIfAborted();
        return interrupted ? { status: 'requested', turnId: hostTurnId ?? steerTurnId ?? interrupted } : { status: 'notRunning' };
      } catch (error) {
        if (turnId) projection.setCancellationCause(turnId, undefined);
        const failure = classifyJsonRpcSubmissionFailure(error, { method: 'turn/interrupt', effectObserved: false });
        return { status: 'unavailable', diagnostic: {
          code: failure.kind === 'rejected_before_effect' ? 'provider_request_rejected' : 'PLUGIN_EXEC_FAILED',
          severity: 'error', ...(failure.kind === 'rejected_before_effect' ? { details: { ...failure.details } } : {}),
        } };
      }
    }
    inputBinding = sessionServices?.activeInput.bind({
      isTurnInFlight: () => activity === 'active',
      waitForInputReady() {
        if (closing || ended) return Promise.reject(new PluginError({ code: 'PLUGIN_EXEC_FAILED' }));
        if (activity === 'idle') return Promise.resolve();
        return new Promise<void>((resolve, reject) => readiness.add({ resolve, reject }));
      },
      canSteer,
      onPromptQueued() {},
      async applyPermissionIntentDuringTurn(intent) {
        const result = await applyInputPermissionIntent(intent);
        return result.status === 'applied' ? { status: 'applied' }
          : { status: 'failed', reason: result.diagnostic.message ?? result.diagnostic.code };
      },
      clearTerminalComposer: () => ({ ok: false, status: 'unsupported' }),
      async interruptPendingInputAndRun() {
        const result = await interruptTurn(undefined, { signal: context.signal });
        return result.status === 'requested'
          ? { ok: true, status: 'interrupted' }
          : { ok: false, status: result.status === 'notRunning' ? 'not_safe' : 'interrupt_failed',
            ...(result.diagnostic ? { error: result.diagnostic.code } : {}) };
      },
    });
    publishSteerAvailability();
    if (typeof native.providerId === 'string' && typeof native.modelId === 'string') {
      catalog.applyCurrentModel({ providerId: native.providerId, modelId: native.modelId });
    }
    if (request.kind === 'resume' || request.kind === 'fork') {
      const items = readMuseHistoryItems(opened.history);
      if (items) await projection.replayItems(items);
      else await replayMusePagedHistory(msp.client, { sessionId: nativeSessionId, signal: context.signal,
        replay: projection.replayHistoryEvent });
    }
    if (request.kind === 'resume') {
      let pending: ReturnType<typeof readMuseRecord>;
      try {
        pending = readMuseRecord(await msp.client.request('approval/listPending', { sessionId: nativeSessionId }, { signal: context.signal }));
      } catch {
        throw new PluginError({ code: 'PLUGIN_EXEC_FAILED', message: 'Native Muse pending interaction recovery is unavailable.' });
      }
      if (!Array.isArray(pending.approvals) || !Array.isArray(pending.userInputs)) {
        throw new PluginError({ code: 'PLUGIN_EXEC_PROTOCOL_ERROR', message: 'Muse did not return pending interaction recovery state.' });
      }
      for (const params of pending.approvals) interactions.observe({ method: 'approval/requested', params });
      for (const params of pending.userInputs) interactions.observe({ method: 'userInput/requested', params });
    }
    const applyModelConfiguration = async (modelId: string | undefined, effort: string | undefined,
      options?: { signal?: AbortSignal }): Promise<Awaited<ReturnType<NonNullable<AgentSessionRuntime['updateConfiguration']>>>> => {
      const unsupported = { status: 'unsupported' as const,
        diagnostic: { code: 'unsupported', severity: 'error' as const } };
      if (!modelId && effort === undefined) return { status: 'applied', changed: [] };
      let method = 'model/list';
      try {
        if (catalog.read().models === null) await catalog.refresh({ sessionId: nativeSessionId,
          signal: options?.signal ?? context.signal });
        const selected = catalog.resolveModelSelection(modelId ?? catalog.read().currentModelId ?? undefined);
        if (selected.status !== 'selected') return { status: 'rejected',
          diagnostic: { code: 'model_selection_required', severity: 'error' } };
        const offered = catalog.read().models?.find(model => model.id === selected.id)?.modelOptions
          ?.find(option => option.id === 'reasoning_effort');
        if (effort !== undefined && !offered?.options?.some(option => option.value === effort)) return unsupported;
        const changed: string[] = [];
        if (selected.id !== catalog.read().currentModelId) {
          method = 'session/setModel';
          const result = readMuseRecord(await msp.command(method, { sessionId: nativeSessionId,
            model: { providerId: selected.providerId, modelId: selected.modelId } },
          { signal: options?.signal ?? context.signal }));
          if (result.status !== 'accepted') return { status: 'unavailable',
            diagnostic: { code: 'PLUGIN_EXEC_PROTOCOL_ERROR', severity: 'error' } };
          catalog.applyCurrentModel(selected);
          changed.push('model');
        }
        if (effort !== undefined && catalog.readCurrentReasoningEffort() !== effort) {
          method = 'session/setReasoningEffort';
          const result = readMuseRecord(await msp.command(method, { sessionId: nativeSessionId, reasoningEffort: effort },
            { signal: options?.signal ?? context.signal }));
          if (result.status !== 'accepted') return { status: 'unavailable',
            diagnostic: { code: 'PLUGIN_EXEC_PROTOCOL_ERROR', severity: 'error' } };
          catalog.applyCurrentReasoningEffort(effort);
          changed.push('options.reasoning_effort');
        }
        return { status: 'applied', changed };
      } catch (error) {
        const failure = classifyJsonRpcSubmissionFailure(error, { method, effectObserved: false });
        return { status: failure.kind === 'rejected_before_effect' ? 'rejected' : 'unavailable',
          diagnostic: { code: failure.kind === 'rejected_before_effect' ? 'provider_request_rejected' : 'PLUGIN_EXEC_FAILED',
            severity: 'error', ...(failure.kind === 'rejected_before_effect' ? { details: { ...failure.details } } : {}) } };
      }
    };
    const updateConfiguration: NonNullable<AgentSessionRuntime['updateConfiguration']> = async (configuration, options) => {
      const unsupported = { status: 'unsupported' as const,
        diagnostic: { code: 'unsupported', severity: 'error' as const } };
      if (configuration.mode.value
        || configuration.allowedTools !== undefined
        || configuration.unlistedTools !== undefined || configuration.providerBinding !== undefined
        || configuration.mcpToolPolicy !== undefined
        || Object.keys(configuration.options).some(id => id !== 'reasoning_effort')) return unsupported;
      const effort = configuration.options.reasoning_effort?.value;
      if (effort !== undefined && typeof effort !== 'string') return unsupported;
      const permissionResult = await applyPermissions(configuration, options);
      if (permissionResult.status !== 'applied') return permissionResult;
      const modelResult = await applyModelConfiguration(configuration.model.value ?? undefined, effort, options);
      return modelResult.status === 'applied'
        ? { ...modelResult, changed: [...permissionResult.changed, ...modelResult.changed] } : modelResult;
    };
    if (request.configuration?.options.reasoning_effort || ((request.kind === 'resume' || request.kind === 'fork') && requestedModelId)) {
      const result = request.configuration
        ? await updateConfiguration({ ...request.configuration,
          model: { ...request.configuration.model, value: requestedModelId ?? request.configuration.model.value } },
        { signal: context.signal })
        : await applyModelConfiguration(requestedModelId, undefined, { signal: context.signal });
      if (result.status !== 'applied') throw new PluginError({
        code: 'diagnostic' in result ? result.diagnostic.code : 'unsupported', retryable: false,
        message: 'The selected native Muse launch configuration could not be applied.',
      });
    }
    const runtimeCapabilities: AgentSessionRuntime['runtimeCapabilities'] = {
      sessionCapabilities: MUSE_AGENT.core.sessionCapabilities,
    };
    return {
      runtimeCapabilities,
      describeExternalTranscriptSource: ({ providerSessionId }) => providerSessionId === nativeSessionId
        ? describeOpenedMuseTranscriptSource(msp)
        : undefined,
      ...(sessionServices && sessionId ? { managedSessionHooks: createMuseManagedHooks(msp.client, nativeSessionId) } : {}),
      runtimeDescriptorV1: { v: 1, agentId: MUSE_AGENT.id, agent: { providerSessionId: nativeSessionId,
        ...(typeof native.path === 'string' ? { sessionFile: native.path } : {}),
        ...(request.kind === 'fork' && native.forkedFrom ? { forkedFrom: native.forkedFrom } : {}) } },
      watch: projection.watch,
      updateConfiguration,
      async send(input, options?: AgentExecutionRunConversationSendOptionsV1) {
        if (options?.permissionIntent !== undefined) {
          const result = await applyInputPermissionIntent(options.permissionIntent, options);
          if (result.status !== 'applied') return { ...result, retryable: false };
        }
        let nativeInput: Awaited<ReturnType<typeof resolveMuseTurnInput>>;
        try {
          nativeInput = await resolveMuseTurnInput(input.input, { msp, nativeSessionId,
            inputFiles: scopeServices.inputFiles, signal: options?.signal });
        } catch (error) {
          if (error instanceof AgentInputImageUnavailableError) return error.toSendResult();
          return { status: 'unavailable', retryable: true,
            diagnostic: { code: 'PLUGIN_EXEC_FAILED', severity: 'error' } };
        }
        if (!nativeInput) return { status: 'unsupported', retryable: false,
          diagnostic: { code: 'unsupported', severity: 'error', message: 'This native Muse input shape is unavailable.' } };
        const method = input.delivery.kind === 'steer' ? 'turn/steer' : 'turn/start';
        const expectedTurnId = input.delivery.kind === 'steer' ? readSteerTurn(input.delivery.turnId) : undefined;
        if (input.delivery.kind === 'steer' && !expectedTurnId) return { status: 'rejected', retryable: true,
          diagnostic: { code: STEER_REQUIRES_OWN_TURN, severity: 'warning', message: 'The native Muse turn is no longer running.' } };
        let commandId: string | undefined;
        try {
          const result = await msp.command(method, { sessionId: nativeSessionId,
            ...(expectedTurnId ? { expectedTurnId } : {}),
            input: nativeInput }, { signal: options?.signal,
            onCommandId(id) { commandId = id; projection.admit(input, id, expectedTurnId); },
          });
          if (commandId) {
            projection.accept(commandId, result);
            if (input.delivery.kind === 'newTurn') publishSteerAvailability();
          }
          return { status: 'admitted' };
        } catch (error) {
          // A correlated native start already established custody, even when
          // its JSON-RPC acknowledgement is subsequently refused or lost.
          const accepted = commandId === undefined ? false : projection.retireCommand(commandId);
          if (accepted) return { status: 'admitted' };
          const failure = classifyJsonRpcSubmissionFailure(error, { method, effectObserved: false });
          if (failure.kind === 'rejected_before_effect') {
            if (method === 'turn/steer' && failure.details.providerErrorCode === -32030 && isMuseMspSteerTurnEnded(error)) {
              return { status: 'rejected', retryable: true,
                diagnostic: { code: STEER_REQUIRES_OWN_TURN, severity: 'warning' } };
            }
            const diagnostic = { code: 'provider_request_rejected', severity: 'error' as const,
              details: { ...failure.details } };
            projection.publish({ kind: 'input-rejected', inputIds: input.inputIds, diagnostic, retryable: false });
            return { status: 'rejected', diagnostic, retryable: false };
          }
          const diagnostic = { code: 'native_send_outcome_unknown', severity: 'error' as const };
          if (accepted !== undefined) projection.publish({ kind: 'input-custody-unknown', inputIds: input.inputIds, issue: diagnostic });
          return { status: 'unavailable', diagnostic, retryable: true };
        }
      },
      cancel: (request, options) => interruptTurn(request.turnId, options, request.reason),
      async compact(request, options): Promise<AgentSessionCompactResult> {
        if (request.trigger !== 'manual' || request.instructions) return { status: 'unsupported', retryable: false,
          diagnostic: { code: 'unsupported', severity: 'error' } };
        const expected = projection.expectCompaction(request);
        if (!expected) return { status: 'unavailable', retryable: true,
          diagnostic: { code: 'PLUGIN_EXEC_FAILED', severity: 'error', message: 'Native Muse compaction is already pending.' } };
        try {
          const result = readMuseRecord(await msp.command('session/compact', { sessionId: nativeSessionId }, { signal: options?.signal }));
          if (result.status === 'accepted') return { status: 'admitted' };
          const effectObserved = expected.retire();
          if (effectObserved) return { status: 'admitted' };
          return { status: result.status === 'noop' ? 'rejected' : 'unavailable', retryable: false,
            diagnostic: { code: result.status === 'noop' ? 'provider_request_rejected' : 'PLUGIN_EXEC_PROTOCOL_ERROR',
              severity: 'error', details: { method: 'session/compact', nativeStatus: result.status ?? null } } };
        } catch (error) {
          const effectObserved = expected.retire();
          if (effectObserved) return { status: 'admitted' };
          const failure = classifyJsonRpcSubmissionFailure(error, { method: 'session/compact', effectObserved });
          return failure.kind === 'rejected_before_effect'
            ? { status: 'rejected', retryable: false, diagnostic: { code: 'provider_request_rejected', severity: 'error', details: { ...failure.details } } }
            : { status: 'unavailable', retryable: true, diagnostic: { code: 'PLUGIN_EXEC_FAILED', severity: 'error' } };
        }
      },
      async dispose() {
        if (closing) return;
        closing = true;
        publishSteerAvailability();
        retireReadiness();
        interactions.dispose();
        try { await msp.dispose(); }
        finally { await inputBinding?.dispose(); await modelsBinding?.dispose(); projection.dispose(); }
      },
    } satisfies Omit<AgentSessionRuntime, 'watch'> & { watch: typeof projection.watch };
  } catch (error) {
    closing = true;
    retireReadiness();
    interactions.dispose();
    try { await msp.dispose(); }
    finally { await inputBinding?.dispose(); await modelsBinding?.dispose(); projection.dispose(); }
    const rejection = readJsonRpcApplicationRejection(error);
    if (rejection?.method === 'session/resume' && isMuseMspSessionNotFound(readMuseMspErrorKind(error))) {
      const code = 'AGENT_RESUME_PROVIDER_STATE_MISSING';
      throw new PluginError({ code, retryable: false, message: 'Muse no longer has this conversation.',
        details: { failureCause: { code, phase: 'thread_open', failureReason: 'unclassified_provider_error',
          ...(rejection.providerErrorCode === undefined ? {} : { providerErrorCode: rejection.providerErrorCode }), retryable: false } },
      });
    }
    // Muse MSP's sessionInUse means an existing writer owns this native Session.
    if (rejection?.method === 'session/resume' && rejection.providerErrorCode === -32021) {
      const code = 'agent_resume_session_in_use';
      throw new PluginError({ code, retryable: false,
        message: 'This conversation is still open in another program. Close it there and try again.',
        details: { failureCause: { code, phase: 'thread_open', failureReason: 'unclassified_provider_error',
          providerErrorCode: rejection.providerErrorCode, retryable: false } },
      });
    }
    throw error;
  }
}

function open(request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext): Promise<AgentSessionRuntime>;
function open(request: AgentExecutionRunOpenRequest, context: AgentExecutionRunRuntimeContextV1): Promise<AgentExecutionRunConversationRuntimeV1>;
function open(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
): Promise<AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1> {
  return 'sessionId' in request ? openMuseConversation(request, context, request.sessionId)
    : openMuseConversation(request, context, undefined);
}

const openMuse = open;

export function createMuseAgentRuntime(): AgentRuntime & { sessions: NonNullable<AgentRuntime['sessions']> } {
  const catalog: AgentSessionCatalogControl = {
    async list(request, context, options) {
      if (request.kind !== 'models' && request.kind !== 'skills') return { status: 'unsupported', diagnostic: { code: 'unsupported', severity: 'error' } };
      if (request.kind === 'skills' && !context.session.providerSessionId) return { status: 'unavailable', retryable: false,
        diagnostic: { code: 'provider_session_unavailable', severity: 'error' } };
      const msp = await openMuseMsp({ exec: context.services.exec,
        launch: { executable: { kind: 'systemTool', id: 'muse-cli' }, cwd: context.session.cwd,
          env: context.session.launchEnvironment?.values }, signal: options?.signal ?? context.signal,
        nativeLaunch: context.session.nativeLaunch });
      try {
        if (request.kind === 'skills') {
          const skills = readMuseNativeSkills(await msp.client.request('skill/list',
            { sessionId: context.session.providerSessionId! }, { signal: options?.signal ?? context.signal }));
          return { status: 'ok', kind: 'skills', items: skills.map(museNativeSkillCatalogItem) };
        }
        const source = createMuseCatalog(msp.client);
        const snapshot = await source.refresh({ signal: options?.signal ?? context.signal,
          sessionId: context.session.providerSessionId });
        const selected = source.resolveModelSelection('default');
        return { status: 'ok', kind: 'models', items: snapshot.models ?? [],
          currentModelId: snapshot.currentModelId,
          ...(selected.status === 'selected' ? { defaultModelId: selected.id } : {}) };
      } finally { await msp.dispose(); }
    },
  };
  return { sessions: { open: openMuse, catalog } };
}
export { museExternalSessionsContribution } from './externalSessions.js';

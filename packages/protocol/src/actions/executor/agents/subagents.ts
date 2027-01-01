import { resolveWorkspaceWritesV1 } from '../../../prompts/roles/roleWorkspaceWritesV1.js';
import { SharedRunWorktreePlacementV1Schema, type SharedRunWorktreePlacementV1 } from '../../../execution/runs/startRequest.js';
import { ExecutionRunStartResponseSchema } from '../../../execution/runs/responseSchemas.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { resolveSessionIdFromInput, resolveServerIdForExecutionRunScope } from '../sessionScope.js';
import { resolveExecutionRunLaunchOrigin, resolveWaitingExecutionRunLaunchOrigin, buildExecutionRunCallOptions, checkDetachedExecutionRunProtocolV2, normalizeExecutionBackendTargetValue, resolveFanoutTeamCredentialModel, resolveFanoutConnectedServicesSelections, fanoutStarts, readFanoutPlace, classifyExecutionRunStartFailure } from '../executionRuns.js';
import { createPermissionPolicyResult, resolveAgentExecutionRunPermission } from '../callerContext.js';
import { EXECUTION_RUN_ACTION_PERMISSION_MODES, defaultExecutionRunPermissionMode } from '../../executionRunActionPermissionMode.js';
import { resolveRunStartModelAndConfig } from '../agentStartAdmission.js';
import { normalizeId } from '../inputReading.js';
import { completeActionResult, completeExecutionRunServiceActionResult } from '../resultProjection.js';
import { NativeSubagentControlResultV1Schema, type SubagentRefInputV1, type SubagentStatusV1, type SubagentLifecycleDetailV1 } from '../../../sessions/subagents/subagentRefV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import type { CoreInvocation, DispatchFacts, PreparedCoreAdmission } from '../coreInvocation.js';
import type { ActionExecuteResult } from '../types.js';
import { SESSION_SUBAGENTS_CONTROL_ACTION_ID, SESSION_SUBAGENTS_GET_ACTION_ID, SESSION_SUBAGENTS_LIST_ACTION_ID, SIDE_QUESTION_START_ACTION_ID } from '../../actionIds.js';
import type { SubagentControlInput, SubagentReadOperand } from '../../specs/session/subagents.js';
import { readLlmTaskPermissionModeV1 } from '../../../llm/tasks/llmTaskRunnerSelection.js';
import { parseBackendTargetKeyV2 } from '../../../backends/targets/backendTargetRefV2.js';
import { ConnectedServicesLaunchAuthError, parseConnectedServicesLaunchAuth, resolveConnectedServicesLaunchAuth } from '../../../connect/resolveConnectedServicesLaunchAuthV1.js';
import { CONNECTED_SERVICE_SELECTION_VALID_FORMS, normalizeConnectedServiceSelectionInput } from '../../../connect/normalizeConnectedServiceSelectionInput.js';
import { sanitizeDoctorDiagnosticText } from '../../../diagnostics/doctorSnapshot.js';
import { buildAgentInventorySelectionArgs } from '../../../inputs/inputOptions.js';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '../../actionExecutionResult.js';
import { actionInputIssueFailure } from '../actionInputValidation.js';



/** Resolve authored account shortcuts before Run admission records the launch choices. */
export async function resolveSubagentConnectedServicesInput(
  input: Readonly<Record<string, unknown>>,
  context: ActionExecutorContext,
  deps: ActionExecutorDeps,
): Promise<{ ok: true; input: Readonly<Record<string, unknown>> } | ActionExecuteFailure> {
  const valuesByTarget = readRecord(input.connectedServicesByBackendTargetKey);
  const targetKeys = Array.isArray(input.backendTargetKeys)
    ? input.backendTargetKeys.filter((value): value is string => typeof value === 'string') : [];
  const blanket = input.connectedServices;
  const blanketSelection = normalizeConnectedServiceSelectionInput(blanket);
  const expected = CONNECTED_SERVICE_SELECTION_VALID_FORMS
    + ' Short account names: "cs:<id>", "cs:profile:<id>", or "cs:group:<id>".';

  const normalize = async (value: unknown, path: string[], target?: string): Promise<
    { ok: true; value: unknown } | ActionExecuteFailure
  > => {
    const raw = typeof value === 'string' ? value.trim() : undefined;
    const failure = (errorCode: string, reason: string) => {
      const diagnostic = actionInputIssueFailure({ path, code: errorCode, expected,
        message: sanitizeDoctorDiagnosticText(raw === undefined ? reason : `"${raw}": ${reason}`) });
      return { ...diagnostic, errorCode, error: errorCode };
    };
    const existing = value === blanket ? blanketSelection : normalizeConnectedServiceSelectionInput(value);
    if (existing.ok) return { ok: true, value };
    if (!raw?.startsWith('cs:')) {
      return failure('invalid_parameters', raw === 'default'
        ? existing.error + ' Leave this field out to keep the lead’s account, or name the service, for example "openai-codex", to use its saved default.'
        : existing.error);
    }

    let intent: ReturnType<typeof parseConnectedServicesLaunchAuth>;
    try {
      intent = parseConnectedServicesLaunchAuth(raw);
    } catch {
      return failure('invalid_parameters', existing.error);
    }
    if (intent.kind !== 'connected' || intent.serviceId) return failure('invalid_parameters', existing.error);
    if (!target || !deps.spawnConnectedServicesList) {
      return failure('connected_service_auth_unsupported', 'A short selector needs the selected Agent’s connected accounts.');
    }
    const selection = await buildAgentInventorySelectionArgs({ deps, actionId: null, input: { backendTargetKey: target } });
    if ('ok' in selection) return selection;
    let inventory: unknown;
    try {
      inventory = await deps.spawnConnectedServicesList({ ...selection, includeUnavailable: true, includeDefaults: false }, context);
    } catch (error) {
      const refused = parseActionExecuteFailure(error);
      if (refused) return refused;
      throw error;
    }
    const refused = parseActionExecuteFailure(inventory);
    if (refused) return refused;
    const supported = readRecord(inventory).supportedServiceIds;
    const serviceIds = Array.isArray(supported) ? supported.filter((id): id is string => typeof id === 'string') : [];
    try {
      return { ok: true, value: resolveConnectedServicesLaunchAuth({ intent, inventory, supportedServiceIds: serviceIds }) };
    } catch (error) {
      if (error instanceof ConnectedServicesLaunchAuthError) return failure(error.code, error.message);
      throw error;
    }
  };

  const hasShortBlanket = !blanketSelection.ok && typeof blanket === 'string' && blanket.trim().startsWith('cs:');
  if (!targetKeys.length || (!blanketSelection.ok && !hasShortBlanket)) {
    const selection = await normalize(blanket, ['connectedServices']);
    return selection.ok ? { ok: true, input } : selection;
  }

  // Resolve only the choice this target will use. An override may name a different account.
  const projectedByTarget = { ...valuesByTarget };
  for (const key of targetKeys) {
    const override = Object.hasOwn(valuesByTarget, key);
    const value = override ? valuesByTarget[key] : blanket;
    if (value === undefined) continue;
    const path = override ? ['connectedServicesByBackendTargetKey', key] : ['connectedServices'];
    const selection = await normalize(value, path, key);
    if (!selection.ok) return selection;
    if (selection.value !== value) projectedByTarget[key] = selection.value;
  }
  const projected = { ...input };
  if (hasShortBlanket) delete projected.connectedServices;
  if (Object.keys(projectedByTarget).length) projected.connectedServicesByBackendTargetKey = projectedByTarget;
  return { ok: true, input: projected };
}

export async function dispatchAgentsSubagents1(inv: Pick<CoreInvocation, 'actionId' | 'data' | 'parsed' | 'ctx' | 'deps'> & Readonly<{
  startExecutionRunWithSelection: (sessionId: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[0], input: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[1], opts: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2], context: ActionExecutorContext) => ReturnType<NonNullable<ActionExecutorDeps['executionRunStart']>>;
}>): Promise<ActionExecuteResult | null> {
  const { actionId, data, parsed, ctx, deps, startExecutionRunWithSelection } = inv;

  if (actionId === SIDE_QUESTION_START_ACTION_ID) {
    const sessionId = resolveSessionIdFromInput(parsed.data, ctx);
    if (!sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
    if (!deps.readSideQuestionLaunchPreferences) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    }
    const preferences = await deps.readSideQuestionLaunchPreferences(sessionId, ctx);
    if ('ok' in preferences) return preferences;
    const { runner } = preferences;
    // Another person's Session gets no Run, no message and no notice. The question keeps only its address.
    const replay = preferences.detached && preferences.replay ? { ...preferences.replay, sessionId } : preferences.replay;
    const explicit = 'mode' in runner ? undefined : runner;
    // An inherited runner follows the applied Session selection on its host.
    const backendTarget = explicit ? parseBackendTargetKeyV2(explicit.modelSelection.agentTargetKey) : null;
    if (explicit && !backendTarget) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
    const options = buildExecutionRunCallOptions(ctx.authority, serverId, ctx.signal, undefined, preferences.machineId, undefined, undefined, ctx);
    const result = await startExecutionRunWithSelection(preferences.detached ? null : sessionId, {
      ...(backendTarget ? { backendTarget } : {}),
      intent: 'side_question',
      instructions: data.question,
      ...(preferences.detached ? {} : { launchOrigin: { kind: 'session' } }),
      runClass: 'bounded',
      retentionPolicy: 'resumable',
      ioMode: 'streaming',
      permissionMode: readLlmTaskPermissionModeV1('side_question', runner.permissionMode),
      ...(explicit ? {
        modelSelection: explicit.modelSelection,
        connectedServices: explicit.connectedServices,
        sessionConfigOptionOverrides: explicit.sessionConfigOptionOverrides,
      } : {}),
      replay,
    }, options, ctx);
    const started = completeExecutionRunServiceActionResult('execution.run.start', result);
    return preferences.detached && started.ok
      ? { ...started, result: { ...readRecord(started.result), machineId: preferences.machineId } } : started;
  }

      if (actionId === 'subagents.plan.start' || actionId === 'subagents.delegate.start' || actionId === 'voice_agent.start') {
        const detached = actionId === 'subagents.plan.start' && readRecord(data.target).kind === 'detached';
        const sessionId = detached ? null : resolveSessionIdFromInput(parsed.data, ctx);
        if (!detached && !sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
        const machineTarget = detached && ctx.externalActionTarget?.kind === 'machine'
          ? ctx.externalActionTarget : undefined;
        const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
        const opts = buildExecutionRunCallOptions(
          ctx.authority,
          serverId, ctx.signal,
          detached ? ctx.defaultSessionId : undefined,
          detached ? machineTarget?.machineId ?? ctx.executionRunTargetMachineId : undefined,
          detached ? ctx.executionRunPermissionRequestStore : undefined,
          detached ? ctx.executionRunWorkflowObservationSink : undefined,
          ctx,
        );

        const backendTargetKeys: readonly string[] = Array.isArray(data.backendTargetKeys)
          ? data.backendTargetKeys
          : [];
        // A Role without an Agent of its own runs on the Session's Agent, as `execution.run.start` does.
        const startKeys = backendTargetKeys.length > 0 ? backendTargetKeys
          : typeof data.roleId === 'string' ? [data.roleId] : [];
        const teamCredentialModel = resolveFanoutTeamCredentialModel(data, backendTargetKeys);
        if (!teamCredentialModel.ok) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        if (
          data.teamCredentialSessionBindingConsent
          && (data.teamCredentialSessionBindingConsent as Readonly<{ sessionId: string }>).sessionId !== sessionId
        ) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        if (data.profileId && backendTargetKeys.length !== 1) {
          return {
            ok: false,
            errorCode: 'execution_run_profile_requires_single_engine',
            error: 'execution_run_profile_requires_single_engine',
          };
        }
        const instructions = String(data.instructions ?? '').trim();
        const intent: 'plan' | 'delegate' | 'voice_agent' =
          actionId === 'subagents.plan.start' ? 'plan' : actionId === 'subagents.delegate.start' ? 'delegate' : 'voice_agent';
        if (intent === 'voice_agent' && teamCredentialModel.selection) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        const permissionModeDefault = defaultExecutionRunPermissionMode(intent);
        const requestedPermissionMode = data.permissionMode;
        const executionRunPermission = resolveAgentExecutionRunPermission(
          ctx,
          requestedPermissionMode,
          EXECUTION_RUN_ACTION_PERMISSION_MODES,
        );
        if (!executionRunPermission.ok) {
          return executionRunPermission.error;
        }
        const permissionDecision = executionRunPermission.permissionDecision;
        if (permissionDecision?.ok === false) {
          return createPermissionPolicyResult(ctx, permissionDecision);
        }
        const permissionMode = permissionDecision?.ok === true
          ? permissionDecision.requestedMode
          : requestedPermissionMode ?? permissionModeDefault;
        const executionRunOpts = executionRunPermission.causalPermissionAuthority
          ? {
              ...(opts ?? {}),
              causalPermissionAuthority: executionRunPermission.causalPermissionAuthority,
            }
          : opts;

          let executionRunDispatchOpts = executionRunOpts;
          const connectedSelections = resolveFanoutConnectedServicesSelections(data, startKeys);
          if (!connectedSelections.ok) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          const runScopedAgentBindings = data.roleId !== undefined || data.launchProfileId !== undefined
            || teamCredentialModel.selection !== null;
          if (detached || data.secretReferenceOverlay || runScopedAgentBindings) {
            const capability = await checkDetachedExecutionRunProtocolV2(
              deps,
              sessionId,
              executionRunOpts,
              {
                startAndWait: false,
                runScopedAgentBindings,
                secretReferenceOverlay: data.secretReferenceOverlay !== undefined,
              },
            );
            if (!capability.ok) return classifyExecutionRunStartFailure(capability, 'noRunCreated');
            executionRunDispatchOpts = capability.opts;
          }
          const runOptions = resolveRunStartModelAndConfig(data);
          if (!runOptions.ok) {
            return runOptions.error;
          }
          const {
            teamCredentialSessionBindingConsent: _teamCredentialSessionBindingConsent,
            secretReferenceOverlay: _secretReferenceOverlay,
            presetSecretReferences: _presetSecretReferences,
            requiredMachineSecretNames: _requiredMachineSecretNames,
            approvalProfileId: _approvalProfileId,
            workspaceChoice: _workspaceChoice,
            notifyParentOnCompletion,
            ...runIntentInput
          } = data;
          const { capabilitySelection, codingPromptBehaviorOverrides } = runIntentInput;
          const display = actionId === 'subagents.delegate.start' ? data.display : undefined;
          const workspaceChoice = intent === 'delegate' && data.workspaceChoice !== undefined
            ? SharedRunWorktreePlacementV1Schema.safeParse(data.workspaceChoice) : undefined;
          if (workspaceChoice && (!workspaceChoice.success || detached || (data.intent && data.intent !== 'delegate'))) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          const startOne = (startKey: string, index: number, sharedWorkspacePlacement?: SharedRunWorktreePlacementV1) => {
              const backendTargetKey = backendTargetKeys.length > 0 ? startKey : undefined;
              const targetSelection = connectedSelections.selections.get(startKey)!;
              const connectedServices = targetSelection.bindings;
              const connectedServicesDefaultServiceIds = targetSelection.defaultServiceIds;
              // Delegate launch choices already have their own fields. Only a named Task is delegate intent data.
              const intentInput = data.intent && data.intent !== intent
                ? undefined
                : intent === 'voice_agent'
                  ? data.intentInput
                  : intent === 'plan'
                    ? { ...runIntentInput, ...(backendTargetKey === undefined ? {} : { backendTargetKey }) }
                    : typeof data.taskId === 'string' ? { taskId: data.taskId } : undefined;
              const actionRequestId = executionRunDispatchOpts?.actionRequestId;
              const attachedTaskStart = intent === 'delegate' && ctx.workStartPreferencesV1?.saveAsTasks === 'always';
              return startExecutionRunWithSelection(
                sessionId,
                {
                  ...readFanoutPlace(ctx, index),
                  ...(sharedWorkspacePlacement ? { sharedWorkspacePlacement, fanoutIndex: index } : {}),
                  intent: data.intent ?? intent,
                  ...(typeof data.roleId === 'string' ? { roleId: data.roleId } : {}),
                  ...(typeof data.launchProfileId === 'string' ? { launchProfileId: data.launchProfileId } : {}),
                  ...(data.launchProfileRevision === undefined ? {} : { launchProfileRevision: data.launchProfileRevision }),
                  ...(data.workspaceWrites ? { workspaceWrites: data.workspaceWrites } : {}),
                  ...(machineTarget?.project ? { cwd: machineTarget.project.directory } : {}),
                  ...(data.roleId && data.backendTarget ? { backendTarget: data.backendTarget }
                    : backendTargetKey === undefined ? {} : { backendTarget: normalizeExecutionBackendTargetValue(backendTargetKey) }),
                  instructions,
                  ...(display !== undefined ? { display } : {}),
                  ...(data.childSelection !== undefined ? { childSelection: data.childSelection } : {}),
                  ...(data.modelSelection !== undefined ? { modelSelection: data.modelSelection } : {}),
                  ...(intent !== 'plan' && capabilitySelection !== undefined ? { capabilitySelection } : {}),
                  ...(intent === 'delegate' && codingPromptBehaviorOverrides !== undefined ? { codingPromptBehaviorOverrides } : {}),
                  ...(intent === 'voice_agent' && typeof data.chatModelId === 'string' ? { chatModelId: data.chatModelId } : {}),
                  ...(intent === 'voice_agent' && typeof data.commitModelId === 'string' ? { commitModelId: data.commitModelId } : {}),
                  permissionMode,
                  ...(data.approvalProfileId !== undefined ? { approvalProfileId: data.approvalProfileId } : {}),
                  retentionPolicy: data.retentionPolicy ?? 'ephemeral',
                  runClass: data.runClass ?? 'bounded',
                  ioMode: data.ioMode ?? 'request_response',
                  ...(notifyParentOnCompletion !== undefined ? { notifyParentOnCompletion } : {}),
                  launchOrigin: actionId === 'subagents.delegate.start'
                    ? resolveWaitingExecutionRunLaunchOrigin(ctx, sessionId)
                    : resolveExecutionRunLaunchOrigin(ctx),
                  ...(typeof data.profileId === 'string' && data.profileSourceCustody
                    ? {
                        profileId: data.profileId,
                        profileSourceCustody: data.profileSourceCustody,
                      }
                    : {}),
                  ...(teamCredentialModel.selection
                    ? {
                        modelId: teamCredentialModel.selection.modelId,
                        teamCredentialModel: teamCredentialModel.selection,
                        ...(data.teamCredentialSessionBindingConsent
                          ? { teamCredentialSessionBindingConsent: data.teamCredentialSessionBindingConsent }
                          : {}),
                      }
                    : runOptions.options.modelId
                      ? { modelId: runOptions.options.modelId }
                      : {}),
                  ...(runOptions.options.sessionConfigOptionOverrides
                    ? { sessionConfigOptionOverrides: runOptions.options.sessionConfigOptionOverrides }
                    : {}),
                  ...(connectedServices !== undefined ? { connectedServices } : {}),
                  ...(connectedServicesDefaultServiceIds.length > 0
                    ? { connectedServicesDefaultServiceIds }
                    : {}),
                  ...(data.secretReferenceOverlay
                    ? { secretReferenceOverlay: data.secretReferenceOverlay }
                    : {}),
                  ...(data.presetSecretReferences ? { presetSecretReferences: data.presetSecretReferences } : {}),
                  ...(data.requiredMachineSecretNames ? { requiredMachineSecretNames: data.requiredMachineSecretNames } : {}),
                  ...(intentInput === undefined ? {} : { intentInput }),
                },
                { ...executionRunDispatchOpts,
                  ...(attachedTaskStart && index > 0 && actionRequestId
                    ? { actionRequestId: JSON.stringify([actionRequestId, index]) } : {}),
                  ...(ctx.agentStartWorkDepth !== undefined ? { workDepth: ctx.agentStartWorkDepth, agentStartContext: ctx.agentStartContext, workspaceWrites: resolveWorkspaceWritesV1(executionRunDispatchOpts?.workspaceWrites, ctx.agentStartWorkspaceWrites), sessionAgentSpawnPolicyV1: ctx.sessionAgentSpawnPolicyV1 } : {}) }, ctx,
              );
          };
          let producerStart: ReturnType<typeof startOne> | undefined;
          const results = await fanoutStarts({
            keys: startKeys,
            recordActionOutputDiagnostic: deps.recordActionOutputDiagnostic,
            startOne: async (key, index) => {
              if (!workspaceChoice?.success) return startOne(key, index);
              if (workspaceChoice.data.kind === 'reuse_shared_worktree') return startOne(key, index, workspaceChoice.data);
              producerStart ??= startOne(startKeys[0]!, 0, workspaceChoice.data);
              const producer = await producerStart;
              if (index === 0) return producer;
              const receipt = readRecord(producer);
              if (receipt.ok === false) return producer;
              const admitted = ExecutionRunStartResponseSchema.safeParse(receipt.data ?? producer);
              if (!admitted.success || !admitted.data.workspace) {
                return { ok: false, errorCode: 'target_unavailable', error: 'Shared worktree unavailable',
                  effectAttempted: false };
              }
              return startOne(key, index, { kind: 'reuse_shared_worktree', producerRunId: admitted.data.runId });
            },
          });

          return { ok: true, result: { intent, sessionId, results } };
        }
  return null;
}

export async function dispatchAgentsSubagents2(inv: Pick<CoreInvocation, 'actionId' | 'deps' | 'data' | 'ctx' | 'parsed'>): Promise<ActionExecuteResult | null> {
  const { actionId, deps, data, ctx, parsed } = inv;

        if (actionId === SESSION_SUBAGENTS_LIST_ACTION_ID) {
          if (!deps.subagentsList) {
            return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          }
          const parentSessionId = resolveSessionIdFromInput(parsed.data, ctx);
          if (!parentSessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
          const res = await deps.subagentsList({
            parentSessionId,
            ...(typeof data.beforeSeq === 'number' ? { beforeSeq: data.beforeSeq } : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (actionId === SESSION_SUBAGENTS_CONTROL_ACTION_ID) {
          if (!deps.subagentsControl) {
            return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          }
          const outcome = await deps.subagentsControl(parsed.data as SubagentControlInput, ctx);
          const receipt = NativeSubagentControlResultV1Schema.safeParse(outcome);
          if (receipt.success && receipt.data.status !== 'requested') {
            const errorCode = `native_subagent_${receipt.data.status}`;
            return { ok: false, errorCode, error: errorCode };
          }
          return completeActionResult(outcome);
        }

        if (actionId === SESSION_SUBAGENTS_GET_ACTION_ID) {
          if (!deps.subagentsGet) {
            return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          }
          const res = await deps.subagentsGet(parsed.data as SubagentReadOperand, ctx);
          return completeActionResult(res);
        }

        if (actionId === 'sessions.subagents.watch') {
          if (!deps.subagentsWatch) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.subagents.watch' };
          }
          const parentSessionId = normalizeId(data.parentSessionId) || normalizeId(ctx.defaultSessionId);
          const res = await deps.subagentsWatch({
            ...(parentSessionId ? { parentSessionId } : {}),
            ...(normalizeId(data.id) ? { id: normalizeId(data.id) } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === 'sessions.subagents.upsert') {
          if (!deps.subagentsUpsert) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.subagents.upsert' };
          }
          const res = await deps.subagentsUpsert({
            input: parsed.data as SubagentRefInputV1,
            caller: ctx.actionCaller ?? { kind: 'host' as const },
          });
          return completeActionResult(res);
        }

        if (actionId === 'sessions.subagents.updateStatus') {
          if (!deps.subagentsUpdateStatus) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.subagents.updateStatus' };
          }
          const res = await deps.subagentsUpdateStatus({
            input: parsed.data as {
              id: string;
              parentSessionId: string;
              status: SubagentStatusV1;
              lifecycleDetail?: SubagentLifecycleDetailV1;
              completedAt?: number;
            },
            caller: ctx.actionCaller ?? { kind: 'host' as const },
          });
          return completeActionResult(res);
        }

        if (actionId === 'sessions.subagents.complete') {
          if (!deps.subagentsComplete) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.subagents.complete' };
          }
          const res = await deps.subagentsComplete({
            input: parsed.data as {
              id: string;
              parentSessionId: string;
              status?: Extract<SubagentStatusV1, 'completed' | 'failed' | 'aborted'>;
              lifecycleDetail?: SubagentLifecycleDetailV1;
              completedAt?: number;
            },
            caller: ctx.actionCaller ?? { kind: 'host' as const },
          });
          return completeActionResult(res);
        }
  return null;
}

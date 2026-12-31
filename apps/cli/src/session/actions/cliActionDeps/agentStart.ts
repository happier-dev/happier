import { readSessionBotSettingsV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { CliActionDepsParams } from './types';
import type { readCurrentRunnerAgentStartPolicyV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { actionStartTargetUnavailableV1, agentStartTeamCredentialUnavailableV1, measureActionStartPhaseV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRoleEngineModelRefV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { AgentStartSessionCallerV1Schema } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { buildBackendTargetKeyV2, readPersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { type RoleSourceReader } from '@/session/roles/roleSources';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { resolveCliAgentStartContextV1 } from '../resolveCliAgentStartContextV1';
import { resolveCliActionCallerSession } from '../resolveCliActionCallerSession';
import type { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import type { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { readPreparedAccountRoleOverrides } from '@/session/roles/sessionRoleContext';
import { readRequesterRoleOverridesV1, readRequesterRoleSourcesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { projectRequesterAgentStartPolicyV1 } from '@/daemon/sessionEncryption/requesterAgentStartPolicy';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';

export function createCliAgentStartContext(
  params: Pick<CliActionDepsParams, 'actionsSettingsProvider' | 'credentials' | 'getAgentStartRunCaller' | 'getCurrentAppliedChildSelection' | 'getCurrentTurnWorkDepth' | 'getSessionRoleContext' | 'readAgentStartPolicy' | 'resolveServerFeaturesSnapshot' | 'savedSecretOperationContext' | 'sessionId' | 'token' | 'workflowStepRoleDefaultEngine'>,
  { prepareAccountRoleOverrides, readReadyAccountRoleOverrides, readRoleSources, resolveActionCallerSession, readWorkflowActionStartContext }: Readonly<{
    prepareAccountRoleOverrides: (signal?: AbortSignal) => Promise<void>;
    readReadyAccountRoleOverrides: (signal?: AbortSignal) => ReturnType<typeof readPreparedAccountRoleOverrides>;
    readRoleSources: RoleSourceReader;
    resolveActionCallerSession: (context: ActionExecutorContext, readPause?: boolean) => ReturnType<typeof resolveCliActionCallerSession>;
    readWorkflowActionStartContext?: NonNullable<ActionExecutorDeps['resolveAgentStartContext']>;
  }>,
  readEffectiveDeps: () => ActionExecutorDeps,
): NonNullable<ActionExecutorDeps['resolveAgentStartContext']> {
  const environment = sessionProcessEnvironment();
  const resolveAgentStartContext: NonNullable<ActionExecutorDeps['resolveAgentStartContext']> = async (context, options) => {
    const binding = context.externalActionExecutionAuthorization?.binding;
    const workflowOrigin = binding?.workflowActionOrigin;
    const witness = workflowOrigin?.sessionAuthority;
    // Originless approval replay restores the accepted invocation through the
    // Workflow context owner; it has no Session authority witness to consume.
    if (context.actionCaller?.kind === 'workflowRun' && !witness) {
      return await readWorkflowActionStartContext?.(context) ?? null;
    }
    if (workflowOrigin || context.actionCaller?.kind === 'workflowRun') {
      if (!binding || !workflowOrigin || !witness || context.actionCaller?.kind !== 'workflowRun'
        || context.actionCaller.runId !== workflowOrigin.runId || context.actionRequestId !== binding?.requestId
        || binding.accountId !== readAccountIdFromToken(params.token)
        || binding.target.kind !== 'session' || binding.target.sessionId !== params.sessionId) return null;
      const settings = params.actionsSettingsProvider?.getAccountSettings?.();
      if (!settings) return null;
      return { caller: { kind: 'originless', runId: workflowOrigin.runId, runDepth: witness.runDepth,
          ...(witness.runOriginSessionId ? { runOriginSessionId: witness.runOriginSessionId } : {}) },
        baseline: { machineId: binding.machineId, directory: witness.directory },
        ledSubtreeSessionIds: [], roles: {}, callerPermissionCeiling: witness.authorization.admittedPermissionCeiling,
        workDepthLimit: settings.workDepthLimit, allowLists: settings.sessionAgentStartAllowListsV1 };
    }
    const scopeOnly = options?.purpose === 'session_scope' || options?.purpose === 'workflow_scope';
    const retainedCrewRun = options?.purpose === 'retained_session_crew_run';
    const session = await measureActionStartPhaseV1(context, 'caller_session', () => resolveActionCallerSession(context, options?.readBotPause));
    const refuse = (reason: import('@happier-dev/protocol/workflows/workflowProgressV1').WorkflowTargetUnavailableReasonV1,
      failureCause?: import('@happier-dev/protocol/actions/actionExecutionResult').ActionFailureCauseV1) =>
      actionStartTargetUnavailableV1(context, 'agent_start_context', reason, failureCause);
    if (!session) return refuse('caller_session_unavailable');
    // A Run's Agent starts from its Run. The daemon asks that Session's host for it; the host itself is bound to it.
    const readsCallingRun = params.getAgentStartRunCaller ?? (scopeOnly ? undefined : session.readCallingRun);
    const runCaller = await readsCallingRun?.();
    if (readsCallingRun && !runCaller) return refuse('caller_run_unavailable');
    const caller = context.actionCaller;
    const admittedCaller = caller?.kind === 'session'
      ? AgentStartSessionCallerV1Schema.safeParse(caller)
      : null;
    if (admittedCaller && !admittedCaller.success) return refuse('caller_witness_invalid');
    let starterDepth: unknown = admittedCaller?.success ? admittedCaller.data.starterDepth : session.workDepth;
    if (starterDepth === undefined && !runCaller) {
      try {
        const { fetchSessionById } = await import("@/session/transport/http/sessionsHttp");
        const persisted = await fetchSessionById({ reason: 'session-action', token: params.token, sessionId: session.sessionId,
          serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.() });
        if (persisted && 'workDepth' in persisted) starterDepth = persisted.workDepth;
      } catch { return refuse('caller_depth_unavailable'); }
    }
    const turnId = context.sessionInputSource && typeof context.sessionInputSource === 'object'
      && 'sourceTurnId' in context.sessionInputSource && typeof context.sessionInputSource.sourceTurnId === 'string'
      ? context.sessionInputSource.sourceTurnId : undefined;
    const turnDepth = (admittedCaller?.success ? admittedCaller.data.turnDepth : params.getCurrentTurnWorkDepth?.(turnId))
      ?? (context.actionCaller?.kind !== 'session' && session.sessionId === params.sessionId
        && !params.getCurrentTurnWorkDepth ? 0 : undefined);
    if (turnDepth === undefined) return refuse('caller_depth_unavailable');
    // Scope admission consumes the same validated caller, not Agent launch
    // selections. Catalog hydration repeats requester authority round trips
    // without contributing any fact to the fresh Home subtree decision.
    const readsWorkPolicy = options?.purpose !== 'session_scope';
    const requiresBoundStartPolicy = readsWorkPolicy && (Boolean(params.readAgentStartPolicy)
      || (params.actionsSettingsProvider ? !params.actionsSettingsProvider.getAccountSettings : !params.credentials));
    const sessionRoleContext = !scopeOnly ? params.getSessionRoleContext?.() : undefined;
    const workflowStepRoleDefaultEngine = !scopeOnly && session.sessionId === params.sessionId
      && !params.getCurrentAppliedChildSelection && !sessionRoleContext ? params.workflowStepRoleDefaultEngine : undefined;
    const heldWorkflow = workflowStepRoleDefaultEngine ? params.credentials?.heldWorkflowRun : undefined;
    const { executionRunChildSelectionNeedsAppliedParent } = await import('@/agent/runtime/bridges/executionRun/runtime/openInputs');
    const needsAppliedParent = executionRunChildSelectionNeedsAppliedParent({
      ...options?.executionRunChildSelection, lifecycle: 'attached',
    });
    // Whatever a background Run's Agent starts inherits from that Run; its Session may use another Agent, model or account.
    const callingRun = runCaller && 'hostSessionId' in runCaller ? runCaller : null;
    const prepareStartReads = async () => {
      const { readCliSessionEngineBaselineV1 } = await import('../resolveCliAgentStartContextV1');
      let appliedChildSelection: import('@/agent/runtime/bridges/executionRun/runtime/openInputs').ExecutionRunAppliedParentSelection | undefined;
      const readAppliedSelection = callingRun ? callingRun.readAppliedChildSelection : session.sessionId === params.sessionId
        ? params.getCurrentAppliedChildSelection ?? sessionRoleContext?.readAppliedChildSelection : session.readAppliedChildSelection;
      if (!scopeOnly && needsAppliedParent && readAppliedSelection) {
        // A Session that was only just opened still has to confirm its model; its owner decides when that is settled.
        try { appliedChildSelection = await readAppliedSelection({ waitForReady: true, ...(context.signal ? { signal: context.signal } : {}),
          ...(options?.purpose === 'attached_execution_run' ? { includeDirectTeamModel: true as const } : {}) }); }
        catch { context.signal?.throwIfAborted(); appliedChildSelection = { status: 'unavailable' }; }
      }
      if (!scopeOnly && !session.backendTarget) return { refusalReason: 'caller_agent_unavailable' } as const;
      const appliedSelectionHasDirectCustody = appliedChildSelection?.status === 'unavailable' && appliedChildSelection.reason === 'direct_custody';
      const directParentCustody = (options?.purpose === 'attached_execution_run' || retainedCrewRun) && appliedSelectionHasDirectCustody;
      // A fresh child with its own model or a different Agent does not need
      // the caller's applied model. Role defaults still use the caller Agent.
      const useCallerAgentForRoles = !scopeOnly && !callingRun && !workflowStepRoleDefaultEngine && appliedChildSelection?.status !== 'applied'
        && !appliedSelectionHasDirectCustody && session.backendTarget != null && options?.freshSessionTarget !== undefined
        && (options.freshSessionHasAuthoredModel === true
          || buildBackendTargetKeyV2(session.backendTarget) !== buildBackendTargetKeyV2(options.freshSessionTarget));
      // A plain Run started by a Run needs its selection only, no Role.
      const inheritsFromRun = callingRun !== null && options?.purpose === 'attached_execution_run' && appliedChildSelection?.status === 'applied';
      const hasRoleBaseline = !scopeOnly && !inheritsFromRun && (appliedChildSelection?.status === 'applied'
        || Boolean(workflowStepRoleDefaultEngine) || useCallerAgentForRoles);
      const attachedReviewRoleId = !scopeOnly && !hasRoleBaseline && !appliedSelectionHasDirectCustody
        ? options?.attachedReviewRoleId : undefined;
      if (!scopeOnly && !retainedCrewRun && !hasRoleBaseline && !inheritsFromRun && !directParentCustody && needsAppliedParent && !attachedReviewRoleId) {
        if (appliedSelectionHasDirectCustody) return { teamCredentialUnavailable: true } as const;
        return {
          refusalReason: 'engine_unavailable',
          failureCause: appliedChildSelection?.status === 'unavailable' ? appliedChildSelection.failureCause : undefined,
        } as const;
      }
      const readsRoles = !context.sessionHelperAdmissionV1 && !retainedCrewRun && (hasRoleBaseline || attachedReviewRoleId !== undefined);
      const [roleSourceResult, settingsResult, agentInventoryResult] = await Promise.allSettled([
        readsRoles ? (async () => {
          if (heldWorkflow) return readRequesterRoleSourcesV1(heldWorkflow.birth.roles);
          await measureActionStartPhaseV1(context, 'role_overrides', () => prepareAccountRoleOverrides(context.signal));
          // A live Session resolves Roles using its own installed Agent sources.
          if (attachedReviewRoleId) return await measureActionStartPhaseV1(context, 'role_sources',
            () => (sessionRoleContext?.readRoleSources ?? readRoleSources)(context.signal, { roleIds: [attachedReviewRoleId] }));
          return sessionRoleContext && !callingRun ? undefined : await measureActionStartPhaseV1(context, 'role_sources',
            () => (sessionRoleContext?.readRoleSources ?? readRoleSources)(context.signal));
        })() : undefined,
        readsWorkPolicy && !context.sessionHelperAdmissionV1 ? measureActionStartPhaseV1(context, 'account_settings', async () => {
          if (requiresBoundStartPolicy) {
            if (params.readAgentStartPolicy) return await params.readAgentStartPolicy(context.signal);
            const { readCurrentRunnerAgentStartPolicyV1 } = await import("@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient");
            return await readCurrentRunnerAgentStartPolicyV1(session.sessionId, context.signal, environment);
          }
          const currentSettings = params.actionsSettingsProvider?.getAccountSettings?.();
          if (currentSettings || !params.credentials) return currentSettings ? projectRequesterAgentStartPolicyV1(currentSettings) : null;
          const { bootstrapAccountSettingsContext } = await import("@/settings/accountSettings/bootstrapAccountSettingsContext");
          return projectRequesterAgentStartPolicyV1((await bootstrapAccountSettingsContext({ credentials: params.credentials, mode: 'blocking' })).settings);
        }) : null,
        readsRoles ? measureActionStartPhaseV1(context, 'agent_inventory',
          async () => readEffectiveDeps().agentsBackendsList?.({ includeDisabled: false })) : undefined,
      ]);
      if (roleSourceResult.status === 'rejected') throw roleSourceResult.reason;
      if (settingsResult.status === 'rejected') throw settingsResult.reason;
      if (agentInventoryResult.status === 'rejected') throw agentInventoryResult.reason;
      const roleSources = roleSourceResult.value;
      const settings = settingsResult.value;
      const availableAgents = agentInventoryResult.value;
      if (readsRoles && !availableAgents) return { refusalReason: 'agent_probe_failed' } as const;
      // Only a complete child snapshot updates the live Role owner's resolution. A Run's engine is not the Session's, so it never does.
      const roles = readsRoles && hasRoleBaseline && !callingRun && sessionRoleContext && session.backendTarget && availableAgents ? await measureActionStartPhaseV1(context, 'role_sources', () =>
        sessionRoleContext.resolveRoles({
          defaultEngine: readCliSessionEngineBaselineV1({ backendTarget: session.backendTarget!, appliedChildSelection }).defaultEngine,
          availableAgentTargetKeys: availableAgents.items.filter(item => item.enabled).map(item => item.targetKey),
        }, context.signal)) : undefined;
      return { roles, rolesLeftOut: roles && sessionRoleContext?.readRolesLeftOut(), roleSources, settings, appliedChildSelection, availableAgents, readsRoles, attachedReviewRoleId, directParentCustody, useCallerAgentForRoles };
    };
    const { resolveCliAgentStartContextV1 } = await import("../resolveCliAgentStartContextV1");
    let prepared: Awaited<ReturnType<typeof prepareStartReads>>;
    try { prepared = await prepareStartReads(); }
    catch (error) {
      if (readActionErrorCodeV1(error) === 'role_source_incomplete') return refuse('role_source_incomplete');
      throw error;
    }
    context.signal?.throwIfAborted();
    if (prepared.teamCredentialUnavailable) return agentStartTeamCredentialUnavailableV1(context);
    if (prepared.refusalReason) return refuse(prepared.refusalReason, prepared.failureCause);
    const { roles, rolesLeftOut, roleSources, settings, appliedChildSelection, availableAgents, readsRoles, attachedReviewRoleId, directParentCustody, useCallerAgentForRoles } = prepared;
    if (!scopeOnly && params.savedSecretOperationContext && !await params.savedSecretOperationContext.isCurrent()) {
      return refuse('caller_session_unavailable');
    }
    context.signal?.throwIfAborted();
    if (requiresBoundStartPolicy && !context.sessionHelperAdmissionV1 && (!settings || 'sessionHelperAdmissionV1' in settings)) {
      return refuse('requester_projection_unavailable');
    }
    const accountRoleOverrides = heldWorkflow ? readRequesterRoleOverridesV1(heldWorkflow.birth.roles)
      : retainedCrewRun ? { status: 'ready' as const, overrides: {} }
      : readsRoles ? await readReadyAccountRoleOverrides(context.signal) : undefined;
    const resolved = resolveCliAgentStartContextV1({
      recordActionStartDiagnostic: context.recordActionStartDiagnostic,
      sessionId: session.sessionId,
      machineId: session.machineId, directory: session.directory,
      backendTarget: callingRun && appliedChildSelection?.status === 'applied'
        ? readPersistedBackendTargetRefV2(appliedChildSelection.backendTarget) : session.backendTarget ?? null,
      metadata: session.metadata, starterDepth: typeof starterDepth === 'number' ? starterDepth : undefined, runCaller,
      appliedChildSelection,
      ...(directParentCustody ? { directParentCustody: true } : {}),
      ...(useCallerAgentForRoles ? { useCallerAgentForRoles: true } : {}),
      workflowStepRoleDefaultEngine,
      turnDepth,
      callerPermissionMode: context.callerPermissionMode ?? null,
      settings: settings && 'workDepthLimit' in settings ? settings : null,
      accountRoleOverrides,
      roles: readsRoles || retainedCrewRun ? roles : {},
      ...(retainedCrewRun ? { retainedCrewRun: true } : {}),
      ...(context.sessionHelperAdmissionV1 ? { usesBoundHelperAdmission: true } : {}),
      rolesLeftOut,
      attachedReviewRoleId,
      availableAgentTargetKeys: availableAgents?.items
        .filter((item) => item.enabled).map((item) => item.targetKey),
      roleSourceInventory: roleSources,
    });
    // A scope witness proves identity/depth/reachability, not native execution
    // configuration. Never let its metadata-only observation stand in for an
    // admitted effective baseline in a later Role copy.
    if (!resolved || 'ok' in resolved) return resolved;
    if (attachedReviewRoleId) {
      // The named Role can supply its own Provider route. Omitted custody still
      // needs the real parent's applied selection at the attached Run owner.
      const role = resolved.roles[attachedReviewRoleId];
      const modelSelection = role?.engine && readRoleEngineModelRefV1(role.engine);
      if (role && executionRunChildSelectionNeedsAppliedParent({ lifecycle: 'attached', modelSelection })) {
        if (appliedChildSelection?.status === 'unavailable' && appliedChildSelection.reason === 'direct_custody') return agentStartTeamCredentialUnavailableV1(context);
        return refuse('engine_unavailable', appliedChildSelection?.status === 'unavailable' ? appliedChildSelection.failureCause : undefined);
      }
    }
    return { ...resolved, ...(settings?.machineDriveReach ? { machineDriveReach: settings.machineDriveReach } : {}),
      botPausedAt: session.botPausedAt,
      ...(admittedCaller?.success && !runCaller ? { botSettings: readSessionBotSettingsV1(session.metadata) } : {}),
      ...(scopeOnly ? { baseline: {
      machineId: resolved.baseline.machineId, directory: resolved.baseline.directory,
    } } : {}) };
  };
  return resolveAgentStartContext;
}

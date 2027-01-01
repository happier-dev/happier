import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { AcpConfigOptionOverridesV1, ConnectedServiceBindingsV2, SecretReferenceOverlayV1, TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import { readPersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PROVIDER_REASONING_EFFORT_OPTION_ID, RUN_CARRIED_PROVIDER_EFFORT_AT } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1';

import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import type { ExecutionRunManagerStartParams, ExecutionRunState } from './executionRunTypes';
import type { ExecutionRunAppliedParentSelection } from './runtime/openInputs';

/**
 * ONE backend rehydration owner for execution-run resume (LC-F2).
 *
 * Start owns a rich launch specification; every backend recreation on resume must rebuild from that
 * SAME specification instead of a lossy, defaulted reconstruction. This owner reads the run's
 * immutable admitted state and returns exactly what a recreated backend needs re-applied: the model,
 * canonical config overrides (e.g. reasoning effort), the persisted connected-service SELECTION, and
 * the original start intent (`ExecutionRunBackendStartContext`) so the recreated backend is the SAME
 * kind of backend (runtime-core selects the Voice interaction runtime from `start.intent`).
 *
 * In dev's architecture connected services are materialized DAEMON-side from the selection at backend
 * spawn (fail-closed there): so this owner threads the persisted selection through as `connectedServices`
 * — the daemon re-materializes the exact same account/profile and refuses to start on the wrong
 * (inherited) account. A resumable run bound to a connected account therefore never silently recreates
 * on ambient/native auth. Passing `null` preserves an explicit native (opt-out) selection.
 */
export type ExecutionRunResumeBackendOptions = Readonly<{
  nativeSandbox?: NonNullable<ExecutionRunState['launch']>['nativeSandbox'];
  workspaceWrites?: RoleWorkspaceWritesV1;
  modelId?: string;
  runnerAgentTarget?: NonNullable<ExecutionRunState['launch']>['runnerAgentTarget'];
  modelSelectionSource?: 'explicit' | 'inherited';
  modelSelection?: PersonalSessionModelRef;
  teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  connectedServices?: ConnectedServiceBindingsV2 | null;
  secretReferenceOverlay?: SecretReferenceOverlayV1;
  projectContext?: ProjectSessionDefaultsContextSelectionV1;
  /** The run's immutable admitted start intent, rebuilt so a recreated backend is the SAME kind of backend. */
  start?: ExecutionRunBackendStartContext & Pick<ExecutionRunManagerStartParams, 'reviewOutputSelection'>;
}>;

/**
 * The Team account the person picked. Beside a pool, or a gateway that spends one, it only records which of the pool's accounts paid for the
 * last start: that stays the choice, and the next start decides anew.
 */
export function readChosenTeamCredentialModel(
  launch: ExecutionRunState['launch'] | null | undefined,
): Pick<NonNullable<ExecutionRunState['launch']>, 'teamCredentialModel'> {
  // An admitted personal model and a Team payer can coexist only when a pool supplied the payer.
  const fromPool = launch?.modelSelection !== undefined
    || (!launch?.modelId && Object.values(launch?.connectedServicesSelection?.bindingsByServiceId ?? {}).some(
      binding => binding.source === 'connected' && binding.selection === 'group',
    ));
  return launch?.teamCredentialModel && !fromPool ? { teamCredentialModel: launch.teamCredentialModel } : {};
}

export function resolveExecutionRunResumeBackendOptions(args: Readonly<{
  run: ExecutionRunState | null;
}>): ExecutionRunResumeBackendOptions {
  const run = args.run;
  if (!run) return {};
  const launch = run.launch ?? null;
  const projectRef = launch?.projectRef;
  const sourceRef = launch?.projectSourceRef;
  const configOptions = launch?.sessionConfigOptionOverrides;
  const effort = configOptions?.overrides[PROVIDER_REASONING_EFFORT_OPTION_ID];
  return {
    ...(projectRef || sourceRef ? { projectContext: {
      ...(projectRef ? { projectRef } : {}), ...(sourceRef ? { sourceRef } : {}),
    } } : {}),
    ...(launch?.runnerAgentTarget ? { runnerAgentTarget: launch.runnerAgentTarget } : {}),
    ...(launch?.nativeSandbox !== undefined ? { nativeSandbox: launch.nativeSandbox } : {}),
    ...(run.workspaceWrites !== undefined ? { workspaceWrites: run.workspaceWrites } : {}),
    modelSelectionSource: launch?.modelSelectionSource
      ?? (launch?.selectionSource === 'explicit' ? 'explicit' : 'inherited'),
    ...(launch?.modelId ? { modelId: launch.modelId } : {}),
    ...(launch?.modelSelection ? { modelSelection: launch.modelSelection } : {}),
    ...readChosenTeamCredentialModel(launch),
    ...(configOptions ? { sessionConfigOptionOverrides: effort ? {
      ...configOptions,
      overrides: { ...configOptions.overrides,
        [PROVIDER_REASONING_EFFORT_OPTION_ID]: { ...effort, updatedAt: RUN_CARRIED_PROVIDER_EFFORT_AT } },
    } : configOptions } : {}),
    ...(launch && launch.connectedServicesSelection !== undefined
      ? { connectedServices: launch.connectedServicesSelection }
      : {}),
    ...(launch?.secretReferenceOverlay
      ? { secretReferenceOverlay: launch.secretReferenceOverlay }
      : {}),
    start: {
      ...(launch?.agentAccountSettings ? { agentAccountSettings: launch.agentAccountSettings } : {}),
      ...(launch?.reviewOutputSelection !== undefined
        ? { reviewOutputSelection: launch.reviewOutputSelection } : {}),
      ...(launch?.cwd ? { cwd: launch.cwd } : {}),
      ...(launch?.capabilitySelection ? { capabilitySelection: launch.capabilitySelection } : {}),
      ...(launch?.allowedTools !== undefined ? { allowedTools: launch.allowedTools } : {}),
      ...(launch?.unlistedTools !== undefined ? { unlistedTools: launch.unlistedTools } : {}),
      ...(launch?.acpSessionModeId ? { acpSessionModeId: launch.acpSessionModeId } : {}),
      ...(launch?.runtimeDescriptorV1 ? { runtimeDescriptorV1: launch.runtimeDescriptorV1 } : {}),
      intent: run.intent,
      retentionPolicy: run.retentionPolicy,
      runClass: run.runClass,
      ioMode: run.ioMode,
      ...(run.profileId ? { profileId: run.profileId } : {}),
      ...(run.profileSourceCustody ? { profileSourceCustody: run.profileSourceCustody } : {}),
      ...(typeof run.intentInput !== 'undefined' ? { intentInput: run.intentInput } : {}),
    },
  };
}

/** What a child of this Run takes when its start leaves the model or accounts out: the Run's own, never its Session's. */
export function readExecutionRunAppliedChildSelection(run: ExecutionRunState | null | undefined): ExecutionRunAppliedParentSelection {
  if (!run) return { status: 'unavailable' };
  if (run.launch?.teamCredentialModel?.deliveryMode === 'direct') return { status: 'unavailable', reason: 'direct_custody' };
  const { runnerAgentTarget, modelId, modelSelection, teamCredentialModel, connectedServices, sessionConfigOptionOverrides }
    = resolveExecutionRunResumeBackendOptions({ run });
  const effortOptionId = run.effortOptionId ?? PROVIDER_REASONING_EFFORT_OPTION_ID;
  const effort = sessionConfigOptionOverrides?.overrides[effortOptionId]?.value;
  return {
    status: 'applied',
    backendTarget: readPersistedBackendTargetRefV2(runnerAgentTarget ?? run.backendTarget),
    modelId: teamCredentialModel?.modelId ?? modelSelection?.modelId ?? modelId ?? null,
    ...(modelSelection ? { modelSelection } : {}),
    ...(teamCredentialModel ? { teamCredentialModel } : {}),
    connectedServices: connectedServices ?? null,
    ...(typeof effort === 'string' && effort ? { reasoningEffort: { optionId: effortOptionId, value: effort } } : {}),
  };
}

/** Host-only launch options for a new Run that continues from a retained launch. */
export function resolveRetainedExecutionRunStartOptions(run: ExecutionRunState) {
  const { start, projectContext, ...selection } = resolveExecutionRunResumeBackendOptions({ run });
  // The first Run chose the Agent's own default. Say so, or the new Run takes its Session's model.
  const usedAgentDefault = run.launch?.selectionSource === 'explicit'
    && !selection.modelId && !selection.modelSelection && !selection.teamCredentialModel;
  return {
    ...start,
    ...selection,
    ...(usedAgentDefault ? { modelSelection: null } : {}),
    ...(projectContext ? { retainedProjectContext: projectContext } : {}),
    ...(run.launch?.codingPromptBehaviorOverrides !== undefined
      ? { admittedRunPromptBehaviorOverrides: run.launch.codingPromptBehaviorOverrides } : {}),
  };
}

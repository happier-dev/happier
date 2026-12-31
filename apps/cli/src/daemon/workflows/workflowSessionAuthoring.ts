import { parsePermissionIntentAlias } from '@happier-dev/agents';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { SessionModelSelectionV1Schema } from '@happier-dev/protocol/providers/selection/v1';
import { readRetainedProviderSessionIdV1 } from '@happier-dev/protocol/runtime';
import { SessionSpawnNewInputV2BaseSchema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { SessionSpawnNewSelectionV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewSelectionV2';
import { buildAcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import { WORKFLOW_SESSION_LAUNCH_FIELD_IDS, type WorkflowSessionLaunchFieldId,
  type WorkflowSessionAuthoringSelection, type WorkflowAcceptedStepExecutionSelectionV1 } from '@happier-dev/protocol/workflows';

export function projectWorkflowSessionAuthoring(selection: WorkflowSessionAuthoringSelection) {
  return Object.fromEntries(Object.entries(selection).filter(([key, value]) =>
    key in SessionSpawnNewInputV2BaseSchema.shape && value !== undefined
    && (value !== null || key === 'approvalProfileId')));
}

export function resolveWorkflowSessionAuthoring(input: Readonly<{
  authoredSelection: Omit<WorkflowAcceptedStepExecutionSelectionV1, 'conversation' | 'workspace'>;
  launch?: SessionSpawnNewSelectionV2;
  tools?: readonly [];
}>) {
  const { authoredSelection, launch, tools } = input;
  // A participant's frozen launch wins; the authored step (or its defaults) fills each New Session
  // choice it leaves open. Both carry the Session spawn selection's own field names.
  const sessionChoices = Object.fromEntries(WORKFLOW_SESSION_LAUNCH_FIELD_IDS.map(field => [field,
    launch?.[field] !== undefined ? launch[field] : authoredSelection[field]])) as Pick<SessionSpawnNewSelectionV2, WorkflowSessionLaunchFieldId>;
  const launchConfiguration = launch?.configuration;
  const workspaceWrites = resolveWorkspaceWritesV1(
    authoredSelection.workspaceWrites, launchConfiguration?.workspaceWrites,
  );
  const retainedProviderSessionId = readRetainedProviderSessionIdV1(launchConfiguration?.providerSessionResume);
  const configuredModelSelection = launch && launchConfiguration?.model.value
    ? SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: launchConfiguration.model.updatedAtMs,
      ref: { agentTargetKey: buildBackendTargetKeyV2(launch.agentTarget), providerConnectionId: null,
        modelId: launchConfiguration.model.value } }) : undefined;
  const chosenSelection: typeof authoredSelection = launch ? {
    agentTarget: launch.agentTarget,
    ...(launch.projectContext ? { projectContext: launch.projectContext } : {}),
    ...(launch.modelSelection ?? configuredModelSelection
      ? { modelSelection: launch.modelSelection ?? configuredModelSelection } : {}),
    ...(launch.profileId ? { profileId: launch.profileId } : {}),
    ...(authoredSelection.approvalProfileId !== undefined ? { approvalProfileId: authoredSelection.approvalProfileId }
      : launch.approvalProfileId === undefined ? {} : { approvalProfileId: launch.approvalProfileId }),
    ...(launch.permissionMode ?? launchConfiguration?.permissionIntent.value
      ? { permissionMode: launch.permissionMode ?? launchConfiguration?.permissionIntent.value ?? undefined }
      : {}),
    ...(launchConfiguration ? { permissionModeUpdatedAt: launchConfiguration.permissionIntent.updatedAtMs,
      sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
        updatedAt: Math.max(launchConfiguration.mode.updatedAtMs, launchConfiguration.model.updatedAtMs,
          launchConfiguration.permissionIntent.updatedAtMs,
          ...Object.values(launchConfiguration.options).map(option => option.updatedAtMs)),
        overrides: Object.fromEntries(Object.entries(launchConfiguration.options)
          .map(([id, option]) => [id, { value: option.value, updatedAt: option.updatedAtMs }])),
      }),
      ...(retainedProviderSessionId !== undefined ? {
        providerSessionResume: { kind: 'provider_session.v1' as const, providerSessionId: retainedProviderSessionId },
      } : {}),
    } : {}),
    ...(launch.agentModeId ?? launchConfiguration?.mode.value
      ? { acpSessionModeId: launch.agentModeId ?? launchConfiguration?.mode.value ?? undefined } : {}),
    ...(launch.connectedServices !== undefined ? { connectedServices: launch.connectedServices } : {}),
    ...(launch.capabilitySelection ? { capabilitySelection: launch.capabilitySelection } : {}),
    ...(launch.transcriptStorage ? { transcriptStorage: launch.transcriptStorage } : {}),
    ...(launch.initialToolCalls !== undefined ? { initialToolCalls: launch.initialToolCalls } : {}),
    ...(launch.codingPromptBehaviorOverrides !== undefined ? { codingPromptBehaviorOverrides: launch.codingPromptBehaviorOverrides } : {}),
    ...(launch.terminal ? { terminal: launch.terminal } : {}),
    ...(tools !== undefined
      ? { allowedTools: [...tools], unlistedTools: 'deny' as const }
      : {
          ...(launch.allowedTools ?? launchConfiguration?.allowedTools
            ? { allowedTools: launch.allowedTools ?? launchConfiguration?.allowedTools } : {}),
          ...(launch.unlistedTools ?? launchConfiguration?.unlistedTools
            ? { unlistedTools: launch.unlistedTools ?? launchConfiguration?.unlistedTools } : {}),
        }),
  } : tools !== undefined
    ? { ...authoredSelection, allowedTools: [...tools], unlistedTools: 'deny' as const }
    : authoredSelection;
  return { chosenSelection, sessionChoices, workspaceWrites, launchConfiguration };
}

/** Project accepted launch constraints in the ordinary Session configuration vocabulary. */
export function projectWorkflowSessionConfiguration(
  { chosenSelection: selection, sessionChoices, workspaceWrites, launchConfiguration }: ReturnType<typeof resolveWorkflowSessionAuthoring>,
) {
  const agentTarget = selection.agentTarget;
  const model = agentTarget ? readAuthoredSessionModelSelection({ agentTarget, modelSelection: selection.modelSelection,
    teamCredentialBindings: sessionChoices.teamCredentialBindings }) : null;
  const configuration = launchConfiguration
    ?? (workspaceWrites || selection.sessionConfigOptionOverrides || selection.providerSessionResume ? {
      mode: { value: selection.acpSessionModeId ?? null, updatedAtMs: 0 },
      model: { value: model?.ref.modelId ?? null, updatedAtMs: model?.updatedAt ?? 0 },
      permissionIntent: { value: selection.permissionMode ? parsePermissionIntentAlias(selection.permissionMode) : null,
        updatedAtMs: selection.permissionModeUpdatedAt ?? 0 },
      options: Object.fromEntries(Object.entries(selection.sessionConfigOptionOverrides?.overrides ?? {})
        .map(([key, option]) => [key, { value: option.value, updatedAtMs: option.updatedAt }])),
      ...(selection.providerSessionResume ? { providerSessionResume: selection.providerSessionResume } : {}),
    } : undefined);
  return configuration && workspaceWrites ? { ...configuration, workspaceWrites } : configuration;
}

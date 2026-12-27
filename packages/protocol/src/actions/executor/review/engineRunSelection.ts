import { normalizeExecutionBackendTargetValue, resolveFanoutConnectedServicesSelections, resolveFanoutTeamCredentialModel } from '../executionRuns.js';
import { resolveBackendTargetKeyV2 } from '../../../backends/targets/backendTargetRefV2.js';
import type { ReviewEngineReviewerSelectionV1 } from '../../../reviews/reviewStart.js';

type EngineRunFields = Partial<Omit<ReviewEngineReviewerSelectionV1, 'kind' | 'engineId'>>
  & Readonly<{ connectedServices?: unknown; connectedServicesByBackendTargetKey?: unknown }>;

/** The engine, model and accounts one Review reviewer runs on, as its Run start takes them; null when they contradict each other. */
export function readReviewEngineRunSelectionV1(engineId: string, input: EngineRunFields) {
  const connections = resolveFanoutConnectedServicesSelections(input, [engineId]);
  const team = resolveFanoutTeamCredentialModel(input,
    [input.runnerAgentTarget ? resolveBackendTargetKeyV2(input.runnerAgentTarget) : engineId]);
  if (!connections.ok || !team.ok) return null;
  const connected = connections.selections.get(engineId)!;
  return {
    backendTarget: normalizeExecutionBackendTargetValue(engineId),
    ...(input.runnerAgentTarget ? { runnerAgentTarget: input.runnerAgentTarget } : {}),
    ...(input.launchProfileId ? { launchProfileId: input.launchProfileId } : {}),
    ...(input.childSelection ? { childSelection: input.childSelection } : {}),
    ...(typeof input.modelId === 'string' ? { modelId: input.modelId } : {}),
    ...(input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {}),
    ...(team.selection ? { modelId: team.selection.modelId, teamCredentialModel: team.selection } : {}),
    ...(input.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: input.sessionConfigOptionOverrides } : {}),
    ...(input.workspaceWrites ? { workspaceWrites: input.workspaceWrites } : {}),
    ...(input.capabilitySelection === undefined ? {} : { capabilitySelection: input.capabilitySelection }),
    ...(input.codingPromptBehaviorOverrides === undefined ? {} : { codingPromptBehaviorOverrides: input.codingPromptBehaviorOverrides }),
    ...(connected.bindings !== undefined ? { connectedServices: connected.bindings } : {}),
    ...(connected.defaultServiceIds.length > 0 ? { connectedServicesDefaultServiceIds: connected.defaultServiceIds } : {}),
    ...(input.secretReferenceOverlay ? { secretReferenceOverlay: input.secretReferenceOverlay } : {}),
    ...(input.presetSecretReferences ? { presetSecretReferences: input.presetSecretReferences } : {}),
    ...(input.requiredMachineSecretNames ? { requiredMachineSecretNames: input.requiredMachineSecretNames } : {}),
  };
}

import { normalizeExecutionBackendTargetValue, resolveFanoutConnectedServicesSelections, resolveFanoutTeamCredentialModel } from '../executionRuns.js';
import { resolveBackendTargetKeyV2 } from '../../../backends/targets/backendTargetRefV2.js';
import { requiresReviewWorkflowCompositionV1, ReviewReviewerChangeV1Schema, ReviewStartInputSchema, type ReviewEngineReviewerSelectionV1 } from '../../../reviews/reviewStart.js';
import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '../../actionIds.js';
import { TeamCredentialProviderModelSelectionV1Schema, type TeamCredentialProviderModelSelectionV1 } from '../../../teams/credentials/resourceV1.js';
import { readBackgroundRunSignInNeedsV1, selectWorkflowStepSignInGrantsV1 } from '../../../workflows/workflowRunSignInsV1.js';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE } from '../../../connect/pluginConnectedAccountAuthenticationV2.js';
import { createActionExecuteFailureError } from '../../actionExecutionResult.js';
import type { prepareBorrowedBackgroundRunModelV1 } from '../../../execution/runs/borrowedPoolModelV1.js';
import { readRecord } from '../../../inputs/inputRecords.js';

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

/** Resolve the first direct runner's choices. A scoped attached Review names its Session. */
export function readInitialReviewEngineRunSelectionV1(input: unknown, { allowAttached = false } = {}) {
  const review = ReviewStartInputSchema.safeParse(input);
  if (!review.success || review.data.reviewRound || requiresReviewWorkflowCompositionV1(review.data)) return undefined;
  if (review.data.target?.kind !== 'detached' && (!allowAttached || !review.data.sessionId)) return undefined;
  const reviewer = review.data.reviewers[0];
  if (reviewer?.kind !== 'engine') return undefined;
  const selection = readReviewEngineRunSelectionV1(reviewer.engineId, { ...review.data, ...reviewer });
  if (!selection) return undefined;
  const choice = ReviewReviewerChangeV1Schema.parse({ kind: reviewer.kind, engineId: reviewer.engineId,
    runnerAgentTarget: reviewer.runnerAgentTarget, connectedServices: selection.connectedServices,
    modelId: selection.modelId, modelSelection: selection.modelSelection, teamCredentialModel: selection.teamCredentialModel });
  return { reviewer: choice, selection: { ...selection, cwd: reviewer.cwd ?? review.data.cwd } };
}

/** A direct Review carries the resolved Team model on its existing reviewer selection. */
export async function prepareBorrowedInitialReviewModelV1(input: unknown, { allowAttached = false, selectBorrowedModel }: {
  allowAttached?: boolean;
  selectBorrowedModel(selection: NonNullable<ReturnType<typeof readInitialReviewEngineRunSelectionV1>>['selection']): ReturnType<typeof prepareBorrowedBackgroundRunModelV1>;
}): Promise<Awaited<ReturnType<typeof prepareBorrowedBackgroundRunModelV1>>> {
  const choice = readInitialReviewEngineRunSelectionV1(input, { allowAttached });
  if (!choice) return { defaultsByAgentTargetKey: {} };
  const attached = readRecord(readRecord(input).target).kind !== 'detached';
  const selection = choice.selection;
  // Attached Reviews inherit the Session's account unless this start names a connected account or pool.
  if (attached && !Object.values(selection.connectedServices?.bindingsByServiceId ?? {}).some(binding => binding.source === 'connected')) {
    return { defaultsByAgentTargetKey: {} };
  }
  const picked = await selectBorrowedModel(attached
    ? { ...selection, connectedServicesDefaultServiceIds: undefined }
    : selection);
  if (!picked.input) return picked;

  const { reviewers, connectedServicesByBackendTargetKey, modelSelection, ...review } = readRecord(input);
  const { modelSelection: authoredModel, ...reviewer } = readRecord(Array.isArray(reviewers) ? reviewers[0] : undefined);
  const { connectedServices, teamCredentialModel } = picked.input;
  return { ...picked, input: { ...review, reviewers: [{ ...reviewer, connectedServices, teamCredentialModel,
    modelId: readRecord(teamCredentialModel).modelId }] } };
}

/** What this direct Run or Review explicitly asks the requester to bring. */
export function readDirectStartSignInSelectionV1(actionId: string, input: unknown, { allowAttached = false } = {}) {
  const run = actionId === EXECUTION_RUN_START_ACTION_ID_V1 ? input
    : actionId === REVIEW_START_ACTION_ID_V1 ? readInitialReviewEngineRunSelectionV1(input, { allowAttached })?.selection : undefined;
  const needs = readBackgroundRunSignInNeedsV1(run);
  return { providerConnectionIds: needs.providerConnectionIds,
    needsConnectedAccount: needs.connectedServices.some(choice => !selectWorkflowStepSignInGrantsV1(undefined, choice).ok) };
}

/** The directly shared model one detached start runs on. A new round reads it from the choices its person kept. */
export function readDetachedStartDirectTeamModelV1(actionId: string, input: unknown, roundInput?: unknown): TeamCredentialProviderModelSelectionV1 | undefined {
  const selection = actionId === EXECUTION_RUN_START_ACTION_ID_V1 ? input
    : actionId === REVIEW_START_ACTION_ID_V1 ? readInitialReviewEngineRunSelectionV1(input)?.selection
      : actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 ? roundInput : undefined;
  const model = TeamCredentialProviderModelSelectionV1Schema.safeParse(readRecord(selection).teamCredentialModel);
  return model.success && model.data.deliveryMode === 'direct' ? model.data : undefined;
}

/** A start without a sealed requester grant can only bring the selected Providers. */
export function readDetachedStartProviderConnectionIdsV1(selection: ReturnType<typeof readDirectStartSignInSelectionV1>) {
  if (selection.needsConnectedAccount) {
    throw createActionExecuteFailureError({
      ok: false,
      errorCode: 'hosted_worker_use_not_allowed',
      error: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE,
      effectAttempted: false,
    });
  }
  return selection.providerConnectionIds;
}

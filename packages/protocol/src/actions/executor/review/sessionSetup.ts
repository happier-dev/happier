import { parseBackendTargetKeyV2, resolveBackendTargetKeyV2 } from '../../../backends/targets/backendTargetRefV2.js';
import { withExecutionRunStartFailureDetails } from '../../../execution/runs/responseSchemas.js';
import { tryNormalizeExecutionBackendOptionValue } from '../../../inputs/inputOptions.js';
import { projectSessionModelRefToExecutionModelSelection } from '../../../providers/selection/v2.js';
import { ReviewReviewerSelectionV1Schema, type ReviewReviewerSelectionV1, type ReviewStartInput } from '../../../reviews/reviewStart.js';
import { describeSessionSelectionUnavailableV1, readRolesOnSessionSetupV1, type SessionAgentStartSelectionV1, type SessionSetupReviewerV1 } from '../../../sessions/agentStartSelectionV1.js';
import type { ActionExecuteFailure } from '../../actionExecutionResult.js';
import { AgentStartBaselineSelectionErrorV1, resolveAgentStartBaselineSelectionV1 } from '../agentStartBaselineSelectionV1.js';
import { isCallerEngineV1 } from '../agentStartAdmission.js';
import { readCapturedSessionModel } from '../sessionSpawn.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../types.js';

type SessionSetup = NonNullable<Awaited<ReturnType<NonNullable<ActionExecutorDeps['readReviewSessionSetup']>>>>;

/** Any of these is a setup of the reviewer's own, on the reviewer or as the Review's default for all. */
const OWN_SETUP_FIELDS = ['runnerAgentTarget', 'modelId', 'modelSelection', 'teamCredentialModel', 'connectedServices',
  'connectedServicesByBackendTargetKey', 'connectedServicesDefaultServiceIds', 'childSelection', 'launchProfileId', 'profileId'];

/** The Session's own Agent brings the setup its admission read; no second read. */
async function readCallerSetup(context: ActionExecutorContext, reviewers: readonly SessionSetupReviewerV1[]): Promise<SessionSetup | null> {
  const baseline = context.agentStartContext?.baseline;
  if (!baseline?.configuration?.agentTarget) return null;
  const { configuration, configuration: { agentTarget } } = baseline;
  const agentTargetKey = resolveBackendTargetKeyV2(agentTarget);
  const roles = context.agentStartContext?.roles;
  const roleIds = await readRolesOnSessionSetupV1(reviewers, agentTargetKey, async () => roleId => {
    const role = roles?.[roleId];
    return !role || role.engine !== undefined && !isCallerEngineV1(role.engine, baseline);
  });
  if (!roleIds) return null;
  const model = baseline.appliedTeamModelSelection ?? readCapturedSessionModel({ baseline });
  return { agentTargetKey, roleIds, selection: {
    status: 'applied', backendTarget: agentTarget, modelId: model?.ref.modelId ?? null,
    ...(model ? projectSessionModelRefToExecutionModelSelection(model.ref) : {}),
    connectedServices: configuration.connectedServices ?? null,
    ...(baseline.appliedReasoningEffort ? { reasoningEffort: { ...baseline.appliedReasoningEffort } } : {}),
  } };
}

async function readSetup(input: Readonly<{ deps: ActionExecutorDeps; context: ActionExecutorContext; sessionId: string;
  serverId?: string | null; reviewers: readonly SessionSetupReviewerV1[] }>): Promise<SessionSetup | null> {
  const caller = input.context.actionCaller;
  if (caller?.kind === 'session') return caller.sessionId === input.sessionId ? await readCallerSetup(input.context, input.reviewers) : null;
  // A person's start and a Workflow's; other callers keep the start they have.
  if (caller !== undefined && caller.kind !== 'host' && caller.kind !== 'workflowRun') return null;
  return await input.deps.readReviewSessionSetup?.({ sessionId: input.sessionId, serverId: input.serverId,
    reviewers: input.reviewers }, input.context) ?? null;
}

function refuse(errorCode: string, error: string, selection?: Extract<SessionAgentStartSelectionV1, { status: 'unavailable' }>): ActionExecuteFailure {
  return { ok: false, errorCode, error, ...(selection?.failureCause ? { failureCause: selection.failureCause } : {}),
    details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
}

/**
 * A reviewer that is the Session's own Agent and names nothing runs like the Session: on its Provider, model and
 * accounts. A Role that names no engine is no setup either. Its Run starts apart from the Session, so the start names that setup, once, and every later round keeps it.
 */
export async function takeReviewSessionSetupV1(input: Readonly<{ reviewInput: ReviewStartInput; deps: ActionExecutorDeps;
  context: ActionExecutorContext; sessionId: string; serverId?: string | null }>): Promise<Readonly<{ ok: true; reviewInput: ReviewStartInput }> | ActionExecuteFailure> {
  const { reviewInput } = input;
  const readOpenReviewer = (reviewer: ReviewReviewerSelectionV1): SessionSetupReviewerV1 | null => {
    const named: Readonly<Record<string, unknown>> = { ...reviewInput, ...reviewer };
    if (reviewer.kind !== 'engine' || OWN_SETUP_FIELDS.some(field => named[field] !== undefined)) return null;
    const agentTargetKey = tryNormalizeExecutionBackendOptionValue(reviewer.engineId);
    const roleId = reviewer.roleId ?? reviewInput.roleId;
    return agentTargetKey ? { agentTargetKey, ...(roleId ? { roleId } : {}) } : null;
  };
  const reviewers = (reviewInput.steps?.flatMap(step => step.reviewers) ?? reviewInput.reviewers)
    .flatMap(reviewer => readOpenReviewer(reviewer) ?? []);
  const setup = reviewers.length > 0 ? await readSetup({ ...input, reviewers }) : null;
  if (!setup) return { ok: true, reviewInput };
  const { agentTargetKey, roleIds, selection } = setup;
  let connectedServices: ReturnType<typeof resolveAgentStartBaselineSelectionV1>['connectedServices'];
  try {
    ({ connectedServices } = resolveAgentStartBaselineSelectionV1({ targetKey: agentTargetKey, profileId: undefined, connectedServices: undefined },
      { agentTarget: parseBackendTargetKeyV2(agentTargetKey),
        ...(selection.status === 'applied' ? { connectedServices: selection.connectedServices }
          : selection.reason === 'direct_custody' ? { directParentCustody: true } : {}) }));
  } catch (error) {
    if (!(error instanceof AgentStartBaselineSelectionErrorV1)) throw error;
    return refuse(error.code, "Choose a model or an account for the reviewer. The Session runs on a Team credential that can't be passed on.");
  }
  if (selection.status !== 'applied') return refuse('execution_run_parent_selection_unavailable',
    describeSessionSelectionUnavailableV1('the reviewer', selection.failureCause), selection);
  const { modelSelection, teamCredentialModel, reasoningEffort } = selection;
  const take = (reviewer: ReviewReviewerSelectionV1): ReviewReviewerSelectionV1 => {
    const open = readOpenReviewer(reviewer);
    if (reviewer.kind !== 'engine' || open?.agentTargetKey !== agentTargetKey || open.roleId && !roleIds.includes(open.roleId)) return reviewer;
    const options = reviewer.sessionConfigOptionOverrides;
    const inheritsEffort = reasoningEffort && !options?.overrides[reasoningEffort.optionId]
      && !reviewInput.sessionConfigOptionOverrides?.overrides[reasoningEffort.optionId];
    return ReviewReviewerSelectionV1Schema.parse({ ...reviewer,
      // A Session on its Agent's own unnamed model keeps the reviewer there too, not on the Account's default Provider.
      ...(teamCredentialModel ? { teamCredentialModel } : { modelSelection: modelSelection ?? null }),
      ...(connectedServices ? { connectedServices } : teamCredentialModel ? {} : { connectedServices: null }),
      ...(inheritsEffort ? { sessionConfigOptionOverrides: {
        v: 1 as const, updatedAt: options?.updatedAt ?? 0,
        overrides: { ...options?.overrides, [reasoningEffort.optionId]: { value: reasoningEffort.value, updatedAt: 0 } },
      } } : {}),
    });
  };
  return { ok: true, reviewInput: { ...reviewInput, reviewers: reviewInput.reviewers.map(take),
    ...(reviewInput.steps ? { steps: reviewInput.steps.map(step => ({ ...step, reviewers: step.reviewers.map(take) })) } : {}) } };
}

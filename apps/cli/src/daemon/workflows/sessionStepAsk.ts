import { resolveSessionPlanModeId, type AgentSessionModeDescriptor } from '@happier-dev/agents/sessionModes';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isExternalRestrictedApprovalProfileIdV1, workflowTriggerRequiresAskV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { assertNonEscalatingPermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { AgentSessionConfigurationSnapshotV1 } from '@happier-dev/protocol/runtime/agentSessionV1';
import { deriveWorkflowSessionInputAskRequestIdV1, deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { WorkflowAcceptedOriginV1, WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { readWorkflowActionApprovalSettlement } from './actionApproval';
import type { WorkflowSessionConversation } from './sessionStepExecutor';
import type { WorkflowActionExecutor, WorkflowStepExecutionResult, WorkflowStepExecutor } from './coordinator';
import type { enqueueWorkflowSessionInput } from './stepExecution';

type StepParams = Parameters<WorkflowStepExecutor>[0];
type HeldAsk = Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'action' }>;

const inputOf = (params: StepParams) => ({ purpose: 'invocation' as const, runId: params.runId,
  invocationRecordId: params.invocationRecordId ?? params.invocation.logicalInvocationRecordId });

export function readHeldSessionStepAsk(params: StepParams): HeldAsk | null {
  const { execution } = params.invocation;
  return execution?.kind === 'action' && execution.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
    && execution.actionRequestId === deriveWorkflowSessionInputAskRequestIdV1(inputOf(params)) ? execution : null;
}

export function workflowTriggerRequiresAsk(
  origin: WorkflowAcceptedOriginV1 | undefined, automationCause?: StepParams['automationCause'],
): boolean {
  const starterSurface = origin?.actionPolicy?.surface;
  const personStarted = (!automationCause || automationCause.kind === 'manual')
    && origin?.authenticatedStarterV1 !== undefined
    && (starterSurface === 'ui' || starterSurface === 'cli' || starterSurface === 'plugin');
  return origin?.triggerAsks === true || (!personStarted && workflowTriggerRequiresAskV1(origin?.actionPolicy));
}

/** Settle a new Session's permission after the start has resolved its authored and saved choices. */
export function resolveWorkflowAskSessionPermission<T extends string>(mode: T | undefined): T | 'default' {
  return assertNonEscalatingPermissionMode({ requestedMode: mode ?? 'default', callerMode: 'default' }).ok
    ? mode ?? 'default' : 'default';
}

export function retainWorkflowAskPlanMode(
  agent: Readonly<{ agentId: string; sessionModeDescriptor?: AgentSessionModeDescriptor }> | undefined,
  modeId: string | null | undefined,
): string | undefined {
  return modeId && agent && modeId === resolveSessionPlanModeId(agent.agentId, agent.sessionModeDescriptor) ? modeId : undefined;
}

export function resolveWorkflowAskSessionConfiguration(
  agent: Parameters<typeof retainWorkflowAskPlanMode>[0],
  agentModeId: string | undefined,
  permissionMode: AgentSessionConfigurationSnapshotV1['permissionIntent']['value'] | undefined,
  configuration: AgentSessionConfigurationSnapshotV1 | undefined,
) {
  const resolvedMode = resolveWorkflowAskSessionPermission(permissionMode ?? configuration?.permissionIntent.value ?? undefined);
  const retainedModeId = retainWorkflowAskPlanMode(agent, agentModeId ?? configuration?.mode.value);
  const updatedAtMs = configuration?.permissionIntent.updatedAtMs ?? 0;
  return {
    permissionMode: resolvedMode,
    agentModeId: retainedModeId,
    configuration: {
      ...configuration,
      mode: { value: retainedModeId ?? null, updatedAtMs: configuration?.mode.updatedAtMs ?? updatedAtMs },
      model: configuration?.model ?? { value: null, updatedAtMs },
      options: configuration?.options ?? {},
      permissionIntent: { value: resolvedMode, updatedAtMs },
      workspaceWrites: resolveWorkspaceWritesV1(configuration?.workspaceWrites, 'ask'),
    } satisfies AgentSessionConfigurationSnapshotV1,
  };
}

/**
 * "Ask me" at a trigger rules the work its Run starts. A Session this Run didn't create keeps its own mode, so where that
 * mode changes things by itself nobody would be asked: there the person sees each step's message first.
 */
export function sessionStepAsksFirst(params: StepParams, existing: Pick<WorkflowSessionConversation, 'origin'>, mode: string | undefined): boolean {
  const policy = params.origin?.actionPolicy;
  const { origin } = existing;
  const createdByThisRun = origin?.kind === 'run_step' ? origin.runId === params.runId
    // A Discussion participant's slot is the creation key of the step that started it.
    : origin?.discussionParticipant?.participantSlotId.startsWith(`workflow:${params.runId}:`) === true;
  return !createdByThisRun
    && params.execution.approvalProfileId === undefined
    && (workflowTriggerRequiresAsk(params.origin, params.automationCause)
      || (policy?.approvalProfileSource === 'outside_start'
        && isExternalRestrictedApprovalProfileIdV1(policy.approvalProfileId)))
    && !assertNonEscalatingPermissionMode({ requestedMode: mode ?? 'default', callerMode: 'default' }).ok;
}

/** What the person allows: the exact text, and by name everything that travels beside it. */
export function describeSessionStepAsk(sessionId: string, text: string,
  sidecars?: Pick<Parameters<typeof enqueueWorkflowSessionInput>[0], 'attachments' | 'mentions' | 'review'>,
): { sessionId: string; message: string } {
  const beside = [
    ['Attached', sidecars?.attachments?.map(({ presentation }) => presentation.label) ?? []],
    ['Mentioned', sidecars?.mentions?.map(({ label, token }) => label ?? token) ?? []],
    ['Review', sidecars?.review ? [sidecars.review.reviewId] : []],
  ] as const;
  const lines = beside.flatMap(([title, names]) => names.length ? [`${title}: ${names.join(', ')}`] : []);
  return { sessionId, message: lines.length ? `${text}\n\n${lines.join('\n')}` : text };
}

const contextOf = async (action: WorkflowActionExecutor, params: StepParams, workDepth: number) => ({
  ...await action.buildContext({ runId: params.runId, invocationRecordId: inputOf(params).invocationRecordId,
    authorization: params.authorization, workDepth, workspace: params.workspace,
    ...(params.source ? { source: params.source } : {}), ...(params.origin ? { origin: params.origin } : {}),
    ...(params.originSessionId ? { originSessionId: params.originSessionId } : {}),
    ...(params.automationCause ? { automationCause: params.automationCause } : {}),
    ...(params.signal ? { signal: params.signal } : {}) }),
  actionRequestId: deriveWorkflowSessionInputAskRequestIdV1(inputOf(params)),
});

/** Null when nothing asks, so the step sends its input as usual. */
export async function askBeforeSessionStepInput(action: WorkflowActionExecutor, params: StepParams, workDepth: number,
  input: HeldAsk['input']): Promise<WorkflowStepExecutionResult | null> {
  const context = await contextOf(action, params, workDepth);
  // Only the question comes from this Action. Its invocation is never run: the step sends the input.
  const prepared = await action.executor.prepare(SESSION_MESSAGE_SEND_ACTION_ID_V1, input, context, { resolveWorkflowApproval: true });
  if (prepared.kind === 'ready') return null;
  if (!prepared.result.ok) return { kind: 'failed', code: prepared.result.errorCode,
    ...(prepared.result.failureCause ? { failureCause: prepared.result.failureCause } : {}) };
  const question = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(prepared.result.result);
  if (!question.success) return { kind: 'failed', code: 'invalid_action_output' };
  await params.onExecutionObservation?.({ execution: { kind: 'action', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
    actionRequestId: context.actionRequestId, localInputId: deriveWorkflowSessionInputLocalIdV2(inputOf(params)),
    input, output: question.data } });
  return { kind: 'needs_attention', code: 'approval_required' };
}

/** Null once the person said yes. */
export async function settleSessionStepAsk(action: WorkflowActionExecutor, params: StepParams, workDepth: number,
  held: HeldAsk): Promise<WorkflowStepExecutionResult | null> {
  const context = await contextOf(action, params, workDepth);
  const settlement = await readWorkflowActionApprovalSettlement({ runId: params.runId, execution: held, read: async artifactId => {
    const prepared = await action.executor.prepare('approval.request.get', { artifactId }, context);
    const read = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
    return read.ok ? read.result : null;
  } });
  if (settlement?.kind === 'completed') return null;
  if (settlement?.kind === 'outcome_uncertain') return settlement;
  if (settlement?.kind === 'failed') return { kind: 'failed', code: settlement.code ?? 'action_failed',
    ...(settlement.failureCause === undefined ? {} : { failureCause: settlement.failureCause }) };
  return { kind: 'needs_attention', code: settlement?.code ?? 'approval_unavailable' };
}

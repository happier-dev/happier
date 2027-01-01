import type { SessionModeKind } from '@happier-dev/agents';
import { applySessionModePermissionCeiling } from '@happier-dev/agents/sessionModes';
import type { ActionId, ActionExecutorContext, ActionExecuteResult } from '@happier-dev/protocol';
import {
  EXECUTION_RUN_SEND_ACTION_ID_V1,
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_MODE_SET_ACTION_ID_V1,
  SESSION_PLAN_OFFER_ACTION_ID_V1,
  SESSION_WAKE_SCHEDULE_ACTION_ID_V1,
  WORKFLOW_RUN_START_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { ActionDefinitionV1Schema, type ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import type { WorkStartPreferencesV1 } from '@happier-dev/protocol/sessions/workStartPreferencesV1';
import { readAgentStartActionV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { ExecutionRunActionPermissionModeSchema } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { readActionSessionTargetField } from '@happier-dev/protocol/actions/executor/sessionTargets';
import { normalizeSessionTargetV1, type ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { parseSessionPermissionModeAlias } from '@happier-dev/protocol/sessions/metadata/permission-modes';
import type { PermissionMode } from '@/api/types';
import { readAdmittedReviewVerificationActionRefusal, type ReviewVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import { resolveCausalPermissionMode } from './causalPermissionMode';
import { isActionOpenInToolList } from './toolListActions';

export const PLAN_HOLD_AGENT_GUIDANCE = 'Show your plan and wait for the person to start work.';

export function refuseSessionPlanConfinement() {
  return { ok: false as const, errorCode: 'session_plan_confinement_unavailable',
    error: `This host cannot put the current Agent into Plan mode. ${PLAN_HOLD_AGENT_GUIDANCE}` };
}

/** Changes no file and sets nobody else to work: it adds a report to the caller's own transcript. */
const OWN_SESSION_REPORT_ACTION_ID = 'session.update.post';
/** Changes no file and decides nothing: it shows the unfinished result of the step that the caller is working on. */
const OWN_STEP_DRAFT_ACTION_ID = 'workflow.run.invocations.publish_draft';
const STEP_RECORD_READ_ACTION_ID = 'workflow.run.invocations.get';

function hasHappierActionEffectCeiling(permissionMode: PermissionMode): boolean {
  return permissionMode === 'read-only' || permissionMode === 'plan';
}

function targetsCallerSession(
  input: unknown,
  targetField: string,
  caller: ActionSessionAddressV1,
  defaultSessionId: string | null | undefined,
): boolean {
  const operand = readActionSessionTargetField(readRecord(input), targetField);
  if (operand === undefined) return defaultSessionId === caller.sessionId;

  try {
    const target = normalizeSessionTargetV1(operand);
    if (typeof target === 'string') return target === caller.sessionId;
    if (target.selector === 'self') return (target.of ?? defaultSessionId) === caller.sessionId;
    if (target.selector === 'sessions' && target.addresses.length === 1) {
      const [address] = target.addresses;
      return address?.sessionId === caller.sessionId && address.serverId === caller.serverId;
    }
    return false;
  } catch {
    return false;
  }
}

/** Action effects enforce the ceiling; ordinary confirmation stays with the Action executor. */
export type HappierActionPermissionResult =
  | Readonly<{ decision: 'approved'; confinedRunInput?: Readonly<Record<string, unknown>>;
      /** Only for the step whose record names this caller; the ingress reads that record before it runs the Action. */
      ownStepOnly?: true }>
  | Readonly<{ decision: 'denied'; reasonCode: 'permission_exceeds_ceiling'; rationale: string }>;

export function resolveHappierActionPermission(params: Readonly<{
  spec: Pick<ActionDefinitionV1, 'id' | 'sideEffectClass' | 'sessionTarget'>;
  permissionMode: PermissionMode;
  sessionModeKind?: SessionModeKind | null;
  waitingPlanOffer?: boolean;
  input: unknown;
  callerSession?: ActionSessionAddressV1;
  /** The host's own fact that a Session's Agent is calling. A Run has `callerSession` too, but it is its lead's. */
  callerIsSession?: boolean;
  /** The host's own fact that a background Run without a Session is calling. */
  callerIsDetachedRun?: boolean;
  defaultSessionId?: string | null;
  reviewVerification?: ReviewVerificationScopeV1;
}>): HappierActionPermissionResult {
  const operands = readRecord(params.input);
  // These Actions publish to this Session without starting work.
  const postsInOwnSession = params.callerIsSession === true
    && (params.spec.id === OWN_SESSION_REPORT_ACTION_ID || params.spec.id === SESSION_PLAN_OFFER_ACTION_ID_V1)
    && params.callerSession !== undefined
    && targetsCallerSession(operands, 'sessionId', params.callerSession, params.defaultSessionId);
  if (postsInOwnSession || params.spec.sideEffectClass === 'none' || params.spec.sideEffectClass === 'read') {
    return { decision: 'approved' };
  }
  if (params.waitingPlanOffer) {
    return { decision: 'denied', reasonCode: 'permission_exceeds_ceiling',
      rationale: 'The plan is waiting. The person starts it on the card.' };
  }
  // A Workflow step's Agent is a Session or a background Run. A helper Run of that Session is neither.
  if (params.spec.id === OWN_STEP_DRAFT_ACTION_ID && hasHappierActionEffectCeiling(params.permissionMode)
    && (params.callerIsDetachedRun === true || (params.callerIsSession === true && params.callerSession !== undefined))) {
    return { decision: 'approved', ownStepOnly: true };
  }
  const start = params.sessionModeKind === 'plan' && params.callerIsSession === true
    ? readAgentStartActionV1(params.spec.id) : undefined;
  if (start?.kind === 'execution_run' && start.source === 'subagents_plan'
    && params.callerSession && targetsCallerSession(operands, 'sessionId', params.callerSession, params.defaultSessionId)
    && operands.target === undefined && (operands.intent === undefined || operands.intent === start.intent)
    && (operands.workspaceWrites === undefined || operands.workspaceWrites === 'ask' || operands.workspaceWrites === 'deny')
    && ExecutionRunActionPermissionModeSchema.safeParse(operands.permissionMode ?? 'read_only').data === 'read_only') {
    // The Run's existing launch policy must enforce the ceiling even after the lead leaves Plan.
    return { decision: 'approved', confinedRunInput: { ...operands, permissionMode: 'read_only', workspaceWrites: 'deny' } };
  }
  const verificationRefusal = params.permissionMode === 'read-only'
    ? readAdmittedReviewVerificationActionRefusal(params.reviewVerification, params.spec.id, params.input)
    : undefined;
  const asksToEnterPlan = params.sessionModeKind !== 'plan' && params.callerIsSession === true
    && params.spec.id === SESSION_MODE_SET_ACTION_ID_V1 && operands.modeId === 'plan'
    && params.callerSession !== undefined
    && targetsCallerSession(params.input, 'sessionId', params.callerSession, params.defaultSessionId);
  return hasHappierActionEffectCeiling(params.permissionMode)
    && verificationRefusal !== null
    && !asksToEnterPlan
    ? {
        decision: 'denied',
        reasonCode: 'permission_exceeds_ceiling',
        rationale: verificationRefusal !== undefined
          ? `permission_exceeds_ceiling: ${verificationRefusal}`
          : params.sessionModeKind === 'plan' || params.permissionMode === 'plan'
            ? `permission_exceeds_ceiling: This Action is unavailable in plan mode. ${PLAN_HOLD_AGENT_GUIDANCE}`
            : `permission_exceeds_ceiling: This Action is unavailable in ${params.permissionMode} mode.`,
      }
    : { decision: 'approved' };
}

type ActionPermissionWitness = Pick<AcpPermissionCallContext, 'causalPermissionAuthority' | 'callerPermissionMode'>;

/** Execution backstop for Agents that can reach Happier tools without a native permission offer. */
function resolveHappierActionIngressMode(
  currentMode: string | null,
  witness: ActionPermissionWitness | null,
  sessionModeKind: SessionModeKind | null | undefined,
): PermissionMode {
  const callerPermissionMode = parseSessionPermissionModeAlias(witness?.callerPermissionMode ?? '');
  const currentPermissionMode = parseSessionPermissionModeAlias(currentMode ?? '')
    ?? callerPermissionMode
    ?? 'default';
  const effective = witness?.causalPermissionAuthority ? resolveCausalPermissionMode({
    currentPermissionMode,
    context: {
      causalPermissionAuthority: witness.causalPermissionAuthority,
      ...(witness.callerPermissionMode ? { callerPermissionMode: witness.callerPermissionMode } : {}),
    },
  }) : callerPermissionMode ? resolveEffectivePermissionMode({
    currentMode: callerPermissionMode,
    admittedPermissionCeiling: parseAgentPermissionIntentV1Alias(currentPermissionMode),
  }) : null;
  const permissionMode = effective?.ok ? effective.effectiveMode : currentPermissionMode;
  return applySessionModePermissionCeiling(
    currentPermissionMode === 'read-only' && sessionModeKind === 'plan' ? 'read-only' : permissionMode, sessionModeKind,
  );
}

/**
 * The Workflow engine writes into a step's record which Session or background Run received that step's input.
 * The input only says which record to read; whoever that record names is the step's Agent.
 */
async function refuseUnlessOwnStep(
  executor: Parameters<typeof createHappierActionIngressExecutor>[0]['executor'],
  caller: Readonly<{ sessionId?: string; runId?: string }>,
  input: unknown,
  context: ActionExecutorContext | undefined,
): Promise<Extract<ActionExecuteResult, { ok: false }> | null> {
  const refused = { ok: false as const, errorCode: 'permission_exceeds_ceiling',
    error: 'permission_exceeds_ceiling: In this mode an Agent can publish only the draft of its own step. Use the runId and invocation from the instructions of this step; if they are right, try again shortly.' };
  const { runId, invocation } = readRecord(input);
  const { recordId } = readRecord(invocation);
  if (typeof runId !== 'string' || typeof recordId !== 'string') return refused;
  const read = await executor.execute(STEP_RECORD_READ_ACTION_ID, { runId, invocationId: recordId },
    { ...context, actionRequestId: undefined });
  if (!read.ok) return read;
  const row = readRecord(readRecord(read.result).invocation);
  const index = readRecord(row.index);
  const execution = readRecord(readRecord(row.progress).execution);
  const isOwn = caller.runId !== undefined
    ? execution.kind === 'detached_run' && execution.runId === caller.runId
    : execution.kind === 'session' && caller.sessionId !== undefined && execution.sessionId === caller.sessionId;
  return isOwn && index.runId === runId && index.id === recordId ? null : refused;
}

export function createHappierActionIngressExecutor(params: Readonly<{
  executor: { execute(actionId: ActionId, input: unknown, context?: ActionExecutorContext): Promise<ActionExecuteResult> };
  readPermission(): Readonly<{
    mode: string | null;
    witness: ActionPermissionWitness | null;
    sessionModeKind?: SessionModeKind | null;
    waitingPlanOffer?: boolean;
    reviewVerification?: ReviewVerificationScopeV1;
    workStartPreferencesV1?: WorkStartPreferencesV1;
    /** The Agent's closed tool list; absent when unlisted tools are asked about. */
    onlyTools?: readonly string[];
  }>;
  callerSession?: ActionSessionAddressV1;
  callerIsSession?: boolean;
  /** The background Run that is calling; absent for a Session and for the helper Runs of a Session. */
  callerRunId?: string;
  readPlanModeId?: () => string | null;
}>) {
  return {
    async execute(actionId: ActionId, input: unknown, context?: ActionExecutorContext, definition?: ActionDefinitionV1): Promise<ActionExecuteResult> {
      const { mode, witness, sessionModeKind: currentSessionModeKind, waitingPlanOffer, reviewVerification, onlyTools, workStartPreferencesV1 } = params.readPermission();
      let sessionModeKind = currentSessionModeKind;
      if (onlyTools && !isActionOpenInToolList(onlyTools, actionId, input)) {
        return { ok: false, errorCode: 'unlisted_tool_denied', error: `The Action ${actionId} isn't in this Agent's tool list.` };
      }
      if (workStartPreferencesV1?.bigWork === 'show_plan_first' && sessionModeKind !== 'plan'
        && params.callerIsSession && params.callerSession
        && (readAgentStartActionV1(actionId) || actionId === EXECUTION_RUN_SEND_ACTION_ID_V1
          || actionId === WORKFLOW_RUN_START_ACTION_ID_V1 || actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID
          || actionId === SESSION_WAKE_SCHEDULE_ACTION_ID_V1
          || (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
            && !targetsCallerSession(input, 'sessionId', params.callerSession, context?.defaultSessionId)))) {
        const planModeId = params.readPlanModeId?.();
        if (!planModeId) return refuseSessionPlanConfinement();
        const entered = await params.executor.execute(SESSION_MODE_SET_ACTION_ID_V1,
          { sessionId: params.callerSession.sessionId, modeId: planModeId },
          { ...context, actionRequestId: undefined });
        if (!entered.ok) return entered;
        sessionModeKind = 'plan';
      }
      const permissionMode = resolveHappierActionIngressMode(mode, witness,
        sessionModeKind === 'ask-first' && params.callerIsSession === false ? null : sessionModeKind);
      if (waitingPlanOffer || hasHappierActionEffectCeiling(permissionMode)) {
        let spec = definition ?? findActionSpec(actionId);
        if (!spec && parseQualifiedPluginActionId(actionId)) {
          const discovery = await params.executor.execute('action.spec.get', { id: actionId }, context);
          if (!discovery.ok) return discovery;
          const result = discovery.result;
          const parsed = ActionDefinitionV1Schema.safeParse(
            result && typeof result === 'object' && 'actionSpec' in result ? result.actionSpec : undefined,
          );
          if (!parsed.success || parsed.data.id !== actionId) {
            return { ok: false, errorCode: 'action_disabled', error: 'Action is unavailable' };
          }
          spec = parsed.data;
        }
        if (spec) {
          const decision = resolveHappierActionPermission({
            spec, permissionMode, sessionModeKind, waitingPlanOffer, input, callerSession: params.callerSession, defaultSessionId: context?.defaultSessionId,
            callerIsSession: params.callerIsSession, callerIsDetachedRun: params.callerRunId !== undefined,
            reviewVerification: sessionModeKind === 'plan' ? undefined
              : reviewVerification ?? witness?.causalPermissionAuthority?.reviewVerification,
          });
          if (decision.decision === 'denied') {
            return { ok: false, errorCode: decision.reasonCode, error: decision.rationale };
          }
          if (decision.confinedRunInput) input = decision.confinedRunInput;
          if (decision.ownStepOnly) {
            const refusal = await refuseUnlessOwnStep(params.executor,
              { runId: params.callerRunId, sessionId: params.callerSession?.sessionId }, input, context);
            if (refusal) return refusal;
          }
        }
      }
      if (actionId === SESSION_MODE_SET_ACTION_ID_V1 && params.callerIsSession && params.callerSession) {
        const operands = readRecord(input);
        if (operands.modeId === 'plan' && targetsCallerSession(input, 'sessionId', params.callerSession, context?.defaultSessionId)) {
          const planModeId = params.readPlanModeId?.();
          if (!planModeId) return refuseSessionPlanConfinement();
          input = { ...operands, modeId: planModeId };
        }
      }
      return await params.executor.execute(actionId, input, actionId === SESSION_WAKE_SCHEDULE_ACTION_ID_V1
        ? { ...context, callerPermissionMode: permissionMode } : context);
    },
  };
}

import type { SessionModeKind } from '@happier-dev/agents';
import { applySessionModePermissionCeiling } from '@happier-dev/agents/sessionModes';
import type { ActionId, ActionExecutorContext, ActionExecuteResult } from '@happier-dev/protocol';
import { BROWSER_RECORDING_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/recordingActionIds';
import { SESSION_WAKE_SCHEDULE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionDefinitionV1Schema, type ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readActionSessionTargetField } from '@happier-dev/protocol/actions/executor/sessionTargets';
import { normalizeSessionTargetV1, type ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { parseSessionPermissionModeAlias } from '@happier-dev/protocol/sessions/metadata/permission-modes';
import type { PermissionMode } from '@/api/types';
import { matchesAdmittedReviewVerificationAction, type ReviewVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import { resolveCausalPermissionMode } from './causalPermissionMode';
import { isActionOpenInToolList } from './toolListActions';

const PLAN_REVERSIBLE_SESSION_ACTION_IDS: ReadonlySet<string> = new Set([
  'session.mode.set',
  'session.goal.set',
  'session.goal.clear',
]);

/** Changes no file and sets nobody else to work: it adds a report to the caller's own transcript. */
const OWN_SESSION_REPORT_ACTION_ID = 'session.update.post';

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
  | Readonly<{ decision: 'approved' }>
  | Readonly<{ decision: 'denied'; reasonCode: 'permission_exceeds_ceiling'; rationale: string }>;

export function resolveHappierActionPermission(params: Readonly<{
  spec: Pick<ActionDefinitionV1, 'id' | 'sideEffectClass' | 'sessionTarget'>;
  permissionMode: PermissionMode;
  input: unknown;
  callerSession?: ActionSessionAddressV1;
  /** The host's own fact that a Session's Agent is calling. A Run has `callerSession` too, but it is its lead's. */
  callerIsSession?: boolean;
  defaultSessionId?: string | null;
  reviewVerification?: ReviewVerificationScopeV1;
}>): HappierActionPermissionResult {
  const planModeSelfControl = params.permissionMode === 'plan'
    && PLAN_REVERSIBLE_SESSION_ACTION_IDS.has(params.spec.id)
    && params.callerSession
    && params.spec.sessionTarget
    && targetsCallerSession(params.input, params.spec.sessionTarget.field, params.callerSession, params.defaultSessionId);
  // The Action names no target. A Session named beside it by the Agent is compared, never taken as the caller.
  const reportsInOwnSession = params.callerIsSession === true
    && params.spec.id === OWN_SESSION_REPORT_ACTION_ID
    && params.callerSession !== undefined
    && targetsCallerSession(params.input, 'sessionId', params.callerSession, params.defaultSessionId);
  const admittedVerificationAction = params.permissionMode === 'read-only'
    && matchesAdmittedReviewVerificationAction(params.reviewVerification, params.spec.id, params.input);
  return hasHappierActionEffectCeiling(params.permissionMode)
    && !planModeSelfControl
    && !reportsInOwnSession
    && !admittedVerificationAction
    && params.spec.sideEffectClass !== 'none'
    && params.spec.sideEffectClass !== 'read'
    ? {
        decision: 'denied',
        reasonCode: 'permission_exceeds_ceiling',
        rationale: params.reviewVerification?.tryIt && params.spec.id === BROWSER_RECORDING_ACTION_IDS_V1.stop
          && readRecord(params.input).expectedView === undefined
          ? 'permission_exceeds_ceiling: Pass expectedView with the recording view’s browserSessionId and viewId.'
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
  const currentPermissionMode = parseSessionPermissionModeAlias(currentMode ?? '')
    ?? parseSessionPermissionModeAlias(witness?.callerPermissionMode ?? '')
    ?? 'default';
  const effective = witness?.causalPermissionAuthority ? resolveCausalPermissionMode({
    currentPermissionMode,
    context: {
      causalPermissionAuthority: witness.causalPermissionAuthority,
      ...(witness.callerPermissionMode ? { callerPermissionMode: witness.callerPermissionMode } : {}),
    },
  }) : null;
  const permissionMode = effective?.ok ? effective.effectiveMode : currentPermissionMode;
  return applySessionModePermissionCeiling(
    currentPermissionMode === 'read-only' && sessionModeKind === 'plan' ? 'read-only' : permissionMode, sessionModeKind,
  );
}

export function createHappierActionIngressExecutor(params: Readonly<{
  executor: { execute(actionId: ActionId, input: unknown, context?: ActionExecutorContext): Promise<ActionExecuteResult> };
  readPermission(): Readonly<{
    mode: string | null;
    witness: ActionPermissionWitness | null;
    sessionModeKind?: SessionModeKind | null;
    reviewVerification?: ReviewVerificationScopeV1;
    /** The Agent's closed tool list; absent when unlisted tools are asked about. */
    onlyTools?: readonly string[];
  }>;
  callerSession?: ActionSessionAddressV1;
  callerIsSession?: boolean;
}>) {
  return {
    async execute(actionId: ActionId, input: unknown, context?: ActionExecutorContext, definition?: ActionDefinitionV1): Promise<ActionExecuteResult> {
      const { mode, witness, sessionModeKind, reviewVerification, onlyTools } = params.readPermission();
      if (onlyTools && !isActionOpenInToolList(onlyTools, actionId, input)) {
        return { ok: false, errorCode: 'unlisted_tool_denied', error: `The Action ${actionId} isn't in this Agent's tool list.` };
      }
      const permissionMode = resolveHappierActionIngressMode(mode, witness,
        sessionModeKind === 'ask-first' && params.callerIsSession === false ? null : sessionModeKind);
      if (hasHappierActionEffectCeiling(permissionMode)) {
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
            spec, permissionMode, input, callerSession: params.callerSession, defaultSessionId: context?.defaultSessionId,
            callerIsSession: params.callerIsSession,
            reviewVerification: sessionModeKind === 'plan' ? undefined
              : reviewVerification ?? witness?.causalPermissionAuthority?.reviewVerification,
          });
          if (decision.decision === 'denied') {
            return { ok: false, errorCode: decision.reasonCode, error: decision.rationale };
          }
        }
      }
      return await params.executor.execute(actionId, input, actionId === SESSION_WAKE_SCHEDULE_ACTION_ID_V1
        ? { ...context, callerPermissionMode: permissionMode } : context);
    },
  };
}

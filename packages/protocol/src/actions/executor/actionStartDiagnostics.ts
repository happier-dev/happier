import type { ActionExecutorContext } from './types.js';
import type { WorkflowTargetUnavailableReasonV1 } from '../../workflows/workflowProgressV1.js';
import type { ActionFailureCauseV1 } from '../actionExecutionResult.js';
import { AgentStartBaselineSelectionErrorV1 } from './agentStartBaselineSelectionV1.js';

/** Host-only phases of the existing Session Action invocation; no input/content is captured. */
export type ActionStartPhaseV1 =
  | 'requester_runtime' | 'credentialed_factory' | 'machine_origin' | 'cli_context'
  | 'requester_projection' | 'agent_start_context' | 'caller_session' | 'role_overrides'
  | 'role_sources' | 'account_settings' | 'agent_inventory' | 'workflow_owner'
  | 'workflow_materialization_context' | 'workflow_workspace' | 'workflow_materialization';
export type ActionStartDiagnosticV1 = Readonly<{
  phase: ActionStartPhaseV1;
  elapsedMs?: number;
  refusalReason?: WorkflowTargetUnavailableReasonV1;
  requesterRuntimeBound?: boolean;
}>;

export async function measureActionStartPhaseV1<T>(context: ActionExecutorContext | undefined,
  phase: ActionStartPhaseV1, operation: () => Promise<T>): Promise<T> {
  if (!context?.recordActionStartDiagnostic) return await operation();
  const startedAt = Date.now();
  try { return await operation(); }
  finally { context?.recordActionStartDiagnostic?.({ phase, elapsedMs: Math.max(0, Date.now() - startedAt) }); }
}

/** A producer's typed cause rides the refusal unchanged. */
export function actionStartTargetUnavailableV1(context: ActionExecutorContext | undefined,
  phase: ActionStartPhaseV1, reason: WorkflowTargetUnavailableReasonV1, failureCause: ActionFailureCauseV1 | undefined =
    reason === 'profile_unavailable' ? {
      phase: 'agent_start.preset', errorClass: 'Error', errorCode: 'target_unavailable', httpStatus: null, diagnostic: { reason },
    } : undefined): Readonly<{
    ok: false; errorCode: 'target_unavailable'; error: string;
    details: Readonly<{ code: 'target_unavailable'; reason: WorkflowTargetUnavailableReasonV1 }>;
    failureCause?: ActionFailureCauseV1;
  }> {
  context?.recordActionStartDiagnostic?.({ phase, refusalReason: reason });
  return { ok: false, errorCode: 'target_unavailable',
    error: reason === 'profile_unavailable' ? 'This Preset is no longer available. Choose another Preset.' : 'target_unavailable',
    details: { code: 'target_unavailable', reason }, ...(failureCause ? { failureCause } : {}) };
}

/** The starter runs on a Team credential that can't be passed on. Says so in the words a plain Run start uses. */
export function agentStartTeamCredentialUnavailableV1(context: ActionExecutorContext | undefined): Readonly<
  Omit<ReturnType<typeof actionStartTargetUnavailableV1>, 'errorCode'> & { errorCode: AgentStartBaselineSelectionErrorV1['code'] }> {
  const { code, message } = new AgentStartBaselineSelectionErrorV1();
  return { ...actionStartTargetUnavailableV1(context, 'agent_start_context', 'selection_unavailable'), errorCode: code, error: message };
}

/** Why a caller's start context can't be read. */
export type AgentStartContextRefusalV1 = ReturnType<typeof actionStartTargetUnavailableV1 | typeof agentStartTeamCredentialUnavailableV1>;

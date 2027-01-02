import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { ActionExecuteResult } from './actionExecutionResult.js';

/** Refusing owners publish names only, never input, identities, paths or secrets. */
export const ActionRefusalDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({ reason: z.enum([
  'authority_path_absent', 'turn_witness_absent', 'execution_run_turn_mismatch', 'execution_run_not_current',
  'scm_workspace_invalid', 'turn_witness_projection_invalid', 'runner_authority_refused', 'native_realtime_caller_invalid',
  'own_reachable_machine_absent', 'plugin_action_declaration_absent', 'plugin_options_declaration_absent',
  'explicit_machine_target_absent', 'session_transport_absent', 'session_machine_absent', 'caller_fallback_unsupported',
  'channels_result_invalid', 'channels_session_mismatch', 'channels_operation_mismatch',
  'session_absent', 'capability_identity_unresolved',
  'work_capacity_unavailable',
]) }));
export type ActionRefusalReasonV1 = z.infer<typeof ActionRefusalDiagnosticV1Schema>['reason'];

export function createActionRefusalDetailsV1<C extends 'target_unavailable' | 'not_found'>(code: C, reason: ActionRefusalReasonV1) {
  return { code, diagnostic: { reason } } as const;
}

/** A reason the person in the chat can do something about gets a sentence the Agent can pass on. */
export const REQUESTER_UNKNOWN_MESSAGE_V1
  = 'Happier can\u2019t tell whose request this turn answers, so it didn\u2019t run this. Ask the person to send a message, then try again.';
const REFUSAL_SENTENCES: Partial<Record<ActionRefusalReasonV1, string>> = {
  turn_witness_absent: REQUESTER_UNKNOWN_MESSAGE_V1,
};

/** What the Agent hears when the host refuses a tool by itself. Other codes stay as they are. */
export function describeToolPermissionRefusalV1(reasonCode: string): string | undefined {
  if (reasonCode === 'execution_run_interaction_unavailable') return 'Nobody could be asked to approve this Run’s tool request.';
  return reasonCode === 'causal_permission_authority_invalid' ? REQUESTER_UNKNOWN_MESSAGE_V1 : undefined;
}

export const EXECUTION_RUN_RECOVERY_ATTACHMENT_REFUSAL_V1 = {
  ok: false,
  errorCode: 'session_structured_input_resolution_unavailable',
  error: 'Send the recovery message without the attachment.',
} as const satisfies ActionExecuteResult;

const EXECUTION_RUN_SEND_REFUSALS = {
  finished: 'Send this again with resume: true to go on with this finished Run.',
  working: 'This Run is still working. Use session.message.send with this Run as its recipient, or wait until it has finished.',
  waiting: 'This Run is ready for its next message. Use session.message.send with this Run as its recipient.',
  closed: 'This Run can\u2019t take another message. Start a new Run for what comes next.',
  not_continuing: 'To go on with a finished Run, send this again with resume: true. To message a Run that is working, use session.message.send with the Run as its recipient.',
} as const;

/** Why execution.run.send takes no message for this Session's Run, and what works instead. */
export function refuseExecutionRunSendV1(reason: keyof typeof EXECUTION_RUN_SEND_REFUSALS) {
  return { ok: false, errorCode: 'execution_run_invalid_action_input', error: describeExecutionRunSendRefusal(reason), effectAttempted: false } as const satisfies ActionExecuteResult;
}

function describeExecutionRunSendRefusal(reason: keyof typeof EXECUTION_RUN_SEND_REFUSALS): string {
  return `Nothing was sent. ${EXECUTION_RUN_SEND_REFUSALS[reason]}`;
}

/** Also recognizes the sentence on previously stored failures that used the update-required code. */
export function isExecutionRunSendRefusalMessageV1(message: string | null): boolean {
  return message !== null && (Object.keys(EXECUTION_RUN_SEND_REFUSALS) as Array<keyof typeof EXECUTION_RUN_SEND_REFUSALS>)
    .some(reason => describeExecutionRunSendRefusal(reason) === message);
}

export function actionTargetUnavailable(reason: ActionRefusalReasonV1) {
  return { ok: false, errorCode: 'target_unavailable', error: REFUSAL_SENTENCES[reason] ?? 'target_unavailable',
    details: createActionRefusalDetailsV1('target_unavailable', reason) } as const satisfies ActionExecuteResult;
}

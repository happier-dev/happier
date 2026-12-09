import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '../actions/actionIds.js';
import {
  ActionFailureCauseV1Schema,
  type ActionFailureCauseV1,
} from '../actions/actionExecutionResult.js';
import { SessionInputAdmissionRejectionCodeV1Schema } from '../sessions/messages/sessionInputAdmissionRejectionV1.js';

export type WorkflowActionOutputRefusalV1 = Readonly<{
  code: string;
  failureCause?: ActionFailureCauseV1;
}>;

/**
 * A validated successful Action output that is its owner's definitive refusal.
 * Callers such as Agents and plugins keep reading it as data; a Workflow step
 * settles failed with the owner's code and cause instead of succeeding.
 */
export function readWorkflowActionOutputRefusalV1(
  actionId: string,
  output: unknown,
): WorkflowActionOutputRefusalV1 | null {
  if (
    actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1 ||
    !output ||
    typeof output !== 'object'
  )
    return null;
  const record = output as Readonly<Record<string, unknown>>;
  if (record.status !== 'rejected') return null;
  const code = SessionInputAdmissionRejectionCodeV1Schema.safeParse(
    record.code,
  );
  if (!code.success) return null;
  const failureCause =
    record.failureCause === undefined
      ? undefined
      : ActionFailureCauseV1Schema.safeParse(record.failureCause);
  return {
    code: code.data,
    ...(failureCause?.success ? { failureCause: failureCause.data } : {}),
  };
}

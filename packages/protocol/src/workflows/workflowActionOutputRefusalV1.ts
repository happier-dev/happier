import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '../actions/actionIds.js';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '../actions/actionIdsDatabaseV1.js';

export const PAID_AUTOMATIC_WORK_REQUIRES_PERSON = 'paid_automatic_work_requires_person';
import {
  ActionFailureCauseV1Schema,
  type ActionFailureCauseV1,
} from '../actions/actionExecutionResult.js';
import { SessionInputAdmissionRejectionCodeV1Schema } from '../sessions/messages/sessionInputAdmissionRejectionV1.js';

export type WorkflowActionOutputRefusalV1 = Readonly<{
  code: string;
  failureCause?: ActionFailureCauseV1;
  message?: string;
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
  if (!output || typeof output !== 'object') return null;
  const record = output as Readonly<Record<string, unknown>>;
  if (actionId === DATABASE_STATEMENT_RUN_ACTION_ID_V1
    && record.ok === false && record.code === PAID_AUTOMATIC_WORK_REQUIRES_PERSON) {
    return { code: record.code, ...(typeof record.reason === 'string' ? { message: record.reason } : {}) };
  }
  if (actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1 || record.status !== 'rejected') return null;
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

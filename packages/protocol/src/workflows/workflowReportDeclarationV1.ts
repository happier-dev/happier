import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '../actions/actionIds.js';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '../actions/projectActionIdsV1.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WorkflowReadingReportDeclarationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('reading'),
  previousSampleInput: z.optional(z.string().check(z.minLength(1))),
}));
export type WorkflowReadingReportDeclarationV1 = z.infer<typeof WorkflowReadingReportDeclarationV1Schema>;

/** The authored step reserves this field only when it asks for a reading. */
export const WORKFLOW_READING_RESULT_FIELD_V1 = 'reading';

export function declaresWorkflowReadingReportV1(
  block: Readonly<{ kind: string; report?: WorkflowReadingReportDeclarationV1 }> | undefined,
): boolean {
  return block?.kind === 'action' && block.report?.kind === 'reading';
}

export function isWorkflowReadingReportActionV1(actionId: string): boolean {
  return actionId === MACHINES_COMMAND_RUN_ACTION_ID_V1 || actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1;
}

/** This runner option belongs to the step declaration and is never a Workflow value binding. */
export function omitWorkflowReadingReportInputV1<T>(actionId: string, input: Record<string, T>): Record<string, T> {
  if (!isWorkflowReadingReportActionV1(actionId) || !Object.hasOwn(input, 'report')) return input;
  const { report: _report, ...ordinaryInput } = input;
  return ordinaryInput;
}

/** Carry the accepted declaration to the runner. A named Project Script must also opt in through its manifest. */
export function projectWorkflowReadingReportInputV1(
  step: Readonly<{ kind: 'action'; actionId: string; report?: WorkflowReadingReportDeclarationV1 }>,
  input: Record<string, JsonValue>,
): Record<string, JsonValue> {
  return isWorkflowReadingReportActionV1(step.actionId) && declaresWorkflowReadingReportV1(step)
    ? { ...input, report: { kind: 'reading' } }
    : omitWorkflowReadingReportInputV1(step.actionId, input);
}

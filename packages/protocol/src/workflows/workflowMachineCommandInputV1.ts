import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '../actions/actionIds.js';
import { MACHINE_SERVICE_EXEC_ACTION_ID } from '../local/services/actionIdsV1.js';
import type { WorkflowActionFieldBindingV1 } from './workflowActionFieldBindingV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { CommandSuccessExitCodesV1Schema } from './commandOutputV1.js';
import { WorkflowReadingReportDeclarationV1Schema } from './workflowReportDeclarationV1.js';

export const WorkflowMachineCommandInputV1Schema = lazyZodSchema(() => z.strictObject({
  command: z.string().check(z.minLength(1), z.refine((value) => !value.includes('\0'), 'Commands cannot contain NUL')),
  stdin: z.optional(StrictJsonValueSchema),
  env: z.optional(z.record(z.string().check(z.minLength(1), z.refine((key) => !/[=\0]/u.test(key), 'Invalid environment key')),
    z.string().check(z.refine((value) => !value.includes('\0'), 'Environment values cannot contain NUL')))),
  successExitCodes: z.optional(CommandSuccessExitCodesV1Schema),
  report: z.optional(WorkflowReadingReportDeclarationV1Schema),
}));

/** Shell commands are authored literally or selected as one admitted Run input. */
export function isWorkflowActionLiteralFieldV1(actionId: string, field: string): boolean {
  return actionId === MACHINES_COMMAND_RUN_ACTION_ID_V1 && field === 'command'
    || actionId === MACHINE_SERVICE_EXEC_ACTION_ID && field === 'argv';
}

export function readWorkflowShellCommandInputV1(
  actionId: string, field: string, binding: WorkflowActionFieldBindingV1 | undefined,
): string | undefined {
  if (actionId === MACHINES_COMMAND_RUN_ACTION_ID_V1 && field === 'command'
    && binding?.kind === 'input' && !binding.path?.length) return binding.name;
}

export function readEmptyOptionalWorkflowCommandInputV1(
  leaf: { actionId: string; input: Readonly<Record<string, WorkflowActionFieldBindingV1>> },
  definition: { inputs: readonly { name: string; required: boolean }[] },
  values: Readonly<Record<string, unknown>>,
): string | undefined {
  const name = readWorkflowShellCommandInputV1(leaf.actionId, 'command', leaf.input.command);
  if (name && (values[name] === '' || values[name] === undefined)
    && definition.inputs.some(field => field.name === name && !field.required)) return name;
}

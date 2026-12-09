import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/** The existing finite command result, shared by host and service commands. */
export const WorkflowMachineCommandOutputV1Schema = lazyZodSchema(() => z.strictObject({
  exitCode: z.number().check(z.int()), stdout: z.string(), stderr: z.string(),
  stdoutTruncated: z.optional(z.boolean()), stderrTruncated: z.optional(z.boolean()),
}));
export type WorkflowMachineCommandOutputV1 = z.infer<typeof WorkflowMachineCommandOutputV1Schema>;

/** Opt-in accepted exit codes for command/script Actions (defaults to `[0]`). */
export const CommandSuccessExitCodesV1Schema = lazyZodSchema(() => z.array(z.number().check(z.int(), z.minimum(0), z.maximum(255))).check(z.minLength(1)));
export type CommandSuccessExitCodesV1 = z.infer<typeof CommandSuccessExitCodesV1Schema>;

/** Canonical owner evaluating whether a command/script exit code is accepted (default `[0]`). */
export function isAcceptedCommandExitCodeV1(exitCode: number, successExitCodes?: readonly number[]): boolean {
  if (successExitCodes === undefined || successExitCodes.length === 0) return exitCode === 0;
  return successExitCodes.includes(exitCode);
}

/** Selects finite output retention, not authority or dispatch certainty. */
export function getWorkflowActionOutputKindV1(actionId: string): 'command' | undefined {
  return actionId === 'machines.command.run' || actionId === 'machines.services.exec' ? 'command' : undefined;
}

import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { WorkflowReadingV1Schema, type WorkflowReadingV1 } from './workflowReadingV1.js';

/** Private execution result before Workflow binds its exact invocation address. */
export const WorkflowRunnerReadingV1Schema = lazyZodSchema(() => z.strictObject({
  reading: WorkflowReadingV1Schema,
  revision: z.string().check(z.minLength(1)),
  environment: z.string().check(z.minLength(1)),
  runner: z.string().check(z.minLength(1)),
}));
export type WorkflowRunnerReadingV1 = z.infer<typeof WorkflowRunnerReadingV1Schema>;

export function parseWorkflowReadingReportV1(text: string, truncated = false): WorkflowReadingV1 {
  if (truncated) return { kind: 'unavailable', reason: 'truncated_report' };
  if (!text.trim()) return { kind: 'unavailable', reason: 'missing_report' };
  try {
    const report = WorkflowReadingV1Schema.safeParse(JSON.parse(text));
    if (report.success) return report.data;
  } catch {
    // Invalid JSON and an invalid reading both have the same report outcome.
  }
  return { kind: 'unavailable', reason: 'malformed_report' };
}

function finiteCommandOutputShapeV1() {
  return {
    exitCode: z.number().check(z.int()), stdout: z.string(), stderr: z.string(),
    stdoutTruncated: z.optional(z.boolean()), stderrTruncated: z.optional(z.boolean()),
  };
}

/** The existing finite command result, shared by host and service commands. */
export const WorkflowMachineCommandOutputV1Schema = lazyZodSchema(() => z.strictObject(finiteCommandOutputShapeV1()));
export type WorkflowMachineCommandOutputV1 = z.infer<typeof WorkflowMachineCommandOutputV1Schema>;

/** The private runner receipt may include evidence requested by a Workflow step. */
export const WorkflowMachineCommandRunnerOutputV1Schema = lazyZodSchema(() => z.strictObject({
  ...finiteCommandOutputShapeV1(),
  report: z.optional(WorkflowRunnerReadingV1Schema),
}));
export type WorkflowMachineCommandRunnerOutputV1 = z.infer<typeof WorkflowMachineCommandRunnerOutputV1Schema>;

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

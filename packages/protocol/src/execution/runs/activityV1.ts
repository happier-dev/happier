import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

const id = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

/** Content-free invalidation from the currently admitted Machine installation. */
export const ExecutionRunMachineActivityV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: id,
  installationId: id,
  runId: id,
  transcriptChanged: z.optional(z.literal(true)),
  executionAuthorizationToken: z.optional(z.string().check(z.minLength(1))),
}).check(z.refine(frame => !frame.transcriptChanged || !frame.executionAuthorizationToken)));
export type ExecutionRunMachineActivityV1 = z.infer<typeof ExecutionRunMachineActivityV1Schema>;

/** The Account reader re-reads only this demanded exact source. */
export const EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 = 'execution-run-transcript-updated';
export const ExecutionRunMachineActivityEphemeralV1Schema = lazyZodSchema(() => {
  const address = { machineId: id, runId: id };
  // An older answer reader must not project a journal hint into broad Run activity.
  return z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('execution-run-updated'), ...address }),
    z.strictObject({ type: z.literal(EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1), ...address }),
  ]);
});
export type ExecutionRunMachineActivityEphemeralV1 = z.infer<typeof ExecutionRunMachineActivityEphemeralV1Schema>;

import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { WorktreePortsUnavailableV1Schema } from '../../../workspaces/projectSetup/worktreePortsV1.js';
import { z } from '../../../zodRuntimePolicy.js';

/** Sanitized process evidence for managed service failures. */
export const LocalServiceEstablishmentFailureV1Schema = lazyZodSchema(() => z.strictObject({
  /** `program_left_in_background`: the command ended and its program ran on without it, so Happier ended that too. */
  cause: z.enum(['process_exited', 'program_left_in_background', 'port_in_use', 'runtime_unavailable']),
  /** Present on process exits the supervisor observed after establishing the service. */
  afterReady: z.optional(z.literal(true)),
  reason: z.optional(WorktreePortsUnavailableV1Schema.shape.reason),
  causeCode: WorktreePortsUnavailableV1Schema.shape.causeCode,
  exitCode: z.optional(z.number().check(z.int())),
  signal: z.optional(z.string().check(z.minLength(1))),
  lastStderrLine: z.optional(z.string().check(z.minLength(1), z.maxLength(2_048))),
  port: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(65_535))),
  sameProject: z.optional(z.boolean()),
}).check(z.superRefine((failure, ctx) => {
  if (failure.cause === 'runtime_unavailable' && failure.reason === undefined) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Runtime allocation evidence requires its owner reason.' });
  }
  if (failure.cause === 'port_in_use' && failure.port === undefined) {
    ctx.addIssue({ code: "custom", path: ['port'], message: 'Port-in-use evidence requires a port.' });
  }
})));
export type LocalServiceEstablishmentFailureV1 = z.infer<typeof LocalServiceEstablishmentFailureV1Schema>;

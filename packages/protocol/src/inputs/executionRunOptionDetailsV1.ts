import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ExecutionRunStatusSchema } from '../execution/runs/listRequest.js';
import { ExecutionRunIntentSchema } from '../execution/runs/runPrimitives.js';

/**
 * The facts behind one execution Run choice (`execution.runs.ids`): what the Run is, its state and when it
 * started. The option's own label stays a plain fallback; the App words these facts in the person's language.
 */
export const ExecutionRunOptionDetailV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  /** The Session it belongs to, which opening the Run needs. A detached Run has none. */
  sessionId: z.optional(z.string().check(z.minLength(1))),
  /** The Machine of a detached Run, which reading or stopping it needs. A Session knows its own. */
  machineId: z.optional(z.string().check(z.minLength(1))),
  intent: ExecutionRunIntentSchema,
  status: ExecutionRunStatusSchema,
  startedAtMs: z.number().check(z.int(), z.nonnegative()),
  /** The title the Run was given, when it has one: user content, never translated. */
  title: z.optional(z.string().check(z.minLength(1))),
  /** Present when the list spans more than one Machine. */
  machineLabel: z.optional(z.string().check(z.minLength(1))),
}));
export type ExecutionRunOptionDetailV1 = z.infer<typeof ExecutionRunOptionDetailV1Schema>;

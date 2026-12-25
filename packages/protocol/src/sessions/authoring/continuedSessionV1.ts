import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionSpawnSourceContextV1Schema } from '../creation/sessionSpawnSourceContextV1.js';

/** Where a new-Session draft comes from: the Session it takes its history from, and that Session's waiting messages it holds. */
export const SessionAuthoringContinuedSessionV1Schema = lazyZodSchema(() => z.strictObject({
  sourceContext: SessionSpawnSourceContextV1Schema,
  /** The person removed the history from this draft; its messages still come from that Session. */
  historyRemoved: z.optional(z.literal(true)),
  waiting: z.optional(z.strictObject({
    /** At least one of the person's waiting messages stays in the source Session. */
    someStay: z.boolean(),
    messages: z.array(z.strictObject({
      localId: z.string().check(z.minLength(1)),
      /** The message as it was put into the draft, to find it there again. */
      text: z.string(),
      attachmentInstanceIds: z.optional(z.array(z.string().check(z.minLength(1)))),
      /** It left the source Session, so this draft is the only place that holds it. */
      takenOut: z.optional(z.literal(true)),
    })),
  })),
}));
export type SessionAuthoringContinuedSessionV1 = z.infer<typeof SessionAuthoringContinuedSessionV1Schema>;

import { z } from '../../zodRuntimePolicy.js';

/** The admitted sign-in as it can be named publicly, with a conversation name only for its requester. */
export const SessionStartSignInLabelsV1Schema = z.array(z.object({
  label: z.string(),
  name: z.optional(z.string()),
}));

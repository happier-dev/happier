import { lazyZodSchema } from '../../lazyZodSchema.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { z } from '../../zodRuntimePolicy.js';
import { ExecutionRunIdSchema, SessionIdSchema } from '../idsV1.js';
import { PendingLocalIdSchema } from '../pending/pendingLocalId.js';

/** Local request identity in a producer record that already carries its starter identity. */
export const StartedByRequestV1Schema = lazyZodSchema(() => z.strictObject({
  requestLocalId: z.optional(PendingLocalIdSchema),
}));

export const StartedByV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.extend(StartedByRequestV1Schema, { kind: z.literal('session'), sessionId: asProtocolZod(SessionIdSchema) }),
  z.extend(StartedByRequestV1Schema, {
    kind: z.literal('execution_run'),
    runId: ExecutionRunIdSchema,
    sessionId: z.optional(asProtocolZod(SessionIdSchema)),
  }),
]));
export type StartedByV1 = z.infer<typeof StartedByV1Schema>;

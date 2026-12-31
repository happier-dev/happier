import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { WorkspaceAddressV2Schema } from '../../workspaces/workspaceRefV1.js';
import { SessionRetainedCopyFactV1Schema } from './sessionRetainedCopyV1.js';

export const SessionRetainedCopyLookupRequestV1Schema = lazyZodSchema(() => z.strictObject({
  requesterAccountId: z.string().check(z.minLength(1)),
  sourceWorkspace: WorkspaceAddressV2Schema,
}));
export type SessionRetainedCopyLookupRequestV1 = z.infer<typeof SessionRetainedCopyLookupRequestV1Schema>;

export const SessionRetainedCopyLookupResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('not_known') }),
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('copy'), retainedCopy: SessionRetainedCopyFactV1Schema }),
]));
export type SessionRetainedCopyLookupResultV1 = z.infer<typeof SessionRetainedCopyLookupResultV1Schema>;

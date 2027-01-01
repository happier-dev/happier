import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ScmCommitOidSchema } from '../../scm/commitPublication.js';
import { WorkspaceAddressV2Schema } from '../../workspaces/workspaceRefV1.js';

/** Observations about a retained checkout. An unknown comparison cannot prove source freshness. */
export const SessionRetainedCopyFactV1Schema = lazyZodSchema(() => z.strictObject({
  folder: z.string().check(z.minLength(1)),
  revision: z.nullable(ScmCommitOidSchema),
  localChangeCount: z.nullable(z.number().check(z.int(), z.nonnegative())),
  observedAtMs: z.number().check(z.int(), z.nonnegative()),
  seededAtMs: z.nullable(z.number().check(z.int(), z.nonnegative())),
  origin: z.nullable(WorkspaceAddressV2Schema),
  comparison: z.literal('unknown'),
}));
export type SessionRetainedCopyFactV1 = z.infer<typeof SessionRetainedCopyFactV1Schema>;

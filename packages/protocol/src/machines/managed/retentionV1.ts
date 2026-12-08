import * as z from '../../zodRuntimePolicy.js';
import { lazyDefinition } from '../../lazyZodSchema.js';

export const RetentionV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('until-delete') }),
  z.strictObject({ kind: z.literal('unused'), afterMs: z.number().check(z.gte(0)), effect: z.enum(['stop', 'delete']) }),
  z.strictObject({ kind: z.literal('deadline'), at: z.number().check(z.gte(0)), effect: z.enum(['stop', 'delete']) }),
]));
/** Reusable choices cannot carry an absolute time from another allocation. */
export const ReusableRetentionV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
  RetentionV1Schema.def.options[0],
  z.strictObject({ ...RetentionV1Schema.def.options[1].def.shape, afterMs: z.number().check(z.gt(0)) }),
]));
export type RetentionV1 = z.infer<typeof RetentionV1Schema>;

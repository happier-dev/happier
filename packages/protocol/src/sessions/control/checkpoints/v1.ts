import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

const NonEmptyStringSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

export const CheckpointRestoreScopeV1Schema = lazyZodSchema(() => z.enum(['conversation', 'workspace']));
export type CheckpointRestoreScopeV1 = z.infer<typeof CheckpointRestoreScopeV1Schema>;

export const CheckpointScopesSchema = lazyZodSchema(() => z.array(CheckpointRestoreScopeV1Schema).check(z.minLength(1), z.superRefine((scopes, ctx) => {
  const seen = new Set<CheckpointRestoreScopeV1>();
  scopes.forEach((scope, index) => {
    if (seen.has(scope)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Checkpoint scope selections must not contain duplicates',
        path: [index],
      });
      return;
    }
    seen.add(scope);
  });
})));

export const CheckpointFailedScopeV1Schema = lazyZodSchema(() => z.strictObject({
  scope: CheckpointRestoreScopeV1Schema,
  code: NonEmptyStringSchema,
  message: z.optional(NonEmptyStringSchema),
}));
export type CheckpointFailedScopeV1 = z.infer<typeof CheckpointFailedScopeV1Schema>;

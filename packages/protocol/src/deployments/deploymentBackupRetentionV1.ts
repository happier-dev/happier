import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

export const DEPLOYMENT_BACKUP_KEEP_FIELDS_V1 = Object.freeze(['last', 'daily', 'weekly', 'monthly'] as const);
type KeepField = (typeof DEPLOYMENT_BACKUP_KEEP_FIELDS_V1)[number];

/** Retained backup policy, shared by configuration and deliberate setup preferences. */
export const DeploymentBackupRetentionV1Schema = lazyZodSchema(() => {
  const count = z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(Number.MAX_SAFE_INTEGER)));
  const counts = Object.fromEntries(
    DEPLOYMENT_BACKUP_KEEP_FIELDS_V1.map(field => [field, count]),
  ) as Record<KeepField, typeof count>;
  return z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('keepEverything') }),
    z.strictObject({ kind: z.literal('keep'), ...counts }).check(z.refine(policy =>
      DEPLOYMENT_BACKUP_KEEP_FIELDS_V1.some(field => policy[field] !== undefined),
    { message: 'A keep policy requires at least one person-selected count.' })),
  ]);
});
export type DeploymentBackupRetentionV1 = z.infer<typeof DeploymentBackupRetentionV1Schema>;

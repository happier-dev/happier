import { DATABASE_CAPTURE_STATUS_ACTION_ID_V1 } from '../actions/actionIdsDatabaseV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** Neutral Resource identity; executable database grammar stays in database-protocol. */
export const DATABASE_CONNECTION_RESOURCE_ID_V1 = 'connection';

export const DATABASE_PROVIDER_READ_RECOVERY_REASON_V1 = 'provider_read_available';
const DatabaseProviderReadRecoveryDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  reason: z.literal(DATABASE_PROVIDER_READ_RECOVERY_REASON_V1),
}));
export type DatabaseProviderReadRecoveryDetailsV1 = z.infer<typeof DatabaseProviderReadRecoveryDetailsV1Schema>;

export function readDatabaseProviderReadRecoveryDetailsV1(code: string | undefined, details: unknown): DatabaseProviderReadRecoveryDetailsV1 | undefined {
  return code === 'read_role_invalid' ? DatabaseProviderReadRecoveryDetailsV1Schema.safeParse(details).data : undefined;
}

export const DATABASE_CAPTURE_RESOURCE_ID_V1 = 'capture-view' as const;
export const DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1 = 'capture-worktree-queries' as const;
export const DATABASE_CAPTURE_RESOURCE_REF_V1 = Object.freeze({
  pluginId: DATABASE_CAPTURE_STATUS_ACTION_ID_V1.split('/actions/')[0]!,
  contributionId: DATABASE_CAPTURE_RESOURCE_ID_V1,
});

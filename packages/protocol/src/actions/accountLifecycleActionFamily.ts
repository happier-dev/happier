import { ACCOUNT_LIFECYCLE_ACTION_IDS, ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from './accountLifecycleActionIdsV1.js';
export { ACCOUNT_LIFECYCLE_ACTION_IDS } from './accountLifecycleActionIdsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { AccountErasureDeletedV1Schema, AccountErasureDisabledPendingV1Schema } from '../home/governance/accounts.js';
export type AccountLifecycleActionId = typeof ACCOUNT_LIFECYCLE_ACTION_IDS[number];
const target = z.strictObject({ serverId: z.string().check(z.trim(), z.minLength(1)), accountId: z.string().check(z.trim(), z.minLength(1)) });
export const ACCOUNT_LIFECYCLE_ACTION_INPUT_SCHEMAS = {
  'account.signOut': target,
  'account.credentials.forgetAll': (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(target, { scope: z.literal('all-credentials') })),
  'account.delete': target,
  [ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1]: target,
} as const;
export const ACCOUNT_LIFECYCLE_ACTION_OUTPUT_SCHEMAS = {
  'account.signOut': z.union([
    z.strictObject({ status: z.literal('signed_out'), homeSignOut: z.optional(z.literal('unconfirmed')) }),
    z.strictObject({ status: z.literal('cancelled') }),
  ]),
  'account.credentials.forgetAll': z.union([
    // Local sign-ins are gone; these saved Homes could not confirm they signed this device out.
    z.strictObject({ status: z.literal('forgotten'), unconfirmedServerIds: z.optional(z.array(z.string().check(z.minLength(1)))) }),
    z.strictObject({ status: z.literal('cancelled') }),
  ]),
  'account.delete': lazyZodSchema(() => z.union([
    z.strictObject({ ...AccountErasureDeletedV1Schema.shape, manualRevokeNotice: z.optional(z.string()) }),
    z.strictObject({ ...AccountErasureDisabledPendingV1Schema.shape, manualRevokeNotice: z.optional(z.string()) }),
    z.strictObject({ ...AccountErasureDeletedV1Schema.shape, status: z.literal('deleted_cleanup_pending'),
      manualRevokeNotice: z.optional(z.string()) }),
    z.strictObject({ status: z.literal('cancelled') }),
  ])),
  [ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1]: z.strictObject({ status: z.enum(['rotated', 'cancelled']) }),
} as const;
export type AccountLifecycleActionInput = z.infer<(typeof ACCOUNT_LIFECYCLE_ACTION_INPUT_SCHEMAS)[AccountLifecycleActionId]>;
export function isAccountLifecycleActionId(id: string): id is AccountLifecycleActionId {
  return (ACCOUNT_LIFECYCLE_ACTION_IDS as readonly string[]).includes(id);
}

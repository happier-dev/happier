import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineAccessClassV1Schema } from '../machines/machineAccessV1.js';
import { z } from '../zodRuntimePolicy.js';

export const ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 = '/v1/account/sign-ins/list';
export const ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1 = '/v1/account/sign-ins/revoke';
export const ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1 = '/v1/account/sign-ins/revoke-legacy';
export const ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 = '/v1/account/sign-ins/logout';

export const RevokeLegacyAccountSignInsInputSchema = lazyZodSchema(() => z.strictObject({}));
export const AccountSignInsListInputSchema = lazyZodSchema(() => z.strictObject({
  includeUpgradeBlockers: z.optional(z.literal(true)),
}));
export const AccountSignInsRevokeInputSchema = lazyZodSchema(() => z.strictObject({ signInId: z.string().check(z.minLength(1)) }));

export const AccountSignInSchema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)),
  kind: z.enum(['account', 'terminal', 'account_directory']),
  method: z.nullable(z.string()),
  label: z.nullable(z.string()),
  createdAt: z.number(),
  lastSeenAt: z.nullable(z.number()),
  machineId: z.nullable(z.string()),
  current: z.boolean(),
}));
export type AccountSignIn = z.infer<typeof AccountSignInSchema>;

export const AccountSignInsListOutputSchema = lazyZodSchema(() => z.strictObject({
  signIns: z.array(AccountSignInSchema),
  legacySignIns: z.enum(['none', 'possible', 'sign_in_required']),
  upgradeBlockingMachineIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  currentSignInMachineAccess: z.optional(MachineAccessClassV1Schema),
}));

export type LegacySignInsStatus = z.infer<typeof AccountSignInsListOutputSchema>['legacySignIns'];

export const AccountSignInsRevokeOutputSchema = lazyZodSchema(() => z.strictObject({
  status: z.literal('signed_out'),
}));

export const RecordedAccountSignInRequiredSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal('recorded_sign_in_required'),
}));

export const AccountSignInNotFoundSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal('sign_in_not_found'),
}));

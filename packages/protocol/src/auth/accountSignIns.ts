import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineAccessClassV1Schema } from '../machines/machineAccessV1.js';
import { z } from '../zodRuntimePolicy.js';

export const ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 = '/v1/account/sign-ins/list';
export const ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1 = '/v1/account/sign-ins/revoke';
export const ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1 = '/v1/account/sign-ins/revoke-legacy';
export const ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 = '/v1/account/sign-ins/logout';
/** The person's own sign-in asks for the one their work takes to another person's computer. */
export const ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 = '/v1/account/sign-ins/other-computer';
/** `method` of a sign-in made for another person's computer; its `machineId` names that computer. */
export const OTHER_COMPUTER_SIGN_IN_METHOD_V1 = 'other_computer';

export const AccountSignInForOtherComputerInputSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
}));
export const AccountSignInForOtherComputerOutputSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  token: z.string().check(z.minLength(1)),
})));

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
export const AccountSignInsListOutputAnswerSchema: typeof AccountSignInsListOutputSchema =
  createAnswerReadSchema(AccountSignInsListOutputSchema);

export type LegacySignInsStatus = z.infer<typeof AccountSignInsListOutputSchema>['legacySignIns'];

export const AccountSignInsRevokeOutputSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  status: z.literal('signed_out'),
})));

export const RecordedAccountSignInRequiredSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal('recorded_sign_in_required'),
}));

export const AccountSignInNotFoundSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal('sign_in_not_found'),
}));

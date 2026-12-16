import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { RoleInstructionsOverrideV1Schema } from './rolesV1.js';
import { PromptLibraryCatalogUnavailableReasonV1Schema } from '../library/promptLibraryCatalogUnavailableReasonV1.js';

const RoleOverridesByIdV1Schema = lazyZodSchema(() => z.record(z.string().check(z.minLength(1)), RoleInstructionsOverrideV1Schema));
/** Documents remain Artifacts; this catalog owns only the reader's overrides. */
export const RoleOverrideCatalogV1Schema = lazyZodSchema(() => z.strictObject({
  overrides: RoleOverridesByIdV1Schema,
}).check(z.superRefine((value, context) => {
  for (const [roleId, override] of Object.entries(value.overrides)) {
    if (roleId !== override.roleId) context.addIssue({
      code: 'custom', path: ['overrides', roleId, 'roleId'], message: 'Role override id must match its record key',
    });
  }
})));
export type RoleOverrideCatalogV1 = z.infer<typeof RoleOverrideCatalogV1Schema>;
export const StoredRoleOverrideCatalogV1Schema = createStoredReadSchema(RoleOverrideCatalogV1Schema);

export const RoleOverrideRecordV1Schema = lazyZodSchema(() => z.safeExtend(RoleOverrideCatalogV1Schema, { v: z.literal(1) }));
export type RoleOverrideRecordV1 = z.infer<typeof RoleOverrideRecordV1Schema>;
export const StoredRoleOverrideRecordV1Schema = createStoredReadSchema(RoleOverrideRecordV1Schema);

export const AccountRoleOverridesUnavailableReasonV1Schema = lazyZodSchema(() => z.union([
  PromptLibraryCatalogUnavailableReasonV1Schema,
  z.enum(['loading', 'catalog-unobserved', 'source-unavailable', 'credentials-unavailable']),
]));

export const ACCOUNT_ROLE_SETTINGS_START_REFUSAL_COPY_V1 = {
  'review-withheld': "Reviews on someone else's Machine aren't available yet with an encrypted Account. Run this one on your own Machine.",
  'read-failed': 'Happier could not read your Account role settings.',
} as const;

export const REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 = 'requester_settings_withheld';

/** Use the admitted refusal to distinguish an inaccessible source from a failed read. */
export function describeAccountRoleSettingsStartRefusalV1(input: Readonly<{
  errorCode: unknown;
  details?: unknown;
  failureCause?: unknown;
  reviewStart?: boolean;
}>) {
  const { errorCode, details, failureCause } = input;
  if (errorCode === 'requester_account_material_unavailable'
    && readRecord(failureCause).nativeErrorReason === REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1) {
    // Only a Review start is refused for withheld Settings; other callers keep their own presentation.
    return input.reviewStart ? { kind: 'review-withheld', retry: false,
      message: ACCOUNT_ROLE_SETTINGS_START_REFUSAL_COPY_V1['review-withheld'] } as const : null;
  }
  if (errorCode === 'account_role_overrides_unavailable'
    || errorCode === 'content_unavailable' && readRecord(details).reason === 'account_role_overrides_unavailable') {
    return { kind: 'read-failed', retry: true, message: ACCOUNT_ROLE_SETTINGS_START_REFUSAL_COPY_V1['read-failed'] } as const;
  }
  return null;
}

/** A required empty catalog is ready; unreadable authority is never an empty catalog. */
export const AccountRoleOverridesReadV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), overrides: RoleOverridesByIdV1Schema }),
  z.strictObject({ status: z.literal('unavailable'), reason: AccountRoleOverridesUnavailableReasonV1Schema }),
]));
export type AccountRoleOverridesReadV1 = Readonly<z.infer<typeof AccountRoleOverridesReadV1Schema>>;

export const RoleOverrideMutationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('set'), override: RoleInstructionsOverrideV1Schema }),
  z.strictObject({ kind: z.literal('reset'), roleId: z.string().check(z.minLength(1)) }),
]));
export type RoleOverrideMutationV1 = z.infer<typeof RoleOverrideMutationV1Schema>;

/** One semantic mutation for both retained Settings admission and the destination row. */
export function applyRoleOverrideMutationV1(catalog: RoleOverrideCatalogV1, input: RoleOverrideMutationV1): RoleOverrideCatalogV1 {
  const mutation = RoleOverrideMutationV1Schema.parse(input);
  const current = RoleOverrideCatalogV1Schema.parse(catalog);
  const overrides = { ...current.overrides };
  if (mutation.kind === 'reset') delete overrides[mutation.roleId];
  else overrides[mutation.override.roleId] = mutation.override;
  return { overrides };
}

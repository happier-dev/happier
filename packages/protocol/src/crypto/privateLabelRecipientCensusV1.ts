import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '../account/settings/savedSecretCatalogV1.js';
import { AccountEncryptionModeSchema } from '../features/payload/capabilities/encryptionCapabilities.js';
import { ACCOUNT_ENCRYPTION_SEAL_QUERY_V1 } from '../account/encryptionMode.js';

export const PRIVATE_LABEL_RECIPIENT_CENSUS_PATH = '/v1/account/private-labels/recipient-census';
export const PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH = `${PRIVATE_LABEL_RECIPIENT_CENSUS_PATH}${ACCOUNT_ENCRYPTION_SEAL_QUERY_V1}`;
export const ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH = '/v1/account-directory/private-labels/recipient-census';
export const ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH = `${ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH}${ACCOUNT_ENCRYPTION_SEAL_QUERY_V1}`;

/** The audience whose current Account keys may receive one private label. */
export const PrivateLabelRecipientCensusOwnerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('account'), accountId: z.string().check(z.trim(), z.minLength(1)) }),
  /** The authenticated author and exact proposed recipients of one standalone credential label. */
  z.strictObject({
    kind: z.literal('account_audience'),
    resourceId: z.string().check(z.trim(), z.minLength(1)),
    accountIds: z.array(z.string().check(z.trim(), z.minLength(1))),
  }),
  z.strictObject({ kind: z.literal('team'), teamId: z.string().check(z.trim(), z.minLength(1)) }),
  /** The Team's current owners and admins, beside the member who writes. */
  z.strictObject({ kind: z.literal('team_managers'), teamId: z.string().check(z.trim(), z.minLength(1)) }),
]));
export type PrivateLabelRecipientCensusOwnerV1 = z.infer<typeof PrivateLabelRecipientCensusOwnerV1Schema>;

/** A client asks the server for the current keys of an authorized label audience. */
export const PrivateLabelRecipientCensusRequestV1Schema = lazyZodSchema(() => z.strictObject({
  owner: PrivateLabelRecipientCensusOwnerV1Schema,
}));
export type PrivateLabelRecipientCensusRequestV1 = z.infer<typeof PrivateLabelRecipientCensusRequestV1Schema>;

/** The server-selected author mode and Saved Secret-compatible recipient census. */
export const PrivateLabelRecipientCensusResponseV1Schema = lazyZodSchema(() => z.strictObject({
  contentEncryptionMode: AccountEncryptionModeSchema,
  recipients: z.array(SavedSecretResourceEnvelopeCensusRecipientV1Schema),
  /** Plain recipient Accounts from the exact standalone audience, for readable-copy confirmation. */
  unencryptedAccountIds: z.optional(z.array(z.string().check(z.minLength(1)))),
}));
export type PrivateLabelRecipientCensusResponseV1 = z.infer<typeof PrivateLabelRecipientCensusResponseV1Schema>;

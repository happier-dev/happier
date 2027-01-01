import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ProfileReferenceGuardRevisionV1Schema, ProfileRowMutationV1Schema } from '../../profiles/profileRecordSchemaV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { AccountRemoteAlertPolicyV1Schema } from './accountRemoteAlertPolicy.js';
import { AccountSettingsV2HistoryMutationBatchRequestSchema } from './accountSettingsApiV2.js';
import { AccountSettingsStoredContentEnvelopeSchema } from './accountSettingsStoredContentEnvelope.js';
import { NotificationChannelCatalogMutationV1Schema } from './notificationChannelSchemasV1.js';
import { parseSavedSecretRefV1 } from './savedSecretReferenceV1.js';
import { SavedSecretCatalogMutationsV1Schema, SharedSavedSecretCreateInputV1Schema } from './savedSecretResourceActionsV1.js';

/** The first signed-in App open retires the captured Settings source together with its rows. */
export const AccountSettingsUpgradeInputV1Schema = lazyZodSchema(() => z.strictObject({
  operation: z.literal('settings-upgrade'),
  expectedSettingsVersion: z.number().check(z.int(), z.nonnegative()),
  nextSettings: AccountSettingsStoredContentEnvelopeSchema,
  remoteAlertPolicy: z.optional(z.nullable(AccountRemoteAlertPolicyV1Schema)),
  savedSecrets: z.array(SharedSavedSecretCreateInputV1Schema),
  expectedProfileReferenceGuardRevision: ProfileReferenceGuardRevisionV1Schema,
  profileMutations: z.array(ProfileRowMutationV1Schema).check(z.superRefine((mutations, context) => {
    mutations.forEach((mutation, index) => {
      if (mutation.operation !== 'import' || mutation.expectedRevision !== 'absent'
        || mutation.settingsCleanup !== undefined
        || mutation.referencedSavedSecretIds.some(ref => parseSavedSecretRefV1(ref).kind !== 'shared_resource')) {
        context.addIssue({ code: 'custom', path: [index], message: 'Upgrade only creates Profile rows with current resource references' });
      }
    });
  })),
  catalogMutations: z.optional(SavedSecretCatalogMutationsV1Schema),
  machineDriveReach: z.optional(z.strictObject({ kind: z.literal('own_machine') })),
  /** Earlier Settings versions without the secrets this upgrade converts, applied by the history owner. */
  settingsHistory: z.optional(AccountSettingsV2HistoryMutationBatchRequestSchema),
  notificationChannelMutation: z.optional(z.safeExtend(NotificationChannelCatalogMutationV1Schema, {
    settingsMutation: z.optional(z.never()),
  })),
}).check(z.superRefine((request, context) => {
  const acp = request.catalogMutations?.acp;
  if (acp && acp.expectedRevision === 'absent' && (acp.source !== 'predecessor' || acp.sourceSettingsVersion !== request.expectedSettingsVersion)) {
    context.addIssue({ code: 'custom', path: ['catalogMutations', 'acp'], message: 'Upgrade only transfers ACP from the captured Settings source' });
  }
})));
export type AccountSettingsUpgradeInputV1 = z.infer<typeof AccountSettingsUpgradeInputV1Schema>;

export const AccountSettingsUpgradeOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  settingsVersion: z.number().check(z.int(), z.nonnegative()),
})));

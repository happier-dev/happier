import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { VoiceProviderSettingsPresentationPathSchema } from '../../plugins/contributions/voiceProviders.js';
import { VoiceProviderIdSchema, VoiceProviderSettingsJsonValueV1Schema } from '../../voice/realtime/providerSettings.js';

/** One provider-declared voice setting. Declaration/value admission belongs to the current provider. */
export const SessionVoicePreferenceV1Schema = lazyZodSchema(() => z.strictObject({
  providerContributionId: VoiceProviderIdSchema,
  settingFieldPath: VoiceProviderSettingsPresentationPathSchema,
  value: VoiceProviderSettingsJsonValueV1Schema,
  /** Last selected catalog label; presentation only, never provider config or voice admission. */
  displayName: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type SessionVoicePreferenceV1 = Readonly<z.infer<typeof SessionVoicePreferenceV1Schema>>;
export const StoredSessionVoicePreferenceV1Schema = lazyZodSchema(() => createStoredReadSchema(SessionVoicePreferenceV1Schema));

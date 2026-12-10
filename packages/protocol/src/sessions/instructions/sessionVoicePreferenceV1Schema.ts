import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import {
  VoiceProviderIdSchema,
  VoiceProviderSettingsJsonValueV1Schema,
  VoiceProviderSettingsPresentationPathSchema,
} from '../../voice/realtime/providerSettings.js';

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

export function readSessionVoicePreferenceV1(value: unknown): SessionVoicePreferenceV1 | null {
  const parsed = StoredSessionVoicePreferenceV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function writeSessionVoicePreferenceV1ToMetadata<T extends Record<string, unknown>>(
  metadata: T, preference: SessionVoicePreferenceV1 | null,
): T {
  const rawWork = metadata.work;
  const work = rawWork && typeof rawWork === 'object' && !Array.isArray(rawWork) ? rawWork : {};
  const { voicePreference: _previous, ...rest } = work as Record<string, unknown>;
  return { ...metadata, work: { ...rest, ...(preference === null ? {} : {
    voicePreference: SessionVoicePreferenceV1Schema.parse(preference),
  }) } };
}

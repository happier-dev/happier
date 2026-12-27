import { DIRECT_SPEECH as GOOGLE_SPEECH } from '@happier-dev/plugins-google/ui/voice';
import { DIRECT_SPEECH as OPENAI_COMPAT_SPEECH } from '@happier-dev/plugins-openai-compat/ui/voice';

import {
  BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS,
  BUNDLED_FIRST_PARTY_VOICE_PRESENTATIONS,
} from './generatedBundledVoiceEntries';
import { BUILT_IN_VOICE_UI_ENTRIES } from './builtInEntries';
import {
  createVoiceProviderRegistry,
  type VoiceProviderRegistry,
  type VoiceProviderRegistryEntry,
} from './providerRegistry';

let bundledBaseRegistry: VoiceProviderRegistry | undefined;
const directSpeechContributions = [...GOOGLE_SPEECH, ...OPENAI_COMPAT_SPEECH];

/** Host-only runtime supplied by the installed bundled contribution. */
export function getBundledDirectSpeech(entry: Pick<VoiceProviderRegistryEntry, 'providerId' | 'source'>) {
  if (entry.source.kind !== 'bundled') return undefined;
  return directSpeechContributions.find(({ providerId }) => providerId === entry.providerId)?.runtime;
}

/**
 * The one normalization of the generated bundled declarations. Generated inputs are module-owned and
 * normalized descriptors are deeply frozen, so every registry projection and internal lookup shares it.
 */
export function getBundledBaseVoiceProviderRegistry(): VoiceProviderRegistry {
  return bundledBaseRegistry ??= createVoiceProviderRegistry({
    builtIn: BUILT_IN_VOICE_UI_ENTRIES,
    bundledContributions: BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS,
    bundledPresentations: BUNDLED_FIRST_PARTY_VOICE_PRESENTATIONS,
  });
}

/**
 * Internal build-time executable contribution lookup. This is deliberately not
 * part of the public plugin SDK or manifest projection. A physically absent or
 * reservation-only first-party package yields null and all consumers fail closed.
 */
export function getBundledVoiceProviderEntry(providerId: string): VoiceProviderRegistryEntry | null {
  const entry = getBundledBaseVoiceProviderRegistry().get(providerId);
  return entry?.source.kind === 'bundled' ? entry : null;
}

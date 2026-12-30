import {
  BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS,
  BUNDLED_FIRST_PARTY_VOICE_PRESENTATIONS,
} from './generatedBundledVoiceEntries';
import { BUNDLED_FIRST_PARTY_VOICE_DIRECT_SPEECH } from './generatedBundledVoiceDirectSpeech';
import { BUILT_IN_VOICE_UI_ENTRIES } from './builtInEntries';
import {
  createVoiceProviderRegistry,
  type VoiceProviderRegistry,
  type VoiceProviderRegistryEntry,
} from './providerRegistry';

let bundledBaseRegistry: VoiceProviderRegistry | undefined;

/** Host-only runtime supplied by the installed bundled contribution. */
export function getBundledDirectSpeech(entry: Pick<VoiceProviderRegistryEntry, 'providerId' | 'source'>) {
  if (entry.source.kind !== 'bundled') return undefined;
  return BUNDLED_FIRST_PARTY_VOICE_DIRECT_SPEECH.find(({ providerId }) => providerId === entry.providerId)?.runtime;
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

/** Executable in the App. The owning Session's daemon admits each native call. */
export function isBundledAgentSessionRealtimeProvider(providerId: string): boolean {
  const entry = getBundledVoiceProviderEntry(providerId);
  return entry?.kind === 'voice.conversation-provider.v1'
    && entry.declaration?.execution?.kind === 'experimental_agent_session_realtime';
}

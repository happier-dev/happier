import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { tLoose } from '@/text';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { projectVoiceDictationRuntimeSettings } from '@/voice/dictation/voiceDictationRuntimeSettings';
import {
  isLocalVoiceProviderSelected,
  parseLocalVoiceSttSettings,
  parseLocalVoiceTtsSettings,
  resolveLocalVoiceAdapterSettings,
} from '@/voice/local/localVoiceSettings';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { readBundledSpeechSettingsDescriptorFromEntry } from '@/voice/settings/panels/bundledSpeech/descriptor';
import { resolveVoiceProviderId } from '@/voice/settings/resolveVoiceProviderId';
import { resolveSelectedVoiceProviderTitleKey } from '@/voice/registry/providerSelection';
import type { VoiceProviderSettings } from '@happier-dev/protocol/plugins/contributions/voice';

type LocalizedDisclosure = string | Readonly<{ key: string; fallback: string }>;

/** A declaration's text in the person's language, or its own fallback when this build has no translation. */
export function localizeVoiceDisclosure(value: LocalizedDisclosure): string {
  if (typeof value === 'string') return value;
  const translated = tLoose(value.key);
  return translated === value.key ? value.fallback : translated;
}

export type VoiceProcessingDisclosureProjection = Readonly<{
  id: string;
  providerIds: readonly string[];
  roles: readonly ('conversation' | 'stt' | 'tts')[];
  titleKey: string;
  disclosure: LocalizedDisclosure | null;
  facts: VoiceProviderSettings['privacyFacts'] | null;
  /** Host truth for a built-in engine: it runs on the person's own hardware. */
  localProcessing: boolean;
}>;

const defaultRegistry = createDefaultVoiceProviderRegistry();

function disclosureIdentity(disclosure: LocalizedDisclosure | null): string {
  if (disclosure === null) return 'facts-only';
  return typeof disclosure === 'string'
    ? `text:${disclosure}`
    : `key:${disclosure.key}`;
}

export function projectVoiceSpeechProcessingDisclosure(registry: VoiceProviderRegistry, providerId: string, role: 'stt' | 'tts') {
  const entry = registry.get(providerId);
  const hostDisclosure = entry?.processingDisclosures?.[role];
  if (hostDisclosure) return {
    disclosure: { key: hostDisclosure.disclosureKey, fallback: hostDisclosure.disclosureKey },
    titleKey: hostDisclosure.titleKey,
    facts: hostDisclosure.facts ?? null,
    localProcessing: hostDisclosure.localProcessing === true,
  };
  const descriptor = readBundledSpeechSettingsDescriptorFromEntry(providerId, entry);
  if (!entry || !descriptor || entry.kind !== 'voice.speech-engine.v1') return null;
  const facts = entry.declaration?.settings?.privacyFacts ?? null;
  if (!descriptor.privacyDisclosure && !facts) return null;
  return { disclosure: descriptor.privacyDisclosure ?? null, titleKey: descriptor.titleKey, facts, localProcessing: false };
}

/**
 * Projects only the providers selected by the canonical conversation, Dictation,
 * and Local Voice settings owners. Registry declarations remain the disclosure
 * authority; this projection adds no provider catalog or vendor-specific policy.
 */
export function projectVoiceProcessingDisclosures(
  input: VoiceSettings,
  registry: VoiceProviderRegistry = defaultRegistry,
): readonly VoiceProcessingDisclosureProjection[] {
  const voice = voiceSettingsParse(input);
  const byDisclosure = new Map<string, VoiceProcessingDisclosureProjection>();

  const add = (
    providerId: string,
    role: 'conversation' | 'stt' | 'tts',
    disclosure: LocalizedDisclosure | null,
    titleKey: string,
    facts: VoiceProviderSettings['privacyFacts'] | null = null,
    localProcessing = false,
  ): void => {
    const identity = `${disclosureIdentity(disclosure)}:${JSON.stringify(facts)}`;
    const existing = byDisclosure.get(identity);
    if (existing) {
      if (!existing.providerIds.includes(providerId) || !existing.roles.includes(role)) {
        byDisclosure.set(identity, Object.freeze({
          ...existing,
          providerIds: Object.freeze(existing.providerIds.includes(providerId)
            ? existing.providerIds
            : [...existing.providerIds, providerId]),
          roles: Object.freeze(existing.roles.includes(role) ? existing.roles : [...existing.roles, role]),
        }));
      }
      return;
    }
    byDisclosure.set(identity, Object.freeze({
      id: identity,
      providerIds: Object.freeze([providerId]),
      roles: Object.freeze([role]),
      titleKey,
      disclosure,
      facts,
      localProcessing,
    }));
  };

  const conversationProviderId = resolveVoiceProviderId(voice.providerId, registry);
  if (conversationProviderId) {
    const entry = registry.get(conversationProviderId);
    const disclosure = entry?.providerSettings?.privacyDisclosure;
    if (entry && (disclosure || entry.providerSettings?.privacyFacts)) {
      add(
        conversationProviderId,
        'conversation',
        disclosure ?? null,
        resolveSelectedVoiceProviderTitleKey(voice, registry) ?? conversationProviderId,
        entry.providerSettings?.privacyFacts ?? null,
      );
    }
  }

  const addSpeechProvider = (providerId: string, role: 'stt' | 'tts'): void => {
    const item = projectVoiceSpeechProcessingDisclosure(registry, providerId, role);
    if (item) add(providerId, role, item.disclosure, item.titleKey, item.facts, item.localProcessing);
  };

  const dictation = projectVoiceDictationRuntimeSettings({ voice }, registry);
  if (dictation.source === 'hosted') {
    add('hosted', 'stt', {
      key: 'settingsVoice.pages.dictation.hostedDisclosure',
      fallback: 'Happier Voice sends microphone audio to the hosted speech provider to transcribe your dictation.',
    }, 'settingsVoice.pages.dictation.hostedTitle', {
      audioDestination: { key: 'settingsVoice.pages.dictation.hostedTitle', fallback: 'Happier Voice' },
      processor: { key: 'settingsVoice.pages.dictation.hostedTitle', fallback: 'Happier Voice' },
      retention: { key: 'settingsVoice.pages.privacy.servicePolicy', fallback: 'Follows your service account settings and terms.' },
    });
  } else {
    addSpeechProvider(resolveLocalVoiceAdapterSettings(dictation.settings).config.stt.provider, 'stt');
  }

  if (isLocalVoiceProviderSelected({ voice })) {
    const local = resolveLocalVoiceAdapterSettings({ voice }).config;
    addSpeechProvider(parseLocalVoiceSttSettings(local.stt).provider, 'stt');
    addSpeechProvider(parseLocalVoiceTtsSettings(local.tts).provider, 'tts');
  }

  return Object.freeze([...byDisclosure.values()]);
}

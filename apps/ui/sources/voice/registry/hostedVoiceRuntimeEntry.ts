import type { BundledConversationRuntimeEntry } from './bundledConversationRuntimeEntries';
import { loadHappierHostedVoiceActivate } from './generatedBundledVoiceRuntimeEntries';
import { HAPPIER_HOSTED_VOICE_CONTRIBUTION } from '@happier-dev/protocol/voice/settings/providerSettings';

export const HAPPIER_HOSTED_VOICE_RUNTIME_ENTRY: BundledConversationRuntimeEntry | null =
  loadHappierHostedVoiceActivate
    ? Object.freeze({ ...HAPPIER_HOSTED_VOICE_CONTRIBUTION, loadActivate: loadHappierHostedVoiceActivate })
    : null;

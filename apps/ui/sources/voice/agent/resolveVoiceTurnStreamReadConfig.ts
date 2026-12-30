import { EXECUTION_RUN_TURN_STREAM_READ_MAX_EVENTS } from '@happier-dev/protocol/execution/runs/streaming';

import {
  readLocalConversationVoiceSettings,
  voiceSettingsDefaults,
} from '@/sync/domains/settings/voiceSettings';
import type { VoiceLocalConversationSettings } from '@/voice/adapters/localConversation/settings';

export type VoiceTurnStreamReadConfig = Readonly<{
  maxEvents: number;
}>;

export function resolveVoiceTurnStreamReadConfig(
  voiceCfg: VoiceLocalConversationSettings | null | undefined,
): VoiceTurnStreamReadConfig {
  const defaultConversation = readLocalConversationVoiceSettings(voiceSettingsDefaults);
  const defaults = defaultConversation.streaming;

  const streamingCfg = voiceCfg?.streaming ?? null;
  const maxEventsRaw = streamingCfg?.turnReadMaxEvents;
  const maxEvents =
    typeof maxEventsRaw === 'number' && Number.isFinite(maxEventsRaw) && maxEventsRaw > 0
      ? Math.floor(maxEventsRaw)
      : defaults.turnReadMaxEvents;

  return { maxEvents: Math.min(maxEvents, EXECUTION_RUN_TURN_STREAM_READ_MAX_EVENTS) };
}

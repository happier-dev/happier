import * as React from 'react';
import { MAX_VOICE_TIMER_DELAY_MS } from '@happier-dev/protocol/voice/settings/timing';

import { SettingAnchor, SettingSection } from '@/components/settings/shell/SettingRow';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import {
  readLocalConversationVoiceSettings,
  voiceSettingsParse,
  writeLocalConversationVoiceSettings,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import { VOICE_ADVANCED_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';

// The admitted range is the setting's own schema; this row only converts it to seconds.
const MIN_TIMEOUT_SECONDS = 1;
const MAX_TIMEOUT_MS = MAX_VOICE_TIMER_DELAY_MS;

/**
 * "Give up on a speech request after": Local voice's request timeout for endpoints and speech
 * models, in seconds, within the setting's own admitted range.
 */
export function VoiceConnectionSection(props: Readonly<{
  voice: VoiceSettings;
  setVoice: (next: VoiceSettings) => void;
}>) {
  const voice = voiceSettingsParse(props.voice);
  const cfg = readLocalConversationVoiceSettings(voice);
  const timeoutMs = cfg.networkTimeoutMs;
  return (
    <SettingSection section={VOICE_ADVANCED_SETTINGS.sectionRefs.connection}>
      <ItemGroup title={t('settingsVoice.pages.advanced.connectionTitle')}>
        <SettingAnchor setting={VOICE_ADVANCED_SETTINGS.settings.networkTimeoutMs}>
          <FieldValueItem
            title={t(VOICE_ADVANCED_SETTINGS.settings.networkTimeoutMs.titleKey)}
            subtitle={t('settingsVoice.pages.advanced.timeoutDescription')}
            fieldTestID="settings.voice.local.networkTimeoutMs.field"
            kind="integer"
            stepper={{ min: MIN_TIMEOUT_SECONDS, max: MAX_TIMEOUT_MS / 1000, step: 1 }}
            unit={t('settingsVoice.pages.privacy.secondsUnit')}
            value={String(Math.round(timeoutMs / 1000))}
            onCommit={(draft) => {
              const seconds = Math.floor(Number(draft));
              if (!Number.isFinite(seconds)) return String(Math.round(timeoutMs / 1000));
              const nextMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_SECONDS, seconds) * 1000);
              props.setVoice(writeLocalConversationVoiceSettings(voice, { ...cfg, networkTimeoutMs: nextMs }));
              return String(nextMs / 1000);
            }}
          />
        </SettingAnchor>
      </ItemGroup>
    </SettingSection>
  );
}

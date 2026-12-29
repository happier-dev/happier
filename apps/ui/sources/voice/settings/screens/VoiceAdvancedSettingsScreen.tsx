import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { Icon } from '@/components/ui/icons/Icon';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor, SettingSection } from '@/components/settings/shell/SettingRow';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { t } from '@/text';
import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import { VoiceExecutionMachineSection } from '@/voice/settings/panels/VoiceExecutionMachineSection';
import { VoiceUiSection } from '@/voice/settings/panels/VoiceUiSection';
import { VoiceConnectionSection } from '@/voice/settings/panels/VoiceConnectionSection';
import { VOICE_ADVANCED_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { useVoiceSettingsMutable } from '@/voice/settings/useVoiceSettingsMutable';
import { resolveVoicePresenceContainer } from '@/components/voice/presence/useVoicePresenceContainer';
import { useDeviceType } from '@/utils/platform/responsive';

export function VoiceAdvancedSettingsScreen() {
  const router = useRouter();
  const [voice, setVoice] = useVoiceSettingsMutable();
  // The presence preference is device-local. This screen owns its storage access and the
  // presentational section receives only the current value and setter.
  const [presencePreference, setVoicePresenceContainer] = useLocalSettingMutable('voicePresenceContainer');
  const [voiceHoldToTalkEnabled, setVoiceHoldToTalkEnabled] = useLocalSettingMutable('voiceHoldToTalkEnabled');
  const deviceType = useDeviceType();
  const voicePresenceContainer = resolveVoicePresenceContainer(presencePreference, deviceType);
  const popoverBoundaryRef = React.useRef<any>(null);

  return (
    <View style={{ flex: 1 }} ref={popoverBoundaryRef}>
      <ItemList>
        <SettingsPageHeader description={t('settingsVoice.pages.advanced.description')} />
        <VoiceUiSection
          voice={voice}
          setVoice={setVoice}
          voicePresenceContainer={voicePresenceContainer}
          setVoicePresenceContainer={setVoicePresenceContainer}
          voiceHoldToTalkEnabled={voiceHoldToTalkEnabled}
          setVoiceHoldToTalkEnabled={setVoiceHoldToTalkEnabled}
          popoverBoundaryRef={popoverBoundaryRef}
        />
        <VoiceExecutionMachineSection voice={voice} intent="advanced" popoverBoundaryRef={popoverBoundaryRef} />
        <SettingSection section={VOICE_ADVANCED_SETTINGS.sectionRefs.models}>
          <SettingAnchor setting={VOICE_ADVANCED_SETTINGS.settings.speechModels}>
            <ItemGroup title={t(VOICE_ADVANCED_SETTINGS.settings.speechModels.titleKey)}>
              <Item
                testID="voice-advanced-local-models-link"
                icon={<Icon name="microphone" />}
                title={t('localModels.title')}
                subtitle={t('localModels.speechModelsLinkSubtitle')}
                onPress={() => router.push(`${SETTINGS_ROUTES.localModels}?filter=speech`)}
              />
            </ItemGroup>
          </SettingAnchor>
        </SettingSection>
        <VoiceConnectionSection voice={voice} setVoice={setVoice} />
      </ItemList>
    </View>
  );
}

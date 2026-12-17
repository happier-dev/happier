import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { applyVoiceConversationsMode } from '@happier-dev/protocol/voice/settings/providerSelection';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { happierVoiceAddMinutesLabel, type HappierVoiceMinutes } from '@/voice/minutes/happierVoiceMinutes';
import { showHappierVoiceMinutesSheet } from '@/voice/minutes/showHappierVoiceMinutesSheet';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { useVoiceSettingsMutable } from '@/voice/settings/useVoiceSettingsMutable';

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();

export function VoiceQuotaActions(props: Readonly<{
  minutes: HappierVoiceMinutes | null;
  sheet?: boolean;
  stopped?: boolean;
  style?: StyleProp<ViewStyle>;
  testID: string;
  onSwitched?: () => void;
  onResume?: (scope: ServerAccountScope) => void;
}>) {
  const [settings, setSettings] = useVoiceSettingsMutable();
  const ownStack = React.useMemo(
    () => applyVoiceConversationsMode(settings, voiceProviderRegistry, 'local'),
    [settings],
  );
  const switchToOwnStack = async () => {
    if (!ownStack) return;
    try {
      await setSettings(ownStack);
    } catch {
      // The settings writer presents the failure. Keep the recovery choices available.
      return;
    }
    props.onSwitched?.();
  };
  const size = props.sheet ? 'normal' : 'small';
  return (
    <View style={props.style ?? styles.actions}>
      {props.minutes?.canPurchaseTopUp ? (
        <RoundButton
          testID={`${props.testID}-add-minutes`}
          display={props.stopped ? 'default' : 'secondary'}
          size={size}
          title={happierVoiceAddMinutesLabel(props.minutes)}
          onPress={() => showHappierVoiceMinutesSheet(props.onResume ? { onResume: props.onResume } : undefined)}
        />
      ) : null}
      {ownStack ? (
        <RoundButton
          testID={`${props.testID}-switch-own-stack`}
          display={props.stopped ? 'secondary' : 'inverted'}
          size={size}
          title={t('settingsVoice.pages.minutes.switchToOwnStack')}
          onPress={switchToOwnStack}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: 'row', flexWrap: 'wrap', maxWidth: '100%', alignItems: 'center', gap: theme.space.s8 },
}));

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { hostedVoiceProcessingNotice } from '@/voice/settings/confirmHostedVoiceDisclosure';

/** Where a chosen Voice setup takes your audio, in one quiet line under its settings (lab v12's open lock). */
export function VoiceProcessingLine(props: Readonly<{ lead?: string; detail: string; testID: string }>) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.line} testID={props.testID}>
      <Icon name="lock-open" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
      <Text variant="meta" style={styles.text}>
        {props.lead ? <><Text variant="meta" emphasis="medium" style={styles.lead}>{props.lead}</Text>{' '}</> : null}
        {props.detail}
      </Text>
    </View>
  );
}

/** The first-use disclosure, kept in view for as long as a service outside end-to-end encryption is chosen. */
export function HostedVoiceProcessingLine(props: Readonly<{ testID: string }>) {
  return <VoiceProcessingLine detail={hostedVoiceProcessingNotice()} testID={props.testID} />;
}

const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6 },
  text: { flexShrink: 1, color: theme.colors.text.secondary },
  lead: { color: theme.colors.text.primary },
}));

import React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * A picker group's sentence-case label ("Favorites", "Not on devbox yet", or why its Agents cannot be chosen):
 * the wide rail's heading and the phone strip's reason line are this one text. Its container sets the inset.
 */
export function AgentInputChipPickerSectionLabel(
  props: Readonly<{ label: string; inset: number; testID?: string }>,
) {
  return (
    <Text
      testID={props.testID}
      style={[stylesheet.label, { paddingHorizontal: props.inset }]}
    >
      {props.label}
    </Text>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  label: {
    ...Typography.variant('meta', 'medium'),
    color: theme.colors.text.secondary,
  },
}));

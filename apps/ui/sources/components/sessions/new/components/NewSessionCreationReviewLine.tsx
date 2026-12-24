import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * What Send/Run uses of a Team, and what that means for the Session.
 */
export function NewSessionCreationReviewLine(
  props: Readonly<{ summary: string | null | undefined }>,
): React.ReactElement | null {
  if (!props.summary) return null;
  return (
    <View style={styles.slot} testID="new-session-creation-review">
      <Text style={styles.line}>{props.summary}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  slot: {
    marginBottom: theme.space.s8,
  },
  line: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));

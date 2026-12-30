import * as React from 'react';
import { View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from './Text';

/** A small label over what was expected or what was seen; the side that went wrong carries its own ink and weight. */
export function LabelledWords(props: Readonly<{
  label: string; words: string; labelStyle?: StyleProp<TextStyle>; emphasized?: boolean; style?: StyleProp<ViewStyle>; testID?: string;
}>) {
  return <View style={props.style} testID={props.testID}>
    <Text variant="meta" style={[styles.label, props.labelStyle]}>{props.label}</Text>
    <Text variant="body" selectable emphasis={props.emphasized ? 'medium' : undefined} style={styles.words}>{props.words}</Text>
  </View>;
}

const styles = StyleSheet.create(theme => ({
  label: { color: theme.colors.text.secondary },
  words: { color: theme.colors.text.primary },
}));

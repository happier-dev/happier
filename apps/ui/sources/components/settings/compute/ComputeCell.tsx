import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';

/** One number of a row, right-aligned so the numbers of all rows stand in one column. */
export function ComputeCell(props: Readonly<{ width: number; value: string; detail: string | null }>) {
  return (
    <View style={[styles.cell, { minWidth: props.width }]}>
      <Text variant="body" style={styles.value} numberOfLines={1}>{props.value}</Text>
      {props.detail ? <Text variant="meta" style={styles.quiet} numberOfLines={1}>{props.detail}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  cell: { alignItems: 'flex-end' },
  value: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useSectionRowBleedStyle } from '@/components/ui/lists/bareRowBleed';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/** The quiet notes under a Plans sheet (custody, purchase terms, the referral lock line), on the sheet's text edge. */
export function PlanFootnotes(props: Readonly<{ children: React.ReactNode }>) {
  const bleedStyle = useSectionRowBleedStyle();
  return <View style={[styles.notes, bleedStyle]}>{props.children}</View>;
}

/** One note: a small glyph (or its empty column, so notes align) and meta words or a body that brings its own. */
export function PlanFootnote(
  props: Readonly<{
    icon?: IconName;
    testID?: string;
    children: React.ReactNode;
  }>,
) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.note} testID={props.testID}>
      {props.icon ? (
        <Icon name={props.icon} size={13} color={theme.colors.text.secondary} />
      ) : (
        <View style={styles.glyph} />
      )}
      {typeof props.children === 'string' ? (
        <Text style={styles.text}>{props.children}</Text>
      ) : (
        <View style={styles.body}>{props.children}</View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  notes: {
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s4,
    paddingBottom: theme.space.s8,
  },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
  },
  glyph: {
    width: 13,
  },
  text: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flex: 1,
  },
  body: {
    flex: 1,
  },
}));

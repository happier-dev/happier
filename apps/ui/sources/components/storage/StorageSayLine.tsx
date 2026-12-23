import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * The one sentence a Storage view opens with (lab `rs` `sayLine`, storage-view lab `say`): what is true now in ink
 * ("412 GB free.", "1.84 GB stored."), then what it means in the secondary ink. Machines › Storage and the Account's
 * Storage view say it through this owner. A lead that needs the person (near a limit) speaks in the attention ink;
 * `trailing` is the sentence's own way forward ("Try again").
 */
export function StorageSayLine(
  props: Readonly<{
    lead?: string | null;
    text: string;
    testID?: string;
    tone?: 'warning';
    trailing?: React.ReactNode;
  }>,
) {
  const sentence = (
    <Text testID={props.testID} style={[styles.sentence, !props.trailing && styles.spacing]}>
      {props.lead ? (
        <Text
          style={[
            styles.sentenceLead,
            props.tone === 'warning' ? styles.sentenceLeadWarning : null,
          ]}
        >{`${props.lead} `}</Text>
      ) : null}
      {props.text}
    </Text>
  );
  if (!props.trailing) return sentence;
  return (
    <View style={[styles.spacing, styles.withActions]}>
      {sentence}
      <View style={styles.withActions}>{props.trailing}</View>
    </View>
  );
}

/** A Storage view's sentence standing on its own in the page column. */
export function StorageSaySection(
  props: React.ComponentProps<typeof StorageSayLine>,
) {
  return (
    <ItemGroup surface="none" header="none">
      <BareSectionContent><StorageSayLine {...props} /></BareSectionContent>
    </ItemGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  sentence: {
    ...Typography.default(),
    ...happierPageTextMetrics('pageDescription'),
    color: theme.colors.text.secondary,
    maxWidth: '100%',
  },
  spacing: {
    marginTop: theme.space.s6,
  },
  withActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: theme.space.s8,
  },
  sentenceLead: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  sentenceLeadWarning: {
    color: theme.colors.state.warning.textForeground,
  },
}));

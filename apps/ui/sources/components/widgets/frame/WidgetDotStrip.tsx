import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_DATA_METRICS, HAPPIER_PAGE_METRICS, HAPPIER_PAGE_TEXT, HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

export type WidgetDotStripItem = Readonly<{
  key: string;
  name: string;
  color: string;
  /** A ring: it belongs to the set but is not there (an offline machine). */
  hollow?: boolean;
  accessibilityLabel: string;
  testID: string;
  onPress: () => void;
}>;

const STRIP_DOT_PX = 8;

/**
 * A Small card's strip under its summary (Home widgets r5 "● Studio Mac ● Build server … 1 more"): one dot and name per
 * item in the given order. Names that do not fit the row's width fold into "N more", which opens the whole list.
 */
export function WidgetDotStrip(props: Readonly<{
  items: readonly WidgetDotStripItem[];
  total: number;
  width: number | undefined;
  onOpenAll: () => void;
  testID: string;
}>) {
  const { theme } = useUnistyles();
  const charPx = Number(HAPPIER_PAGE_TEXT.meta.fontSize) * HAPPIER_DATA_METRICS.averageCharacterEm;
  const itemGap = theme.space.s16;
  const dotGap = theme.space.s6;
  const moreWidth = (count: number) => t('homeWidgets.yourHomeMore', { count }).length * charPx;
  let shown = props.items.length;
  if (props.width !== undefined) {
    let used = 0;
    shown = 0;
    for (const item of props.items) {
      const next = used + (shown > 0 ? itemGap : 0) + STRIP_DOT_PX + dotGap + item.name.length * charPx;
      const rest = props.total - shown - 1;
      if (next + (rest > 0 ? itemGap + moreWidth(rest) : 0) > props.width) break;
      used = next;
      shown += 1;
    }
  }
  const more = props.total - shown;
  return (
    <View testID={`${props.testID}.strip`} style={styles.strip}>
      {props.items.slice(0, shown).map(item => (
        <HappierPressable key={item.key} testID={item.testID} style={styles.item}
          accessibilityRole="button" accessibilityLabel={item.accessibilityLabel} onPress={item.onPress}>
          <StatusDot color={item.color} size={STRIP_DOT_PX} hollow={item.hollow === true} />
          <Text numberOfLines={1} style={styles.name}>{item.name}</Text>
        </HappierPressable>
      ))}
      {more > 0 ? (
        <HappierPressable testID={`${props.testID}.more`} accessibilityRole="button"
          accessibilityLabel={t('homeWidgets.open', { destination: t('homeWidgets.yourHomeMore', { count: more }) })}
          onPress={props.onOpenAll}>
          <Text numberOfLines={1} style={styles.more}>{t('homeWidgets.yourHomeMore', { count: more })}</Text>
        </HappierPressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s16,
    minHeight: HAPPIER_PAGE_METRICS.controlHeightPx,
    overflow: 'hidden',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minHeight: HAPPIER_PAGE_METRICS.controlHeightPx,
    flexShrink: 1,
    minWidth: 0,
  },
  name: {
    ...Typography.variant('meta'),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  more: {
    ...Typography.variant('meta'),
    ...Typography.tabular(),
    color: theme.colors.text.tertiary,
  },
}));

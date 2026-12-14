import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useDeviceType } from '@/utils/platform/responsive';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { MachineSheetRule } from '@/components/machines/MachineSheetRule';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/** One fact a machine page states in a cell: its name, its value and one quiet line. */
export type MachineFactCell = Readonly<{
  key: string;
  label: string;
  value: string;
  detail?: string | null;
  /** The detail needs the person ("OpenCode needs sign-in"): it takes the attention ink. */
  detailNeedsYou?: boolean;
  /** The value itself needs a look (a limit fully used): it takes the attention ink. */
  valueNeedsYou?: boolean;
  /** The cell's glyph before its name (How it's set up); facts a machine reports stand without one. */
  icon?: IconName;
  /** The cell opens the setting it names. */
  onPress?: () => void;
  testID?: string;
}>;

/**
 * A row of fact cells in one sheet, parted by hairlines (the machine page's "More from" and "How it's set up"): on a
 * wide page each fact is a cell with its name over its value and one quiet line; on a phone each is a row with its
 * value at the end of the name's line, or beneath the name when the two do not fit on one, and the quiet line last. A cell that opens a setting carries a chevron by its name.
 */
export const MachineFactCells = React.memo(function MachineFactCells(
  props: Readonly<{
    cells: readonly MachineFactCell[];
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  return (
    <View testID={props.testID} style={phone ? null : styles.cells}>
      {props.cells.map((cell, index) => {
        const label = [cell.label, cell.value, cell.detail]
          .filter(Boolean)
          .join(', ');
        const valueInk = cell.valueNeedsYou ? { color: theme.colors.state.attention.textForeground } : null;
        const detail = cell.detail ? (
          <Text
            numberOfLines={1}
            style={[
              styles.detail,
              cell.detailNeedsYou
                ? { color: theme.colors.state.attention.textForeground }
                : null,
            ]}
          >
            {cell.detail}
          </Text>
        ) : null;
        const name = (
          <View style={styles.nameLine}>
            {cell.icon ? (
              <Icon
                name={cell.icon}
                size={ICON_SIZE.xs}
                color={theme.colors.text.secondary}
              />
            ) : null}
            <Text numberOfLines={1} style={styles.label}>
              {cell.label}
            </Text>
            {cell.onPress && !phone ? (
              <View style={styles.chevron}>
                <Icon
                  name="caret-right"
                  size={ICON_SIZE.xxs}
                  color={theme.colors.text.tertiary}
                />
              </View>
            ) : null}
          </View>
        );
        const body = phone ? (
          <>
            <View style={styles.phoneText}>
              <View style={styles.phoneHead}>
                <View style={styles.phoneName}>{name}</View>
                <Text numberOfLines={1} style={[styles.phoneValue, valueInk]}>
                  {cell.value}
                </Text>
              </View>
              {detail}
            </View>
            {cell.onPress ? (
              <Icon
                name="caret-right"
                size={ICON_SIZE.xs}
                color={theme.colors.text.tertiary}
              />
            ) : null}
          </>
        ) : (
          <>
            {name}
            <Text numberOfLines={1} style={[styles.value, valueInk]}>
              {cell.value}
            </Text>
            {detail}
          </>
        );
        const style = phone
          ? [styles.phoneRow]
          : [styles.cell, index > 0 ? styles.cellDivider : null];
        const rule = phone && index > 0 ? <MachineSheetRule /> : null;
        return (
          <React.Fragment key={cell.key}>
          {rule}
          {cell.onPress ? (
          <HappierPressable
            testID={cell.testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={cell.onPress}
            style={(state) => [
              ...style,
              state.hovered || state.pressed
                ? { backgroundColor: theme.colors.surface.hover }
                : null,
            ]}
          >
            {body}
          </HappierPressable>
        ) : (
          <View
            testID={cell.testID}
            accessible
            accessibilityLabel={label}
            style={style}
          >
            {body}
          </View>
        )}
          </React.Fragment>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  cells: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  cell: {
    flex: 1,
    minWidth: 0,
    gap: theme.space.s2,
    paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    paddingVertical: PAGE_LIST_METRICS.rowPaddingVerticalPx + 2,
  },
  cellDivider: {
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: theme.colors.border.subtle,
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minWidth: 0,
  },
  chevron: {
    marginLeft: 'auto',
  },
  phoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    paddingVertical: PAGE_LIST_METRICS.rowPaddingVerticalPx,
  },
  // Name, value, then the quiet line, in the order the wide cell reads (D6-6).
  phoneText: {
    flex: 1,
    minWidth: 0,
    gap: theme.space.s2,
  },
  // A value that cannot stand beside its name on the phone's line ("Terminals 14 of 4,096 · Processes …") wraps whole
  // beneath it instead of being cut (D5-7): the name keeps its natural width as its basis, so the line breaks before it
  // shrinks either one; a short value still ends the name's line.
  phoneHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s12,
    rowGap: theme.space.s2,
  },
  phoneName: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 'auto',
    minWidth: 0,
  },
  label: {
    ...Typography.variant('meta'),
    ...Typography.default('medium'),
    flexShrink: 1,
    color: theme.colors.text.secondary,
  },
  value: {
    ...Typography.variant('label', 'semiBold'),
    ...Typography.tabular(),
    color: theme.colors.text.primary,
  },
  phoneValue: {
    flexShrink: 1,
    minWidth: 0,
    ...Typography.variant('meta'),
    ...Typography.default('medium'),
    ...Typography.tabular(),
    color: theme.colors.text.primary,
  },
  detail: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
}));

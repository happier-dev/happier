import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useDeviceType } from '@/utils/platform/responsive';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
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
  /** The cell's glyph before its name (How it's set up); facts a machine reports stand without one. */
  icon?: IconName;
  /** The cell opens the setting it names. */
  onPress?: () => void;
  testID?: string;
}>;

/**
 * A row of fact cells in one sheet, parted by hairlines (the machine page's "More from" and "How it's set up"): on a
 * wide page each fact is a cell with its name over its value and one quiet line; on a phone each is a row with its
 * value at the end. A cell that opens a setting carries a chevron by its name.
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
              {name}
              {detail}
            </View>
            <Text numberOfLines={1} style={styles.phoneValue}>
              {cell.value}
            </Text>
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
            <Text numberOfLines={1} style={styles.value}>
              {cell.value}
            </Text>
            {detail}
          </>
        );
        const style = phone
          ? [styles.phoneRow, index > 0 ? styles.rowDivider : null]
          : [styles.cell, index > 0 ? styles.cellDivider : null];
        return cell.onPress ? (
          <HappierPressable
            key={cell.key}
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
            key={cell.key}
            testID={cell.testID}
            accessible
            accessibilityLabel={label}
            style={style}
          >
            {body}
          </View>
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
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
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
  phoneText: {
    flex: 1,
    minWidth: 0,
    gap: theme.space.s2,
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

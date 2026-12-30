import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useDeviceType } from '@/utils/platform/responsive';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { SectionGridRule } from '@/components/ui/lists/SectionGridRule';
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
 * Fact cells in one sheet, parted by hairlines (the machine page's "More from" and "How it's set up"): a name over its
 * value and one quiet line, side by side on a wide page. On a phone the facts a machine reports stand one per line,
 * where a long value ("Terminals 14 of 4,096 · Processes …") wraps whole, and the settings stand two by two (lab b1
 * at 390). A cell that opens a setting carries a chevron by its name.
 */
export const MachineFactCells = React.memo(function MachineFactCells(
  props: Readonly<{
    cells: readonly MachineFactCell[];
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const columns = !phone ? props.cells.length : props.cells.some((cell) => cell.onPress) ? 2 : 1;
  const drawCell = (cell: MachineFactCell, column: number) => {
        const label = [cell.label, cell.value, cell.detail]
          .filter(Boolean)
          .join(', ');
        const valueInk = cell.valueNeedsYou ? { color: theme.colors.state.attention.textForeground } : null;
        const wraps = columns === 1 ? undefined : phone ? 2 : 1;
        const detail = cell.detail ? (
          <Text
            numberOfLines={wraps}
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
            {cell.onPress ? (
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
        const body = (
          <>
            {name}
            <Text numberOfLines={wraps} style={[styles.value, valueInk]}>
              {cell.value}
            </Text>
            {detail}
          </>
        );
        const style = [styles.cell, column > 0 ? styles.cellDivider : null];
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
  };
  const rows: (readonly MachineFactCell[])[] = [];
  for (let index = 0; index < props.cells.length; index += columns) rows.push(props.cells.slice(index, index + columns));
  return (
    <View testID={props.testID}>
      {rows.map((row, index) => (
        <React.Fragment key={row[0]!.key}>
          {index > 0 ? <SectionGridRule /> : null}
          <View style={styles.cells}>
            {row.map(drawCell)}
            {/* The last setting of an odd count keeps its column. */}
            {columns === 2 && row.length === 1 ? <View style={styles.cell} /> : null}
          </View>
        </React.Fragment>
      ))}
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
  detail: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
}));

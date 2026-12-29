import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_PAGE_METRICS,
  HAPPIER_TYPE_SCALE,
  HappierPressable,
  useHappierPageSection,
} from '@happier-dev/plugin-ui/presentation';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { Text } from '@/components/ui/text/Text';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { SkeletonMark, SkeletonTitle } from '@/components/ui/lists/SkeletonRows';

import { CARD_GRID_SHEET, resolveCardGridSheetColumns } from './cardGridMetrics';

// The cell's own text steps: the name is `Text variant="label"`, the state `Text variant="meta"`.
const WAITING_TITLE_LINE_HEIGHT = HAPPIER_TYPE_SCALE.label.lineHeight;
const WAITING_STATE_LINE_HEIGHT = HAPPIER_TYPE_SCALE.meta.lineHeight;

export type CardGridSheetCell = Readonly<{
  key: string;
  testID: string;
  title: string;
  /** The mark drawn at the grid's mark size, standing on its own (no tile behind it). */
  mark: React.ReactNode;
  /** One short state under the name; `attention` is the amber "needs you" word. */
  state?: Readonly<{ label: string; tone?: 'attention' }> | null;
  dimmed?: boolean;
  onPress: () => void;
}>;

/**
 * The cells of one section's sheet in a standalone collection page (R6): hairline cells, each a mark, a name and
 * its state, as many to a row as `resolveCardGridSheetColumns` fits in the measured sheet. It lives
 * inside an `ItemGroup`, which draws the section title and the sheet.
 */
export const CardGridSheet = React.memo(
  function CardGridSheet(
    props: Readonly<{
      testID?: string;
      cells: readonly CardGridSheetCell[];
      /**
       * Cells whose item is still arriving, after the drawn ones: each holds a cell's mark, name and state lines as
       * placeholders, so the cells that land do not move the sheet. Unnamed and not pressable; the section says why.
       */
      waiting?: number;
    }>,
  ) {
    const { theme } = useUnistyles();
    const section = useHappierPageSection();
    const textScale = useResolvedUiTextScale();
    const [sheetWidth, setSheetWidth] = React.useState(3 * CARD_GRID_SHEET.minCellWidthPx);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
      const width = readHappierVisibleLayoutWidth(
        event.nativeEvent.layout.width,
      );
      if (width !== null) setSheetWidth(width);
    }, []);
    const perRow = resolveCardGridSheetColumns(sheetWidth, textScale);
    const cellStyle = (index: number) => [
      styles.cell,
      { width: `${100 / perRow}%` as const },
      (index + 1) % perRow === 0
        ? null
        : {
            borderRightWidth: StyleSheet.hairlineWidth,
            borderRightColor: theme.colors.border.subtle,
          },
      index < perRow
        ? null
        : {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: theme.colors.border.subtle,
          },
    ];
    return (
      <View testID={props.testID}
        // A drawn sheet holds the cells edge to edge; an open section has no edge, so they stand on its rows' edges.
        style={[styles.grid, section?.framed === false ? { marginHorizontal: section.rowInsetPx } : null]} onLayout={onLayout}>
        {props.cells.map((cell, index) => {
          return (
            <HappierPressable
              key={cell.key}
              testID={cell.testID}
              accessibilityRole="button"
              accessibilityLabel={
                cell.state ? `${cell.title}. ${cell.state.label}` : cell.title
              }
              onPress={cell.onPress}
              style={cellStyle(index)}
            >
              <View style={[styles.mark, cell.dimmed ? styles.dimmed : null]}>
                {cell.mark}
              </View>
              <Text
                variant="label"
                numberOfLines={1}
                style={[styles.title, cell.dimmed ? styles.dimmedText : null]}
              >
                {cell.title}
              </Text>
              {cell.state ? (
                <Text
                  variant="meta"
                  numberOfLines={1}
                  style={
                    cell.state.tone === 'attention'
                      ? styles.stateAttention
                      : styles.state
                  }
                >
                  {cell.state.label}
                </Text>
              ) : null}
            </HappierPressable>
          );
        })}
        {Array.from({ length: props.waiting ?? 0 }, (_, offset) => (
          <View key={`waiting:${offset}`} testID={props.testID ? `${props.testID}.waiting` : undefined}
            style={cellStyle(props.cells.length + offset)} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View style={styles.mark}><SkeletonMark size={CARD_GRID_SHEET.markPx} /></View>
            {/* The cell centres its children, which shrinks a bar to its content: each bar stands in a box with its own
                width (a name's and a state's share of the cell), so the cell centres it like the real text. */}
            <View testID={props.testID ? `${props.testID}.waiting.name` : undefined} style={styles.waitingName}>
              <SkeletonTitle lineHeight={WAITING_TITLE_LINE_HEIGHT} line="whole" />
            </View>
            <View testID={props.testID ? `${props.testID}.waiting.state` : undefined} style={styles.waitingState}>
              <SkeletonTitle lineHeight={WAITING_STATE_LINE_HEIGHT} line="whole" />
            </View>
          </View>
        ))}
      </View>
    );
  },
);

const styles = StyleSheet.create((theme) => ({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  cell: {
    alignItems: 'center',
    paddingVertical: HAPPIER_PAGE_METRICS.cardPaddingPx,
    paddingHorizontal: theme.space.s8,
    gap: theme.space.s2,
  },
  mark: {
    width: CARD_GRID_SHEET.markPx,
    height: CARD_GRID_SHEET.markPx,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: theme.space.s6,
  },
  dimmed: {
    opacity: 0.55,
  },
  title: {
    color: theme.colors.text.primary,
    textAlign: 'center',
  },
  waitingName: {
    width: '62%',
  },
  waitingState: {
    width: '40%',
  },
  dimmedText: {
    color: theme.colors.text.secondary,
  },
  state: {
    color: theme.colors.text.secondary,
    textAlign: 'center',
  },
  stateAttention: {
    color: theme.colors.state.warning.textForeground,
    textAlign: 'center',
  },
}));

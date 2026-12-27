import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { formatRecoveryKey, groupRecoveryKeyInput } from '@happier-dev/protocol/auth/recoveryKey';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/** The printed key's groups (every recovery key is 32 bytes), so the cells match the key the person saved. */
const PRINTED_KEY = groupRecoveryKeyInput(formatRecoveryKey(new Uint8Array(32)));
/** A replaced key prints its tag and two such fields. */
const PRINTED_REPLACED_KEY = groupRecoveryKeyInput(formatRecoveryKey(new Uint8Array(32), new Uint8Array(32)));
const GROUP_SIZE = PRINTED_KEY[0]![0]!.length;
/** The placeholder a blank cell shows (lab direction A key cells). */
const BLANK = '·';
const MASK = '•';
/** Cells inside one group (lab direction A key cells). */
const CELL_GAP_PX = 3;
/** At most four groups a row: the printed key in three rows. Six a row (two rows) reads as a wall (owner, 2026-11-27). */
const MAX_GROUPS_PER_ROW = 4;
/** The narrowest cell whose mono character still reads, with air inside its border. */
const MIN_CELL_WIDTH_PX = 16;
/** The lab's cell: the key never grows past it however wide its column is. */
const MAX_CELL_WIDTH_PX = 22;
/** The lab cell's proportion (22 × 32), kept as the cell narrows. */
const CELL_HEIGHT_PER_WIDTH = 32 / 22;

type RecoveryKeyGrid = Readonly<{ groupsPerRow: number; cellWidthPx: number; cellHeightPx: number }>;

/**
 * The key's layout for the column it stands in: the most groups a row (at most four) whose cells stay readable,
 * the cells as wide as that row allows up to the lab's size. A 420 px field column takes four groups a row (three
 * rows), a phone three, a very narrow phone two. An unmeasured column takes the widest layout.
 */
function recoveryKeyGridFor(columnWidthPx: number | null, groupGapPx: number): RecoveryKeyGrid {
  const cellWidthFor = (groups: number) => columnWidthPx === null
    ? MIN_CELL_WIDTH_PX
    : Math.min(MAX_CELL_WIDTH_PX, Math.floor(
      (columnWidthPx - (groups - 1) * groupGapPx - groups * (GROUP_SIZE - 1) * CELL_GAP_PX) / (groups * GROUP_SIZE),
    ));
  let groupsPerRow = MAX_GROUPS_PER_ROW;
  while (groupsPerRow > 1 && cellWidthFor(groupsPerRow) < MIN_CELL_WIDTH_PX) groupsPerRow -= 1;
  const cellWidthPx = Math.max(MIN_CELL_WIDTH_PX, cellWidthFor(groupsPerRow));
  return { groupsPerRow, cellWidthPx, cellHeightPx: Math.round(cellWidthPx * CELL_HEIGHT_PER_WIDTH) };
}

export type RecoveryKeyCellsProps = Readonly<{
  value: string;
  /** Keep both the cells and the input masked while the key is hidden. */
  secureTextEntry?: boolean;
  onChangeText: (value: string) => void;
  onSubmitEditing?: () => void;
  invalid?: boolean;
  autoFocus?: boolean;
  /** `center` (default): the key stands on a centred step's axis. `start`: on a choice row's text edge. */
  align?: 'center' | 'start';
  testID?: string;
  accessibilityLabel: string;
  accessibilityLabelledBy?: string;
  accessibilityDescribedBy?: string;
  /** The field's line (its error or description), drawn under the cells within the key's own edges. */
  footer?: React.ReactNode;
}>;

/**
 * The recovery key drawn as the printed key's cells (lab direction A "Your recovery key"): one character per cell in
 * the saved key's groups, so a pasted or typed key can be checked against the paper at a glance. One text input lies
 * over the cells and takes the typing, the paste and the screen reader; the cells only draw its value. The key fills
 * the width it is given and lays itself out by that measured width ({@link recoveryKeyGridFor}), read before the
 * first paint so it never re-flows on arrival; its cells keep their size through focus and typing.
 */
export const RecoveryKeyCells = React.forwardRef<
  React.ElementRef<typeof TextInput>,
  RecoveryKeyCellsProps
>(function RecoveryKeyCells(props, ref) {
  const { theme } = useUnistyles();
  const [focused, setFocused] = React.useState(false);
  const columnRef = React.useRef<View>(null);
  const [columnWidth, setColumnWidth] = React.useState<number | null>(null);
  const takeColumnWidth = React.useCallback((width: number | null | undefined) => {
    const visible = readHappierVisibleLayoutWidth(width ?? 0);
    if (visible === null) return;
    const next = Math.floor(visible);
    setColumnWidth((current) => (current === next ? current : next));
  }, []);
  // The layout width (untransformed, so a step's entrance scale does not shrink the key), before the first paint:
  // a DOM element on web, a React Native element on native.
  React.useLayoutEffect(() => {
    takeColumnWidth((columnRef.current as unknown as { offsetWidth?: number } | null)?.offsetWidth);
  }, [takeColumnWidth]);
  const onLayout = React.useCallback((event: LayoutChangeEvent) => {
    takeColumnWidth(event.nativeEvent.layout.width);
  }, [takeColumnWidth]);
  const grid = recoveryKeyGridFor(columnWidth, theme.space.s12);
  const cellSize = { width: grid.cellWidthPx, height: grid.cellHeightPx };
  const entered = groupRecoveryKeyInput(props.value);
  const printed = entered.length > 1 ? PRINTED_REPLACED_KEY : PRINTED_KEY;
  // The printed key's groups (each field's last one short); a longer paste keeps every character visible.
  const rows: Readonly<{ groups: Readonly<{ index: number; character: string | undefined }>[][]; startsField: boolean }>[] = [];
  let cellCount = 0;
  for (let field = 0; field < Math.max(printed.length, entered.length); field += 1) {
    const printedGroups = printed[field] ?? [];
    const enteredGroups = entered[field] ?? [];
    const groups = Array.from({ length: Math.max(printedGroups.length, enteredGroups.length) }, (_, index) => {
      const characters = Array.from(enteredGroups[index] ?? '');
      return Array.from({ length: Math.max(printedGroups[index]?.length ?? 0, characters.length) },
        (_cell, cell) => ({ index: cellCount++, character: characters[cell] }));
    });
    for (let index = 0; index < groups.length; index += grid.groupsPerRow) {
      rows.push({ groups: groups.slice(index, index + grid.groupsPerRow), startsField: field > 0 && index === 0 });
    }
  }
  // The next character lands in the field being typed, after what it already holds.
  const nextField = entered.length - 1;
  const nextIndex = [...printed.slice(0, nextField), entered[nextField]!].flat().join('').length;
  // The key's drawn width: the line under it keeps to the key's edges, not the column's.
  const keyWidthPx = Math.max(...rows.map(({ groups }) => groups.reduce((width, group, index) => width
    + group.length * grid.cellWidthPx + (group.length - 1) * CELL_GAP_PX + (index > 0 ? theme.space.s12 : 0), 0)));

  return (
    <View ref={columnRef} style={styles.root} onLayout={onLayout}>
      <View style={styles.key}>
        <View
          style={[styles.grid, props.align === 'start' ? styles.gridStart : null]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {rows.map((row, rowIndex) => (
            <View key={rowIndex} style={[styles.row, row.startsField ? styles.rowNextField : null]}>
              {row.groups.map((group, groupIndex) => (
                <View key={groupIndex} style={styles.group}>
                  {group.map(({ index: cellIndex, character }) => {
                    const next = focused && cellIndex === nextIndex;
                    return (
                      <View
                        key={cellIndex}
                        style={[
                          styles.cell,
                          cellSize,
                          {
                            backgroundColor: theme.colors.surface.base,
                            borderColor: next
                              ? theme.colors.text.primary
                              : props.invalid
                                ? theme.colors.state.danger.textForeground
                                : theme.colors.border.default,
                          },
                          next ? styles.cellNext : null,
                        ]}
                      >
                        <Text
                          style={[
                            styles.character,
                            {
                              color: character
                                ? theme.colors.text.primary
                                : theme.colors.text.disabled,
                            },
                          ]}
                        >
                          {character === undefined ? BLANK : props.secureTextEntry ? MASK : character}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ))}
            </View>
          ))}
        </View>
        <TextInput
          ref={ref}
          testID={props.testID}
          accessibilityLabel={props.accessibilityLabel}
          accessibilityLabelledBy={props.accessibilityLabelledBy}
          aria-describedby={
            Platform.OS === 'web' ? props.accessibilityDescribedBy : undefined
          }
          aria-invalid={props.invalid || undefined}
          value={props.value}
          onChangeText={props.onChangeText}
          onSubmitEditing={props.onSubmitEditing}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          autoFocus={props.autoFocus}
          secureTextEntry={props.secureTextEntry}
          multiline={false}
          // Enter submits and keeps the key focused, so a refused key can be corrected at once.
          blurOnSubmit={!props.onSubmitEditing}
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect={false}
          spellCheck={false}
          returnKeyType="go"
          caretHidden
          contextMenuHidden={false}
          style={styles.input}
        />
      </View>
      {props.footer ? (
        <View testID={props.testID ? `${props.testID}-footer` : undefined}
          style={[styles.footer, props.align === 'start' ? styles.gridStart : null, { width: keyWidthPx }]}>
          {props.footer}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  root: {
    width: '100%',
  },
  key: {
    width: '100%',
    position: 'relative',
  },
  footer: {
    alignSelf: 'center',
    maxWidth: '100%',
    marginTop: theme.space.s8,
  },
  grid: {
    alignSelf: 'center',
    maxWidth: '100%',
    gap: theme.space.s10,
  },
  gridStart: {
    alignSelf: 'flex-start',
  },
  row: {
    flexDirection: 'row',
    // Keep whole groups inside the field while its measured width catches up.
    flexWrap: 'wrap',
    columnGap: theme.space.s12,
    rowGap: theme.space.s10,
  },
  // Where the printed key has a colon, the next field stands a little apart.
  rowNextField: {
    marginTop: theme.space.s8,
  },
  group: {
    flexDirection: 'row',
    gap: CELL_GAP_PX,
  },
  cell: {
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cellNext: {
    borderWidth: 1.5,
  },
  character: {
    ...Typography.variant('heading'),
    ...Typography.mono(),
  },
  // The input covers the cells so a press anywhere on the key focuses it; its own text and caret stay invisible.
  input: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    opacity: 0,
  },
}));

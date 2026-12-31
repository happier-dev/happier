import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_SWITCH_METRICS,
  HappierBodyEdgeContext,
  HappierDivider,
  useHappierPageSection,
} from '@happier-dev/plugin-ui/presentation';

import { Typography } from '@/constants/Typography';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { useDeviceType } from '@/utils/platform/responsive';

import { Item } from './Item';
import { PAGE_LIST_METRICS } from './pageListMetrics';

/**
 * What the last nested row ends with. The card's foot is one padding below the title's cap height, less the space
 * under that control's lowest ink in its row (machine-surfaces-1204 b5 padding rule: 14 + c − d), so every card's
 * last line of ink stands the same distance from its edge whatever closes it.
 */
export type SettingCardRowsEnd = 'switch' | 'select' | 'icon' | 'text';

/** The space above a title's cap height in its line (`c`), and the ink height of what can close a card's rows. */
const TITLE_CAP_INSET_PX = 4;
const ROWS_END_INK_PX: Readonly<Record<SettingCardRowsEnd, number>> = {
  switch: HAPPIER_SWITCH_METRICS.default.trackHeight,
  select: PAGE_LIST_METRICS.controlHeightPx,
  icon: ICON_SIZE.sm,
  text: Typography.variant('body').lineHeight as number,
};

function rowsFootPx(end: SettingCardRowsEnd): number {
  const spaceUnderInk =
    (PAGE_LIST_METRICS.compactRowMinHeightPx - ROWS_END_INK_PX[end]) / 2;
  return Math.max(
    0,
    Math.round(
      PAGE_LIST_METRICS.rowPaddingVerticalPx +
        TITLE_CAP_INSET_PX -
        spaceUnderInk,
    ),
  );
}

/**
 * One setting as a card (machine-surfaces-1204 b5): a cozy page row (glyph, title, one-line description and its
 * trailing value or control, centred on the text block) standing alone in a section laid out in columns
 * (`ItemGroup columns`), and, when the setting has options of its own, compact rows under it on the title's edge.
 * A trailing `value` with `onPress` opens a page (value + ›); `control` is chosen in place (a select, a switch) or
 * says a state (`SettingCardState`, + › when it opens a page).
 */
export function SettingCard(
  props: Readonly<{
    testID: string;
    icon: IconName;
    title: string;
    subtitle?: string;
    value?: string;
    control?: React.ReactNode;
    onPress?: () => void;
    rows?: React.ReactNode;
    rowsEnd?: SettingCardRowsEnd;
    disabled?: boolean;
    /** The control is a field (a select): it moves beneath the text where the card is narrow. */
    controlIsField?: boolean;
    /** Set by `ItemGroup` when its columns collapse into one shared card (a phone). */
    showDivider?: boolean;
  }>,
) {
  const hasRows = props.rows != null && props.rows !== false;
  const phone = useDeviceType() === 'phone';
  const opens = props.onPress !== undefined;
  return (
    <View testID={`${props.testID}.card`}>
      <Item
        testID={props.testID}
        disabled={props.disabled}
        icon={<Icon name={props.icon} />}
        title={props.title}
        subtitle={props.subtitle}
        // A value stays at the row's end on every width (a value beneath the description read as a second line of it).
        rightElement={props.control ?? (props.value ? <Text style={styles.value} numberOfLines={1}>{props.value}</Text> : undefined)}
        onPress={props.onPress}
        mode={opens ? 'interactive' : 'info'}
        showChevron={opens}
        // A value or a state that opens its page keeps the way onward beside it (value ›, ● On ›).
        keepChevronWithRightElement={opens}
        // A select beside its label on a wide card and beneath it on a phone, whatever value it holds, so choosing
        // never moves the card; a short value, a state or a switch stays at the end.
        accessoryLayout={props.controlIsField ? (phone ? 'stacked' : 'inline') : undefined}
        showDivider={hasRows ? false : props.showDivider}
        style={hasRows ? styles.headWithRows : undefined}
      />
      {hasRows ? (
        <View
          style={[
            styles.rows,
            { paddingBottom: rowsFootPx(props.rowsEnd ?? 'text') },
          ]}
        >
          {/* A state line among the options (none yet, loading) stands on the options' text edge. */}
          <HappierBodyEdgeContext.Provider value>{props.rows}</HappierBodyEdgeContext.Provider>
        </View>
      ) : null}
    </View>
  );
}

/**
 * A setting's own option inside its card: a compact row (label, a quiet fact, its control centred on the row),
 * divided from the row above it from the text column. `onPress` makes the row open its page (›).
 */
export function SettingCardRow(
  props: Readonly<{
    testID?: string;
    label: string;
    meta?: string;
    control?: React.ReactNode;
    onPress?: () => void;
    first?: boolean;
    controlIsField?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const section = useHappierPageSection();
  const phone = useDeviceType() === 'phone';
  const stacked = props.controlIsField && phone;
  const rowStyle = [styles.row, stacked ? styles.stackedRow : props.controlIsField ? styles.fieldRow : null];
  const body = (
    <>
      <Text style={styles.label} numberOfLines={1}>
        {props.label}
      </Text>
      {props.meta ? (
        <Text style={styles.meta} numberOfLines={1}>
          {props.meta}
        </Text>
      ) : null}
      {stacked ? null : <View style={styles.spacer} />}
      {props.control}
      {props.onPress ? (
        <Icon
          name="caret-right"
          size={ICON_SIZE.sm}
          color={theme.colors.text.tertiary}
        />
      ) : null}
    </>
  );
  return (
    <View>
      {props.first ? null : (
        <HappierDivider
          decorative
          color={section?.rowDividerColor ?? theme.colors.border.subtle}
        />
      )}
      {props.onPress ? (
        <Pressable
          testID={props.testID}
          accessibilityRole="button"
          accessibilityLabel={props.label}
          onPress={props.onPress}
          style={rowStyle}
        >
          {body}
        </Pressable>
      ) : (
        <View testID={props.testID} style={rowStyle}>{body}</View>
      )}
    </View>
  );
}

/** A setting's state at the end of its card: a dot in the state's colour and its word. */
export function SettingCardState(
  props: Readonly<{
    tone: 'on' | 'off' | 'attention';
    label: string;
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const color =
    props.tone === 'on'
      ? theme.colors.status.connected
      : props.tone === 'attention'
        ? theme.colors.status.actionRequired
        : theme.colors.status.disconnected;
  return (
    <View testID={props.testID} style={styles.state}>
      <StatusDot color={color} />
      <Text style={styles.stateText} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stackedRow: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s8 },
  // A field moves beneath its label where the card itself has no room for both (a column of a wide window), decided by
  // the layout, so nothing shifts after the first paint. On one line the row keeps its height.
  fieldRow: { flexWrap: 'wrap', alignContent: 'center', paddingVertical: theme.space.s4 },
  headWithRows: {
    paddingBottom: theme.space.s6,
  },
  rows: {
    paddingLeft:
      PAGE_LIST_METRICS.rowPaddingHorizontalPx +
      PAGE_LIST_METRICS.rowLeadingColumnPx +
      PAGE_LIST_METRICS.rowLeadingGapPx,
    paddingRight: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minHeight: PAGE_LIST_METRICS.compactRowMinHeightPx,
  },
  label: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
    flexShrink: 0,
  },
  meta: {
    ...Typography.variant('body'),
    color: theme.colors.text.tertiary,
    flexShrink: 1,
    minWidth: 0,
  },
  spacer: {
    flex: 1,
  },
  state: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  value: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  stateText: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
}));

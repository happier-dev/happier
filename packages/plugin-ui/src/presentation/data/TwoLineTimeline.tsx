import * as React from 'react';
import { StyleSheet, View } from 'react-native';

import type { HappierUiTheme } from '../../environment/types.js';
import {
  useOptionalHappierUiPalette,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import { resolveHappierUiPalette } from '../../environment/hostedRealmPalette.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HappierText as Text, useHappierTextPresentation } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';

const S = HAPPIER_SPACE_STEPS;

/**
 * The ledger's fixed columns (lab cloud-admin-1205 `CS.timeline`): the date and the glyph, so every title of a
 * timeline starts on one edge whatever the dates read.
 */
export const TWO_LINE_TIMELINE_METRICS = Object.freeze({
  dateWidthPx: 56,
  glyphPx: 16,
});

type TimelineLayout = Readonly<{ narrow: boolean; textScale: number }>;
const TimelineLayoutContext = React.createContext<TimelineLayout>({
  narrow: false,
  textScale: 1,
});
const TimelineFirstRowContext = React.createContext(false);

export type TwoLineTimelineListProps = Readonly<{
  /** One {@link TwoLineTimelineRow} per child, newest first as the author ordered them; a hairline between rows. */
  children: React.ReactNode;
  testID?: string;
}>;

/**
 * A dated ledger: what happened to one thing, one event per row read in two lines (a person's orders, plan changes,
 * credits and refunds). It sits open inside the sheet that holds it. A narrow ledger (below the page's row-stack
 * width) drops the date column and leads each second line with the date instead.
 */
export const TwoLineTimelineList = React.memo(function TwoLineTimelineList(
  props: TwoLineTimelineListProps,
) {
  const [narrow, setNarrow] = React.useState(false);
  const { metricScale: textScale } = useHappierTextPresentation({});
  const layout = React.useMemo(() => ({ narrow, textScale }), [narrow, textScale]);
  const rows = React.Children.toArray(props.children);
  return (
    <TimelineLayoutContext.Provider value={layout}>
      <View
        testID={props.testID}
        onLayout={(event) => {
          const next = event.nativeEvent.layout.width;
          if (Number.isFinite(next) && next > 0) setNarrow(next < HAPPIER_PAGE_METRICS.rowStackBelowWidthPx * textScale);
        }}
      >
        {rows.map((row, index) => (
          <TimelineFirstRowContext.Provider
            key={
              React.isValidElement(row) && row.key !== null ? row.key : index
            }
            value={index === 0}
          >
            {row}
          </TimelineFirstRowContext.Provider>
        ))}
      </View>
    </TimelineLayoutContext.Provider>
  );
});

export type TwoLineTimelineRowProps = Readonly<{
  theme: HappierUiTheme;
  /** When it happened, already formatted by the author ("17 Nov"). */
  date: string;
  /** The event's kind as a glyph (an icon at the glyph size); omitted, the column is kept so titles still align. */
  glyph?: React.ReactNode;
  /** Line one: what happened ("Order paid"). It never wraps. */
  title: string;
  /** Line two: the facts of it ("Backup Vault 100 GB · Polar"). It never wraps. */
  detail?: string;
  /** The event's figure, at the row's end ("$5.00", "−$6.99"). */
  amount?: string;
  /** One micro line under the figure ("net $4.47"). */
  amountSub?: string;
  testID?: string;
}>;

/** One ledger event: the date, the glyph, the title over its detail, and the figure (and its sub) at the end. */
export const TwoLineTimelineRow = React.memo(function TwoLineTimelineRow(
  props: TwoLineTimelineRowProps,
) {
  const { theme } = props;
  const typography = useOptionalHappierUiTypography();
  const palette =
    useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const { narrow, textScale } = React.useContext(TimelineLayoutContext);
  const first = React.useContext(TimelineFirstRowContext);
  const styles = React.useMemo(
    () => createStyles(theme, typography, textScale),
    [theme, typography, textScale],
  );
  const detail = narrow
    ? [props.date, props.detail].filter(Boolean).join(' · ')
    : props.detail;
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityLabel={[
        props.title,
        props.detail,
        props.date,
        props.amount,
        props.amountSub,
      ]
        .filter(Boolean)
        .join(', ')}
      style={[
        styles.row,
        first
          ? null
          : {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: palette.listRowRule ?? palette.rowDivider,
            },
      ]}
    >
      {narrow ? null : (
        <Text numberOfLines={1} style={styles.date}>
          {props.date}
        </Text>
      )}
      <View style={styles.glyph}>{props.glyph ?? null}</View>
      <View style={styles.text}>
        <Text numberOfLines={1} style={styles.title}>
          {props.title}
        </Text>
        {detail ? (
          <Text numberOfLines={1} style={styles.detail}>
            {detail}
          </Text>
        ) : null}
      </View>
      {props.amount ? (
        <View style={styles.amountColumn}>
          <Text numberOfLines={1} tabularNumbers style={styles.amount}>
            {props.amount}
          </Text>
          {props.amountSub ? (
            <Text numberOfLines={1} style={styles.amountSub}>
              {props.amountSub}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

function createStyles(
  theme: HappierUiTheme,
  typography: ReturnType<typeof useOptionalHappierUiTypography>,
  textScale: number,
) {
  const label = resolveHappierTypeRoleStyle('label', theme, typography);
  const meta = resolveHappierTypeRoleStyle('meta', theme, typography);
  const micro = resolveHappierTypeRoleStyle('micro', theme, typography);
  return StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      columnGap: S.s12,
      paddingVertical: S.s12,
      paddingHorizontal: S.s16,
    },
    date: {
      ...meta,
      width: TWO_LINE_TIMELINE_METRICS.dateWidthPx * textScale,
      color: theme.colors.mutedText,
      lineHeight: label.lineHeight,
    },
    glyph: {
      width: TWO_LINE_TIMELINE_METRICS.glyphPx,
      height: (label.lineHeight ?? 0) * textScale,
      alignItems: 'center',
      justifyContent: 'center',
    },
    text: { flex: 1, minWidth: 0, gap: S.s2 },
    title: { ...label, color: theme.colors.text },
    detail: { ...meta, color: theme.colors.secondaryText },
    amountColumn: { alignItems: 'flex-end', gap: S.s2 },
    amount: { ...label, color: theme.colors.text },
    amountSub: { ...micro, color: theme.colors.mutedText },
  });
}

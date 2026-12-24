import * as React from 'react';
import { StyleSheet, View } from 'react-native';

import type { HappierUiTheme } from '../../environment/types.js';
import {
  useOptionalHappierUiPalette,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import { resolveHappierUiPalette } from '../../environment/hostedRealmPalette.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { HappierSkeletonBlock } from '../feedback/Skeleton.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HappierText as Text, useHappierTextPresentation } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';

const S = HAPPIER_SPACE_STEPS;

/**
 * The statement's fixed right columns (lab cloud-admin-1205 `CS.amountList`): the aux figure (a share or a margin,
 * "62.4%") and the amount, so every amount of a statement shares one right edge and every share one column, whatever
 * the labels. A narrow statement (below the page's row-stack width) keeps both columns at their narrow widths.
 */
export const ALIGNED_STATEMENT_METRICS = Object.freeze({
  auxWidthPx: 64,
  narrowAuxWidthPx: 68,
  amountMinWidthPx: 88,
  narrowAmountMinWidthPx: 72,
  placeholderWidthPx: 64,
  placeholderHeightPx: 9,
});

type StatementLayout = Readonly<{ aux: boolean; narrow: boolean; auxWidthPx: number; amountMinWidthPx: number }>;
const StatementLayoutContext = React.createContext<StatementLayout>({
  aux: false,
  narrow: false,
  auxWidthPx: ALIGNED_STATEMENT_METRICS.auxWidthPx,
  amountMinWidthPx: ALIGNED_STATEMENT_METRICS.amountMinWidthPx,
});
const StatementFirstRowContext = React.createContext(false);

export type AlignedStatementListProps = Readonly<{
  theme: HappierUiTheme;
  /** The aux column's title ("Of revenue"): reserves the column on every row, so shares line up. */
  aux?: string;
  /** Column titles over the rows: the label column's ("June 2027") and the amount's ("Amount"). */
  head?: Readonly<{ label: string; amount: string }>;
  /** One {@link AlignedStatementRow} per child, in reading order; a hairline sits between rows, none outside. */
  children: React.ReactNode;
  testID?: string;
}>;

/**
 * A statement: named amounts that add up, read down one right-aligned tabular column (a period's revenue, fees, cost
 * and profit). It sits open inside the sheet that holds it; a total row carries the stronger rule above it.
 */
export const AlignedStatementList = React.memo(function AlignedStatementList(
  props: AlignedStatementListProps,
) {
  const [width, setWidth] = React.useState<number | null>(null);
  // The fixed columns hold text, so they and the width they need grow with it.
  const { metricScale: textScale } = useHappierTextPresentation({});
  const narrow =
    width !== null && width < HAPPIER_PAGE_METRICS.rowStackBelowWidthPx * textScale;
  const layout = React.useMemo(
    () => ({
      aux: props.aux !== undefined,
      narrow,
      auxWidthPx: textScale * (narrow ? ALIGNED_STATEMENT_METRICS.narrowAuxWidthPx : ALIGNED_STATEMENT_METRICS.auxWidthPx),
      amountMinWidthPx: textScale
        * (narrow ? ALIGNED_STATEMENT_METRICS.narrowAmountMinWidthPx : ALIGNED_STATEMENT_METRICS.amountMinWidthPx),
    }),
    [props.aux, narrow, textScale],
  );
  const rows = React.Children.toArray(props.children);
  return (
    <StatementLayoutContext.Provider value={layout}>
      <View
        testID={props.testID}
        onLayout={(event) => {
          const next = event.nativeEvent.layout.width;
          if (Number.isFinite(next) && next > 0) setWidth(next);
        }}
      >
        {props.head ? (
          <StatementHead
            theme={props.theme}
            label={props.head.label}
            amount={props.head.amount}
            aux={props.aux}
          />
        ) : null}
        {rows.map((row, index) => (
          <StatementFirstRowContext.Provider
            key={
              React.isValidElement(row) && row.key !== null ? row.key : index
            }
            value={index === 0 && !props.head}
          >
            {row}
          </StatementFirstRowContext.Provider>
        ))}
      </View>
    </StatementLayoutContext.Provider>
  );
});

export type AlignedStatementRowProps = Readonly<{
  theme: HappierUiTheme;
  label: string;
  /** One quiet line under the label; it never wraps. */
  sub?: string;
  /** The formatted amount ("−$921.40"), or null while the period is read: a placeholder holds its place. */
  amount: string | null;
  /** One micro line under the amount ("Estimate", "May $3,130.00"). */
  amountSub?: string;
  /** The row's figure in the list's aux column ("9.9%"). */
  aux?: string;
  /** `subtotal`: a medium line that sums the rows above it; `total`: the statement's bottom line, under the strong rule. */
  weight?: 'subtotal' | 'total';
  /** A part of the row above it (a cost's lines), set in from the label edge. */
  indent?: boolean;
  /** `negative`: a loss (the amount and its share in the failure ink). */
  tone?: 'negative';
  /** The amount is an estimate, not a measurement: it reads quieter than measured amounts. */
  estimated?: boolean;
  testID?: string;
}>;

/** One statement line: label (and its sub) left, the aux figure, the amount (and its sub) right, tabular. */
export const AlignedStatementRow = React.memo(function AlignedStatementRow(
  props: AlignedStatementRowProps,
) {
  const { theme } = props;
  const typography = useOptionalHappierUiTypography();
  const palette =
    useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const { metricScale } = useHappierTextPresentation({});
  const layout = React.useContext(StatementLayoutContext);
  const first = React.useContext(StatementFirstRowContext);
  const styles = React.useMemo(
    () => createStyles(theme, typography),
    [theme, typography],
  );
  const emphasis =
    props.weight === 'total'
      ? styles.total
      : props.weight === 'subtotal'
        ? styles.subtotal
        : null;
  const amountInk =
    props.tone === 'negative'
      ? styles.negative
      : props.estimated
        ? styles.estimated
        : null;
  const rule =
    props.weight === 'total'
      ? palette.sheetBorder
      : (palette.listRowRule ?? palette.rowDivider);
  const accessibilityLabel = [
    props.label,
    props.sub,
    props.amount,
    props.amountSub,
    props.aux,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityLabel={
        props.amount === null ? props.label : accessibilityLabel
      }
      style={[
        styles.row,
        first
          ? null
          : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: rule },
      ]}
    >
      <View
        style={[
          styles.labelColumn,
          props.indent
            ? layout.narrow
              ? styles.indentNarrow
              : styles.indent
            : null,
        ]}
      >
        <Text numberOfLines={1} style={[styles.label, emphasis]}>
          {props.label}
        </Text>
        {props.sub ? (
          <Text numberOfLines={1} style={styles.sub}>
            {props.sub}
          </Text>
        ) : null}
      </View>
      {layout.aux ? (
        <Text
          numberOfLines={1}
          tabularNumbers
          style={[
            styles.aux,
            // The share stays the quiet column; only a total carries its weight there (lab aeEcon-O).
            props.weight === 'total' ? styles.auxTotal : null,
            amountInk === styles.negative ? amountInk : null,
            {
              width: layout.auxWidthPx,
            },
          ]}
        >
          {props.amount === null ? '' : (props.aux ?? '')}
        </Text>
      ) : null}
      <View
        style={[
          styles.amountColumn,
          {
            minWidth: layout.amountMinWidthPx,
          },
        ]}
      >
        {props.amount === null ? (
          <View style={[styles.placeholderLine, { height: (styles.label.lineHeight ?? 0) * metricScale }]}>
            <HappierSkeletonBlock
              color={palette.segmentTrack}
              width={ALIGNED_STATEMENT_METRICS.placeholderWidthPx}
              height={ALIGNED_STATEMENT_METRICS.placeholderHeightPx}
            />
          </View>
        ) : (
          <>
            <Text
              numberOfLines={1}
              tabularNumbers
              style={[styles.amount, emphasis, amountInk]}
            >
              {props.amount}
            </Text>
            {props.amountSub ? (
              <Text numberOfLines={1} style={styles.amountSub}>
                {props.amountSub}
              </Text>
            ) : null}
          </>
        )}
      </View>
    </View>
  );
});

function StatementHead(
  props: Readonly<{
    theme: HappierUiTheme;
    label: string;
    amount: string;
    aux?: string;
  }>,
) {
  const typography = useOptionalHappierUiTypography();
  const layout = React.useContext(StatementLayoutContext);
  const styles = React.useMemo(
    () => createStyles(props.theme, typography),
    [props.theme, typography],
  );
  return (
    <View
      style={[styles.row, styles.head]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.labelColumn}>
        <Text numberOfLines={1} style={styles.headText}>
          {props.label}
        </Text>
      </View>
      {layout.aux ? (
        <Text
          numberOfLines={1}
          style={[
            styles.headText,
            styles.right,
            {
              width: layout.auxWidthPx,
            },
          ]}
        >
          {props.aux ?? ''}
        </Text>
      ) : null}
      <View
        style={[
          styles.amountColumn,
          {
            minWidth: layout.amountMinWidthPx,
          },
        ]}
      >
        <Text numberOfLines={1} style={styles.headText}>
          {props.amount}
        </Text>
      </View>
    </View>
  );
}

function createStyles(
  theme: HappierUiTheme,
  typography: ReturnType<typeof useOptionalHappierUiTypography>,
) {
  const label = resolveHappierTypeRoleStyle('label', theme, typography);
  const meta = resolveHappierTypeRoleStyle('meta', theme, typography);
  const micro = resolveHappierTypeRoleStyle('micro', theme, typography);
  return StyleSheet.create({
    // Inset by margin, not padding: a row's divider runs across the text column only (DESIGN.md row dividers).
    row: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      columnGap: S.s12,
      paddingVertical: S.s10,
      marginHorizontal: S.s16,
    },
    head: { paddingVertical: S.s8 },
    labelColumn: { flex: 1, minWidth: 0, gap: S.s2 },
    indent: { paddingLeft: S.s16 },
    indentNarrow: { paddingLeft: S.s8 },
    label: { ...label, color: theme.colors.text },
    sub: { ...meta, color: theme.colors.mutedText },
    aux: {
      ...meta,
      color: theme.colors.secondaryText,
      textAlign: 'right',
      lineHeight: label.lineHeight,
    },
    auxTotal: {
      fontWeight: resolveHappierTypeRoleStyle('meta', theme, typography, 'semiBold').fontWeight,
    },
    amountColumn: { alignItems: 'flex-end', gap: S.s2 },
    amount: { ...label, color: theme.colors.text },
    amountSub: { ...micro, color: theme.colors.mutedText },
    estimated: { color: theme.colors.secondaryText },
    negative: { color: theme.colors.danger },
    subtotal: {
      ...resolveHappierTypeRoleStyle('label', theme, typography, 'medium'),
      color: theme.colors.text,
    },
    total: {
      ...resolveHappierTypeRoleStyle('label', theme, typography, 'semiBold'),
      color: theme.colors.text,
    },
    placeholderLine: { justifyContent: 'center' },
    headText: { ...micro, color: theme.colors.mutedText },
    right: { textAlign: 'right' },
  });
}

import { useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { View } from 'react-native';

import type { HappierUiTheme } from '../../environment/types.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HAPPIER_PAGE_METRICS, readHappierVisibleLayoutWidth } from '../layout/pageMetrics.js';
import { HappierScrollArea } from '../layout/Layout.js';
import { HappierBodyEdgeContext } from '../layout/columnEdge.js';
import { useHappierPageSheetFrameStyle, useHappierPageSection } from '../layout/PageSection.js';
import { resolveHappierUiPalette, useOptionalHappierUiPalette } from '../../environment/context.js';
import { HappierText } from '../text/Text.js';
import { HappierProgress } from '../content/Foundation.js';
import {
  formatHappierDataShare,
  formatHappierDataExactShare,
  formatHappierDataExactValue,
  formatHappierDataValue,
  formatHappierDataValueWithPrecision,
  estimateHappierDataColumnWidths,
  resolveHappierDataShares,
  resolveHappierDataTableColumns,
  type HappierDataColumn,
  type HappierDataValue,
} from './dataModel.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles, type HappierDataTextStyles } from './dataText.js';
import { ChartDatum, useChartInteractionAvailable, type HappierChartDatum } from './ChartDatum.js';
import { HappierSkeletonTitle } from '../feedback/Skeleton.js';
import { PageCollectionVirtualizer } from '../collection/pageCollectionVirtualizer.js';
import { HappierRetainedScrollContextInternal, useOptionalPluginUiScrollActivityTracker } from '../../presentationHost/scrollActivity.js';

const ignoreTableHandle = () => {};

/** A row name's strong part with its quiet surroundings. */
export type HappierDataRowTitle = Readonly<{ before?: string; strong: string; after?: string }>;

export type HappierDataRowsProps = Readonly<{
  /** The collection's name, for assistive technology; the frame's title names it on screen. */
  label?: string;
  columns: readonly HappierDataColumn[];
  /** Every row the source returned, cells in column order. Nothing is cut to fit the card. */
  rows: readonly (readonly HappierDataValue[])[];
  rowIds?: readonly string[];
  proportionColors?: readonly (string | undefined)[];
  proportionAppearance?: Readonly<{
    minimumVisibleFraction?: number; fillOpacity?: number; zeroFillOpacity?: number; trackColor?: string;
    /** Tables only: the bar stands against its own figure, grows away from it and has no track (lab d2work). */
    fromFigure?: boolean;
  }>;
  showProportionShares?: boolean;
  /**
   * The amount a full bar stands for, when sibling lists share one scale (the largest amount across them). A list's
   * own largest amount still fills its bar when it is larger. Absent: this list's largest amount fills the bar.
   */
  proportionScale?: number;
  /** Visible ink for numeric cells (compact "317M"); assistive technology keeps the exact value. */
  valueFormatter?: (value: number) => string;
  /** One identity mark per row (an agent's glyph), drawn before its title. */
  rowLeads?: readonly (ReactNode | undefined)[];
  /** Further identity marks per row (who worked on it), drawn straight after its title. */
  rowTrails?: readonly (ReactNode | undefined)[];
  /**
   * How a row's name is drawn when only one part of it is the name: that part strong with the words after it quiet
   * ("**relay-retry** Retry on 503"), or in the row's own weight behind its quiet number ("#2471 Refactor glass", lab d2work). The first cell stays the
   * full name that is read aloud and sized; `after` is read after it.
   */
  rowTitles?: readonly (HappierDataRowTitle | undefined)[];
  /** The state each row ends in, drawn by the caller's badge: in a table's `tag` column, in rows after the quiet line. The word is what is read aloud. */
  rowTags?: readonly (Readonly<{ label: string; badge: ReactNode }> | undefined)[];
  /** Each row's share of a whole the caller supplied, shown beside the amount ("44%"). */
  rowShares?: readonly (number | null)[];
  density?: 'compact' | 'comfortable';
  /**
   * A ranking (lab `ranked`): each row leads with its place, its facts stand beside the name on the same line and drop
   * beneath it only where they don't fit, and the bar starts under the name's own column.
   */
  ranked?: boolean;
  /**
   * Rows only (lab d2work "Cost per PR"): the amount stands at the row's end with its own short bar beneath it, and the
   * identity marks lead the quiet line. For a list of a few named things, where the names matter before the ranking.
   */
  amountAside?: boolean;
  /**
   * Rows only (lab d2work "Sessions to merged PRs"): the name, a full bar, the amount and the row's share on one line, so
   * the bars share one start and compare down the steps.
   */
  barBeside?: boolean;
  /** Rows only (lab d2work Branches in a phone's or a Project's list): hairlines between the rows, the amount without a bar. */
  barless?: boolean;
  renderRow?: (row: readonly HappierDataValue[], visual: ReactNode, index: number) => ReactNode;
  /** An admitted exact row reading, including domain units; tables announce it without changing cells. Explicit null keeps the inline reading. */
  rowDatums?: readonly (HappierChartDatum | null)[];
  /** The identity action stays beside the amount. Tables supply the full spoken row label, including fitted-out cells. */
  renderIdentity?: (row: readonly HappierDataValue[], visual: ReactNode, index: number, rowLabel?: string) => ReactNode;
  /** One admitted boolean status per row; its label carries the meaning beyond color. */
  marks?: readonly Readonly<{ passed: boolean; label: string; meaning: 'good' | 'bad' | 'neutral' }>[];
  /**
   * The source said more rows exist than it returned. Pass the sentence that says so ("More in the
   * full view"); it is drawn under the last row.
   */
  incomplete?: string;
  /**
   * Tables only: the whole the rows add up to ("All projects" · 1,284 · $4,100, lab d2work), cells in column order, drawn
   * as the last row under a rule so its figures sit in the rows' columns.
   */
  totalRow?: readonly HappierDataValue[];
  /**
   * Tables only: which rows are a part of the row above them (a Project's branches, lab d2work). They sit in the same
   * columns on a quiet ground, set in under its name; their amount has no bar and takes no part in the bars' scale.
   */
  subRows?: readonly boolean[];
  /**
   * The source's first read is still in flight: this many rows hold their place in the rows' own shape (a title line,
   * the facts line and the proportion bar the columns declare; a table's real header and its cells), so the read
   * rows land without moving anything. Ignored once `rows` has any.
   */
  pendingRows?: number;
  theme: HappierUiTheme;
  testID?: string;
}>;

/**
 * The cell a table's columns are sized for while its rows are still being read: a short phrase's room (a status, a
 * plan, a date), as a figure still being read holds `0,000`. Sized from the header labels alone, the columns sat
 * ~73 px from where the rows put them and moved when the rows landed.
 */
const PENDING_CELL = '0000000000';

const pendingRowIndexes = (props: HappierDataRowsProps): readonly number[] =>
  props.rows.length === 0 && props.pendingRows ? Array.from({ length: Math.max(0, Math.floor(props.pendingRows)) }, (_, index) => index) : [];

function RowMark(props: Readonly<{ mark: NonNullable<HappierDataRowsProps['marks']>[number]; theme: HappierUiTheme;
  styles: HappierDataTextStyles; testID?: string }>) {
  const color = props.mark.meaning === 'good' ? props.theme.colors.success
    : props.mark.meaning === 'bad' ? props.theme.colors.danger : props.theme.colors.secondaryText;
  // Glyph and colour say the same thing: a value that means good is a tick whatever its boolean.
  const tick = props.mark.meaning === 'good' || (props.mark.meaning === 'neutral' && props.mark.passed);
  return <View accessibilityElementsHidden importantForAccessibility="no">
    <HappierText testID={props.testID} style={{ ...props.styles.strong, color }}>{tick ? '✓' : '✗'}</HappierText>
  </View>;
}

/** A cell as it is spoken: "Models: 12", or only the value when its column is unnamed (an annotation line reads as shown). */
function readable(column: HappierDataColumn, value: HappierDataValue | undefined, locale: string | undefined, formatted?: string): string | null {
  if (value === undefined || value === '') return null;
  const spoken = formatted ?? formatHappierDataValue(value, locale);
  return column.label ? `${column.label}: ${spoken}` : spoken;
}

/** The name's one line: whole in the row's own weight, or its strong part between quiet words. */
function RowTitle(props: Readonly<{ title: string; parts: HappierDataRowTitle | undefined; theme: HappierUiTheme; styles: HappierDataTextStyles; grow?: number }>) {
  const { parts, styles } = props;
  const style = props.grow === undefined ? styles.body : { ...styles.body, flexShrink: 1, flexGrow: props.grow };
  if (!parts) return <HappierText style={style} numberOfLines={1}>{props.title}</HappierText>;
  const quiet = { ...styles.body, color: props.theme.colors.secondaryText };
  return <HappierText style={style} numberOfLines={1}>
    {parts.before ? <HappierText style={quiet}>{`${parts.before}  `}</HappierText> : null}
    {parts.before ? parts.strong : <HappierText style={styles.strong}>{parts.strong}</HappierText>}
    {parts.after ? <HappierText style={quiet}>{`  ${parts.after}`}</HappierText> : null}
  </HappierText>;
}
/** A bar that grows away from the figure at its end, so the rows compare from the figures' own edge (lab d2work). */
const mirrored = (on: boolean, bar: ReactNode) => on ? <View style={{ flexShrink: 1, minWidth: 0, transform: [{ scaleX: -1 }] }}>{bar}</View> : bar;
const spokenTitle = (title: string, parts: HappierDataRowTitle | undefined) => [title, parts?.after].filter(Boolean).join(', ');

function IncompleteLine(props: Readonly<{ text: string; styles: HappierDataTextStyles; testID?: string }>) {
  return (
    <HappierText testID={props.testID ? `${props.testID}-incomplete` : undefined} style={{ ...props.styles.caption, paddingTop: HAPPIER_DATA_METRICS.cellPaddingVerticalPx }}>
      {props.text}
    </HappierText>
  );
}

/**
 * Rows (lab DP "Rows"): a list with one title per row. A proportion column becomes a funnel step —
 * the value, its share of the largest step and a bar; other columns join the row's quiet second line
 * ("Passed · 3m 12s").
 */
export function HappierDataRows(props: HappierDataRowsProps) {
  const text = useHappierDataTextStyles(props.theme);
  const interactive = useChartInteractionAvailable();
  const proportionIndex = props.columns.findIndex((column) => column.proportion === true);
  const trailingIndex = props.columns.findIndex((column, index) => index > 0 && column.trailing === true && column.proportion !== true);
  const amounts = proportionIndex < 0 ? [] : props.rows.map((row) => {
    const value = row[proportionIndex];
    return typeof value === 'number' ? value : 0;
  });
  // A shared scale takes part in the largest amount only; it has no row of its own.
  const shares = proportionIndex < 0 ? [] : props.proportionScale === undefined ? resolveHappierDataShares(amounts)
    : resolveHappierDataShares([...amounts, props.proportionScale]).slice(0, amounts.length);
  const pending = pendingRowIndexes(props);
  // One width for every step's name and one for its amount, so the bars start and end together.
  const inkWidth = (values: readonly string[]) => Math.ceil(values.reduce((longest, value) => Math.max(longest, value.length), 0)
    * text.drawn.body.fontSize * HAPPIER_DATA_METRICS.averageCharacterEm);
  const besideTitleWidth = props.barBeside ? inkWidth(props.rows.map(row => row[0] === undefined ? '' : formatHappierDataValue(row[0], text.locale))) : 0;
  const besideAmountWidth = props.barBeside ? inkWidth(props.rows.map(row => {
    const value = row[proportionIndex];
    return value === undefined || value === null ? '' : typeof value === 'number' && Number.isFinite(value) && props.valueFormatter
      ? props.valueFormatter(value) : formatHappierDataValue(value, text.locale);
  })) : 0;
  const hasFactsLine = props.columns.some((_, index) => index > 0 && index !== proportionIndex && index !== trailingIndex);
  const lineCellIndexes: number[] = [];
  for (let index = 1; index < props.columns.length; index += 1) {
    if (index !== proportionIndex && index !== trailingIndex && !props.columns[index]!.marks) {
      lineCellIndexes.push(index);
    }
  }
  return (
    <View testID={props.testID} role="list" accessibilityLabel={props.label} {...(pending.length ? { 'aria-busy': true } : {})}
      style={{ gap: props.amountAside || props.barless ? 0 : props.density === 'compact' ? props.theme.spacing.small : HAPPIER_DATA_METRICS.rowGapPx }}>
      {pending.map((rowIndex) => (
        <View key={rowIndex} aria-hidden importantForAccessibility="no-hide-descendants"
          testID={props.testID ? `${props.testID}-pending-${rowIndex}` : undefined}>
          <HappierSkeletonTitle theme={props.theme} index={rowIndex} lineHeight={text.drawn.body.lineHeight} />
          {hasFactsLine ? <HappierSkeletonTitle theme={props.theme} line="meta"
            lineHeight={text.drawn.caption.lineHeight} /> : null}
          {proportionIndex < 0 ? null : (
            // The bar's own empty track: the step's share arrives in it.
            <HappierProgress theme={props.theme} label="" semantics="none" value={0}
              height={HAPPIER_DATA_METRICS.proportionHeightPx} trackColor={props.proportionAppearance?.trackColor ?? props.theme.colors.text}
              trackOpacity={props.proportionAppearance?.trackColor ? undefined : HAPPIER_DATA_METRICS.trackOpacity}
              style={{ marginTop: HAPPIER_DATA_METRICS.axisGapPx }} />
          )}
        </View>
      ))}
      {props.rows.map((row, rowIndex) => {
        const mark = props.marks?.[rowIndex];
        const title = row[0] === undefined ? '' : formatHappierDataValue(row[0], text.locale);
        const visibleValue = (value: HappierDataValue) => typeof value === 'number' && Number.isFinite(value) && props.valueFormatter
          ? props.valueFormatter(value) : formatHappierDataValue(value, text.locale);
        const exactReading = (value: HappierDataValue) => props.valueFormatter
          ? formatHappierDataExactValue(value, text.locale) : formatHappierDataValue(value, text.locale);
        let line = '';
        for (let i = 0; i < lineCellIndexes.length; i += 1) {
          const value = row[lineCellIndexes[i]!];
          if (value !== undefined && value !== '') {
            const formatted = visibleValue(value);
            line = line ? `${line} · ${formatted}` : formatted;
          }
        }
        const trailingValue = trailingIndex < 0 ? undefined : row[trailingIndex];
        const trailingInk = trailingValue === undefined || trailingValue === '' ? null
          : <HappierText style={text.strong} tabularNumbers numberOfLines={1}>{visibleValue(trailingValue)}</HappierText>;
        const rowShare = props.rowShares?.[rowIndex] ?? null;
        const lead = props.rowLeads?.[rowIndex];
        const trail = props.rowTrails?.[rowIndex];
        const tag = props.rowTags?.[rowIndex];
        const titleInk = <RowTitle title={title} parts={props.rowTitles?.[rowIndex]} theme={props.theme} styles={text} />;
        const amount = proportionIndex < 0 ? null : row[proportionIndex];
        const share = proportionIndex < 0 || typeof amount !== 'number' || !Number.isFinite(amount) ? null : shares[rowIndex] ?? 0;
        const amountInk = amount === null || amount === undefined ? null : <HappierText style={text.strong} tabularNumbers>
          {visibleValue(amount)}
          {props.showProportionShares === false || share === null ? null : <HappierText style={text.caption} tabularNumbers>{` ${formatHappierDataShare(share, text.locale)}`}</HappierText>}
        </HappierText>;
        const exactAmount = typeof amount === 'number' && Number.isFinite(amount) ? exactReading(amount) : null;
        const spokenAmount = exactAmount !== null && amount !== null && amount !== undefined
          ? formatHappierDataValueWithPrecision(exactAmount, visibleValue(amount)) : null;
        const shownShare = rowShare ?? (props.showProportionShares === false ? null : share);
        const exactShare = shownShare === null ? null : formatHappierDataExactShare(shownShare, text.locale);
        const hiddenShare = !props.barBeside && shownShare !== null && exactShare !== `${formatHappierDataValue(Math.round(shownShare * 100), text.locale)}%`;
        const hiddenAmount = props.rowDatums?.[rowIndex] !== null && exactAmount !== null
          && amount !== null && amount !== undefined && !visibleValue(amount).includes(exactAmount);
        const admittedDatum = props.rowDatums?.[rowIndex];
        const hiddenPrecision = Boolean(admittedDatum) || hiddenAmount || hiddenShare;
        const amountTarget = admittedDatum || exactAmount !== null && amount !== null && amount !== undefined && (hiddenAmount || rowShare === null && hiddenShare)
          ? <ChartDatum testID={props.testID ? `${props.testID}-datum-${rowIndex}` : undefined}
            datum={admittedDatum ?? { label: title, value: `${spokenAmount!} ${props.columns[proportionIndex]!.label}`, color: props.proportionColors?.[rowIndex],
              subtitle: [props.columns[proportionIndex]?.label, amount === null || amount === undefined ? null : visibleValue(amount), exactShare, line].filter(Boolean).join(' · ') }}>
            {amountInk}
          </ChartDatum> : amountInk;
        const shareInk = rowShare === null ? null : props.barBeside
          ? <HappierText style={{ ...text.caption, textAlign: 'right' }} tabularNumbers>{formatHappierDataShare(rowShare, text.locale)}</HappierText> : <View style={{ alignSelf: 'center', borderRadius: props.theme.radii.small, paddingHorizontal: props.theme.spacing.xsmall,
          backgroundColor: props.theme.colors.control }}>
          <HappierText style={text.captionStrong} tabularNumbers>{formatHappierDataShare(rowShare, text.locale)}</HappierText>
        </View>;
        const leadInk = lead ? <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{lead}</View> : null;
        const titleLine = (leadInTitle: ReactNode, factsBeside?: string) => (
          <View style={{ flexDirection: 'row', alignItems: leadInTitle && factsBeside === undefined ? 'center' : 'baseline', columnGap: HAPPIER_DATA_METRICS.columnGapPx }}>
            {mark ? <RowMark mark={mark} theme={props.theme} styles={text} testID={props.testID ? `${props.testID}-mark-${rowIndex}` : undefined} /> : null}
            {leadInTitle}
            {factsBeside !== undefined ? <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', columnGap: props.theme.spacing.xsmall }}>
              <View style={{ maxWidth: '100%' }}>
                {props.renderIdentity ? props.renderIdentity(row, titleInk, rowIndex) : titleInk}
              </View>
              {trail ? <View style={{ height: text.drawn.body.lineHeight, justifyContent: 'center' }} accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants">{trail}</View> : null}
              {factsBeside ? <HappierText style={{ ...text.body, color: props.theme.colors.mutedText, maxWidth: '100%' }} tabularNumbers>{factsBeside}</HappierText> : null}
            </View> : props.renderIdentity ? <View style={{ flexShrink: 1, flexGrow: trail && !props.amountAside ? 0 : 1 }}>
              {props.renderIdentity(row, titleInk, rowIndex)}
            </View> : <RowTitle title={title} parts={props.rowTitles?.[rowIndex]} theme={props.theme} styles={text} grow={trail && !props.amountAside ? 0 : 1} />}
            {props.amountAside ? null : trail && factsBeside === undefined ? <View style={{ alignSelf: 'center', flexGrow: 1, flexDirection: 'row' }} accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants">{trail}</View> : null}
            {props.amountAside ? null : amountTarget}
            {props.amountAside ? null : trailingInk}
            {rowShare !== null && hiddenShare && exactShare !== null ? <ChartDatum
              testID={props.testID ? `${props.testID}-share-datum-${rowIndex}` : undefined}
              datum={{ label: title, value: exactShare, subtitle: [props.columns[proportionIndex]?.label,
                amount === null || amount === undefined ? null : visibleValue(amount)].filter(Boolean).join(' · ') }}>{shareInk}</ChartDatum> : shareInk}
          </View>
        );
        // The facts under a title wrap to a second line rather than losing the last ones to an ellipsis.
        const quietLine = line ? <HappierText style={tag || props.amountAside ? { ...text.caption, flexShrink: 1 } : text.caption} numberOfLines={2}>{line}</HappierText> : null;
        const factsLine = tag || props.amountAside && trail ? (
          // Beside an amount the facts are narrow: they wrap within themselves, so the marks keep leading them.
          <View style={{ flexDirection: 'row', ...(props.amountAside && !tag ? {} : { flexWrap: 'wrap' as const }), alignItems: 'center', columnGap: props.theme.spacing.xsmall }}>
            {props.amountAside && trail ? <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{trail}</View> : null}
            {quietLine}
            {tag ? <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              testID={props.testID ? `${props.testID}-tag-${rowIndex}` : undefined}>{tag.badge}</View> : null}
          </View>
        ) : quietLine;
        const bar = share === null || props.barless ? null : (
          <HappierProgress theme={props.theme} label={title} semantics="none" value={share}
            testID={props.testID ? `${props.testID}-bar-${rowIndex}` : undefined}
            fillTestID={props.testID ? `${props.testID}-fill-${rowIndex}` : undefined}
            height={props.amountAside ? HAPPIER_DATA_METRICS.amountBarHeightPx : HAPPIER_DATA_METRICS.proportionHeightPx}
            fillColor={props.proportionColors?.[rowIndex] ?? props.theme.colors.text}
            minimumVisibleFraction={props.proportionAppearance?.minimumVisibleFraction}
            fillOpacity={amount === 0 && props.proportionAppearance?.zeroFillOpacity !== undefined ? props.proportionAppearance.zeroFillOpacity
              : props.proportionAppearance?.fillOpacity ?? (props.proportionColors?.[rowIndex] ? undefined : HAPPIER_DATA_METRICS.proportionOpacity)}
            trackColor={props.proportionAppearance?.trackColor ?? props.theme.colors.text}
            trackOpacity={props.proportionAppearance?.trackColor ? undefined : HAPPIER_DATA_METRICS.trackOpacity}
            style={{ marginTop: HAPPIER_DATA_METRICS.axisGapPx,
              ...(props.amountAside ? { width: HAPPIER_DATA_METRICS.amountBarWidthPx } : {}) }} />
        );
        const visual = (
          <View
            key={props.rowIds?.[rowIndex] ?? rowIndex}
            role="listitem"
            accessible={!(props.renderIdentity || interactive && hiddenPrecision)}
            accessibilityLabel={[spokenTitle(title, props.rowTitles?.[rowIndex]), ...(mark ? [mark.label] : []), ...props.columns.slice(1).map((column, index) => {
              const value = row[index + 1];
              const spokenValue = index + 1 === proportionIndex && admittedDatum ? admittedDatum.value
                : index + 1 === proportionIndex && spokenAmount !== null ? spokenAmount
                : value === undefined ? undefined : formatHappierDataValueWithPrecision(exactReading(value), visibleValue(value));
              return readable(column, value, text.locale, spokenValue);
            }).filter((value): value is string => value !== null),
              ...(tag ? [tag.label] : []),
              ...(shownShare === null ? [] : [formatHappierDataShare(shownShare, text.locale)])].join(', ')}
            testID={props.testID ? `${props.testID}-row-${rowIndex}` : undefined}
            style={props.amountAside || props.barless ? { paddingVertical: HAPPIER_DATA_METRICS.cellPaddingVerticalPx,
              ...(rowIndex < props.rows.length - 1 ? { borderBottomWidth: 1, borderBottomColor: props.theme.colors.divider } : {}) } : undefined}
          >
            {/* The identity mark is centred on the name's line; the facts start under the name, not under the mark. */}
            {props.ranked ? <View style={{ flexDirection: 'row', columnGap: HAPPIER_DATA_METRICS.columnGapPx }}>
              <View style={{ height: text.drawn.body.lineHeight, minWidth: props.theme.spacing.medium, justifyContent: 'center' }} accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants">
                <HappierText style={text.caption} tabularNumbers>{formatHappierDataValue(rowIndex + 1, text.locale)}</HappierText>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: 'row', columnGap: props.theme.spacing.xsmall }}>
                  {leadInk ? <View style={{ height: text.drawn.body.lineHeight, justifyContent: 'center' }}>{leadInk}</View> : null}
                  <View style={{ flex: 1, minWidth: 0 }}>{titleLine(null, line)}</View>
                </View>
                {bar}
              </View>
            </View> : props.barBeside ? <>
              <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: HAPPIER_DATA_METRICS.columnGapPx }}>
                {leadInk}
                <View style={{ width: besideTitleWidth, maxWidth: '40%', flexShrink: 0 }}>
                  {props.renderIdentity ? props.renderIdentity(row, titleInk, rowIndex) : titleInk}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>{share === null ? null
                  : <HappierProgress theme={props.theme} label={title} semantics="none" value={share}
                    testID={props.testID ? `${props.testID}-bar-${rowIndex}` : undefined}
                    fillTestID={props.testID ? `${props.testID}-fill-${rowIndex}` : undefined}
                    height={HAPPIER_DATA_METRICS.stepBarHeightPx} fillColor={props.proportionColors?.[rowIndex] ?? props.theme.colors.text}
                    minimumVisibleFraction={props.proportionAppearance?.minimumVisibleFraction}
                    fillOpacity={props.proportionAppearance?.fillOpacity}
                    trackColor={props.proportionAppearance?.trackColor ?? props.theme.colors.text}
                    trackOpacity={props.proportionAppearance?.trackColor ? undefined : HAPPIER_DATA_METRICS.trackOpacity} />}</View>
                <View style={{ minWidth: besideAmountWidth, flexShrink: 0, alignItems: 'flex-end' }}>{amountTarget}</View>
                {/* One figure more than "100%": the percent sign is wider than a digit, and some languages set a space before it. */}
                {props.rowShares ? <View style={{ width: inkWidth(['100 %']), flexShrink: 0 }}>{shareInk}</View> : null}
              </View>
              {factsLine}
            </> : props.amountAside ? <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: props.theme.spacing.medium }}>
              {leadInk}
              <View style={{ flex: 1, minWidth: 0 }}>{titleLine(null)}{factsLine}</View>
              <View style={{ flexShrink: 0, alignItems: 'flex-end' }}>{amountTarget}{trailingInk}
                {bar ? mirrored(true, bar) : null}</View>
            </View> : lead && factsLine ? <View style={{ flexDirection: 'row', columnGap: HAPPIER_DATA_METRICS.columnGapPx }}>
              <View style={{ height: text.drawn.body.lineHeight, justifyContent: 'center' }}>{leadInk}</View>
              <View style={{ flex: 1, minWidth: 0 }}>{titleLine(null)}{factsLine}</View>
            </View> : <>{titleLine(leadInk)}{factsLine}</>}
            {props.ranked || props.amountAside || props.barBeside ? null : bar}
          </View>
        );
        return props.renderRow ? <View key={props.rowIds?.[rowIndex] ?? rowIndex}>{props.renderRow(row, visual, rowIndex)}</View> : visual;
      })}
      {props.incomplete ? <IncompleteLine text={props.incomplete} styles={text} testID={props.testID} /> : null}
    </View>
  );
}

/**
 * A table (lab DP/DPp "Newest people"): a header, a hairline under every row but the last, the first
 * column the name and the last one aligned to the end. A narrow card keeps the columns that fit,
 * dropping `secondary` ones first — a phone shows Person · Got to · Joined, never squeezed text. Each
 * row still reads every column to assistive technology, so nothing is lost by narrowing.
 *
 * The rows' identity and detail props mean the same here (lab d2work ledger): `rowLeads` and `rowTrails` sit before
 * and after the name in its cell, `renderIdentity` wraps the name (a disclosure toggle), `renderRow` wraps the whole row
 * (its detail opens beneath it), a `proportion` column draws its bar before the figure, and `valueFormatter` inks
 * numeric cells while the row still reads the exact value.
 */
/** A cell that reads as a figure: an optional sign or qualifier and currency, then digits ("$1.05", "~12%", "1.2M"), or a dash. */
const FIGURE_INK = /^(?:[-−~≈<>+]?\s*[^\s\d]{0,3}\s*\d[\d.,\s]*\S{0,4}|[—–-])$/u;

export function HappierDataTable(props: HappierDataRowsProps & Readonly<{ columnsOverflow?: 'scroll'; windowRows?: boolean }>) {
  const text = useHappierDataTextStyles(props.theme);
  const tracker = useOptionalPluginUiScrollActivityTracker();
  const retainedScroll = useContext(HappierRetainedScrollContextInternal);
  const rowTracker = props.windowRows ? tracker : null;
  const rowHeight = text.drawn.body.lineHeight + 2 * HAPPIER_DATA_METRICS.cellPaddingVerticalPx + 1;
  const geometry = useMemo(() => ({
    rowHeight: () => rowHeight, defaultRowHeight: rowHeight, headerHeight: 0, width: null,
  }), [rowHeight]);
  const keyForItem = useCallback((_: readonly HappierDataValue[], index: number) => props.rowIds?.[index] ?? String(index), [props.rowIds]);
  const interactive = useChartInteractionAvailable();
  const [width, setWidth] = useState<number | null>(null);
  // A table sits in a rounded sheet with its outer edge (owner 2026-11-19), and keeps one perimeter: a widget body or a
  // page section's sheet around it already draws that edge, so there it lies in theirs.
  const onBodyEdge = useContext(HappierBodyEdgeContext);
  const enclosingSheet = useHappierPageSection();
  const enclosed = onBodyEdge || enclosingSheet !== null;
  const palette = useOptionalHappierUiPalette() ?? resolveHappierUiPalette(props.theme);
  const sheetStyle = useHappierPageSheetFrameStyle(enclosed ? null : palette);
  // The text keeps a row's inset from the edge it stands against: its own, or that of the section's sheet around it, whose
  // rows each inset themselves: a framed one, or a flat one that reaches into the margin by that inset. A widget body and
  // an author's open area have already placed what they hold.
  const sheetInsetPx = onBodyEdge ? 0
    : enclosingSheet === null ? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx
      : enclosingSheet.framed === true || enclosingSheet.flushRows === true ? enclosingSheet.rowInsetPx : 0;
  const pending = pendingRowIndexes(props);
  const proportionIndex = props.columns.findIndex((column) => column.proportion === true);
  // A marks column draws the row's trail in its own cell; otherwise the trail follows the name.
  const marksIndex = props.columns.findIndex((column) => column.marks === true);
  const tagIndex = props.columns.findIndex((column) => column.tag === true);
  const amounts = proportionIndex < 0 ? [] : props.rows.map((row, rowIndex) => {
    const value = row[proportionIndex];
    return typeof value === 'number' && !props.subRows?.[rowIndex] ? value : 0;
  });
  // The same scale as the rows: a shared scale takes part in the largest amount only.
  const shares = proportionIndex < 0 ? [] : props.proportionScale === undefined ? resolveHappierDataShares(amounts)
    : resolveHappierDataShares([...amounts, props.proportionScale]).slice(0, amounts.length);
  // The formatter inks the amount the table compares: its proportion column when it has one (other numeric columns are
  // counts in the reader's locale), otherwise every numeric cell, as in the rows.
  const visibleValue = (value: HappierDataValue, index: number) => typeof value === 'number' && Number.isFinite(value) && props.valueFormatter
    && (proportionIndex < 0 || index === proportionIndex) ? props.valueFormatter(value) : formatHappierDataValue(value, text.locale);
  const sizing = useMemo(() => ({
    columns: props.columns,
    // Columns are sized for the ink they draw, not the exact reading behind a compact figure.
    rows: pending.length ? [props.columns.map(() => PENDING_CELL)]
      : [...props.rows, ...(props.totalRow ? [props.totalRow] : [])].map((row, rowIndex) => row.map((value, index) =>
        index === tagIndex && props.rowTags?.[rowIndex] ? `${visibleValue(value, index)} ${props.rowTags[rowIndex]!.label}` : visibleValue(value, index))),
    characterWidth: text.drawn.body.fontSize * HAPPIER_DATA_METRICS.averageCharacterEm,
    locale: text.locale,
    // The bar, its gap to its own figure, and a second gap before it so a figure in the column before never reads as
    // its label ("8 ▬ 94.8K", USAGE 346 D6).
    extraWidths: props.columns.map((_, index) => index === proportionIndex && index > 0
      ? HAPPIER_DATA_METRICS.tableProportionBarWidthPx + 2 * HAPPIER_DATA_METRICS.columnGapPx
      // A marks column has no words to be sized by: a short header ("Agents") still leaves its marks their room.
      : index === marksIndex ? HAPPIER_DATA_METRICS.tableMarksWidthPx
        : index === tagIndex ? HAPPIER_DATA_METRICS.columnGapPx : undefined),
  }), [pending.length, proportionIndex, marksIndex, tagIndex, props.columns, props.rows, props.rowTags, props.totalRow, props.valueFormatter, text.drawn.body.fontSize, text.locale]);
  // Header labels are measured once, undrawn; the wider of the measure and the estimate is the column's width.
  // A host reports layout in whole pixels, rounded down, so a label measured at 50 can still need 50.4.
  const [labelWidths, setLabelWidths] = useState<readonly (number | undefined)[]>([]);
  const measured = useMemo(() => ({ ...sizing, measuredLabelWidths: labelWidths }), [labelWidths, sizing]);
  const widths = useMemo(() => estimateHappierDataColumnWidths(measured), [measured]);
  const fitWidth = props.columnsOverflow === 'scroll' ? null : width;
  const visible = useMemo(() => resolveHappierDataTableColumns({
    ...measured, availableWidth: fitWidth, gap: HAPPIER_DATA_METRICS.columnGapPx, columnWidths: widths,
  }), [fitWidth, measured, widths]);
  const contentWidth = widths.reduce((total, columnWidth) => total + columnWidth, 0)
    + Math.max(0, widths.length - 1) * HAPPIER_DATA_METRICS.columnGapPx;
  const measureLabel = (index: number, labelWidth: number) => setLabelWidths((previous) => {
    if (previous[index] !== undefined && Math.abs(previous[index]! - labelWidth) < 0.5) return previous;
    const next = [...previous];
    next[index] = labelWidth;
    return next;
  });
  const lastVisible = visible[visible.length - 1];
  // The name takes the remaining width; every other column keeps one width on every row so the
  // columns line up, and the last sits at the end, like the lab's "Joined".
  const cellStyle = (index: number, position: number) => (position === 0
    ? { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }
    : { flexGrow: 0, flexShrink: 1, width: widths[index]! });
  // Figures read on their trailing edge with their header, in any column after the name: a money column beside a
  // word column left "$1.05" and "—" ragged (D309-5). A column of words keeps its leading edge; the last column keeps
  // the end, as before. A `trailing` column is figures by declaration, also when one of them says "at least $16.00".
  const figureColumns = new Set<number>();
  for (let index = 1; index < props.columns.length; index += 1) {
    if (props.columns[index]!.trailing) {
      figureColumns.add(index);
      continue;
    }
    let hasValue = false;
    let allFigures = true;
    for (let r = 0; r < props.rows.length; r += 1) {
      const value = props.rows[r]![index];
      if (value === undefined || value === null || value === '') continue;
      hasValue = true;
      if (typeof value !== 'number' && !FIGURE_INK.test(String(value))) {
        allFigures = false;
        break;
      }
    }
    if (hasValue && allFigures) figureColumns.add(index);
  }
  const proportionVisible = proportionIndex > 0 && visible.includes(proportionIndex);
  const align = (index: number, position: number) => (position > 0 && (index === lastVisible || figureColumns.has(index))
    ? { textAlign: 'right' as const } : {});
  const divider = { borderBottomWidth: 1, borderBottomColor: props.theme.colors.divider };
  const tableFrame = (rows: ReactNode) => (
    <View
      testID={props.testID}
      role="table"
      aria-rowcount={rowTracker ? 1 + props.rows.length + (props.totalRow && props.rows.length > 0 ? 1 : 0) : undefined}
      accessibilityLabel={props.label}
      {...(pending.length ? { 'aria-busy': true } : {})}
      style={sheetInsetPx === 0 ? undefined : [sheetStyle, {
        overflow: 'hidden', paddingHorizontal: sheetInsetPx, paddingTop: HAPPIER_DATA_METRICS.cellPaddingVerticalPx,
      }]}
      onLayout={(event: HappierLayoutChangeEvent) => {
        // The columns share what is inside the sheet's insets.
        const visibleWidth = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width - 2 * sheetInsetPx);
        if (visibleWidth !== null) setWidth(visibleWidth);
      }}
    >
      <View aria-hidden pointerEvents="none" importantForAccessibility="no-hide-descendants"
        style={{ position: 'absolute', opacity: 0, flexDirection: 'row', left: 0, top: 0 }}>
        {props.columns.map((column, index) => (
          <View key={index} onLayout={(event: HappierLayoutChangeEvent) => measureLabel(index, Math.ceil(event.nativeEvent.layout.width) + 1)}>
            <HappierText style={text.header}>{column.label}</HappierText>
          </View>
        ))}
      </View>
      {props.columnsOverflow === 'scroll' ? (
        <HappierScrollArea horizontal style={{ flexGrow: 0, minWidth: 0 }}
          contentContainerStyle={{ flexGrow: 1 }}>
          <View style={{ minWidth: contentWidth, flexGrow: 1 }}>{rows}</View>
        </HappierScrollArea>
      ) : rows}
      {props.incomplete ? <IncompleteLine text={props.incomplete} styles={text} testID={props.testID} /> : null}
    </View>
  );
  const renderRow = (row: readonly HappierDataValue[], rowIndex: number) => {
    const datum = props.rowDatums?.[rowIndex];
    // Only a drawn proportion figure carries the row's exact reading as its own target; otherwise the row reads it.
    const datumTarget = Boolean(datum) && proportionVisible;
    const mark = props.marks?.[rowIndex];
    const lead = props.rowLeads?.[rowIndex];
    const trail = props.rowTrails?.[rowIndex];
    const tag = tagIndex < 0 ? undefined : props.rowTags?.[rowIndex];
    const sub = props.subRows?.[rowIndex] === true;
    const title = row[0] === undefined ? '' : formatHappierDataValue(row[0], text.locale);
    const rowLabel = [mark?.label, ...(datum && !props.renderIdentity
      ? [`${datum.label}: ${datum.value}`]
      : props.columns.map((column, index) =>
        index === proportionIndex && datum ? datum.value
          : readable(column, index === 0 && row[0] !== undefined ? spokenTitle(title, props.rowTitles?.[rowIndex]) : index === tagIndex && tag ? [row[index], tag.label].filter(Boolean).join(' ') : row[index], text.locale)))]
      .filter(Boolean).join(', ');
    const titleInk = <RowTitle title={title} parts={props.rowTitles?.[rowIndex]} theme={props.theme} styles={text} grow={0} />;
    const nameCell = (
      <>
        {mark ? <RowMark mark={mark} theme={props.theme} styles={text} testID={props.testID ? `${props.testID}-mark-${rowIndex}` : undefined} /> : null}
        {lead ? <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{lead}</View> : null}
        {props.renderIdentity ? <View style={{ flexShrink: 1, minWidth: 0 }}>{props.renderIdentity(row, titleInk, rowIndex, rowLabel)}</View> : titleInk}
        {trail && marksIndex < 0 ? <View style={{ alignSelf: 'center', flexGrow: 1, flexDirection: 'row' }} accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants" testID={props.testID ? `${props.testID}-trail-${rowIndex}` : undefined}>{trail}</View> : null}
      </>
    );
    const visual = (
    <View
      key={props.rowIds?.[rowIndex] ?? rowIndex}
      role="row"
      aria-rowindex={rowTracker ? rowIndex + 2 : undefined}
      // A row whose name is an action, or whose figure opens its exact reading, keeps those targets reachable.
      accessible={!(props.renderIdentity || (interactive && datumTarget))}
      accessibilityLabel={rowLabel}
      testID={props.testID ? `${props.testID}-row-${rowIndex}` : undefined}
      style={{ flexDirection: 'row', ...(lead ? { alignItems: 'center' as const } : {}), columnGap: HAPPIER_DATA_METRICS.columnGapPx,
        paddingVertical: HAPPIER_DATA_METRICS.cellPaddingVerticalPx, ...(rowIndex < props.rows.length - 1 ? divider : {}) }}
    >
      {sub ? <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
        backgroundColor: props.theme.colors.text, opacity: HAPPIER_DATA_METRICS.subRowShadeOpacity }} /> : null}
      {visible.map((index, position) => {
        const value = row[index];
        if (position === 0) {
          return (
            <View key={index} role="cell" style={{ ...cellStyle(index, position), flexDirection: 'row', alignItems: lead ? 'center' : 'baseline',
              columnGap: HAPPIER_DATA_METRICS.columnGapPx, ...(sub ? { paddingLeft: props.theme.spacing.large } : {}) }}>
              {nameCell}
            </View>
          );
        }
        if (index === marksIndex) {
          return <View key={index} role="cell" style={{ ...cellStyle(index, position), flexDirection: 'row', alignSelf: 'center' }}
            accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            testID={props.testID ? `${props.testID}-trail-${rowIndex}` : undefined}>{trail}</View>;
        }
        const ink = (
          <HappierText style={{ ...(!(props.columns[index]!.quiet ?? typeof value !== 'number') ? text.body : { ...text.body, color: props.theme.colors.secondaryText }),
            ...align(index, position), flexShrink: 1 }} numberOfLines={1} tabularNumbers={typeof value === 'number' || index === lastVisible || figureColumns.has(index)}>
            {value === undefined ? '' : visibleValue(value, index)}
          </HappierText>
        );
        if (index === tagIndex && tag) return (
          <View key={index} role="cell" style={{ ...cellStyle(index, position), flexDirection: 'row', alignItems: 'center',
            columnGap: props.theme.spacing.xsmall, ...(index === lastVisible || figureColumns.has(index) ? { justifyContent: 'flex-end' as const } : {}) }}>
            {value === undefined || value === '' ? null : ink}
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              testID={props.testID ? `${props.testID}-tag-${rowIndex}` : undefined}>{tag.badge}</View>
          </View>
        );
        if (index !== proportionIndex) return <View key={index} role="cell" style={cellStyle(index, position)}>{ink}</View>;
        const share = !sub && typeof value === 'number' && Number.isFinite(value) ? shares[rowIndex] ?? 0 : null;
        // The figure is never clipped: it keeps its own width and the bar gives up what the estimate missed.
        const figureInk = <View style={{ flexShrink: 0 }}>{ink}</View>;
        const fromFigure = props.proportionAppearance?.fromFigure === true;
        return (
          <View key={index} role="cell" style={{ ...cellStyle(index, position), flexDirection: 'row', alignItems: 'center',
            // The bars share one start down the column, whatever each figure's width; the figure keeps the end. The bar
            // sits nearer its own figure than the column before it, so the two read as one Tokens cell.
            paddingLeft: HAPPIER_DATA_METRICS.columnGapPx,
            justifyContent: share === null || fromFigure ? 'flex-end' : 'space-between', columnGap: HAPPIER_DATA_METRICS.columnGapPx }}>
            {share === null ? null : mirrored(fromFigure,
              <HappierProgress theme={props.theme} label={title} semantics="none" value={share}
                testID={props.testID ? `${props.testID}-bar-${rowIndex}` : undefined}
                fillTestID={props.testID ? `${props.testID}-fill-${rowIndex}` : undefined}
                height={HAPPIER_DATA_METRICS.proportionHeightPx} fillColor={props.proportionColors?.[rowIndex] ?? props.theme.colors.text}
                minimumVisibleFraction={props.proportionAppearance?.minimumVisibleFraction}
                fillOpacity={value === 0 && props.proportionAppearance?.zeroFillOpacity !== undefined ? props.proportionAppearance.zeroFillOpacity
                  : props.proportionAppearance?.fillOpacity ?? (props.proportionColors?.[rowIndex] ? undefined : HAPPIER_DATA_METRICS.proportionOpacity)}
                trackColor={fromFigure ? 'transparent' : props.proportionAppearance?.trackColor ?? props.theme.colors.text}
                trackOpacity={fromFigure || props.proportionAppearance?.trackColor ? undefined : HAPPIER_DATA_METRICS.trackOpacity}
                style={{ width: HAPPIER_DATA_METRICS.tableProportionBarWidthPx, flexShrink: 1, minWidth: 0 }} />
            )}
            {datum && datumTarget ? <ChartDatum testID={props.testID ? `${props.testID}-datum-${rowIndex}` : undefined} datum={datum}>{figureInk}</ChartDatum> : figureInk}
          </View>
        );
      })}
    </View>
    );
    return props.renderRow ? <View key={props.rowIds?.[rowIndex] ?? rowIndex}>{props.renderRow(row, visual, rowIndex)}</View> : visual;
  };
  return tableFrame(
    <>
      <View role="row" aria-rowindex={rowTracker ? 1 : undefined} style={{ flexDirection: 'row', columnGap: HAPPIER_DATA_METRICS.columnGapPx, paddingBottom: HAPPIER_DATA_METRICS.cellPaddingVerticalPx - 1, ...divider }}>
        {visible.map((index, position) => (
          <View key={index} role="columnheader" style={cellStyle(index, position)}>
            <HappierText testID={props.testID ? `${props.testID}-header-${index}` : undefined}
              style={{ ...text.header, ...align(index, position) }} numberOfLines={1}>
              {props.columns[index]!.label}
            </HappierText>
          </View>
        ))}
      </View>
      {pending.map((rowIndex) => (
        <View key={rowIndex} aria-hidden importantForAccessibility="no-hide-descendants"
          testID={props.testID ? `${props.testID}-pending-${rowIndex}` : undefined}
          style={{ flexDirection: 'row', columnGap: HAPPIER_DATA_METRICS.columnGapPx, paddingVertical: HAPPIER_DATA_METRICS.cellPaddingVerticalPx,
            ...(rowIndex < pending.length - 1 ? divider : {}) }}>
          {visible.map((index, position) => (
            <View key={index} style={cellStyle(index, position)}>
              <HappierSkeletonTitle theme={props.theme} index={rowIndex + position} line={position === 0 ? 'title' : 'meta'}
                lineHeight={text.drawn.body.lineHeight} />
            </View>
          ))}
        </View>
      ))}
      {rowTracker ? (
        // The horizontal column scroller must not replace the page's vertical scroll anchor.
        <HappierRetainedScrollContextInternal.Provider value={retainedScroll}>
          <PageCollectionVirtualizer tracker={rowTracker} geometry={geometry} tabStopKey={null}
            request={{ kind: 'flat', role: 'group', items: props.rows, keyForItem, renderItem: renderRow, onHandle: ignoreTableHandle }} />
        </HappierRetainedScrollContextInternal.Provider>
      ) : props.rows.map(renderRow)}
      {props.totalRow && props.rows.length > 0 ? (
        <View role="row" aria-rowindex={rowTracker ? props.rows.length + 2 : undefined}
          testID={props.testID ? `${props.testID}-total` : undefined}
          accessibilityLabel={props.columns.map((column, index) => index === 0
            ? (props.totalRow![0] === undefined ? null : formatHappierDataValue(props.totalRow![0], text.locale))
            : readable(column, props.totalRow![index], text.locale)).filter(Boolean).join(', ')}
          style={{ flexDirection: 'row', columnGap: HAPPIER_DATA_METRICS.columnGapPx, paddingVertical: HAPPIER_DATA_METRICS.cellPaddingVerticalPx,
            borderTopWidth: 1, borderTopColor: props.theme.colors.divider }}>
          {visible.map((index, position) => {
            const value = props.totalRow![index];
            return <View key={index} role="cell" style={cellStyle(index, position)}>
              <HappierText style={{ ...text.strong, ...align(index, position) }} numberOfLines={1} tabularNumbers={typeof value === 'number' || index === lastVisible}>
                {value === undefined || value === '' ? '' : position === 0 ? formatHappierDataValue(value, text.locale) : visibleValue(value, index)}
              </HappierText>
            </View>;
          })}
        </View>
      ) : null}
    </>
  );
}

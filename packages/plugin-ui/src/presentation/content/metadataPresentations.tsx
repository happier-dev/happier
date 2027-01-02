import type { ReactNode } from 'react';
import {
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
  type ViewStyle,
} from 'react-native';

import {
  resolveHappierUiPalette,
  useOptionalHappierUiPalette,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { resolveHappierPageTextStyle } from '../layout/pageText.js';
import { resolveHappierViewportClass } from '../layout/viewportClass.js';
import { resolveHappierToneTextColor, type HappierTone } from '../semantics.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { HAPPIER_BALANCED_TEXT_WRAP } from '../text/balancedTextWrap.js';

/** One purchase, receipt or plan fact (`leaders`, `compare`) or one priced line (`prices`). */
export type HappierMetadataFact = Readonly<{
  label: string;
  value: string;
  /** Leaders and compare: the fact's glyph before its key. */
  glyph?: ReactNode;
  /** Compare: the value with the change; marked when it differs from `value`. */
  nextValue?: string;
  /** Prices: the price's quiet unit ("/mo"). */
  unit?: string;
  /** Prices: one quiet line under the label ("Replaces Plus from today."). */
  description?: string;
  /** Leaders: the value's tone when the fact reports a state that needs the reader (a count over its limit). */
  tone?: HappierTone;
  testID?: string;
}>;

/** The row that closes a list: a receipt's sum, a purchase's total due. */
export type HappierMetadataTotal = Readonly<{
  label: string;
  value: string;
  unit?: string;
  description?: string;
  testID?: string;
}>;

/**
 * The leader row geometry (coherence lab r3e `.pf3`, from hosted-home J1): the meta step on the mono face, a 13 px glyph,
 * a 25 px pitch, and the sum row a breath apart. Compare widens it with two right-aligned value columns.
 */
export const HAPPIER_METADATA_LEADER_METRICS = Object.freeze({
  rowHeightPx: 25,
  /** A phone's row: a long value wraps under itself, right-aligned, and the row grows with this room (lab phone `.pf3`). */
  wrappedRowPaddingVerticalPx: HAPPIER_SPACE_STEPS.s4,
  sumRowHeightPx: 28,
  sumGapPx: HAPPIER_SPACE_STEPS.s4,
  /** Between glyph, key, leader and value (lab `.pf3` gap 7: the mono meta face's own word space). */
  gapPx: 7,
  glyphPx: 13,
  /** The mono meta face sits a hundredth of an em tight (lab `.pf3`). */
  letterSpacingEm: -0.01,
  leaderMinWidthPx: 10,
  /** Against the key's 1: the value takes the whole squeeze until it stands at its longest word. */
  valueShrink: 100_000,
  /** One dot every this many pixels, at the leader ink's strength. */
  leaderDotPitchPx: 4,
  leaderOpacity: 0.28,
  compareColumnsPx: Object.freeze({
    wide: Object.freeze([96, 112] as const),
    // A phone's columns still hold "self-host" and "unlimited" whole on the mono meta face.
    phone: Object.freeze([72, 80] as const),
  }),
  /** The mono meta face's advance. Values longer than their column ("20 Min./Monat") widen it, for every row alike. */
  compareCharacterEm: 0.6,
  compareHeaderGapPx: HAPPIER_SPACE_STEPS.s6,
  /** An unchanged compare row steps back so the changes lead. */
  unchangedOpacity: 0.7,
});

/** A price line's room (always-on v4 lab `.pl2`). */
export const HAPPIER_METADATA_PRICE_METRICS = Object.freeze({
  totalPaddingTopPx: HAPPIER_SPACE_STEPS.s12,
  lineGapPx: HAPPIER_SPACE_STEPS.s12,
  descriptionGapPx: HAPPIER_SPACE_STEPS.s2,
});


/** The dotted leader: drawing only, never read. */
function Leader(props: Readonly<{ color: string; testID?: string | undefined }>) {
  const dots: ViewStyle =
    Platform.OS === 'web'
      ? ({
          height: 1,
          backgroundImage: `linear-gradient(to right, ${props.color} 1px, transparent 1px)`,
          backgroundSize: `${HAPPIER_METADATA_LEADER_METRICS.leaderDotPitchPx}px 1px`,
          backgroundRepeat: 'repeat-x',
        } as unknown as ViewStyle)
      : {
          height: 0,
          borderBottomWidth: 1,
          borderStyle: 'dotted',
          borderColor: props.color,
        };
  return (
    <View
      testID={props.testID}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.leader, dots]}
    />
  );
}

function useFactText(theme: HappierUiTheme) {
  const typography = useOptionalHappierUiTypography();
  const meta = resolveHappierTypeRoleStyle('meta', theme, typography);
  const fontFamily =
    typography?.mono?.fontFamily ?? theme.typography.code.fontFamily;
  const fontSize = typeof meta.fontSize === 'number' ? meta.fontSize : 12;
  return {
    ...meta,
    fontSize,
    letterSpacing: fontSize * HAPPIER_METADATA_LEADER_METRICS.letterSpacingEm,
    ...(fontFamily ? { fontFamily } : {}),
  };
}

function Glyph(props: Readonly<{ glyph?: ReactNode }>) {
  return (
    <View
      style={styles.glyph}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
    >
      {props.glyph ?? null}
    </View>
  );
}

function hasGlyphs(entries: readonly HappierMetadataFact[]): boolean {
  return entries.some((entry) => entry.glyph != null);
}

/** Glyph · key · dotted leader · value, and the sum row. Only purchases, receipts and plan facts read this way. */
export function HappierMetadataLeaders(
  props: Readonly<{
    entries: readonly HappierMetadataFact[];
    total?: HappierMetadataTotal;
    theme: HappierUiTheme;
    title?: string;
    testID?: string;
  }>,
) {
  const text = useFactText(props.theme);
  const { colors } = props.theme;
  // A list without glyphs (a plan print) keeps no empty glyph column: its keys start at the row edge.
  const glyphs = hasGlyphs(props.entries);
  // The value wraps first, between words and never inside one; only then does its key shorten.
  return (
    <View role="group" accessibilityLabel={props.title} testID={props.testID}>
      {props.entries.map((entry, index) => (
        <View
          key={`${entry.label}\u0000${index}`}
          testID={entry.testID}
          style={[styles.leaderRow, styles.wrappedLeaderRow]}
        >
          {glyphs ? <Glyph glyph={entry.glyph} /> : null}
          <HappierText
            numberOfLines={1}
            style={{ ...text, color: colors.mutedText, flexShrink: 1, minWidth: 0 }}
          >
            {entry.label}
          </HappierText>
          <Leader color={colors.text} testID={entry.testID === undefined ? undefined : `${entry.testID}:leader`} />
          <HappierText
            selectable
            tabularNumbers
            style={{ ...text, color: entry.tone ? resolveHappierToneTextColor(props.theme, entry.tone) : colors.text, textAlign: 'right', flexShrink: HAPPIER_METADATA_LEADER_METRICS.valueShrink }}
          >
            {entry.value}
          </HappierText>
        </View>
      ))}
      {props.total ? (
        <View
          testID={props.total.testID}
          style={[styles.leaderRow, styles.sumRow]}
        >
          {glyphs ? <Glyph /> : null}
          <HappierText
            numberOfLines={1}
            style={{ ...text, color: colors.secondaryText, flexShrink: 0 }}
          >
            {props.total.label}
          </HappierText>
          <Leader color={colors.text} testID={props.total.testID === undefined ? undefined : `${props.total.testID}:leader`} />
          <HappierText
            selectable
            numberOfLines={1}
            tabularNumbers
            style={{
              ...text,
              color: colors.text,
              fontWeight: '500',
              textAlign: 'right',
            }}
          >
            {props.total.value}
          </HappierText>
        </View>
      ) : null}
    </View>
  );
}

/** Two aligned columns, before and with a change (Now · Plus | With Pro): leaders run to the columns, changes are marked. */
export function HappierMetadataCompare(
  props: Readonly<{
    entries: readonly HappierMetadataFact[];
    columns: readonly [string, string];
    /** What the two columns compare (a plan's name), at the start of the heads' own line. */
    heading?: string;
    theme: HappierUiTheme;
    title?: string;
    testID?: string;
  }>,
) {
  const text = useFactText(props.theme);
  const typography = useOptionalHappierUiTypography();
  const headerText = resolveHappierPageTextStyle('meta', typography);
  const headingText = resolveHappierPageTextStyle('rowTitle', typography);
  const palette =
    useOptionalHappierUiPalette(props.theme) ??
    resolveHappierUiPalette(props.theme);
  const window = useWindowDimensions();
  const [nowMinWidth, withMinWidth] =
    resolveHappierViewportClass(window) === 'compact'
      ? HAPPIER_METADATA_LEADER_METRICS.compareColumnsPx.phone
      : HAPPIER_METADATA_LEADER_METRICS.compareColumnsPx.wide;
  const characterPx = text.fontSize * HAPPIER_METADATA_LEADER_METRICS.compareCharacterEm;
  const nowWidth = Math.ceil(
    Math.max(nowMinWidth, ...props.entries.map((entry) => entry.value.length * characterPx)),
  );
  const withWidth = Math.ceil(
    Math.max(withMinWidth, ...props.entries.map((entry) => (entry.nextValue ?? entry.value).length * characterPx)),
  );
  const { colors } = props.theme;
  const [nowLabel, withLabel] = props.columns;
  const changedFill = palette.pageTabSelected ?? palette.navigationSelected;
  const glyphs = hasGlyphs(props.entries);
  return (
    <View role="group" accessibilityLabel={props.title} testID={props.testID}>
      <View
        style={[styles.compareHeader]}
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        {props.heading ? (
          <HappierText numberOfLines={1} style={{ ...headingText, color: colors.text, flexShrink: 1 }}>
            {props.heading}
          </HappierText>
        ) : null}
        {/* Only a heading stands before the first head, so it takes the rest of that room: a head longer than its
            column reads whole (on two lines where a phone needs them), its right edge still on the column's. */}
        <HappierText
          numberOfLines={2}
          style={{
            ...headerText,
            color: colors.mutedText,
            flex: 1,
            minWidth: nowWidth,
            textAlign: 'right',
            ...HAPPIER_BALANCED_TEXT_WRAP,
          }}
        >
          {nowLabel}
        </HappierText>
        <HappierText
          style={{
            ...headerText,
            color: colors.mutedText,
            width: withWidth,
            textAlign: 'right',
          }}
        >
          {withLabel}
        </HappierText>
      </View>
      {props.entries.map((entry, index) => {
        const next = entry.nextValue ?? entry.value;
        const changed = next !== entry.value;
        return (
          <View
            key={`${entry.label}\u0000${index}`}
            testID={entry.testID}
            accessible
            accessibilityLabel={`${entry.label}: ${nowLabel} ${entry.value}, ${withLabel} ${next}`}
            style={[
              styles.leaderRow,
              changed
                ? null
                : { opacity: HAPPIER_METADATA_LEADER_METRICS.unchangedOpacity },
            ]}
          >
            {glyphs ? <Glyph glyph={entry.glyph} /> : null}
            <HappierText
              numberOfLines={1}
              style={{ ...text, color: colors.mutedText, flexShrink: 1 }}
            >
              {entry.label}
            </HappierText>
            <Leader color={colors.text} testID={entry.testID === undefined ? undefined : `${entry.testID}:leader`} />
            <HappierText
              numberOfLines={1}
              tabularNumbers
              style={{
                ...text,
                color: colors.mutedText,
                width: nowWidth,
                flexShrink: 0,
                textAlign: 'right',
              }}
            >
              {entry.value}
            </HappierText>
            <View style={{ width: withWidth, flexShrink: 0, alignItems: 'flex-end' }}>
              {changed ? (
                <View
                  testID={entry.testID === undefined ? undefined : `${entry.testID}:changed`}
                  style={[
                    styles.changedMark,
                    {
                      backgroundColor: changedFill,
                      borderRadius: props.theme.radii.small,
                    },
                  ]}
                >
                  <HappierText
                    numberOfLines={1}
                    tabularNumbers
                    style={{ ...text, color: colors.text, fontWeight: '500' }}
                  >
                    {next}
                  </HappierText>
                </View>
              ) : (
                <HappierText
                  numberOfLines={1}
                  tabularNumbers
                  style={{ ...text, color: colors.secondaryText }}
                >
                  {next}
                </HappierText>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** Plain price lines: label left, price right, a quiet sub-line, and a hairline only above the total. Never leaders. */
export function HappierMetadataPrices(
  props: Readonly<{
    entries: readonly HappierMetadataFact[];
    total?: HappierMetadataTotal;
    theme: HappierUiTheme;
    title?: string;
    testID?: string;
  }>,
) {
  const typography = useOptionalHappierUiTypography();
  const labelText = resolveHappierPageTextStyle('rowTitle', typography);
  const bodyText = resolveHappierPageTextStyle('rowDescription', typography);
  const palette =
    useOptionalHappierUiPalette(props.theme) ??
    resolveHappierUiPalette(props.theme);
  const { colors } = props.theme;
  const line = (
    entry: HappierMetadataFact | HappierMetadataTotal,
    key: string,
    total: boolean,
  ) => (
    <View
      key={key}
      testID={entry.testID}
      style={
        total
          ? [styles.priceTotal, { borderTopColor: palette.rowDivider }]
          : null
      }
    >
      <View style={styles.priceRow}>
        <HappierText
          style={{
            ...labelText,
            fontWeight: bodyText.fontWeight,
            color: colors.text,
            flexShrink: 1,
          }}
        >
          {entry.label}
        </HappierText>
        <HappierText
          selectable
          tabularNumbers
          style={{ ...labelText, color: colors.text, flexShrink: 0 }}
        >
          {entry.value}
          {entry.unit ? (
            <HappierText
              style={{
                ...labelText,
                fontWeight: bodyText.fontWeight,
                color: colors.mutedText,
              }}
            >
              {entry.unit}
            </HappierText>
          ) : null}
        </HappierText>
      </View>
      {entry.description ? (
        <HappierText
          style={{
            ...bodyText,
            color: colors.secondaryText,
            marginTop: HAPPIER_METADATA_PRICE_METRICS.descriptionGapPx,
          }}
        >
          {entry.description}
        </HappierText>
      ) : null}
    </View>
  );
  return (
    <View
      role="group"
      accessibilityLabel={props.title}
      testID={props.testID}
      style={styles.prices}
    >
      {props.entries.map((entry, index) =>
        line(entry, `${entry.label}\u0000${index}`, false),
      )}
      {props.total ? line(props.total, '\u0000total', true) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  leaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: HAPPIER_METADATA_LEADER_METRICS.gapPx,
    height: HAPPIER_METADATA_LEADER_METRICS.rowHeightPx,
  },
  wrappedLeaderRow: {
    height: 'auto',
    minHeight: HAPPIER_METADATA_LEADER_METRICS.rowHeightPx,
    paddingVertical: HAPPIER_METADATA_LEADER_METRICS.wrappedRowPaddingVerticalPx,
  },
  sumRow: {
    height: HAPPIER_METADATA_LEADER_METRICS.sumRowHeightPx,
    marginTop: HAPPIER_METADATA_LEADER_METRICS.sumGapPx,
  },
  glyph: {
    width: HAPPIER_METADATA_LEADER_METRICS.glyphPx,
    height: HAPPIER_METADATA_LEADER_METRICS.glyphPx,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  leader: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: HAPPIER_METADATA_LEADER_METRICS.leaderMinWidthPx,
    alignSelf: 'center',
    marginTop: HAPPIER_SPACE_STEPS.s4,
    opacity: HAPPIER_METADATA_LEADER_METRICS.leaderOpacity,
  },
  compareHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: HAPPIER_METADATA_LEADER_METRICS.gapPx,
    paddingBottom: HAPPIER_METADATA_LEADER_METRICS.compareHeaderGapPx,
  },
  changedMark: {
    paddingHorizontal: HAPPIER_SPACE_STEPS.s4,
    marginRight: -HAPPIER_SPACE_STEPS.s4,
  },
  prices: { gap: HAPPIER_METADATA_PRICE_METRICS.lineGapPx },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: HAPPIER_SPACE_STEPS.s12,
  },
  priceTotal: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: HAPPIER_METADATA_PRICE_METRICS.totalPaddingTopPx,
  },
});

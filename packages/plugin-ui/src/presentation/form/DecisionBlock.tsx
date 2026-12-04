import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  resolveHappierUiPalette,
  useOptionalHappierUiPalette,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import { HAPPIER_RADIUS_V1 } from '../../environment/radius.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { resolveHappierPageTextStyle } from '../layout/pageText.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { HappierToggle } from './Fields.js';

/** A decision block's room (always-on-coherence lab `.blk`; deploy-flow-final `.db6`, `.bl11`, `.qb11`). */
export const HAPPIER_DECISION_BLOCK_METRICS = Object.freeze({
  /** From the heading (title and lead) to the card or the quiet box. */
  headingGapPx: HAPPIER_SPACE_STEPS.s10,
  /** From a bare title (no lead) to the quiet box (f-d4 token information). */
  titleOnlyQuietGapPx: HAPPIER_SPACE_STEPS.s6,
  /** `none`: from the heading to the caller's grouped lists (f-d11 Compose). */
  groupedGapPx: HAPPIER_SPACE_STEPS.s12,
  /** The quiet box's insets: a leader list's 25 px rows carry their own breath. */
  quietPaddingVerticalPx: HAPPIER_SPACE_STEPS.s8,
  /** From the card or heading to the footnote (a plan's lapse line). */
  footnoteGapPx: HAPPIER_SPACE_STEPS.s8,
  radiusPx: HAPPIER_RADIUS_V1.lg,
  /** From the title line to its lead. */
  leadGapPx: HAPPIER_SPACE_STEPS.s2,
  cardPaddingTopPx: HAPPIER_SPACE_STEPS.s10,
  cardPaddingHorizontalPx: HAPPIER_SPACE_STEPS.s14,
  cardPaddingBottomPx: HAPPIER_SPACE_STEPS.s12,
  /** Between the card's facts and its consent row: the room on each side of the hairline between them. */
  consentGapAbovePx: HAPPIER_SPACE_STEPS.s10,
  consentGapBelowPx: HAPPIER_SPACE_STEPS.s12,
  consentSwitchGapPx: HAPPIER_SPACE_STEPS.s10,
  consentMinHeightPx: 28,
  /** `divided`: from the hairline above the block to its title. */
  dividedPaddingTopPx: HAPPIER_SPACE_STEPS.s14,
  /** A review item's mark, set a pixel down onto its title's first line (deploy-flow-final `.rv12`). */
  itemGlyphPx: 16,
  itemGlyphOffsetPx: 1,
  /** Between an item's mark and its words. */
  itemGlyphGapPx: HAPPIER_SPACE_STEPS.s12,
  /** Between review items. */
  itemGapPx: HAPPIER_SPACE_STEPS.s10,
  /** From an item's title to its detail. */
  itemDetailGapPx: HAPPIER_SPACE_STEPS.s2,
});

export type HappierDecisionBlockItem = Readonly<{
  id: string;
  /** What will happen or needs the person, in a few words ("Deploys main"). */
  title: string;
  /** One quiet line that finishes it. */
  detail?: string;
  /** The item's glyph, drawn in the ink and size the block gives it. */
  glyph?: (ink: Readonly<{ color: string; size: number }>) => ReactNode;
  /** `warning`: the item needs the person first; its mark takes the warning text ink. */
  tone?: 'warning';
  testID?: string;
}>;

export type HappierDecisionBlockConsent = Readonly<{
  /** What the person allows, as the switch's words ("Allow Happier Cloud to use this bot token"). */
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
}>;

export type HappierDecisionBlockProps = Readonly<{
  /** The decision, in a few words ("How Happier Cloud protects this token"). */
  title: string;
  /** What it costs, right-aligned on the title line ("$15"), with its quiet unit ("/mo"). */
  price?: string;
  priceUnit?: string;
  /** One line that finishes the thought, close under the title. */
  lead?: string;
  /** The facts the card holds (a `HappierMetadata presentation="leaders"` list). */
  children?: ReactNode;
  /** A review's items in the card (f-d12 "Deploy with these?"): mark, title and its quiet detail, one under another. */
  items?: readonly HappierDecisionBlockItem[];
  /** One explicit consent switch at the card's foot, under a hairline when facts sit above it. */
  consent?: HappierDecisionBlockConsent;
  /** A hairline above the block: the billing block that closes a sheet above its primary. */
  divided?: boolean;
  /**
   * What holds the facts. `card` (default): the review card, a stronger hairline (f-d12 "Deploy with these?").
   * `quiet`: the quiet box on the field fill for leader facts (f-d3 billing, f-d4 token information).
   * `none`: no frame; the caller's own grouped lists follow the heading (f-d11 Compose).
   */
  frame?: 'card' | 'quiet' | 'none';
  /** One quiet line under the block (a plan's lapse line: "If Pro ends, …"). */
  footnote?: string;
  theme: HappierUiTheme;
  testID?: string;
}>;

/**
 * One titled decision inside a flow: what is being decided (and what it costs), one line on why, then a hairline card
 * holding its facts and, where the person must say yes, one consent switch. Token security, a server's decrypt consent,
 * extra cloud checks and a managed server's billing all read this way; no surface draws its own variant.
 */
export function HappierDecisionBlock(props: HappierDecisionBlockProps) {
  const typography = useOptionalHappierUiTypography();
  const palette =
    useOptionalHappierUiPalette(props.theme) ??
    resolveHappierUiPalette(props.theme);
  const titleText = resolveHappierPageTextStyle('rowTitle', typography);
  const bodyText = resolveHappierPageTextStyle('rowDescription', typography);
  const metaText = resolveHappierTypeRoleStyle('meta', props.theme, typography);
  // A priced block reads as a price line (its lead is the quiet body sub-line); a review's lead is meta.
  const priced = props.price !== undefined && props.price.length > 0;
  const leadText = priced ? bodyText : metaText;
  const frame = props.frame ?? 'card';
  const { colors } = props.theme;
  const hasItems = props.items !== undefined && props.items.length > 0;
  const hasFacts =
    hasItems ||
    (props.children !== undefined &&
    props.children !== null &&
    props.children !== false);
  const hasCard = hasFacts || props.consent !== undefined;
  const headingGap = frame === 'none'
    ? HAPPIER_DECISION_BLOCK_METRICS.groupedGapPx
    : frame === 'quiet' && !props.lead
      ? HAPPIER_DECISION_BLOCK_METRICS.titleOnlyQuietGapPx
      : HAPPIER_DECISION_BLOCK_METRICS.headingGapPx;
  return (
    <View
      role="group"
      accessibilityLabel={props.title}
      testID={props.testID}
      style={[
        props.divided
          ? [styles.divided, { borderTopColor: palette.rowDivider }]
          : null,
      ]}
    >
      <View>
        <View style={styles.titleLine}>
          <HappierText
            style={{ ...titleText, color: colors.text, flexShrink: 1 }}
          >
            {props.title}
          </HappierText>
          {props.price ? (
            <HappierText
              tabularNumbers
              style={{ ...titleText, color: colors.text, flexShrink: 0 }}
            >
              {props.price}
              {props.priceUnit ? (
                <HappierText
                  style={{
                    ...metaText,
                    color: colors.secondaryText,
                  }}
                >
                  {props.priceUnit}
                </HappierText>
              ) : null}
            </HappierText>
          ) : null}
        </View>
        {props.lead ? (
          <HappierText
            style={{
              ...leadText,
              color: colors.secondaryText,
              marginTop: HAPPIER_DECISION_BLOCK_METRICS.leadGapPx,
            }}
          >
            {props.lead}
          </HappierText>
        ) : null}
      </View>
      {hasCard && frame === 'none' ? <View style={{ marginTop: headingGap }}>{props.children}</View> : null}
      {hasCard && frame !== 'none' ? (
        <View
          testID={
            props.testID === undefined ? undefined : `${props.testID}:card`
          }
          style={[
            styles.card,
            { marginTop: headingGap },
            frame === 'quiet'
              ? [styles.quiet, { borderColor: palette.sheetBorder, backgroundColor: palette.fieldBackground }]
              : { borderColor: palette.controlBorder },
          ]}
        >
          {hasItems ? (
            <View style={styles.items}>
              {props.items!.map((item) => (
                <View key={item.id} testID={item.testID} style={styles.item}>
                  {item.glyph ? (
                    <View style={styles.itemGlyph}>
                      {item.glyph({
                        color: item.tone === 'warning' ? props.theme.statusText?.warning ?? colors.warning : colors.secondaryText,
                        size: HAPPIER_DECISION_BLOCK_METRICS.itemGlyphPx,
                      })}
                    </View>
                  ) : null}
                  <View style={styles.itemWords}>
                    <HappierText style={{ ...bodyText, color: colors.text }}>{item.title}</HappierText>
                    {item.detail ? (
                      <HappierText style={{ ...metaText, color: colors.mutedText }}>{item.detail}</HappierText>
                    ) : null}
                  </View>
                </View>
              ))}
            </View>
          ) : null}
          {hasFacts ? props.children : null}
          {props.consent ? (
            <View
              style={[
                styles.consent,
                hasFacts
                  ? [
                      styles.consentRuled,
                      { borderTopColor: palette.rowDivider },
                    ]
                  : null,
              ]}
            >
              <HappierToggle
                label={props.consent.label}
                value={props.consent.value}
                onChange={props.consent.onChange}
                {...(props.consent.disabled === undefined
                  ? {}
                  : { disabled: props.consent.disabled })}
                {...(props.consent.testID === undefined
                  ? {}
                  : { testID: props.consent.testID })}
                theme={props.theme}
              />
              <HappierText
                style={{ ...bodyText, color: colors.text, flexShrink: 1 }}
                accessible={false}
              >
                {props.consent.label}
              </HappierText>
            </View>
          ) : null}
        </View>
      ) : null}
      {props.footnote ? (
        <HappierText style={{ ...metaText, color: colors.mutedText, marginTop: HAPPIER_DECISION_BLOCK_METRICS.footnoteGapPx }}>
          {props.footnote}
        </HappierText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  divided: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: HAPPIER_DECISION_BLOCK_METRICS.dividedPaddingTopPx,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: HAPPIER_SPACE_STEPS.s12,
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: HAPPIER_DECISION_BLOCK_METRICS.radiusPx,
    paddingTop: HAPPIER_DECISION_BLOCK_METRICS.cardPaddingTopPx,
    paddingHorizontal: HAPPIER_DECISION_BLOCK_METRICS.cardPaddingHorizontalPx,
    paddingBottom: HAPPIER_DECISION_BLOCK_METRICS.cardPaddingBottomPx,
  },
  quiet: {
    paddingTop: HAPPIER_DECISION_BLOCK_METRICS.quietPaddingVerticalPx,
    paddingBottom: HAPPIER_DECISION_BLOCK_METRICS.quietPaddingVerticalPx,
  },
  items: { gap: HAPPIER_DECISION_BLOCK_METRICS.itemGapPx },
  item: { flexDirection: 'row', gap: HAPPIER_DECISION_BLOCK_METRICS.itemGlyphGapPx },
  itemGlyph: { paddingTop: HAPPIER_DECISION_BLOCK_METRICS.itemGlyphOffsetPx },
  itemWords: { flex: 1, gap: HAPPIER_DECISION_BLOCK_METRICS.itemDetailGapPx },
  consent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: HAPPIER_DECISION_BLOCK_METRICS.consentSwitchGapPx,
    minHeight: HAPPIER_DECISION_BLOCK_METRICS.consentMinHeightPx,
  },
  consentRuled: {
    marginTop: HAPPIER_DECISION_BLOCK_METRICS.consentGapAbovePx,
    paddingTop: HAPPIER_DECISION_BLOCK_METRICS.consentGapBelowPx,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});

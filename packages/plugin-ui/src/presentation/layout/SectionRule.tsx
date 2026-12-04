import type { ReactNode } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';

import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { useOptionalHappierUiPalette, useOptionalHappierUiTheme, useOptionalHappierUiTypography } from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_PAGE_METRICS } from './pageMetrics.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { resolveHappierTypeScale } from '../text/typeScale.js';
import { resolveHappierTextStepStyle } from './pageText.js';
import { resolveHappierViewportClass } from './viewportClass.js';

/** The inline sheet connector's room (deploy-states r3b `.cn5`). */
export const HAPPIER_SECTION_RULE_METRICS = Object.freeze({
  connectorGapPx: HAPPIER_SPACE_STEPS.s20,
  /** Between each half of the line and the inline release label. */
  connectorMarkGapPx: HAPPIER_SPACE_STEPS.s10,
  /** Between the release prefix, mark and target label. */
  connectorLabelGapPx: HAPPIER_SPACE_STEPS.s4,
  /** The target's bare mark (lab `.mk5`, 12 px). */
  connectorMarkPx: 12,
  /** The bare mark rides a pixel high, on the meta words' cap line (deploy-flow-final `.r3s .cn5 .mk5`). */
  connectorMarkLiftPx: 1,
});

export type HappierSectionRuleProps = Readonly<{
  /**
   * `page` (default): the plain hairline between a record or create page's groups that name themselves, with the
   * page's rule room above and below. `connector`: the one separator a flow sheet allows, between what runs and
   * where it is released — the line broken by the release words and target's bare mark on one axis.
   */
  variant?: 'page' | 'connector';
  /**
   * Connector only: the target's bare mark (no circle, no tile). A glyph is drawn through the render form, which the
   * connector inks in its release words' secondary ink at its mark size; a brand mark keeps its own colours.
   */
  mark?: ReactNode | ((ink: Readonly<{ color: string; size: number }>) => ReactNode);
  /**
   * Connector only: localized words before the mark. A pair is the verb and its joiner (`['Release', 'on']`): the verb
   * in medium, the joiner quiet, as the lab draws "Release on"; a string is drawn whole in the verb's style.
   */
  prefix?: string | readonly [verb: string, joiner: string];
  /** Connector only: the target ("vps-ams", "Vercel"). A string is drawn in the meta role. */
  label?: ReactNode;
  /** Connector only: the target's account, quiet after " · " ("Vercel · fathom"). */
  account?: string;
  /** Connector only: no room above, when the connector opens the sheet's body (right under its head). */
  flushTop?: boolean;
  theme?: HappierUiTheme;
  testID?: string;
}>;

/**
 * One separator grammar for pages and flows: a page parts its groups with a plain hairline and equal room on both
 * sides; a flow sheet draws no divider except the release connector. The connector owns its room: place it between two
 * field groups, not inside a column that adds its own gap.
 */
export function HappierSectionRule(props: HappierSectionRuleProps) {
  const environmentTheme = useOptionalHappierUiTheme();
  const theme = props.theme ?? environmentTheme;
  const window = useWindowDimensions();
  const typography = useOptionalHappierUiTypography();
  const palette = useOptionalHappierUiPalette(theme ?? null);
  if (props.variant === 'connector') {
    const meta = resolveHappierTypeRoleStyle('meta', theme ?? null, typography);
    const secondary = theme?.colors.secondaryText;
    const quiet = theme?.colors.mutedText;
    const lineColor = palette?.listRowRule ?? palette?.rowDivider ?? theme?.colors.divider;
    const [verb, joiner] = typeof props.prefix === 'string' ? [props.prefix, undefined] : props.prefix ?? [undefined, undefined];
    const spoken = [[verb, joiner].filter(Boolean).join(' '), typeof props.label === 'string' ? props.label : '']
      .filter(Boolean).join(' ') + (props.account ? ` · ${props.account}` : '');
    const line = (side: 'start' | 'end') => (
      <View testID={props.testID === undefined ? undefined : `${props.testID}:line:${side}`} style={[styles.line, { backgroundColor: lineColor }]} />
    );
    return (
      <View testID={props.testID} role="separator" aria-label={spoken || undefined}
        style={[styles.connector, props.flushTop ? styles.flushTop : null]}>
        <View style={styles.connectorRow}>
          {line('start')}
          <View style={styles.connectorLabel} aria-hidden importantForAccessibility="no-hide-descendants">
            {verb ? <HappierText style={{ ...resolveHappierTextStepStyle({ ...resolveHappierTypeScale('meta', Platform.OS), weight: 'medium' }, typography), color: secondary }}>{verb}</HappierText> : null}
            {joiner ? <HappierText style={{ ...meta, color: quiet }}>{joiner}</HappierText> : null}
            {props.mark === undefined || props.mark === null ? null : (
              <View style={styles.connectorMark}>
                {typeof props.mark === 'function'
                  ? props.mark({ color: secondary ?? theme?.colors.text ?? '', size: HAPPIER_SECTION_RULE_METRICS.connectorMarkPx })
                  : props.mark}
              </View>
            )}
            {typeof props.label === 'string' ? (
              <HappierText numberOfLines={1} style={{ ...meta, color: secondary, flexShrink: 1 }}>
                {props.label}
                {props.account ? <HappierText style={{ ...meta, color: quiet }}>{` · ${props.account}`}</HappierText> : null}
              </HappierText>
            ) : props.label}
          </View>
          {line('end')}
        </View>
      </View>
    );
  }
  const lineColor = theme?.colors.divider;
  const gapPx =
    resolveHappierViewportClass(window) === 'compact'
      ? HAPPIER_PAGE_METRICS.sectionRuleGapPx.phone
      : HAPPIER_PAGE_METRICS.sectionRuleGapPx.wide;
  return (
    <View
      testID={props.testID}
      role="separator"
      style={[
        styles.pageRule,
        { marginVertical: gapPx, backgroundColor: lineColor },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  pageRule: { height: StyleSheet.hairlineWidth, alignSelf: 'stretch' },
  connector: {
    marginVertical: HAPPIER_SECTION_RULE_METRICS.connectorGapPx,
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  connectorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  connectorMark: {
    alignItems: 'center',
    justifyContent: 'center',
    transform: [{ translateY: -HAPPIER_SECTION_RULE_METRICS.connectorMarkLiftPx }],
  },
  flushTop: { marginTop: 0 },
  connectorLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: HAPPIER_SECTION_RULE_METRICS.connectorLabelGapPx,
    marginHorizontal: HAPPIER_SECTION_RULE_METRICS.connectorMarkGapPx,
  },
  line: { flex: 1, height: StyleSheet.hairlineWidth },
});

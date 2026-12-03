import type { ReactNode } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';

import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { useOptionalHappierUiTheme, useOptionalHappierUiTypography } from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_PAGE_METRICS } from './pageMetrics.js';
import { resolveHappierPageTextStyle } from './pageText.js';
import { resolveHappierViewportClass } from './viewportClass.js';

/** The sheet connector's room (coherence lab r3e `.cn3.d2`): above the line, below the label, and around its mark. */
export const HAPPIER_SECTION_RULE_METRICS = Object.freeze({
  connectorGapPx: HAPPIER_SPACE_STEPS.s20,
  /** Between each half of the line and the mark it breaks around. */
  connectorMarkGapPx: HAPPIER_SPACE_STEPS.s10,
  /** From the mark to its label. */
  connectorLabelGapPx: HAPPIER_SPACE_STEPS.s4,
});

export type HappierSectionRuleProps = Readonly<{
  /**
   * `page` (default): the plain hairline between a record or create page's groups that name themselves, with the
   * page's rule room above and below. `connector`: the one separator a flow sheet allows, between what runs and
   * where it is released — the line broken by the target's bare mark, its label under the mark.
   */
  variant?: 'page' | 'connector';
  /** Connector only: the target's bare mark (no circle, no tile). */
  mark?: ReactNode;
  /** Connector only: what the line means ("Release on vps-ams"). A string is drawn in the quiet meta step. */
  label?: ReactNode;
  theme?: HappierUiTheme;
  testID?: string;
}>;

/**
 * One separator grammar for pages and flows: a page parts its groups with a plain hairline and equal room on both
 * sides; a flow sheet draws no divider except the release connector.
 */
export function HappierSectionRule(props: HappierSectionRuleProps) {
  const environmentTheme = useOptionalHappierUiTheme();
  const theme = props.theme ?? environmentTheme;
  const window = useWindowDimensions();
  const typography = useOptionalHappierUiTypography();
  const lineColor = theme?.colors.divider;
  if (props.variant === 'connector') {
    const line = (side: 'start' | 'end') => (
      <View testID={props.testID === undefined ? undefined : `${props.testID}:line:${side}`} style={[styles.line, { backgroundColor: lineColor }]} />
    );
    return (
      <View testID={props.testID} style={styles.connector}>
        <View style={styles.connectorRow}>
          {line('start')}
          <View style={styles.connectorMark} aria-hidden importantForAccessibility="no-hide-descendants">
            {props.mark}
          </View>
          {line('end')}
        </View>
        {props.label === undefined || props.label === null ? null : (
          <View style={styles.connectorLabel}>
            {typeof props.label === 'string' ? (
              <HappierText style={{ ...resolveHappierPageTextStyle('meta', typography), color: theme?.colors.secondaryText, textAlign: 'center' }}>
                {props.label}
              </HappierText>
            ) : props.label}
          </View>
        )}
      </View>
    );
  }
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
    marginHorizontal: HAPPIER_SECTION_RULE_METRICS.connectorMarkGapPx,
  },
  connectorLabel: {
    marginTop: HAPPIER_SECTION_RULE_METRICS.connectorLabelGapPx,
  },
  line: { flex: 1, height: StyleSheet.hairlineWidth },
});

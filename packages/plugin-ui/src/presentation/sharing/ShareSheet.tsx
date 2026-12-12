import type { ComponentType, ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import type { HappierStyleProp } from '../portableTypes.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { resolveHappierButtonChrome, useHappierButtonMaterial } from '../interaction/buttonChrome.js';
import { useOptionalHappierUiTheme } from '../../environment/context.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';
import { useHappierShareHost, type HappierShareAction, type HappierShareHost } from './ShareGrantRow.js';

export type HappierShareSheetButtonProps = HappierShareAction & Readonly<{
  leading?: ReactNode;
  emphasis: 'primary' | 'secondary';
  style?: HappierStyleProp;
}>;

export type HappierShareSheetProps = Readonly<{
  /** The caller's list/rows retain their search, selection, keyboard and focus owner. */
  children: ReactNode;
  presentation: 'full' | 'compact' | 'inline';
  phone?: boolean;
  handoffs?: readonly (HappierShareAction & Readonly<{ leading?: ReactNode }>)[];
  /** Closes the sheet. Closing is never the primary act, so it is drawn quiet beside the handoffs. */
  done?: HappierShareAction;
  /** The sheet's one commit (a reviewed Share), drawn filled in place of `done`. */
  primary?: HappierShareAction;
  /** The footer's one consequence line beside Done ("Their agents use it through your machine"). */
  note?: string;
  Button?: ComponentType<HappierShareSheetButtonProps>;
  host?: HappierShareHost;
  testID?: string;
}>;

function DefaultButton(props: HappierShareSheetButtonProps) {
  const theme = useOptionalHappierUiTheme();
  if (!theme) throw new Error('Sharing buttons require a mounted theme or a Button binding.');
  const material = useHappierButtonMaterial(theme);
  const chrome = (focused: boolean, disabled: boolean) => resolveHappierButtonChrome({
    theme, variant: props.emphasis, size: 'small', focused, disabled, ...material,
  });
  return <HappierPressable testID={props.testID} accessibilityLabel={props.accessibilityLabel ?? props.label}
    disabled={props.disabled} onPress={props.onPress} style={state => [chrome(state.focused, state.disabled).style, props.style]}>
    {props.leading}<HappierText variant="label" style={{ color: chrome(false, props.disabled === true).foreground }}>{props.label}</HappierText>
  </HappierPressable>;
}

/** Share-sheet body/footer anatomy. No directory, grant, clipboard, modal or route services. */
export function HappierShareSheet(props: HappierShareSheetProps) {
  const host = useHappierShareHost(props.host);
  const Button = props.Button ?? DefaultButton;
  const { Text } = host;
  const stackPhoneFooter = Boolean(props.phone && (props.primary || props.note || (props.handoffs?.length ?? 0) > 1));
  return <View testID={props.testID} style={props.presentation === 'full' ? styles.full : styles.compact}>
    {props.children}
    {props.presentation === 'full' && (props.handoffs?.length || props.done || props.primary || props.note) ? <View style={[
      styles.footer, { borderTopColor: host.borderColor }, stackPhoneFooter ? styles.phoneFooter : null,
    ]}>
      <View style={[styles.handoffs, stackPhoneFooter ? styles.phoneHandoffs : null]}>
        {props.note ? <View style={styles.footerNote}><Text tone="secondary" variant="meta">{props.note}</Text></View> : null}
        {props.handoffs?.map((action, index) => <Button key={action.testID ?? index} {...action} emphasis="secondary"
          style={stackPhoneFooter ? styles.phoneAction : styles.action} />)}
      </View>
      {props.primary ? <Button {...props.primary} emphasis="primary" style={stackPhoneFooter ? styles.phoneDone : styles.action} />
        : props.done ? <Button {...props.done} emphasis="secondary" style={stackPhoneFooter ? styles.phoneDone : styles.action} /> : null}
    </View> : null}
  </View>;
}

export type HappierShareSummaryProps = Readonly<{
  /** One short fact each, already worded by the sharing domain. */
  facts: readonly Readonly<{ text: string; icon?: ReactNode }>[];
  host?: HappierShareHost;
  testID?: string;
}>;

/** What the people with access get: a quiet block of facts closing a tabbed sheet's People pane (lab `ss-sum`). */
export function HappierShareSummary(props: HappierShareSummaryProps) {
  const host = useHappierShareHost(props.host);
  const { Text } = host;
  if (!props.facts.length) return null;
  return <View testID={props.testID} style={[styles.summary, { backgroundColor: host.noteColor }]}>
    {props.facts.map((fact, index) => <View key={index} style={styles.summaryFact}>
      {fact.icon ? <View style={styles.summaryGlyph}>{fact.icon}</View> : null}
      <View style={{ flex: 1, minWidth: 0 }}><Text tone="secondary" variant="meta">{fact.text}</Text></View>
    </View>)}
  </View>;
}

export type HappierShareHelpProps = Readonly<{
  levels: readonly Readonly<{ label: string; text: string }>[];
  note?: string;
  noteIcon?: ReactNode;
  host?: HappierShareHost;
  testID?: string;
}>;

/** The caller's level legend and sharing rules, outside the selectable roster. */
export function HappierShareHelp(props: HappierShareHelpProps) {
  const host = useHappierShareHost(props.host);
  const { Text } = host;
  // Nothing to explain draws nothing: an empty padded block would leave dead space under the list.
  if (!props.levels.length && !props.note) return null;
  return <View testID={props.testID} style={styles.help}>
    {/* One level per line: a level and what it allows never run into the next one's label. */}
    {props.levels.length ? <View style={styles.levels}>{props.levels.map((line) => <View key={line.label} style={styles.level}>
      {/* The dash keeps the level and what it allows as two readable parts ("Can view — read the session"). */}
      <Text tone="secondary"><Text tone="strong">{line.label}</Text>{` — ${line.text}`}</Text>
    </View>)}</View> : null}
    {props.note ? <View testID={props.testID ? `${props.testID}:note:0` : undefined} style={[styles.note, { backgroundColor: host.noteColor }]}>
      {props.noteIcon}<View style={{ flex: 1, minWidth: 0 }}><Text tone="secondary">{props.note}</Text></View>
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  full: { flex: 1, minHeight: 0 }, compact: { minHeight: 0 },
  footer: { paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, paddingVertical: HAPPIER_PAGE_METRICS.groupHeadingGapPx,
    borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    flexWrap: 'wrap', gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  handoffs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', flexShrink: 1, gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  // A wrapping column sizes its line to the widest child, which would stop Done short of the edge.
  footerNote: { flexShrink: 1, minWidth: 0 },
  action: { flexGrow: 0 }, phoneFooter: { flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap' },
  phoneHandoffs: { alignSelf: 'stretch', justifyContent: 'space-between', flexWrap: 'nowrap' },
  // Hand-offs keep their own width on a phone, so a longer label stays on one line beside a short one.
  phoneAction: { flexShrink: 1, minWidth: 0 }, phoneDone: { alignSelf: 'stretch' },
  summary: { marginHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, marginTop: HAPPIER_PAGE_METRICS.groupHeadingGapPx,
    marginBottom: HAPPIER_PAGE_METRICS.groupSeparatorGapPx, paddingHorizontal: HAPPIER_PAGE_METRICS.groupSeparatorGapPx,
    paddingVertical: HAPPIER_PAGE_METRICS.groupHeadingGapPx, borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx, gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  summaryFact: { flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  // The glyph sits on the fact's first line (a 16 pt meta line).
  summaryGlyph: { height: HAPPIER_TYPE_SCALE.meta.lineHeight, justifyContent: 'center' },
  help: { paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, paddingVertical: HAPPIER_PAGE_METRICS.groupSeparatorGapPx,
    gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  levels: { flexDirection: 'column' },
  level: { maxWidth: '100%', flexShrink: 1 },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx,
    padding: HAPPIER_PAGE_METRICS.groupSeparatorGapPx, borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx },
});

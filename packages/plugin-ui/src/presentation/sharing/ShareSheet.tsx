import type { ComponentType, ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import type { HappierStyleProp } from '../portableTypes.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { resolveHappierButtonChrome, useHappierButtonMaterial } from '../interaction/buttonChrome.js';
import { useOptionalHappierUiTheme } from '../../environment/context.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';
import { HappierShareLevelMeanings, useHappierShareHost, type HappierShareAction, type HappierShareHost,
  type HappierShareLevelMeaning } from './ShareGrantRow.js';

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
  /** Closes the sheet with a quiet action. */
  done?: HappierShareAction;
  /** The sheet's one commit (a reviewed Share), drawn filled in place of `done`. */
  primary?: HappierShareAction;
  /** Leaves without the commit, beside it: the step then keeps one row on a phone too. */
  cancel?: HappierShareAction;
  /** The footer's one consequence line ("Their agents use it through your machine"): words, or words with a link. */
  note?: ReactNode;
  /** The mark before the footer's line, on its text line. */
  noteIcon?: ReactNode;
  Button?: ComponentType<HappierShareSheetButtonProps>;
  /** The action bar's size, for a host that keeps its own floating notices off it. */
  onFooterLayout?: (event: LayoutChangeEvent) => void;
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
  const handoffCount = props.handoffs?.length ?? 0;
  // Two buttons already fill a phone's row; there the step itself has said its consequence.
  const note = props.phone && props.cancel ? undefined : props.note;
  const hasLead = Boolean(note || handoffCount);
  const actionCount = handoffCount + Number(Boolean(props.primary || props.done));
  // A lone Done keeps the trailing edge beside the note; a commit, or several actions, take the phone's width.
  // A filled Done is still only closing: it stays beside the note. A commit takes the full width.
  const commits = Boolean(props.primary) && props.primary !== props.done && !props.cancel;
  const stackPhoneFooter = props.phone && (commits || actionCount > 1);
  const actionStyle = stackPhoneFooter ? styles.phoneAction : styles.action;
  return <View testID={props.testID} style={props.presentation === 'full' ? styles.full : styles.compact}>
    {props.children}
    {props.presentation === 'full' && (hasLead || props.done || props.primary || props.cancel) ? <View onLayout={props.onFooterLayout} testID={props.testID ? `${props.testID}:footer` : undefined} style={[
      styles.footer, { borderTopColor: host.borderColor }, stackPhoneFooter ? styles.phoneStack : null,
    ]}>
      {hasLead || !stackPhoneFooter ? <View style={[styles.handoffs, stackPhoneFooter ? styles.phoneStack : null]}>
        {note ? <View style={styles.footerNote}>{props.noteIcon}<Text tone="secondary" variant="meta">{note}</Text></View> : null}
        {props.handoffs?.map((action, index) => <Button key={action.testID ?? index} {...action} emphasis="secondary"
          style={actionStyle} />)}
      </View> : null}
      {/* Leaving stands beside the commit it declines, never adrift between it and the note. */}
      <View style={[styles.closing, stackPhoneFooter ? styles.phoneStack : null]}>
        {props.cancel ? <Button {...props.cancel} emphasis="secondary" style={actionStyle} /> : null}
        {props.primary ? <Button {...props.primary} emphasis="primary" style={actionStyle} />
          : props.done ? <Button {...props.done} emphasis="secondary" style={actionStyle} /> : null}
      </View>
    </View> : null}
  </View>;
}

export type HappierShareSummaryProps = Readonly<{
  /** One short fact each, already worded by the sharing domain. */
  facts: readonly Readonly<{ text: string; icon?: ReactNode; testID?: string }>[];
  /** Names whose view the facts describe ("What guests see"). */
  title?: string;
  /** An operation on what the facts describe, under them. */
  action?: ReactNode;
  /** The block stands inside content that already keeps the sheet's edges. */
  inset?: boolean;
  host?: HappierShareHost;
  testID?: string;
}>;

/** What the people with access get: a quiet block of facts closing a tabbed sheet's People pane (lab `ss-sum`). */
export function HappierShareSummary(props: HappierShareSummaryProps) {
  const host = useHappierShareHost(props.host);
  const { Text } = host;
  if (!props.facts.length) return null;
  return <View testID={props.testID} style={[styles.summary, props.inset ? styles.summaryInset : null, { backgroundColor: host.noteColor }]}>
    {props.title ? <Text tone="strong" variant="meta">{props.title}</Text> : null}
    {props.facts.map((fact, index) => <View key={index} testID={fact.testID} style={styles.summaryFact}>
      {fact.icon ? <View style={styles.summaryGlyph}>{fact.icon}</View> : null}
      <View style={{ flex: 1, minWidth: 0 }}><Text tone="secondary" variant="meta">{fact.text}</Text></View>
    </View>)}
    {props.action}
  </View>;
}

export type HappierShareHelpProps = Readonly<{
  levels: readonly HappierShareLevelMeaning[];
  note?: string;
  noteIcon?: ReactNode;
  /** The note as one quiet line under the roster instead of a filled box. */
  plain?: boolean;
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
    {props.levels.length ? <HappierShareLevelMeanings host={host} levels={props.levels} /> : null}
    {props.note ? <View testID={props.testID ? `${props.testID}:note:0` : undefined} style={props.plain ? undefined : [styles.note, { backgroundColor: host.noteColor }]}>
      {props.noteIcon}<View style={props.plain ? undefined : { flex: 1, minWidth: 0 }}><Text tone="secondary" {...(props.plain ? { variant: 'meta' as const } : {})}>{props.note}</Text></View>
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  full: { flex: 1, minHeight: 0 }, compact: { minHeight: 0 },
  footer: { paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, paddingVertical: HAPPIER_PAGE_METRICS.groupHeadingGapPx,
    borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  // Done keeps the trailing edge: a long note or several hand-offs wrap inside this side, never push Done to a line of its own.
  handoffs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', flexShrink: 1, minWidth: 0, gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  footerNote: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx, flexShrink: 1, minWidth: 0 },
  closing: { flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  action: { flexGrow: 0 },
  phoneStack: { flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap' },
  phoneAction: { alignSelf: 'stretch' },
  summary: { marginHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, marginTop: HAPPIER_PAGE_METRICS.groupSeparatorGapPx,
    marginBottom: HAPPIER_PAGE_METRICS.groupSeparatorGapPx, paddingHorizontal: HAPPIER_PAGE_METRICS.groupSeparatorGapPx,
    paddingVertical: HAPPIER_PAGE_METRICS.groupHeadingGapPx, borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx, gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  summaryInset: { marginHorizontal: 0, marginTop: 0, marginBottom: 0 },
  summaryFact: { flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  // The glyph sits on the fact's first line (a 16 pt meta line).
  summaryGlyph: { height: HAPPIER_TYPE_SCALE.meta.lineHeight, justifyContent: 'center' },
  help: { paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, paddingVertical: HAPPIER_PAGE_METRICS.groupSeparatorGapPx,
    gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_PAGE_METRICS.groupHeadingGapPx,
    padding: HAPPIER_PAGE_METRICS.groupSeparatorGapPx, borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx },
});

import { useCallback, useContext, useState, type ComponentType, type ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { ReviewCommentV1, ReviewFinding } from '@happier-dev/plugin-sdk/reviews';

import { DiffViewer, Markdown } from './Content.js';
import type { HappierMarkdownRenderInput } from '../presentation/content/Markdown.js';
import { CountedDisclosureFrame } from './CountedDisclosureItem.js';
import { Icon } from './Icon.js';
import { HappierPressable } from '../presentation/interaction/Pressable.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import type { HappierCountedDisclosureFrameProps } from '../presentation/collection/CountedDisclosure.js';
import { renderHappierWorkTitle, resolveHappierWorkHost, useHappierWorkTheme, type HappierWorkHost, type HappierWorkTheme } from '../presentation/work/workTheme.js';
import { ListItemSelectionContext } from './List.js';
import { nativeCollectionItem } from '../presentation/collection/semantics.js';
import { ListGridRow } from '../presentation/collection/ListGridRow.js';
import type { HappierStyleProp } from '../presentation/portableTypes.js';

/** A projection supplied by the comment owner, never inferred from presentation. */
export type HappierReviewFindingDecision = Exclude<ReviewCommentV1['reviewTriageStatus'], undefined | 'needs_refinement'> | 'undecided';

export type HappierReviewFindingProps = Readonly<{
  rowId: string;
  finding: Pick<ReviewFinding, 'title' | 'severity'>;
  severityLabel: ReactNode;
  location?: ReactNode;
  attribution?: ReactNode;
  facts?: readonly string[];
  /** Omit to let the title and its meta supply the disclosure's accessible name. */
  accessibilityLabel?: string;
  decision: Readonly<{ value: HappierReviewFindingDecision; label: string }> | null;
  /** Read-only rows retain the persisted decision; only its editing control disappears. */
  decisionEditable?: boolean;
  decisionControl?: ReactNode;
  decisionGlyph?: ReactNode;
  /**
   * Bulk selection (lab `detail-bulk`): the row itself is the checkbox. Its check takes the decision glyph's
   * place, so the title keeps its edge, and pressing the row selects it instead of opening it.
   */
  selection?: Readonly<{ selected: boolean; onToggle: (rowId: string) => void; glyph: ReactNode; disabled?: boolean; testID?: string }>;
  expanded: boolean;
  onToggleExpanded: (rowId: string) => void;
  divided?: boolean;
  children: ReactNode;
  theme?: HappierWorkTheme;
  host?: HappierWorkHost;
  /** Native hosts bind their disclosure's motion and accessibility preferences. */
  Disclosure?: ComponentType<HappierCountedDisclosureFrameProps>;
}>;

/** The finding's disclosure and decision anatomy, shared by native and contributed Review hosts. */
export function HappierReviewFinding(props: HappierReviewFindingProps) {
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const Disclosure = props.Disclosure ?? CountedDisclosureFrame;
  const [narrow, setNarrow] = useState(false);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (!Number.isFinite(width) || width <= 0) return;
    const next = width < HAPPIER_PAGE_METRICS.rowStackBelowWidthPx;
    setNarrow(current => current === next ? current : next);
  }, []);
  const decisionControl = props.decisionEditable === false ? null : props.decisionControl;
  const ignored = props.decision?.value === 'reject';
  const decisionWord = props.decision && (!props.expanded || !decisionControl) ? (
    <Text role="cardMeta" testID={`review-finding-decision:${props.rowId}`}
      style={{ flexShrink: 0, color: props.decision.value === 'undecided' ? theme.colors.mutedText : theme.colors.secondaryText }}>
      {props.decision.label}
    </Text>
  ) : null;
  const selection = props.selection;
  const collection = useContext(ListItemSelectionContext);
  const grid = collection?.accessibilityPattern === 'grid';
  const cell = (children: ReactNode, style: HappierStyleProp = null) => grid
    ? <ListGridRow primaryStyle={style} accessory={null}>{children}</ListGridRow> : children;
  const collectionInteraction = collection ? {
    controlRef: collection.roving.register,
    tabIndex: collection.roving.isTabStop ? 0 as const : -1 as const,
    onKeyDown: collection.roving.onKeyDown,
    onFocusChange: (focused: boolean) => { if (focused) collection.roving.onFocus?.(); },
    ...(grid ? {} : { selected: collection.selected }),
    accessibilityRole: grid ? (selection ? 'checkbox' as const : 'button' as const)
      : collection.accessibilityPattern === 'radiogroup' ? 'radio' as const : 'option' as const,
    accessibilityPositionInSet: grid ? undefined : collection.positionInSet,
    accessibilitySetSize: grid ? undefined : collection.setSize,
  } : {};
  const heading = (
    <View style={styles.titleColumn}>
      <Text role="pageRowTitle" strong style={{ color: ignored ? theme.colors.mutedText : theme.colors.text,
        ...(ignored ? { textDecorationLine: 'line-through' } : {}) }}>
        {renderHappierWorkTitle(props.finding.title, props.host)}
      </Text>
      <View style={styles.meta}>
        {typeof props.severityLabel === 'string' ? <Text role="cardMeta" style={{ color: theme.colors.secondaryText }}>{props.severityLabel}</Text> : props.severityLabel}
        {typeof props.location === 'string' ? <Text role="cardMeta" numberOfLines={1} style={{ color: theme.colors.secondaryText, flexShrink: 1 }}>{props.location}</Text> : props.location}
        {props.attribution}
        {props.facts?.map(fact => <Text key={fact} role="cardMeta" numberOfLines={1}
          testID={`review-finding-fact:${props.rowId}`} style={{ color: theme.colors.secondaryText }}>{fact}</Text>)}
      </View>
    </View>
  );
  return (
    <View testID={`review-finding:${props.rowId}`} onLayout={onLayout}
      {...(grid ? { role: 'row' as const, 'aria-selected': collection.selected,
        accessibilityState: { selected: collection.selected }, 'aria-rowindex': collection.rowIndex + 1,
        accessibilityCollectionItem: nativeCollectionItem(collection.rowIndex) } : {})}
      style={[styles.row, props.divided ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border } : null]}>
      <Disclosure expanded={props.expanded} onExpandedChange={() => props.onToggleExpanded(props.rowId)}
        testID={`review-finding-disclosure:${props.rowId}`} showDivider={false} header={<View style={styles.head}>
        {cell(selection ? (
          <HappierPressable testID={selection.testID} accessibilityRole="checkbox" checked={selection.selected}
            {...collectionInteraction}
            accessibilityLabel={props.accessibilityLabel ?? props.finding.title} disabled={selection.disabled}
            onPress={event => { if (collection) { if (collection.select(event) === 'open') props.onToggleExpanded(props.rowId); }
              else selection.onToggle(props.rowId); }} style={styles.toggle}>
            <View style={styles.glyph}>{selection.glyph}</View>
            {heading}
          </HappierPressable>
        ) : (
        <HappierPressable testID={`review-finding-toggle:${props.rowId}`} accessibilityRole="button"
          {...collectionInteraction}
          accessibilityLabel={props.accessibilityLabel} expanded={props.expanded}
          onPress={event => { if (collection?.select(event) === 'handled') return; props.onToggleExpanded(props.rowId); }} style={styles.toggle}>
          <View style={styles.glyph}>
            {props.decisionGlyph ?? <Icon name={props.decision?.value === 'accept' ? 'change-complete'
              : props.decision?.value === 'reject' ? 'pause' : props.decision?.value === 'defer' ? 'waiting' : 'change-open'} size="small" tone="secondary" />}
          </View>
          {heading}
        </HappierPressable>
        ), styles.toggle)}
        {props.expanded && !narrow && decisionControl ? cell(decisionControl) : null}
        {decisionWord ? cell(decisionWord) : null}
      </View>}>
      {cell(<View style={[styles.opened, narrow ? null : styles.hung]}>
        {narrow && decisionControl ? <View style={styles.narrowDecision}>{decisionControl}</View> : null}
        {props.children}
      </View>)}
      </Disclosure>
    </View>
  );
}

/** The existing finding location formatter, also consumed by native finding adapters. */
export function formatHappierReviewFindingLocation(finding: Pick<ReviewFinding, 'filePath' | 'startLine' | 'endLine'>): string | null {
  if (!finding.filePath) return null;
  if (typeof finding.startLine === 'number' && typeof finding.endLine === 'number' && finding.endLine !== finding.startLine) {
    return `${finding.filePath}:${finding.startLine}-${finding.endLine}`;
  }
  return typeof finding.startLine === 'number' ? `${finding.filePath}:${finding.startLine}` : finding.filePath;
}

export type HappierReviewFindingBodyProps = Readonly<{
  rowId: string;
  finding: ReviewFinding;
  currentBodyMarkdown?: string;
  /** `suggestedFix` titles the proposed fix, in words or as code (it falls back to `where`). */
  labels: Readonly<{ where: string; suggestedFix?: string; verification: string; conversation: string }>;
  notice?: ReactNode;
  reviewers?: ReactNode;
  conversation: ReactNode;
  extensions?: ReactNode;
  seenBefore?: ReactNode;
  /** Native hosts bind their incumbent Markdown renderer; mounted plugins use the public host. */
  /** `emphasis` is the line's weight in the why stack (impact leads, its cause is secondary); the host draws it. */
  renderMarkdown?: (markdown: string, role: 'impact' | 'cause' | 'verification' | 'suggestion',
    emphasis?: HappierMarkdownRenderInput['emphasis']) => ReactNode;
  /** A host that knows how the finding was checked draws that around the reviewer's own words, or alone without them. */
  renderVerified?: (evidence: ReactNode) => ReactNode;
  /** Native hosts preserve their incumbent code frame, copy control and diff renderer, and draw nothing when they have none. */
  renderWhere?: (finding: ReviewFinding) => ReactNode;
  /** A host that places the parts itself (a card with the code beside the evidence); absent, they stand in one column. */
  arrange?: (parts: HappierReviewFindingParts) => ReactNode;
  theme?: HappierWorkTheme;
  host?: HappierWorkHost;
}>;

/** What the body says, part by part and without its headings; `null` where the finding has nothing for a part. */
export type HappierReviewFindingParts = Readonly<{ why: ReactNode; verified: ReactNode; more: ReactNode }>;

function withoutFinalFullStop(text: string): string {
  return text.trim().replace(/[.。]$/u, '').trimEnd();
}

/** One opened finding: why, code, verification, contributed evidence, history, then conversation. */
export function HappierReviewFindingBody(props: HappierReviewFindingBodyProps) {
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const { finding, rowId } = props;
  // The impact leads; the cause is the quieter line under it, or leads itself when the finding states no impact.
  const emphasisFor = (role: 'impact' | 'cause' | 'verification' | 'suggestion'): HappierMarkdownRenderInput['emphasis'] =>
    role === 'impact' ? 'lead' : role === 'cause' ? finding.whyItMatters ? 'secondary' : 'lead' : undefined;
  const markdown = (value: string, role: 'impact' | 'cause' | 'verification' | 'suggestion') => {
    const emphasis = emphasisFor(role);
    return props.renderMarkdown ? props.renderMarkdown(value, role, emphasis)
      : <Markdown value={value} {...(emphasis === undefined ? {} : { emphasis })} />;
  };
  const location = formatHappierReviewFindingLocation(finding);
  const heading = (label: string) => <Text role="pageRowTitle" strong accessibilityRole="header" style={{ color: theme.colors.text }}>{label}</Text>;
  // The place itself is on the finding's facts line; the suggested fix names it again only as the patched code's file.
  const where = finding.patch || finding.suggestion;
  // Some reviewers fill the body with their title again; the title is already above it.
  const cause = props.currentBodyMarkdown ?? finding.summary;
  const causeRepeatsTitle = withoutFinalFullStop(cause) === withoutFinalFullStop(finding.title);
  const saysWhy = !causeRepeatsTitle || Boolean(finding.whyItMatters);
  const why = saysWhy ? <>
    {finding.whyItMatters ? markdown(finding.whyItMatters, 'impact') : null}
    {causeRepeatsTitle ? null : markdown(cause, 'cause')}
  </> : null;
  const evidence = finding.evidence ? markdown(finding.evidence, 'verification') : null;
  const verified = props.renderVerified ? props.renderVerified(evidence) : evidence;
  // A finding nobody can talk about yet (no reviewers named, no thread, nowhere to ask) draws no empty heading.
  const conversation = props.reviewers || props.conversation ? <View testID={`review-finding-conversation:${rowId}`} style={styles.section}>
    {props.arrange ? null : heading(props.labels.conversation)}
    {props.reviewers}
    {props.conversation}
  </View> : null;
  if (props.arrange) return props.arrange({ why, verified,
    more: props.extensions || props.seenBefore || conversation ? <>{props.extensions}{props.seenBefore}{conversation}</> : null });
  return (
    <View testID={`review-finding-body:${rowId}`} style={styles.body}>
      {/* With nothing said above it, a notice stands on its own, so an absent one leaves no empty gap. */}
      {why ? <View style={styles.why}>{why}{props.notice}</View> : props.notice}
      {props.renderWhere ? props.renderWhere(finding) : where ? (
        <View testID={`review-finding-where:${rowId}`} style={styles.section}>
          {heading(props.labels.suggestedFix ?? props.labels.where)}
          {finding.patch ? <DiffViewer unifiedDiff={finding.patch} filePath={finding.filePath} label={location ?? props.labels.where} /> : null}
          {finding.suggestion && !finding.patch ? markdown(finding.suggestion, 'suggestion') : null}
        </View>
      ) : null}
      {verified ? <View testID={`review-finding-verified:${rowId}`} style={styles.section}>
        {heading(props.labels.verification)}
        {verified}
      </View> : null}
      {props.extensions}
      {props.seenBefore}
      {conversation}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  toggle: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx },
  glyph: { width: HAPPIER_PAGE_METRICS.rowLeadingColumnPx, alignItems: 'center', paddingTop: 2 },
  titleColumn: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: 2 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2 },
  opened: { gap: 16, paddingTop: 16 },
  hung: { marginLeft: HAPPIER_PAGE_METRICS.rowLeadingColumnPx + HAPPIER_PAGE_METRICS.rowLeadingGapPx },
  narrowDecision: { alignSelf: 'stretch' },
  body: { gap: 24 },
  why: { gap: 4 },
  section: { gap: 10 },
});

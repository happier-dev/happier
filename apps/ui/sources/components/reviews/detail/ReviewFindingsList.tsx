import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';
import { List, useListMultiSelectionRow, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { HAPPIER_SEGMENTED_METRICS } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import {
  reviewFindingDecisionLabel,
  type ReviewFindingDecision,
} from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { REVIEW_SEVERITY_RANK } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import {
  REVIEW_FINDING_SEVERITY_GROUPS,
  reviewFindingSeverityGroup,
  type ReviewFindingSeverityGroup,
} from '@happier-dev/protocol/reviews/reviewFindingSeverityGroup';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import {
  SegmentedTabBar,
  type SegmentedTab,
} from '@/components/ui/navigation/SegmentedTabBar';
import { t } from '@/text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ItemLoadStateRows, type ItemLoadState } from '@/components/ui/lists/ItemLoadStateRows';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

import type { ReviewFindingCheckerVerdict } from './reviewFindingFacts';

export type ReviewFindingsListRow = Readonly<{
  rowId: string;
  title?: string;
  severity: ReviewFinding['severity'];
  decision: ReviewFindingDecision | 'undecided';
  /** Its fix landed (the protocol's fixed fact): it leaves the decision filters for Fixed. */
  fixed?: boolean;
  checkerVerdict?: ReviewFindingCheckerVerdict;
}>;

export type ReviewFindingsRowSelection = Readonly<{ selected: boolean; onToggle: (rowId: string) => void; disabled?: boolean }>;

type DecisionFilter = 'all' | ReviewFindingDecision | 'undecided' | 'fixed' | 'checker-ignore';
const rowFilter = (row: ReviewFindingsListRow): Exclude<DecisionFilter, 'all'> => row.fixed ? 'fixed' : row.decision;
const matchesCheckerIgnore = (row: ReviewFindingsListRow, decision = rowFilter(row)) =>
  decision === 'undecided' && row.checkerVerdict === 'ignore';

const FILTER_ORDER: readonly DecisionFilter[] = [
  'all',
  'undecided',
  'accept',
  'fixed',
  'reject',
  'defer',
  'checker-ignore',
];
const FINDING_PAGE_LAYOUT = { sectionSheets: { gap: 'large' as const } };
const findingRowKey = (row: ReviewFindingsListRow) => row.rowId;
const subscribeInert = () => () => {};
const readNoSelection = () => false;

const FindingRow = React.memo(function FindingRow(props: Readonly<{
  rowId: string;
  divided: boolean;
  disabled?: boolean;
  renderRow: (rowId: string, divided: boolean, selection?: ReviewFindingsRowSelection) => React.ReactNode;
}>) {
  const selection = useListMultiSelectionRow(props.rowId);
  const rowSelection = React.useMemo(() => selection.isSelectionMode
    ? { selected: selection.isSelected, onToggle: selection.toggle, disabled: props.disabled }
    : undefined, [selection.isSelectionMode, selection.isSelected, selection.toggle, props.disabled]);
  return <View style={styles.rows}>{props.renderRow(props.rowId, props.divided, rowSelection)}</View>;
});

/**
 * The Review page's findings (lab `detail-findings`): one-press decision filters with their counts, then the three
 * severity groups (Blockers, Should fix, Nits), each titled with its count. Each row is the shared finding row the
 * Run page, PR and Inbox draw (`renderRow`); this owner only filters and groups them.
 */
export const ReviewFindingsList = React.memo(function ReviewFindingsList(
  props: Readonly<{
    rows: readonly ReviewFindingsListRow[];
    embedded?: boolean;
    /** `selection` is set while selecting: the row draws its check in its glyph's place and pressing it selects. */
    renderRow: (rowId: string, divided: boolean, selection?: ReviewFindingsRowSelection) => React.ReactNode;
    /**
     * Bulk selection (lab `detail-bulk`): at rest each row shows its status glyph only and the filter line carries
     * "Select"; in selection mode each row's check replaces its glyph. The shared store owns the mode and the host's bar ends it.
     */
    selection?: Readonly<{ store: ListMultiSelectionStore; disabled?: boolean; pending?: Readonly<Record<string, unknown>> }>;
    /** Above the groups: the reviewers' open questions (structured answer cards). */
    before?: React.ReactNode;
    /** Below the groups: what the reviewers took as given, and anything not shown. */
    after?: React.ReactNode;
    /**
     * A page section (the reviewers' questions) stands above the list, so the filter line opens one section gap below it.
     * Directly under the page's tabs it opens at the panel column's own gap, as the Changes control row does.
     */
    followsSection?: boolean;
    hasMore?: boolean;
    /** Opens the findings that still wait for a decision one at a time; absent when none does. */
    onOneByOne?: () => void;
    revealRequest?: Readonly<{ key: string; onlyAtStart?: boolean; onHandled?: () => void }>;
    testID?: string;
  }>,
): React.ReactElement | null {
  const { theme } = useUnistyles();
  const [filter, setFilter] = React.useState<DecisionFilter>('all');
  const commands = useCurrentUiContextLocalCommands(props.embedded ? [] : [{
    key: 'review.detail.filter_findings', title: t('runPage.review.findings'),
    description: 'Filter findings with {filter: all | undecided | accept | fixed | reject | defer | checker-ignore}.',
    invoke: input => {
      if (!isJsonObject(input)) return false;
      const value = FILTER_ORDER.find(id => id === input.filter);
      if (value === undefined) return false;
      setFilter(value);
    },
  }], { unbound: 'local' });
  const counts = React.useMemo(() => {
    const next = new Map<DecisionFilter, number>([['all', props.rows.length]]);
    for (const row of props.rows) {
      const decision = rowFilter(row);
      next.set(decision, (next.get(decision) ?? 0) + 1);
      if (matchesCheckerIgnore(row, decision)) next.set('checker-ignore', (next.get('checker-ignore') ?? 0) + 1);
    }
    return next;
  }, [props.rows]);
  // A decision nobody has taken is no filter; All and Pending always stand so the row never jumps, and a chip with
  // nothing under it carries no count ("Pending", never "Pending 0").
  const tabs = React.useMemo(
    (): readonly SegmentedTab<DecisionFilter>[] =>
      FILTER_ORDER.filter(
        (id) => id === 'all' || id === 'undecided' || (counts.get(id) ?? 0) > 0,
      ).map((id) => ({
        id,
        label: id === 'checker-ignore' ? t('reviewWalkthrough.detail.checkersSayIgnore')
          : id === 'all' ? t('common.all') : id === 'fixed' ? t('reviewWalkthrough.detail.fixed') : reviewFindingDecisionLabel(id),
        ...(!props.hasMore && (counts.get(id) ?? 0) > 0 ? { count: String(counts.get(id)) } : {}),
        testID: `review-findings:filter:${id}`,
      })),
    [counts, props.hasMore],
  );
  const active = tabs.some((tab) => tab.id === filter) ? filter : 'all';
  const groups = React.useMemo(() => {
    const visible =
      active === 'all'
        ? props.rows
        : props.rows.filter((row) => active === 'checker-ignore' ? matchesCheckerIgnore(row) : rowFilter(row) === active);
    // The lab's three groups (decision 3): Blockers, Should fix (high to low), Nits; rows keep their severity word and
    // stay most severe first within a group.
    const byGroup = new Map<ReviewFindingSeverityGroup, ReviewFindingsListRow[]>();
    for (const row of visible) {
      const key = reviewFindingSeverityGroup(row.severity);
      const group = byGroup.get(key);
      if (group) group.push(row);
      else byGroup.set(key, [row]);
    }
    // One grouping pass; each group then orders by severity in place (a stable sort keeps the reviewer's order).
    return REVIEW_FINDING_SEVERITY_GROUPS.flatMap(key => {
      const rows = byGroup.get(key);
      return rows ? [[key, rows.sort((left, right) => REVIEW_SEVERITY_RANK[left.severity] - REVIEW_SEVERITY_RANK[right.severity])] as const] : [];
    });
  }, [active, props.rows]);
  const selection = props.selection;
  const selecting = React.useSyncExternalStore(selection?.store.subscribe ?? subscribeInert,
    selection ? () => selection.store.getSnapshot().isSelectionMode : readNoSelection, readNoSelection);
  const readBusy = React.useCallback(() => selection
    ? [...selection.store.getSnapshot().selectedKeys].some(key => selection.pending?.[key] !== undefined) : false,
  [selection?.store, selection?.pending]);
  const busy = React.useSyncExternalStore(selection?.store.subscribe ?? subscribeInert, readBusy, readNoSelection);
  const disabled = selection?.disabled === true || busy;
  const eligibleKeys = React.useMemo(() => props.rows.map(findingRowKey), [props.rows]);
  const selectionStore = selection?.store;
  const listSelection = React.useMemo(() => selectionStore ? {
    multiple: { store: selectionStore, retainedSelectionKeys: eligibleKeys, modeControl: 'page' as const }, isItemDisabled: () => disabled,
  } : undefined, [selectionStore, eligibleKeys, disabled]);
  const sections = React.useMemo(() => groups.map(([group, rows]) => ({
    key: group, title: t(`runPage.review.severityGroup.${group}`), count: props.hasMore ? undefined : rows.length, data: rows,
  })), [groups, props.hasMore]);
  const renderItem = React.useCallback((row: ReviewFindingsListRow, index: number) =>
    <FindingRow rowId={row.rowId} divided={index > 0} renderRow={props.renderRow} disabled={disabled} />,
  [props.renderRow, disabled]);
  // No findings is the page glance's sentence ("Nothing to fix"); the list says it once there, not twice.
  if (props.rows.length === 0) return null;
  return (
    <View testID={props.testID ?? 'review-findings'} style={styles.list}>
      <View testID="review-findings:filter-line" style={[styles.filters, props.embedded ? styles.filtersEmbedded : null, props.followsSection ? styles.filtersAfterSection : null]}>
      <View style={styles.filterTabs}>
      <SegmentedTabBar<DecisionFilter>
        role="radiogroup"
        presentation="pills"
        tabs={tabs}
        activeTabId={active}
        onSelectTab={filter => {
          if (props.embedded) setFilter(filter);
          else void commands.invoke('review.detail.filter_findings', { filter });
        }}
        segmentSizing="content"
        testIDPrefix="review-findings:filters"
        accessibilityLabel={t('runPage.review.findings')}
      />
      </View>
      {(props.onOneByOne || selection) && !selecting ? <View style={styles.selectControl}>
        {props.onOneByOne ? <RoundButton testID="review-findings:one-by-one" size="small" display="secondary"
          leading={<Icon name="stack" size={ICON_SIZE.xs} color={theme.colors.text.primary} />}
          title={t('reviewOneByOne.open')} onPress={props.onOneByOne} /> : null}
        {selection ? <View><TextLinkButton testID="review-findings:select-mode" tone="strong"
          label={t('sessionsList.selectionSelect')} onPress={() => selection.store.enter()} /></View> : null}
      </View> : null}
      </View>
      {props.hasMore && active !== 'all' ? <SurfaceStateCard testID="review-detail:filtered-within-loaded"
        kind="empty" size="line" title={t('reviewWalkthrough.collection.filteredWithinLoaded')} /> : null}
      {props.before ?? null}
      <CorePluginUiPresentationScope>
      {listSelection ? (
        <List sections={sections} keyForItem={findingRowKey} pageLayout={FINDING_PAGE_LAYOUT}
          accessibilityLabel={t('runPage.review.findings')} accessibilityPattern="grid" density="flush"
          revealRequest={props.revealRequest}
          selection={listSelection}
          renderItem={renderItem} />
      ) : (
        <List sections={sections} keyForItem={findingRowKey} pageLayout={FINDING_PAGE_LAYOUT}
          accessibilityLabel={t('runPage.review.findings')} density="flush"
          revealRequest={props.revealRequest}
          renderItem={renderItem} />
      )}
      </CorePluginUiPresentationScope>
      {props.after ?? null}
    </View>
  );
});

const FINDINGS_LOADING: ItemLoadState = Object.freeze({ kind: 'loading' });

/**
 * The findings while they are read, in the shape they arrive in: the filter line, then a severity section (its title)
 * with marked two-line rows, so the first finding lands where its placeholder stood instead of under a filter line
 * and a section title that appear late.
 */
export function ReviewFindingsLoading(props: Readonly<{ embedded?: boolean; followsSection?: boolean }>) {
  return (
    <View testID="review-findings:loading" style={styles.list}>
      <View testID="review-findings:filter-line" style={[styles.filters, props.embedded ? styles.filtersEmbedded : null, props.followsSection ? styles.filtersAfterSection : null]}>
        {/* The filter pills stand at the page control's height, as chips do on a page line. */}
        <SkeletonTitle lineHeight={HAPPIER_PAGE_METRICS.controlHeightPx} />
      </View>
      <ItemGroup title={<View style={styles.sectionTitlePending}>
        <SkeletonTitle lineHeight={happierPageTextMetrics('sectionTitle').lineHeight} />
      </View>}>
        <ItemLoadStateRows state={FINDINGS_LOADING} rows={2} leadingMark="logo" />
      </ItemGroup>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The severity sections bring their own page section gap; the list adds none on top of it.
  list: {},
  // The filters stand on the sheets' edge, like the page lines above them; Select sits at the line's end.
  filters: { paddingHorizontal: resolveItemGroupContentHorizontalInsetPx(),
    flexDirection: 'row', alignItems: 'flex-start',
    justifyContent: 'space-between', gap: theme.space.s12 },
  // A card that embeds the Review already gives the gutter; the pills start at its text edge, clear of the line above.
  filtersEmbedded: { paddingHorizontal: 0, marginTop: theme.space.s12 },
  // After a section above it the line opens the findings section, one section gap below it, as an untitled section does.
  filtersAfterSection: { marginTop: HAPPIER_PAGE_METRICS.sectionGapPx },
  filterTabs: { flexShrink: 1, minWidth: 0 },
  selectControl: {
    marginTop: HAPPIER_SEGMENTED_METRICS.trackPaddingPx,
    minHeight: HAPPIER_SEGMENTED_METRICS.pills.labelSlotPx + 2 * (HAPPIER_SEGMENTED_METRICS.pills.paddingVerticalPx + 1),
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  rows: { paddingHorizontal: theme.space.s16 },
  // A severity's name is a short word: its placeholder bar keeps a short title's length (as a page title's does).
  sectionTitlePending: { width: 96 },
}));

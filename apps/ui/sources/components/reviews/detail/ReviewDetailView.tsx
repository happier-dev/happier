import * as React from 'react';
import { View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierReviewGlanceLine, happierPageTextMetrics, type HappierReviewGlance } from '@happier-dev/plugin-ui/presentation';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';

import type { ReviewRoundQualityUnavailableReasonV1, ReviewRoundQualityV1, ReviewRoundReviewerQualityV1, ReviewRoundStateV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { presentReviewRoundQualityV1 } from '@happier-dev/protocol/reviews/reviewQualityPresentationV1';
import type { ScmRevisionRangeV1 } from '@happier-dev/protocol/scm';
import { formatHappierReviewRange } from '@happier-dev/plugin-ui/components';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import {
  PageHeader,
  PageHeaderPlaceholder,
  type PageHeaderMetaFact,
  type PageHeaderPrimaryAction,
} from '@/components/ui/layout/PageHeader';
import {
  PageHeaderMenu,
  type PageHeaderMenuAction,
} from '@/components/ui/layout/PageHeaderEntityParts';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import {
  SegmentedTabBar,
  type SegmentedTab,
} from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ItemLoadStateRows, type ItemLoadState } from '@/components/ui/lists/ItemLoadStateRows';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { Text } from '@/components/ui/text/Text';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';

export type ReviewDetailTabId = 'findings' | 'qa' | 'changes' | 'runs' | 'activity';

/** Someone or something that reviewed a round: an agent, an engine, a session or a person. */
export type ReviewDetailParticipant = Readonly<{
  id: string;
  label: string;
  /** The participant's own mark (agent icon, engine icon, avatar); never a tile. */
  mark: React.ReactNode | null;
  /** What they did in this round ("Finished", "Changes requested"); `null` says nothing. */
  state: string | null;
  /** `attention`: the state needs the person (waiting for you); `failed`: it didn't finish. */
  tone?: 'attention' | 'failed' | null;
  /** Required / Optional for a requested person. */
  qualifier?: string | null;
  /** Opened prose retained with this person's verdict. */
  body?: string;
}>;

/** One group of a round's reviewers (its agents and engines, or its people), drawn as one row. */
export type ReviewDetailRoundGroup = Readonly<{
  id: string;
  title: string;
  /** The group's state on the row's right ("Waiting for you"). */
  detail?: string | null;
  detailTone?: 'attention' | 'failed' | null;
  /** `partial`: every reviewer answered, one of them only in part. */
  status: 'done' | 'running' | 'waiting' | 'partial' | 'failed';
  participants: readonly ReviewDetailParticipant[];
  /** Its read is still on its way: the row holds its place (title and one participant line) so nothing below moves. */
  pending?: boolean;
  /** The second line when it has nobody to name ("No one was asked to review"). */
  note?: string | null;
  /** One quiet action on the row's right ("Ask people"), in place of `detail`. */
  action?: React.ReactNode;
}>;

export type ReviewDetailRound = Readonly<{
  ordinal: number;
  state: ReviewRoundStateV1;
  groups: readonly ReviewDetailRoundGroup[];
}>;

/** One verdict sentence and its facts: the shared Review glance (`HappierReviewGlance`). */
export type ReviewDetailGlance = HappierReviewGlance;

export type ReviewDetailTab = Readonly<{
  id: ReviewDetailTabId;
  count?: number | null;
}>;

/** When the Review started; the header says its age ("Started 5 minutes ago") and keeps it current. */
export type ReviewStartedFact = Readonly<{ key: string; startedAt: number }>;

export type ReviewDetailViewProps = Readonly<{
  title: string;
  subjectIcon?: IconName;
  /** The header's facts: what was reviewed, the round, when it started. */
  meta: readonly (PageHeaderMetaFact | ReviewStartedFact)[];
  /** The one primary for this view (Submit review when it is asked of you, else New round once settled). */
  primaryAction?: PageHeaderPrimaryAction | null;
  /** Selection updates only the header that presents its accepted count. */
  headerSelection?: Readonly<{
    store: ListMultiSelectionStore;
    present: (keys: ReadonlySet<string>) => Readonly<{
      primaryAction: PageHeaderPrimaryAction | null;
      menu: readonly PageHeaderMenuAction[];
    }>;
  }>;
  menu: readonly PageHeaderMenuAction[];
  glance: ReviewDetailGlance | null;
  /** The way on from the verdict (a failed round's run), under its facts. */
  glanceAction?: React.ReactNode;
  /**
   * The Review owner's read is still on its way (FINALISE B2). What the record draws stays (title, score line,
   * reviewers) and the findings show at once; the glance and the People row hold their lines, so the tabs never move.
   */
  detailPending?: boolean;
  /** The round's reviewer score as the Host aggregated it (lowest or median, the person's setting); `null` when none was recorded. */
  quality?: ReviewRoundQualityV1 | null;
  qualityRange?: ScmRevisionRangeV1;
  qualityUnavailableReason?: ReviewRoundQualityUnavailableReasonV1 | null;
  qualityReviewers?: readonly ReviewRoundReviewerQualityV1[];
  qualityReviewerCount?: number;
  qualityAction?: React.ReactNode;
  /** One line under the glance when part of the round failed or the Home is offline (with its retry). */
  notice?: React.ReactNode;
  rounds: readonly ReviewDetailRound[];
  selectedRound: number;
  onSelectRound: (ordinal: number) => void;
  /** The Submit your review panel, when it is open (it replaces the header primary while open). */
  submit?: React.ReactNode;
  /** The open draft of who is asked: it stands in the round's People group, in place of who is listed there. */
  editor?: React.ReactNode;
  /** The Changes tab retains its comparison and controls after its first visit. */
  changes?: React.ReactNode;
  tabs: readonly ReviewDetailTab[];
  /** What belongs to the open tab, at the end of the tabs' line. */
  tabsTrailing?: React.ReactNode;
  activeTab: ReviewDetailTabId;
  onSelectTab: (tab: ReviewDetailTabId) => void;
  /** The active tab's body: only the opened tab is mounted. */
  children: React.ReactNode;
  testID?: string;
}>;

const LOADING_STATE: ItemLoadState = Object.freeze({ kind: 'loading' });

const TAB_LABEL_KEYS = {
  findings: 'reviewWalkthrough.detail.tabFindings',
  qa: 'reviewWalkthrough.detail.tabQa',
  changes: 'reviewWalkthrough.detail.tabChanges',
  runs: 'reviewWalkthrough.detail.tabRuns',
  activity: 'reviewWalkthrough.detail.tabActivity',
} as const satisfies Record<ReviewDetailTabId, string>;

/**
 * The Review page (plan 04 U4, lab `detail-findings`, `detail-rounds`, `detail-submit`): the Review's
 * identity header, one verdict sentence with its facts, the round with who reviewed it, then the page
 * tabs (Findings, Changes, Runs, Activity). Rounds belong to the Review: New round starts here and every
 * verdict is drawn inside the round it was given in. Counts live on the tabs and the findings' chips only.
 */
export function ReviewDetailView(
  props: ReviewDetailViewProps,
): React.ReactElement {
  const changesLayout = React.useRef<((event: LayoutChangeEvent) => void) | null>(null);
  const forwardChangesLayout = React.useCallback((event: LayoutChangeEvent) => {
    changesLayout.current?.(event);
  }, []);
  const tabs = React.useMemo(
    (): readonly SegmentedTab<ReviewDetailTabId>[] =>
      props.tabs.map((tab) => ({
        id: tab.id,
        label: t(TAB_LABEL_KEYS[tab.id]),
        ...(typeof tab.count === 'number' ? { count: String(tab.count) } : {}),
        testID: `review-detail:tab:${tab.id}`,
      })),
    [props.tabs],
  );
  const round =
    props.rounds.find((item) => item.ordinal === props.selectedRound) ??
    props.rounds.at(-1) ??
    null;
  // Partial rounds show coverage even when no reviewer scored, with the retry beside it.
  const qualityReviewers = props.qualityReviewers ?? props.quality?.reviewers ?? NO_QUALITY_REVIEWERS;
  const showsQuality = Boolean(props.quality) || props.qualityUnavailableReason === 'partial';
  return (
    <ItemList testID={props.testID ?? 'review-detail'} pageColumn="wide"
      onLayout={props.activeTab === 'changes' ? forwardChangesLayout : undefined}>
      <ReviewDetailHeader title={props.title} subjectIcon={props.subjectIcon} meta={props.meta} primaryAction={props.primaryAction}
        menu={props.menu} selection={props.headerSelection} submitting={Boolean(props.submit)} pending={props.detailPending} />
      <PageContentColumn style={styles.column}>
        {props.glance || props.detailPending || showsQuality || props.notice ? (
          // The glance stands on the section titles' text edge (J5 P4); the notice line brings its own edge.
          <View style={styles.lead}>
            {props.glance || props.detailPending || showsQuality ? <View style={styles.leadInset}>
              {props.detailPending ? <ReviewGlancePending /> : props.glance ? <><ReviewGlanceLine glance={props.glance} />{props.glanceAction}</> : null}
              {showsQuality ? <ReviewQualityLines quality={props.quality ?? null} range={props.qualityRange}
                reviewers={qualityReviewers} total={props.qualityReviewerCount} action={props.qualityAction} /> : null}
            </View> : null}
            {props.notice ?? null}
          </View>
        ) : null}
        {/* A round with nobody to name yet (no reviewers, no people) draws no empty section. */}
        {round && round.groups.length > 0 ? (
          <ReviewDetailRoundSection
            round={round}
            rounds={props.rounds}
            onSelectRound={props.onSelectRound}
            peopleEditor={props.editor}
          />
        ) : null}
        <>
          {props.submit ?? null}
          <ReviewDetailTabsLine tabs={tabs} activeTab={props.activeTab} onSelectTab={props.onSelectTab} trailing={props.tabsTrailing} />
          {/* Changes owns an inner code/index scroller. Its viewport is this physical page's viewport,
              never the wrapped code's content height; the page's heading can still scroll above it. */}
          <RetainedPanelSurface isActive={props.activeTab === 'changes'} mode="content" hiddenMode="activity">
            <ChangesViewport pageLayout={changesLayout}>
              {props.changes ?? (props.activeTab === 'changes' ? props.children : null)}
            </ChangesViewport>
          </RetainedPanelSurface>
          {props.activeTab !== 'changes' ? <View testID={`review-detail:panel:${props.activeTab}`}>
            {props.children}
          </View> : null}
        </>
      </PageContentColumn>
    </ItemList>
  );
}

/** The physical page supplies its measured height without making the detail page own viewport state. */
function ChangesViewport(props: Readonly<{
  pageLayout: React.RefObject<((event: LayoutChangeEvent) => void) | null>;
  children: React.ReactNode;
}>) {
  const windowHeight = useWindowDimensions().height;
  const [measuredHeight, setMeasuredHeight] = React.useState<number | null>(null);
  const measure = React.useCallback((event: LayoutChangeEvent) => {
    setMeasuredHeight(event.nativeEvent.layout.height);
  }, []);
  React.useLayoutEffect(() => {
    props.pageLayout.current = measure;
    return () => { props.pageLayout.current = null; };
  }, [measure, props.pageLayout]);
  return <View testID="review-detail:panel:changes" style={{ height: measuredHeight ?? windowHeight, minHeight: 0 }}>
    {props.children}
  </View>;
}

const noSelection = new Set<string>();
const subscribeNoSelection = () => () => {};
const readNoSelection = () => noSelection;

function ReviewDetailHeader(props: Readonly<{
  title: string;
  subjectIcon: ReviewDetailViewProps['subjectIcon'];
  meta: ReviewDetailViewProps['meta'];
  primaryAction: ReviewDetailViewProps['primaryAction'];
  menu: ReviewDetailViewProps['menu'];
  selection: ReviewDetailViewProps['headerSelection'];
  submitting: boolean;
  pending?: boolean;
}>) {
  const store = props.selection?.store;
  const selected = React.useSyncExternalStore(store?.subscribe ?? subscribeNoSelection,
    store ? () => store.getSnapshot().selectedKeys : readNoSelection, readNoSelection);
  const selectedHeader = props.selection?.present(selected);
  const primaryAction = selectedHeader ? selectedHeader.primaryAction : props.primaryAction;
  const menu = selectedHeader?.menu ?? props.menu;
  // The clock wakes this header alone, at the label's next change.
  const startedAt = props.meta.find((fact): fact is ReviewStartedFact => 'startedAt' in fact)?.startedAt;
  const age = useRelativeTime(startedAt ?? 0);
  const meta = props.meta.map(fact => 'startedAt' in fact
    ? { key: fact.key, text: t('reviewWalkthrough.detail.startedAt', { time: age }) } : fact);
  return <PageHeader title={props.title} meta={meta} reserveNarrowMetaLines={2}
    leading={props.subjectIcon ? <PageHeaderMarkIcon name={props.subjectIcon} /> : undefined} markSpan="title"
    pagePrimaryAction={props.submitting ? undefined : primaryAction
      ?? (props.pending ? { title: t('reviewWalkthrough.detail.submitReview'), pending: true } : undefined)}
    menu={menu.length > 0 ? <PageHeaderMenu testID="review-detail:more" actions={menu} /> : undefined}
    testID="review-detail:header" />;
}

/** The page tabs on their hairline: the loaded page and its loading state draw the same line. */
function ReviewDetailTabsLine(props: Readonly<{
  tabs: readonly SegmentedTab<ReviewDetailTabId>[];
  activeTab: ReviewDetailTabId;
  onSelectTab: (tab: ReviewDetailTabId) => void;
  trailing?: React.ReactNode;
}>) {
  return (
    <View style={styles.tabs}>
      <View style={styles.tabBar}><SegmentedTabBar<ReviewDetailTabId>
        tabs={props.tabs}
        activeTabId={props.activeTab}
        onSelectTab={props.onSelectTab}
        presentation="plain"
        segmentSizing="content"
        testIDPrefix="review-detail:tabs"
        overflow={{ label: t('common.more') }}
      /></View>
      {props.trailing}
    </View>
  );
}

const LOADING_TAB_IDS = ['findings', 'changes', 'runs', 'activity'] as const satisfies readonly ReviewDetailTabId[];
const ignoreTab = () => {};

/** One verdict sentence, then its facts on one quiet line (lab glance; no stat strip). */
export function ReviewGlanceLine(
  props: Readonly<{ glance: ReviewDetailGlance }>,
) {
  const workTheme = useWorkTheme();
  return <HappierReviewGlanceLine glance={props.glance} testID="review-detail:glance" factsTestID="review-detail:facts"
    theme={workTheme} host={WORK_HOST} />;
}

/** The glance's sentence line still arriving: the loading bar at the sentence's own line height (its section-title role). */
function ReviewGlancePending() {
  return <SkeletonTitle testID="review-detail:glance:pending" lineHeight={happierPageTextMetrics('sectionTitle').lineHeight} />;
}

/**
 * The reviewers' change-quality score (ideas-1118-reviews scene 7; UI refinements ruling 2026-11-20): one quiet
 * facts line under the verdict, the score the Host combined and how ("Lowest of 3 reviewers"); each reviewer's
 * score and reason one press away. It is the reviewers' judgement, never a gate, so it stays in ink.
 */
const NO_QUALITY_REVIEWERS: readonly ReviewRoundReviewerQualityV1[] = Object.freeze([]);

export function ReviewQualityLines(props: Readonly<{
  /** The settled aggregate; `null` for a partial round, which shows no number (lab scene 7 "No score"). */
  quality: ReviewRoundQualityV1 | null;
  range?: ScmRevisionRangeV1;
  /** Every reviewer's own score and reason, kept even when the round has no aggregate. */
  reviewers: readonly ReviewRoundReviewerQualityV1[];
  total?: number;
  action?: React.ReactNode;
}>) {
  const { quality, reviewers, total } = props;
  const presentation = quality ? presentReviewRoundQualityV1(quality) : null;
  const range = props.range ? formatHappierReviewRange(props.range.baseOid, props.range.headOid) : null;
  const [expanded, setExpanded] = React.useState(false);
  const count = reviewers.length;
  // Individual scores remain useful when coverage does not permit an overall score. When only some of the round's
  // reviewers scored, the coverage ("2 of 3 reviewers scored") is the basis, so it never reads as a miscount.
  const partialCoverage = total !== undefined && count < total;
  const basis = partialCoverage ? t('reviewWalkthrough.detail.qualityCoverage', { count, total })
    : quality && count > 1 ? t(quality.aggregation === 'median' ? 'reviewWalkthrough.detail.qualityMedian'
      : 'reviewWalkthrough.detail.qualityLowest', { count }) : null;
  const disclosure = count === 0 ? null : expanded ? t('reviewWalkthrough.detail.qualityShowLess')
    : t(count > 1 ? 'reviewWalkthrough.detail.qualityShowAll' : 'reviewWalkthrough.detail.qualityShowReason');
  return (
    <View testID="review-detail:quality" style={styles.quality}>
      <View style={styles.qualityLine}>
        <Text variant="meta" style={styles.participantQuiet}>
          <Text testID="review-detail:quality-score">{presentation
            ? t('reviewWalkthrough.detail.quality', { score: presentation.displayScore })
            : t('reviewWalkthrough.detail.qualityNoScore')}{range ? ` · ${range}` : null}</Text>
          {basis ? <>{' · '}<Text testID="review-detail:quality-basis">{basis}</Text></> : null}
          {props.action || disclosure ? ' · ' : null}
        </Text>
        {props.action}
        {props.action && disclosure ? <Text variant="meta" style={styles.participantQuiet}>{' · '}</Text> : null}
        {disclosure ? <TextLinkButton size="meta" testID="review-detail:quality-each" expanded={expanded} label={disclosure}
          onPress={() => setExpanded(open => !open)} /> : null}
      </View>
      {expanded ? reviewers.map(reviewer => (
        // The score leads in its own tabular column, so a name ending in a number never runs into it.
        <View key={reviewer.reviewerId} style={styles.qualityReviewer} testID={`review-detail:quality-reviewer:${reviewer.reviewerId}`}>
          <Text variant="meta" emphasis="medium" style={styles.qualityReviewerScore}>
            {t('reviewWalkthrough.detail.qualityOutOf', { score: reviewer.score })}
          </Text>
          <Text variant="meta" style={styles.qualityReviewerReason}>
            {reviewer.displayName ? <><Text variant="meta" emphasis="medium" style={styles.qualityReviewerName}>{reviewer.displayName}</Text>{' · '}</> : null}
            {reviewer.rationale}
          </Text>
        </View>
      )) : null}
    </View>
  );
}

const GROUP_STATUS_ICON: Record<ReviewDetailRoundGroup['status'], IconName> = {
  done: 'check-circle',
  running: 'hourglass',
  waiting: 'circle',
  partial: 'warning-circle',
  failed: 'warning-circle',
};

/**
 * The round: one page section (untitled for a single round, a round picker in its title once there are several), one row per group
 * of reviewers naming each participant with its own mark and what it did in this round.
 */
function ReviewDetailRoundSection(props: Readonly<{
    round: ReviewDetailRound;
    rounds: readonly ReviewDetailRound[];
    onSelectRound: (ordinal: number) => void;
    peopleEditor?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const roundTabs = React.useMemo((): readonly SegmentedTab<string>[] => props.rounds.map(item => ({
        id: String(item.ordinal), label: t('reviewWalkthrough.detail.round', { round: item.ordinal }),
        testID: `review-detail:round:${item.ordinal}`,
    })), [props.rounds]);
    const onSelect = props.onSelectRound;
    const select = React.useCallback((id: string) => onSelect(Number(id)), [onSelect]);
    const title = props.rounds.length > 1 ? (
        <SegmentedTabBar<string>
            role="radiogroup"
            tabs={roundTabs}
            activeTabId={String(props.round.ordinal)}
            onSelectTab={select}
            segmentSizing="content"
            overflow="scroll"
            testIDPrefix="review-detail:rounds"
            accessibilityLabel={t('reviewWalkthrough.detail.rounds')}
        />
    // A single round is already named by the header's facts ("Round 1"); its section needs a title only to pick a round.
    ) : undefined;
    return (
        // Untitled, a single round stands with the verdict above it: its leading space is the page column's gap,
        // not a section's (J5 N4, lab verdict → steps).
        <ItemGroup testID="review-detail:round" title={title} header={title ? undefined : 'none'}>
            {props.round.groups.flatMap(group => {
                const editor = group.id === 'people' ? props.peopleEditor ?? null : null;
                const row = <Item
                    key={group.id}
                    testID={`review-detail:group:${group.id}`}
                    title={group.title}
                    icon={<Icon name={GROUP_STATUS_ICON[group.status]} size={ICON_SIZE.sm}
                        // The mark speaks in the tone of the reviewer's own word beside it.
                        color={toneStyle(group.status === 'failed' ? 'failed' : group.status === 'partial' ? 'attention' : null, theme)?.color
                            ?? theme.colors.text.secondary} />}
                    rightElement={editor ? undefined : group.action ?? (group.detail ? (
                        <Text variant="meta" style={[styles.groupDetail, toneStyle(group.detailTone ?? null, theme)]} numberOfLines={1}>
                            {group.detail}
                        </Text>
                    ) : undefined)}
                    bottomElementInset="text"
                    // A group with nobody to name (reviewer ids without labels) draws no empty second line; a pending
                    // group holds that line, and People with nobody asked says so on it.
                    bottomElement={editor ? undefined : group.pending ? (
                        <View testID={`review-detail:group:${group.id}:pending`} style={styles.participantPending}>
                            <SkeletonTitle lineHeight={PARTICIPANT_LINE_HEIGHT} line="meta" />
                        </View>
                    ) : group.participants.length === 0 ? group.note ? (
                        <Text testID={`review-detail:${group.id}:none`} variant="body" style={styles.participantQuiet}>{group.note}</Text>
                    ) : undefined : (
                        <View style={styles.participants}>
                            {group.participants.map(participant => (
                                // A participant with a verdict comment takes the row's width, so the comment wraps inside the sheet.
                                <View key={participant.id} testID={`review-detail:participant:${participant.id}`}
                                    style={[styles.participantContainer, participant.body ? styles.participantWithBody : undefined]}>
                                  <View style={styles.participant}>
                                    {participant.mark}
                                    <Text variant="body" emphasis="medium" style={styles.participantName} numberOfLines={1}>{participant.label}</Text>
                                    {participant.qualifier ? <Text variant="body" style={styles.participantQuiet}>{participant.qualifier}</Text> : null}
                                    {participant.state ? (
                                        <Text variant="body" style={[styles.participantQuiet, styles.participantState, toneStyle(participant.tone ?? null, theme)]}>
                                            {participant.state}
                                        </Text>
                                    ) : null}
                                  </View>
                                  {participant.body ? <MarkdownView markdown={participant.body} textStyle={styles.participantBody} /> : null}
                                </View>
                            ))}
                        </View>
                    )}
                />;
                return editor ? [row, <React.Fragment key={`${group.id}:editor`}>{editor}</React.Fragment>] : [row];
            })}
        </ItemGroup>
    );
}

function toneStyle(
  tone: 'attention' | 'failed' | null,
  theme: ReturnType<typeof useUnistyles>['theme'],
) {
  if (tone === 'attention')
    return { color: theme.colors.state.warning.textForeground };
  if (tone === 'failed')
    return { color: theme.colors.state.danger.textForeground };
  return null;
}

/**
 * The round section still arriving: its title and one reviewers row with its participant line, the shape nearly every
 * Review lands with, so the tabs below sit where the loaded page draws them (FINALISE B2).
 */
function ReviewDetailRoundPending() {
  const rowMetrics = usePageRowMetrics();
  return (
    <ItemGroup testID="review-detail:loading:round" header="none">
      <Item title={<SkeletonTitle lineHeight={rowMetrics.title.lineHeight} />} showChevron={false} bottomElementInset="text"
        bottomElement={<View style={styles.participantPending}><SkeletonTitle lineHeight={PARTICIPANT_LINE_HEIGHT} line="meta" /></View>} />
    </ItemGroup>
  );
}

/** The detail's loading, failed and missing states at page size, under the same header shape. */
export function ReviewDetailState(
  props: Readonly<{
    kind: 'loading' | 'failed' | 'missing';
    onRetry?: () => void;
    onBackToArtifacts?: () => void;
    reason?: string;
  }>,
): React.ReactElement {
  // Loading keeps the page's shape (lab `detail-loading`): the pending title, the glance line, the tab line and the
  // findings' rows reserved, so nothing moves when the Review lands and it never reads as a Review with no findings.
  if (props.kind === 'loading')
    return (
      <ItemList testID="review-detail:loading" pageColumn="wide">
        <PageHeaderPlaceholder testID="review-detail:loading:header" />
        <PageContentColumn style={styles.column}>
          <View style={styles.lead}>
            <View style={styles.leadInset}><ReviewGlancePending /></View>
          </View>
          <ReviewDetailRoundPending />
          <ReviewDetailTabsLine tabs={LOADING_TAB_IDS.map(id => ({ id, label: t(TAB_LABEL_KEYS[id]), testID: `review-detail:tab:${id}` }))}
            activeTab="findings" onSelectTab={ignoreTab} />
          <ItemGroup header="none"><ItemLoadStateRows state={LOADING_STATE} rows={3} /></ItemGroup>
        </PageContentColumn>
      </ItemList>
    );
  return (
    <SurfaceStateCard
      testID={`review-detail:${props.kind}`}
      kind={props.kind === 'failed' ? 'error' : 'empty'}
      title={
        props.kind === 'failed'
          ? t('reviewWalkthrough.detail.failedTitle')
          : t('artifacts.notFound')
      }
      reason={props.reason}
      action={
        props.kind === 'failed' && props.onRetry
          ? { label: t('common.retry'), onPress: props.onRetry }
          : props.onBackToArtifacts
            ? { label: t('artifacts.backToArtifacts'), onPress: props.onBackToArtifacts }
            : undefined
      }
      replacesContent
    />
  );
}

/** The sections' sheet edge inside the page column: page-level lines align with the sheets below them. */
const CONTENT_INSET_PX = resolveItemGroupContentHorizontalInsetPx();
/** The section titles' text edge, a heading's optical inset in from the sheet edge: the verdict reads on it (J5 P4). */
const TEXT_EDGE_PX = CONTENT_INSET_PX + PAGE_LIST_METRICS.headingOpticalInsetPx;
/** A participant line's height (its name at the body role), which a pending group reserves. */
const PARTICIPANT_LINE_HEIGHT = Typography.variant('body').lineHeight;

const styles = StyleSheet.create((theme) => ({
    column: { gap: theme.space.s16, paddingBottom: theme.space.s32 },
    lead: { gap: theme.space.s8, paddingTop: theme.space.s16 },
    leadInset: { gap: theme.space.s8, paddingHorizontal: TEXT_EDGE_PX },
    quality: { gap: theme.space.s4 },
    qualityLine: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap' },
    qualityReviewer: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8, minWidth: 0 },
    qualityReviewerScore: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'], flexShrink: 0 },
    qualityReviewerReason: { color: theme.colors.text.secondary, flex: 1, minWidth: 0 },
    qualityReviewerName: { color: theme.colors.text.primary },
    groupDetail: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    participants: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s16, rowGap: theme.space.s4 },
    participantContainer: { maxWidth: '100%', minWidth: 0 },
    participant: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6, minWidth: 0 },
    participantState: { flexShrink: 1, maxWidth: '100%' },
    participantWithBody: { flexBasis: '100%', maxWidth: '100%', minWidth: 0, gap: theme.space.s2 },
    // The verdict comment reads at the row's description role, under the person who wrote it.
    participantBody: { ...Typography.default('regular'), ...ITEM_SUBTITLE_TEXT_METRICS.comfortable, color: theme.colors.text.secondary },
    participantName: { color: theme.colors.text.primary, flexShrink: 1 },
    participantQuiet: { color: theme.colors.text.secondary },
    participantPending: { height: PARTICIPANT_LINE_HEIGHT, justifyContent: 'center' },
    tabs: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default, paddingBottom: theme.space.s8,
        marginHorizontal: CONTENT_INSET_PX, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    tabBar: { flex: 1, minWidth: 0 },
}));

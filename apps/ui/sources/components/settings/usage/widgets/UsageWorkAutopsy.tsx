import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import {
  HAPPIER_DATA_METRICS,
  HappierDataMetric,
  HappierDataRows,
  IntervalTimeline,
  StackedSeriesChart,
  type IntervalTimelineInterval,
} from '@happier-dev/plugin-ui/presentation';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { getPreferredLanguage, t } from '@/text';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetBatch';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { qualifyUsageRecapTotal, readUsageRecapTotals } from '@/sync/domains/usage/recap/buildUsageRecapCardModels';
import { formatUsageObservedAt } from '@/sync/domains/usage/usageCalendarPresentation';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { compareUsageMeasurementsDescending } from '@happier-dev/protocol/usage/usageAggregation';
import { usageMeterFill, usageSignatureAccent } from '../usageAccent';
import {
  UsageBodyInsufficient,
  UsageBodyUnwitnessed, isUsagePeriodUnwitnessed,
  UsageCoverageLine,
  UsageShowAllRows,
  leadingUsageRows,
  joinUsageCaption,
  usageDimensionLabel,
  usagePeriodPhrase,
  useUsageSessionRecipient,
  useUsageSessionPageHost,
  usageQuerySingleSession,
  useUsageAnalyticsView,
  isUsageAccountingUnread,
  UsageBodyReadFailed,
  useUsageCostBasisChipRepeatsPage,
  useUsagePluginTheme,
  type UsageBodyProps,
} from './usageBodyKit';
import { useUsageWork } from './useUsageWork';
import { useUsageChartDetails } from './usageMountedControls';
import { usageCostKindPhrase, usagePageCostCaption } from '../usageCostPresentation';
import { readUsageAppCallsEnvironmentIds } from '@/sync/domains/usage/usageAppCallsSource';
import { UsageCostBasisChip } from './UsageModelPrices';
import { useSessionMetadata } from '@/sync/store/hooks';
import { findModelOptionForEffectiveModelId, getModelOptionsForSession } from '@/sync/domains/models/modelOptions';
import { summarizeUsageWorkSession, type UsageWorkMoneyBasis, type UsageWorkTurnRow } from './usageWorkPresentation';
import {
  formatUsageDuration,
  readUsageWorkSessionId,
  readUsageWorkTurnId,
} from './usageHowYouWorkPresentation';
import {
  UsageWorkMarks,
  UsageWorkSectionTitle,
  usageWorkAllocationReasonLabel,
  usageWorkBranchName,
  usageWorkPullRequestState,
  usageWorkPullRequestTitle,
  usageWorkShortCommit,
  usageWorkLinksNotice,
  usageWorkRetainedChangeLine,
} from './UsageWorkParts';

const PLOT_MIN_WIDTH_PX = 360;

const WAIT_LABELS = {
  permission_wait: 'usage.board.howYouWork.waitApproval',
  child_wait: 'usage.board.howYouWork.waitChild',
  user_wait: 'usage.board.howYouWork.waitReply',
} as const;
const PHASE_LABELS = {
  read: 'usage.board.work.phase_read', change: 'usage.board.work.phase_change', execute: 'usage.board.work.phase_execute',
  delegate: 'usage.board.work.phase_delegate', compaction: 'usage.board.work.phase_compaction', unknown: 'usage.board.work.phase_unknown',
} as const;

const UNWITNESSED_SOURCES = ['accounting'] as const;

type UsageWorkAutopsyProps = UsageBodyProps & Readonly<{
  /** The host body already said Work is unavailable. */
  unavailableSaid?: boolean;
}>;

type UsageWorkAutopsyPresentation = Pick<ReturnType<typeof useUsageWork>, 'summary' | 'format' | 'cell' | 'datum' | 'machineNames'>;

export function UsageWorkAutopsy(props: UsageWorkAutopsyProps) {
  const workPresentation = useUsageWork(props.slice, props.query, props.serverId);
  return useUsageWorkAutopsyView(props, workPresentation);
}

export function UsageWorkAutopsyBody({ workPresentation, ...props }: UsageWorkAutopsyProps & Readonly<{
  workPresentation: UsageWorkAutopsyPresentation;
}>) {
  return useUsageWorkAutopsyView(props, workPresentation);
}

/**
 * One Session, read back: what it cost and what that is linked to, its witnessed working and waiting
 * phases with the checkpoints that fell in them, then every turn with its own exact amount and
 * evidence. Shared by Work and Recap; only the admitted usage.query slice supplies any of it.
 */
function useUsageWorkAutopsyView(props: UsageWorkAutopsyProps, workPresentation: UsageWorkAutopsyPresentation) {
  const theme = useUsagePluginTheme();
  const { theme: appTheme } = useUnistyles();
  const presentation = useWidgetPresentation();
  const rowMetrics = usePageRowMetrics('list');
  const { summary, format, cell, datum, machineNames } = workPresentation;
  const accounting = useUsageAnalyticsView(props.slice, props.query);
  const recapTotals = accounting ? readUsageRecapTotals(accounting) : null;
  const cost = accounting?.pageCost;
  const costCurrency = cost?.selection?.currency ?? accounting?.costPresentation.currency ?? 'USD';
  // Session totals use the same admitted accounting projection as Overview and Costs.
  // Work allocations describe turn linkage; they cannot establish a second Session total.
  const amount = props.query.metric === 'cost' ? cost?.amountUsd ?? null : accounting?.hero.totalTokens ?? null;
  const selected = usageQuerySingleSession(props.query);
  const work = props.slice.work;
  const accountingContributions = props.slice.accounting?.contributions;
  // A viewer given access to this Session sees their own account's usage in it: its label says so, and zero is the
  // answer, never the dashboard's empty state (acceptance r226 #62).
  const viewerOwn = useUsageSessionRecipient(selected, props.serverId);
  // On a Session's own page its total leads at the Period summary's hero size, on its own line (lab uledger-A "$38",
  // D309-9); embedded in Work beside other Sessions it stays one stat among its neighbours.
  const leadsPage = useUsageSessionPageHost() !== null;
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const linksNotice = usageWorkLinksNotice(props.slice, pageHasDetail);
  const { metric, costBasis } = props.query;
  const autopsy = React.useMemo(
    () => (selected && work && accountingContributions
      ? summarizeUsageWorkSession(work, accountingContributions, { metric, costBasis }, selected) : null),
    [selected, work, accountingContributions, metric, costBasis],
  );
  const metadata = useSessionMetadata(selected ?? '', props.serverId);
  const contributions = React.useMemo(() => new Map((accountingContributions ?? [])
    .filter(row => row.sessionId === selected).map(row => [row.id, row])), [accountingContributions, selected]);
  const modelOptions = React.useMemo(() => new Map([...new Set([...contributions.values()]
    .flatMap(row => row.agentId === null ? [] : [row.agentId]))].map(agentId => [agentId,
      getModelOptionsForSession(agentId, metadata)])), [contributions, metadata]);
  // What is known of where a turn ran: an unrecorded model or machine is left out, never said beside a row whose title
  // and figure already say what is missing (VISUAL-344 D9).
  const identityLine = (turn: UsageWorkTurnRow) => [...new Set(turn.contributionIds.map((id) => {
    const row = contributions.get(id);
    const model = row?.modelId ? findModelOptionForEffectiveModelId(modelOptions.get(row.agentId ?? '') ?? [], row.modelId)?.label
      ?? usageDimensionLabel('model', row.modelId) : null;
    const machine = row?.machineId ? machineNames[row.machineId] ?? usageDimensionLabel('machine', row.machineId) : null;
    return [model, machine].filter(Boolean).join(' · ');
  }))].filter(Boolean).join(', ');
  const width = presentation?.geometry?.width;
  const pricedTimeline = Boolean(autopsy?.costTimeline.some(point => point.amount !== null));
  // The running cost draws a line only when it rises between two instants; a single priced moment (a one-turn
  // Session, or later rows that add no price) is the section's one quiet line, never a flat or empty plot.
  const pricedPoints = autopsy?.costTimeline.filter(point => point.amount !== null) ?? [];
  const plottedTimeline = new Set(pricedPoints.map(point => point.observedAtMs)).size > 1
    && new Set(pricedPoints.map(point => point.amount)).size > 1;
  const costTimelineTitle = t('usage.board.work.costOverTime');
  const details = useUsageChartDetails(`${t(`usage.widgets.${props.id}`)}: ${costTimelineTitle}`,
    selected !== null && plottedTimeline);
  const [turnsExpanded, setTurnsExpanded] = React.useState(false);
  const [phasesExpanded, setPhasesExpanded] = React.useState(false);
  const appCalls = readUsageAppCallsEnvironmentIds(props.query.sources) !== null;
  // The page's basis selector already names this money's basis: the figure carries no chip that repeats it, as the
  // ledger and Period summary do (VISUAL-344 D8). Off the page (Work on Home, a share) the chip stays.
  const basisOnPage = useUsageCostBasisChipRepeatsPage(cost?.unavailableReason === null ? cost.selection?.kind ?? null : null, appCalls);
  if (!selected) return null;
  const turns = autopsy?.turns ?? [];
  // A turn is named by its place in the witnessed order, never by its raw id.
  const ordinals = new Map<string, number>();
  for (const turn of turns)
    if (turn.turnId !== null && !ordinals.has(turn.turnId)) ordinals.set(turn.turnId, ordinals.size + 1);
  const turnLabel = (turnId: string | null) => {
    const ordinal = turnId === null ? undefined : ordinals.get(turnId);
    return ordinal === undefined
      ? t('usage.board.work.turn')
      : t('usage.board.work.turnNumber', { number: ordinal });
  };
  const gitTime = (atMs: number) => formatWithCachedDateTimeFormatter(atMs, getPreferredLanguage(),
    { dateStyle: 'medium', timeStyle: 'short' });
  const evidenceLine = (turn: UsageWorkTurnRow) =>
    [
      ...turn.branches.map(usageWorkBranchName),
      ...turn.commits.map((sha) => {
        const moment = turn.moments.find(item => item.kind === 'commit' && item.sha === sha);
        return `${t('usage.board.work.commit')} ${usageWorkShortCommit(sha)} · ${moment ? gitTime(moment.atMs)
          : t('usage.board.howYouWork.notRecorded')}`;
      }),
    ].join(' · ');
  // This column is about the PR outcome: a turn whose commit is linked lacks a PR, not commit evidence.
  // A Session with no outcome at all says so once, in its summary, never on every turn.
  const outcomeLine = (turn: UsageWorkTurnRow) => {
    if (turn.outcome)
      return `${usageWorkPullRequestTitle(turn.outcome.pullRequest)} · ${usageWorkPullRequestState(turn.outcome.pullRequest)}`;
    if ((autopsy?.outcomes.length ?? 0) === 0) return '';
    const reason = turn.reason === 'allocated' ? 'missing_evidence' : turn.reason;
    return usageWorkAllocationReasonLabel(reason === 'missing_evidence' && turn.commits.length > 0 ? 'missing_pr' : reason);
  };

  const phases = props.slice.howYouWork?.intervals;
  // Tool calls run to the hundreds; as timeline rows they bury the answer. Only what changes the Session's course stays.
  const phaseEvents = props.slice.howYouWork?.autopsy?.events.filter(event => event.sessionId === selected
    && (event.kind === 'compaction' || event.kind === 'delegate')) ?? [];
  const accent = usageSignatureAccent(appTheme);
  const quiet = usageMeterFill(appTheme, false);
  const intervals: IntervalTimelineInterval[] = [
    ...phaseEvents.map(event => ({ id: `phase:${event.evidenceId}`, kind: 'point' as const,
      label: t(PHASE_LABELS[event.kind]), start: event.observedAtMs, end: event.observedAtMs,
      color: event.kind === 'compaction' ? accent : quiet,
      annotation: event.turnId === null ? t('usage.board.howYouWork.notRecorded') : turnLabel(event.turnId) })),
    ...(phases?.lanes ?? [])
      .filter((lane) => readUsageWorkSessionId(lane.workId) === selected)
      .flatMap((lane) => {
        const label = turnLabel(readUsageWorkTurnId(lane.workId));
        return [
          ...lane.busy.map((span, index) => ({
            id: `${lane.workId}:busy:${index}`,
            label,
            start: span.startMs,
            end: span.endMs,
            color: accent,
            annotation: t('usage.board.work.phaseWorked', { duration: formatUsageDuration(span.endMs - span.startMs) }),
          })),
          ...lane.waits.map((span) => ({
            id: `${lane.workId}:${span.evidenceId}`,
            label: t(WAIT_LABELS[span.kind]),
            start: span.startMs,
            end: span.endMs,
            color: quiet,
            pattern: 'hatched' as const,
            annotation: `${label} · ${t('usage.board.work.phaseWaited', { duration: formatUsageDuration(span.endMs - span.startMs) })}`,
          })),
        ];
      }),
    // Git object times are independent of accounting observations. Missing object times create no marker.
    ...[...new Map(turns.flatMap(turn => turn.moments.map(moment => ({ turn, moment })))
      .map(row => [JSON.stringify(row.moment), row])).values()].map(({ turn, moment }) => ({
        id: `${moment.kind}:${moment.sha}`,
        kind: 'point' as const,
        label: t(`usage.board.work.${moment.kind}`),
        start: moment.atMs,
        end: moment.atMs,
        color: appTheme.colors.text.primary,
        // The moment's own time and commit, never the turn's whole evidence line: that line re-says each commit's time,
        // so a Commit row read its date twice (lab fidelity D11).
        annotation: [turnLabel(turn.turnId), gitTime(moment.atMs), ...turn.branches.map(usageWorkBranchName),
          moment.kind === 'commit' ? usageWorkShortCommit(moment.sha) : '', turn.outcome ? outcomeLine(turn) : '']
          .filter(Boolean)
          .join(' · '),
      })),
  ].sort((left, right) => (left.start ?? 0) - (right.start ?? 0));
  // The Session's own witnessed extent, so a short Session is not a sliver of a month-long period.
  const instants = intervals.flatMap((interval) =>
    [interval.start, interval.end].filter((value): value is number => value !== null),
  );
  const first = instants.length > 0 ? Math.min(...instants) : null;
  const last = instants.length > 0 ? Math.max(...instants) : null;
  const domain =
    first !== null && last !== null
      ? { start: first, end: last }
      : phases
        ? { start: phases.period.startMs, end: phases.period.endMs }
        : null;
  const caption = { fontSize: rowMetrics.subtitle.fontSize, lineHeight: rowMetrics.subtitle.lineHeight };
  // The Session value caption names the page's cost basis once; an amount in that same basis is bare everywhere else
  // on the page, and only an amount in another basis names its own (acceptance r224 #47).
  const pageBasis = metric === 'cost' && cost?.amountUsd != null ? cost.selection : null;
  const saidOnce = (basis: { kind: string; currency: string } | null | undefined) =>
    Boolean(pageBasis && basis && basis.kind === pageBasis.kind && basis.currency === pageBasis.currency);
  // On the Tokens lens the Cost fact's caption names the basis; the cost plot then says only its currency (acceptance 1122 #58).
  const costFactBasis = metric !== 'cost' && cost?.amountUsd != null ? cost.selection : null;
  const costTimelineCaption = (basis: UsageWorkMoneyBasis | null) => saidOnce(basis) ? undefined
    : !basis ? t('usage.board.recap.money_unpriced')
      : costFactBasis?.kind === basis.kind && costFactBasis.currency === basis.currency ? basis.currency
        : `${usageCostKindPhrase(basis.kind)} · ${basis.currency}`;
  const timelineCost = (value: number) => autopsy?.costTimelineBasis
    ? formatUsageCost(value, autopsy.costTimelineBasis.currency) : t('usage.board.recap.money_unpriced');
  const amountText = (value: number | null, basis: UsageWorkMoneyBasis | null = summary?.moneyBasis ?? null) =>
    value !== null && saidOnce(basis) ? formatUsageCost(value, basis!.currency) : format(value, basis);
  const metricLabel = metric === 'cost' ? t('usage.cost') : t('usage.tokens');
  const costChip = !basisOnPage && cost && cost.unavailableReason === null && cost.selection && cost.amountUsd !== null
    ? (figure: number | null) => <UsageCostBasisChip slice={props.slice} kind={cost.selection!.kind}
      appCalls={appCalls}
      figure={figure === null ? '' : qualifyUsageRecapTotal(formatUsageCost(figure, costCurrency), recapTotals?.costQualifier)}
      testID={`${props.testID}.cost.basis`} /> : null;
  const outcomes = autopsy?.outcomes ?? [];
  // The answer to "why is this Session expensive": where it went, largest first; the timeline above keeps the order.
  const ranked = [...turns].sort((left, right) => compareUsageMeasurementsDescending(left.amount, right.amount));
  // With one recorded turn the largest turn is the Session itself, so it is not said a second time.
  const largest = ordinals.size > 1 && ranked[0]?.amount != null && ranked[0].amount > 0 && ranked[0].turnId !== null ? ranked[0] : null;
  const largestShare = largest && amount ? Math.round((largest.amount! / amount) * 100) : null;
  // The no-turn row is a row title: it opens with a capital like "Turn 1".
  const missingTurn = usageWorkAllocationReasonLabel('missing_turn');
  const missingTurnTitle = `${missingTurn.charAt(0).toLocaleUpperCase()}${missingTurn.slice(1)}`;
  // A long Session leads with its largest turns; the rest fold behind the Usage show-all footer (R135 item 3).
  const shownTurns = leadingUsageRows(ranked, turnsExpanded);
  // The hero qualifies the total. Mixed visible groups, including the no-turn subtotal, qualify their own derived amounts.
  const mixedTurnTokens = metric === 'tokens'
    && shownTurns.rows.some(turn => turn.amount !== null && turn.tokensFromParts)
    && shownTurns.rows.some(turn => turn.amount !== null && !turn.tokensFromParts);
  // Phases keep their witnessed order and the Session's whole extent; a long Session leads with its first ones (sweep 1110 item 16).
  const shownPhases = leadingUsageRows(intervals, phasesExpanded);
  const plotsPhases = width === undefined || width >= PLOT_MIN_WIDTH_PX;
  // What every turn shares is said once in the summary, not on each row.
  const identities = new Set(turns.map(identityLine));
  const sharedIdentity = identities.size === 1 ? [...identities][0]! : null;
  return (
    <View testID={props.testID} style={styles.body}>
      {/* A Session nothing has read yet has no figures: the same one line Period summary says, never "0", "$0.00" and a
          dash under Turns (D308-1). */}
      {turns.length === 0 && isUsagePeriodUnwitnessed(props.slice.accounting) ? (
        <UsageBodyUnwitnessed slice={props.slice} sources={UNWITNESSED_SOURCES} onRetry={props.model.refresh} testID={props.testID} />
      ) : accounting || autopsy && turns.length > 0 ? (
        <View style={styles.summary} testID={`${props.testID}.summary`}>
          <View style={styles.facts}>
            {/* The money's basis is the same chip Period summary shows beside its cost, never plain words in one card and
                a chip in the next (D308-10). A cost the owner could not total keeps its reason as the caption. */}
            <View style={leadsPage ? styles.heroFact : null}><HappierDataMetric
              theme={theme}
              size={leadsPage ? 'hero' : 'stat'}
              showLabel
              label={`${metricLabel} · ${usagePeriodPhrase(props.query, { viewerOwn })}`}
              // Unknown is never the headline: a quiet dash, with the reason in the caption.
              value={amount ?? '—'}
              // "at least" qualifies the figure at the unit's size beside it, never at hero size (VISUAL-344 D8).
              qualifier={amount === null ? undefined : metric === 'cost' ? recapTotals?.costQualifier : recapTotals?.tokensQualifier}
              valueFormatter={value => metric === 'cost' ? formatUsageCost(value, costCurrency) : format(value)}
              {...(metric === 'cost' && costChip ? { basis: costChip(amount) } : {
                caption: metric === 'cost' && cost ? usagePageCostCaption(cost, props.query.sources, basisOnPage) : undefined })}
            /></View>
            {metric !== 'cost' && cost ? (
              <HappierDataMetric
                theme={theme}
                size="stat"
                showLabel
                label={t('usage.cost')}
                value={cost.amountUsd ?? '—'}
                qualifier={cost.amountUsd === null ? undefined : recapTotals?.costQualifier}
                valueFormatter={value => formatUsageCost(value, costCurrency)}
                {...(costChip ? { basis: costChip(cost.amountUsd) } : { caption: usagePageCostCaption(cost, props.query.sources, basisOnPage) })}
              />
            ) : null}
            <HappierDataMetric
              theme={theme}
              size="stat"
              showLabel
              label={t('usage.board.work.turns')}
              // The recorded turns the list names; usage with no turn is said once beside them. With none recorded the
              // figure is a quiet dash and the reason sits in the caption, never a word in the figure's slot
              // (USAGE-DESIGN-PASS-57 #18).
              value={ordinals.size > 0 ? ordinals.size : '—'}
              // Usage with no turn is said once: by its own row in Turns below when that row is drawn, otherwise here
              // (VISUAL-344 D9, acceptance 11-21 #15).
              {...(ordinals.size === 0 ? { caption: t('usage.board.howYouWork.notRecorded') }
                : turns.some(turn => turn.turnId === null) && !shownTurns.rows.some(turn => turn.turnId === null)
                  ? { caption: t('usage.board.work.turnsUnrecordedPart') } : {})}
            />
            {largest ? (
              <HappierDataMetric
                theme={theme}
                size="stat"
                showLabel
                label={t('usage.board.work.largestTurn')}
                value={largest.amount!}
                valueFormatter={value => amountText(value, largest.moneyBasis)}
                caption={[turnLabel(largest.turnId), largestShare === null ? null : `${largestShare}%`].filter(Boolean).join(' · ')}
              />
            ) : null}
          </View>
          {autopsy ? <View style={styles.outcome}>
            {/* The marks lead the line's first row; the outcome text wraps beside them, never below a lone glyph. */}
            <View style={[styles.outcomeMarks, { height: caption.lineHeight }]}>
            <UsageWorkMarks
              agentIds={autopsy.agentIds}
              providers={autopsy.providers}
              serverId={props.serverId}
              testID={props.testID}
            />
            </View>
            <Text style={[styles.outcomeText, caption]}>
              {[
                // With no outcome the line says the state itself, never a label over its own negation.
                outcomes.length === 0 ? t('usage.board.work.unlinkedTitle') : `${t('usage.board.work.linkedOutcome')}: ${outcomes
                  .map((outcome) => `${usageWorkPullRequestTitle(outcome.pullRequest)} · ${usageWorkPullRequestState(outcome.pullRequest)}`)
                  .join(', ')}`,
                sharedIdentity,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View> : null}
        </View>
      ) : isUsageAccountingUnread(props.slice) ? (
        // The Session's totals were not read: that says nothing about its pull requests (VISUAL-344 WCS D6).
        <UsageBodyReadFailed slice={props.slice} sources={UNWITNESSED_SOURCES} onRetry={props.model.refresh} testID={props.testID} />
      ) : work && !viewerOwn ? (
        <UsageBodyInsufficient
          testID={`${props.testID}.empty`}
          replacesContent={false}
          title={t('usage.board.work.emptyTitle')}
          reason={t('usage.board.work.emptyReason')}
        />
      ) : props.unavailableSaid || work ? null : (
        // No Work facts were admitted for this read: say so rather than show an empty autopsy.
        <UsageBodyInsufficient
          testID={`${props.testID}.workUnavailable`}
          replacesContent={false}
          title={linksNotice.title}
          reason={linksNotice.cause ?? t('usage.board.work.workUnavailableReason')}
        />
      )}
      {/* A Session with no priced moment draws no empty plot: its Cost fact already says the money is unknown. */}
      {autopsy && pricedTimeline ? (
        <View style={styles.section}>
          <UsageWorkSectionTitle caption={joinUsageCaption(costTimelineCaption(autopsy.costTimelineBasis), plottedTimeline && t('usage.board.work.costElapsedCaption')) || undefined}>
            {costTimelineTitle}
          </UsageWorkSectionTitle>
          {plottedTimeline ? <StackedSeriesChart
            {...details}
            theme={theme}
            testID={`${props.testID}.costTimeline`}
            label={costTimelineTitle}
            variant="line"
            size={width !== undefined && width < PLOT_MIN_WIDTH_PX ? 'tile' : 'full'}
            valuesLabel={`${costTimelineTitle}: ${t('usage.board.charts.showValues')}`}
            valuesCollapseLabel={t('usage.board.charts.hideValues')}
            valueFormatter={timelineCost}
            // The line is read against money: the same value scale beside the plot that Daily usage and the burn-up
            // draw, in this Session's currency (C93-9: "$1.62 cannot be read from it").
            showScaleValues
            scaleGutter={HAPPIER_DATA_METRICS.scaleGutterPx}
            unknownLabel={t('usage.board.recap.money_unpriced')}
            formattedReadings={timelineCost}
            // Exact values give the observation time for each elapsed position.
            coordinateFormatter={observedAtMs => formatUsageObservedAt(observedAtMs)}
            series={[{ id: 'cost', label: t('usage.cost'), color: accent,
              points: autopsy.costTimeline.map(point => ({ id: point.id,
                x: point.observedAtMs,
                label: formatUsageDuration(point.observedAtMs - autopsy.costTimeline[0]!.observedAtMs),
                y: point.amount })) }]}
          /> : <UsageBodyInsufficient testID={`${props.testID}.costTimeline.single`} replacesContent={false}
            title={t('usage.board.work.costTimelineTooShort')} />}
        </View>
      ) : null}
      {turns.length > 0 ? (
        <View style={styles.section}>
          <UsageWorkSectionTitle caption={turns.length > 1 ? t('usage.board.work.largestFirst') : undefined}>{t('usage.board.work.turns')}</UsageWorkSectionTitle>
          <HappierDataRows
            theme={theme}
            label={t('usage.board.work.turns')}
            testID={`${props.testID}.turns`}
            density="compact"
            showProportionShares={false}
            valueFormatter={value => amountText(value)}
            rowIds={shownTurns.rows.map((turn) => turn.contributionId)}
            rowDatums={shownTurns.rows.map(turn => datum(
              turn.turnId === null ? missingTurnTitle : turnLabel(turn.turnId),
              turn.amount,
              turn.moneyBasis,
              mixedTurnTokens && turn.tokensFromParts ? t('usage.board.page.tokensFromParts') : undefined,
            ))}
            columns={[
              { label: t('usage.board.work.turn') },
              { label: metricLabel, proportion: true },
              { label: t('usage.board.work.linkedOutcome') },
              { label: t('usage.board.work.commit') },
              { label: t('usage.board.work.linesKept') },
              { label: `${t('usage.board.page.byModel')} · ${t('common.machine')}` },
              { label: t('usage.board.work.checkpoint') },
            ]}
            rows={shownTurns.rows.map((turn) => [
              turn.turnId === null ? missingTurnTitle : turnLabel(turn.turnId),
              cell(turn.amount, turn.moneyBasis),
              outcomeLine(turn),
              evidenceLine(turn),
              usageWorkRetainedChangeLine(turn.retainedChanges),
              sharedIdentity === null ? identityLine(turn) : '',
              // The raw checkpoint ref is the longest and least readable fact, so it ends the row's one line.
              turn.checkpoints.join(' · '),
            ])}
          />
          <UsageShowAllRows label={`${t(`usage.widgets.${props.id}`)}: ${t('usage.board.work.turns')}`}
            total={ranked.length} hidden={shownTurns.hidden} expanded={turnsExpanded}
            onToggle={() => setTurnsExpanded(value => !value)} testID={`${props.testID}.turns.more`} />
          {turns.some(turn => turn.retainedChanges.length > 0) ?
            <Text style={[styles.note, caption]}>{t('usage.board.work.linesKeptMethod')}</Text> : null}
        </View>
      ) : null}
      {domain && intervals.length > 0 ? (
        <View style={styles.section}>
          {/* Below the plot's width the phases are a plain list: it has no bars to explain, its rows say worked or waited. */}
          <UsageWorkSectionTitle caption={[t('usage.board.work.phasesElapsedCaption'), plotsPhases ? t('usage.board.work.phasesCaption') : null].filter(Boolean).join(' ')}>
            {t('usage.board.work.phases')}
          </UsageWorkSectionTitle>
          <IntervalTimeline
            theme={theme}
            label={t('usage.board.work.phases')}
            testID={`${props.testID}.phases`}
            intervals={shownPhases.rows}
            domain={domain}
            size={plotsPhases ? 'full' : 'tile'}
            formatValue={(value) => formatUsageDuration(value - domain.start)}
            startLabel={t('usage.board.howYouWork.started')}
            endLabel={t('usage.board.howYouWork.ended')}
            unknownLabel={t('usage.board.howYouWork.notRecorded')}
          />
          <UsageShowAllRows label={`${t(`usage.widgets.${props.id}`)}: ${t('usage.board.work.phases')}`}
            total={intervals.length} hidden={shownPhases.hidden} expanded={phasesExpanded}
            onToggle={() => setPhasesExpanded(value => !value)} testID={`${props.testID}.phases.more`} />
          {phases?.unknownEndCount ? (
            <Text style={[styles.note, caption]} testID={`${props.testID}.unknownEnds`}>
              {t('usage.board.howYouWork.unknownEnds', { count: phases.unknownEndCount })} ·{' '}
              {t('usage.board.howYouWork.unknownEndsReason')}
            </Text>
          ) : null}
        </View>
      ) : null}
      <UsageCoverageLine
        slice={props.slice}
        sources={['accounting', 'work', 'howYouWork']}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: 14, minWidth: 0 },
  summary: { gap: theme.space.s10, minWidth: 0 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s32, rowGap: theme.space.s12 },
  heroFact: { flexBasis: '100%' },
  outcome: { flexDirection: 'row', alignItems: 'flex-start', columnGap: theme.space.s8 },
  outcomeMarks: { flexDirection: 'row', alignItems: 'center', flexShrink: 0 },
  outcomeText: { ...Typography.default(), color: theme.colors.text.secondary, flex: 1, minWidth: 0 },
  section: {
    gap: theme.space.s10,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  note: { ...Typography.default(), color: theme.colors.text.tertiary },
}));

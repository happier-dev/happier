import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { ChartDatum, HappierDataMetric, HappierPressable, UsageOutcomesBody, type UsageOutcomesModel } from '@happier-dev/plugin-ui/presentation';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import type { UsageSessionToMerge } from '@happier-dev/protocol/usage/usageOutcomeAllocation';
import { useWidgetFrameBodyCaption, useWidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useDeviceType } from '@/utils/platform/responsive';
import { formatTokenCountLong } from '@/utils/format/usageNumbers';
import { t } from '@/text';
import { usageAmountBarFill, usageSeriesColor } from '../usageAccent';
import {
  UsageBodyInsufficient,
  UsageBodyPageLine,
  UsageCoverageLine,
  useUsagePluginTheme,
  type UsageBodyProps,
  joinUsageCaption, useUsageCardCaptionFacts, readUsagePageWorkOffline,
} from './usageBodyKit';
import { useUsageWork, useUsageWorkSessionCommands, useUsageWorkSessionNavigation } from './useUsageWork';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetBatch';
import { formatUsageDuration, formatUsageOpenTime } from './usageHowYouWorkPresentation';
import { partitionUsageWorkMoneyRows, readUsageWorkOutcomesPresentation, summarizeUsageWorkBought, usageWorkMergeDurationMs, type UsageWorkOutcomeRow } from './usageWorkPresentation';
import {
  UsageWorkDisclosure,
  UsageWorkMarks,
  UsageWorkPendingNotice,
  UsageWorkReading,
  UsageWorkRowLead,
  UsageWorkSectionTitle,
  UsageWorkSessionRows,
  usageWorkPullRequestState,
  usageWorkLinksNotice,
  usageWorkPageEmptyLine,
  usageWorkPullRequestColor,
  usageWorkPullRequestTitle,
  usageWorkPullRequestTitleParts,
  useUsageWorkDisclosures,
} from './UsageWorkParts';
import { UsageSessionToMergeBody, UsageSessionToMergeCard } from './UsageSessionToMergeBody';
import { UsageShippedStyleBody } from './UsageChartStyleBodies';
import { usageStyleCardName } from './usageRhythmStyle';
import { usageEfficiencyStyles } from './usageBodyReadingRoom';

/**
 * How long a PR took to its merge: from its first Session, as the figure and the chart beside it count. A PR whose start
 * isn't known says no time then; where none is known, each says open to merged, from the host's own two timestamps.
 */
function mergedIn(row: UsageWorkOutcomeRow, sessionToMerge: UsageSessionToMerge | undefined, formatDuration = formatUsageOpenTime): string | null {
  const days = sessionToMerge?.rows.find(({ key }) => key === row.key)?.days;
  const duration = days !== undefined ? days * DAY_MS : sessionToMerge ? null : usageWorkMergeDurationMs(row.outcome.pullRequest);
  return duration === null ? null : t('usage.board.work.mergedIn', { duration: formatDuration(duration) });
}

/** One body per widget: its Style own-input picks the encoding of the same question. */
export function UsageOutcomesWidget(props: UsageBodyProps) {
  const style = props.presentation?.style;
  // Decided here, so the card keeps its name while the body reads or has nothing to count.
  const name = usageStyleCardName('usage_outcomes', style);
  useWidgetFrameBodyIdentity(React.useMemo(() => name ? { title: t(name) } : null, [name]));
  if (style === 'shipped') return <UsageShippedStyleBody {...props} />;
  return <UsageOutcomesWidgetOriginal {...props} />;
}

/** Sessions → merged PRs, and the exact amount each linked PR consumed. A PR opens into its Sessions. */
function UsageOutcomesWidgetOriginal(props: UsageBodyProps) {
  const presentation = readUsageWorkOutcomesPresentation(props.slice);
  if (presentation.kind !== 'ready') return <UsageOutcomesEmpty {...props} presentation={presentation} />;
  const style = props.presentation?.style;
  return style === 'bought' ? <UsageOutcomesBought {...props} />
    : style === 'sessionToMerge' ? <UsageSessionToMergeCard {...props} /> : <UsageOutcomesFacts {...props} />;
}

function UsageOutcomesEmpty(props: UsageBodyProps & Readonly<{
  presentation: Exclude<ReturnType<typeof readUsageWorkOutcomesPresentation>, Readonly<{ kind: 'ready' }>>;
}>) {
  const { presentation } = props;
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const { sessionLabel, navigateSession } = useUsageWorkSessionNavigation(presentation.sessions, props.query, props.serverId, presentation.machineIds);
  // Empty Outcomes preserves the direct Action for known Sessions without a rendered row list.
  useUsageWorkSessionCommands(presentation.sessions, sessionLabel, navigateSession);
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(presentation.kind === 'unavailable' || presentation.kind === 'partial' || presentation.kind === 'reading' ? joinUsageCaption(period)
    : t('usage.board.page.noneLinkedByEvidence'));
  if (presentation.kind === 'reading')
    return <UsageWorkReading slice={props.slice} testID={props.testID} />;
  if (presentation.kind === 'unavailable' || presentation.kind === 'partial') {
    // On the Usage page the header says the Work read with its Details and Retry; this body keeps one quiet line in
    // the header's word and never repeats the cause (USAGE-DESIGN-PASS-57 #8).
    if (pageHasDetail) return <UsageBodyPageLine testID={`${props.testID}.workUnavailable`} title={usageWorkPageEmptyLine(readUsagePageWorkOffline([props.slice]))} />;
    const notice = usageWorkLinksNotice(props.slice, pageHasDetail);
    return (
      <View style={styles.body}>
        <UsageBodyInsufficient
          testID={`${props.testID}.workUnavailable`}
          title={notice.title}
          reason={notice.cause ?? t('usage.board.work.workUnavailableReason')}
        />
        <UsageCoverageLine
          slice={props.slice}
          sources={['work']}
          onRetry={props.model.refresh}
          testID={`${props.testID}.coverage`}
        />
      </View>
    );
  }
  if (presentation.kind === 'empty')
    return (
      <UsageBodyInsufficient
        testID={`${props.testID}.empty`}
        title={t('usage.board.work.emptyTitle')}
        reason={t('usage.board.work.emptyReason')}
      />
    );
  const { cause } = usageWorkLinksNotice(props.slice, pageHasDetail);
  return (
    <View style={styles.body} testID={`${props.testID}.outcomes`}>
      {/* The measured-empty caption and the existing quiet line stay in the same slots. */}
      <UsageBodyInsufficient
        testID={`${props.testID}.noPrs`}
        replacesContent={false}
        title={t('usage.board.work.noPrsTitle')}
        reason={cause ?? t('usage.board.work.noPrsReason')}
      />
      <UsageCoverageLine
        slice={props.slice}
        sources={['work']}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />
    </View>
  );
}

/** What the period bought (lab `d2work` A): merged PRs, branches shipped and commits, each beside what one of them cost, and how long a PR took. */
function UsageOutcomesBought(props: UsageBodyProps) {
  const theme = useUsagePluginTheme();
  const phone = useDeviceType() === 'phone';
  const width = useWidgetPresentation()?.geometry?.width ?? 0;
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const { summary, captioned, sessionToMerge } = useUsageWork(props.slice, props.query, props.serverId);
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period));
  // The presentation owner mounted facts only after admitting this Work population.
  const bought = summarizeUsageWorkBought(summary!, props.slice);
  const each = (count: number | null, value: number | null) => count === null || value === null ? undefined
    // Work without a price leaves the whole, and so each piece's part, a lower bound.
    : t('usage.board.work.boughtEach', { count, amount: `${summary!.missingMoneyCount > 0 ? `${t('usage.board.page.atLeast')} ` : ''}${
      captioned(value, summary!.moneyBasis ?? null)}` });
  type Figure = Readonly<{ id: string; label: string; value: number | string | null; caption?: string; hint?: string }>;
  // The middle time of the PRs whose first Session is known. The card says how many that was only when it was not all of
  // them; why the rest is missing is the figure's own hint.
  const toMerge: readonly Figure[] = !sessionToMerge ? [] : [{ id: 'sessionToMerge', label: t('usage.board.work.sessionToMerge'),
    value: formatUsageOpenTime(sessionToMerge.medianDays * DAY_MS, 1),
    ...(sessionToMerge.counted < sessionToMerge.total ? {
      caption: `${t('usage.board.work.sessionToMergeMedian')} · ${t('usage.board.work.sessionToMergeCounted', { counted: sessionToMerge.counted, total: sessionToMerge.total })}`,
      hint: t('usage.board.work.sessionToMergeHint'),
    } : { caption: phone ? t('usage.board.work.sessionToMergeMedian') : t('usage.board.work.sessionToMergeCaption') }) }];
  const figures: readonly Figure[] = [
    { id: 'mergedPrs', label: t('usage.board.page.mergedPrs'), value: bought.mergedPrs, caption: each(bought.mergedPrs, bought.perMergedPr) },
    // A phone pairs it with the merged PRs; a wide card ends with it (lab d2work P and A).
    ...(phone ? toMerge : []),
    { id: 'branches', label: t('usage.board.work.boughtBranches'), value: bought.branches,
      caption: bought.medianBranch === null ? undefined
        : t('usage.board.work.boughtBranchMedian', { count: bought.branches, amount: captioned(bought.medianBranch, summary!.moneyBasis ?? null) }) },
    { id: 'commits', label: t('usage.board.work.commits'), value: bought.commits, caption: each(bought.commits, bought.perCommit) },
    ...(phone ? [] : toMerge),
  ];
  return (
    <View style={styles.body} testID={`${props.testID}.bought`}>
      <View style={usageEfficiencyStyles.grid}>
        {/* A figure the read did not produce gets no slot (82B B2). */}
        {figures.map(figure => {
          if (figure.value === null) return null;
          const metric = <HappierDataMetric theme={theme} size="stat" showLabel testID={`${props.testID}.bought.${figure.id}`}
            label={figure.label} value={figure.value} valueFormatter={formatTokenCountLong} caption={figure.caption} />;
          return (
            <View key={figure.id} style={!phone && width >= BOUGHT_ONE_ROW_FROM_PX ? usageEfficiencyStyles.cellInRow : usageEfficiencyStyles.cell}>
              {figure.hint ? <ChartDatum testID={`${props.testID}.bought.${figure.id}.detail`}
                datum={{ label: figure.label, value: String(figure.value), subtitle: [figure.caption, figure.hint].filter(Boolean).join(' · ') }}>{metric}</ChartDatum> : metric}
            </View>
          );
        })}
      </View>
      <UsageWorkPendingNotice notice={usageWorkLinksNotice(props.slice, pageHasDetail)} testID={`${props.testID}.workProgress`}
        fallback={<UsageCoverageLine slice={props.slice} sources={['work']} onRetry={props.model.refresh} testID={`${props.testID}.coverage`} />} />
    </View>
  );
}

/** From this width the figures share one row; narrower, they pair up as Efficiency's do. */
const BOUGHT_ONE_ROW_FROM_PX = 480;
const DAY_MS = 86_400_000;

function UsageOutcomesFacts(props: UsageBodyProps) {
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const theme = useUsagePluginTheme();
  const { theme: appTheme } = useUnistyles();
  const { fontSize, lineHeight } = usePageRowMetrics('list').subtitle;
  const read = useUsageWork(props.slice, props.query, props.serverId, { captionsBasis: true, shortMoney: true });
  const { summary: projected, format, cell, datum, basisToSay, captioned, sessionLabel, navigateSession, sessionToMerge } = read;
  // The presentation owner mounted facts only after admitting this Work population.
  const summary = projected!;
  const disclosures = useUsageWorkDisclosures(summary.outcomes.map(row => ({
    id: row.key, title: usageWorkPullRequestTitle(row.outcome.pullRequest),
  })));
  const linkedCount = summary.outcomes.length;
  const { period } = useUsageCardCaptionFacts(props.query);
  // One card can hold the money each PR took and another the Session funnel (lab `d2work` A; Costs keeps only the first, lab `d2views` COST).
  const perPr = props.presentation?.style === 'perPr';
  const funnelOnly = props.presentation?.style === 'sessionsToPrs';
  useWidgetFrameBodyCaption(funnelOnly || props.slice.workSummary?.pullRequestsRead !== true ? joinUsageCaption(period)
    : linkedCount === 0 ? t('usage.board.page.noneLinkedByEvidence') : t('usage.board.work.outcomesCaption', { count: linkedCount }));
  const { funnel } = summary;
  // One light step of the accent on every step and the accent itself on the last, the one the card is about.
  const step = usageAmountBarFill(appTheme);
  const byKey = new Map(summary.outcomes.map((row) => [row.key, row]));
  const moneyGroups = funnelOnly ? [] : partitionUsageWorkMoneyRows(summary.outcomes, props.query.metric);
  const model: UsageOutcomesModel = { kind: 'work',
      funnel: perPr ? undefined : {
        label: t('usage.board.work.funnelLabel'),
        testID: `${props.testID}.funnel`,
        valueFormatter: formatTokenCountLong,
        steps: [
          {
            id: 'sessions',
            label: t('usage.board.work.sessionsColumn'),
            value: funnel.sessions,
            color: step,
          },
          // Known only from Sessions seen to change files; without one the step is not said.
          ...(funnel.changedFiles === undefined ? [] : [{
            id: 'changedFiles',
            label: t('usage.board.work.funnelChangedFiles'),
            value: funnel.changedFiles,
            color: step,
          }]),
          {
            id: 'committed',
            label: t('usage.board.work.funnelCommitted'),
            value: funnel.committed,
            color: step,
          },
          {
            id: 'witnessed',
            label: t('usage.board.work.funnelWitnessed'),
            value: funnel.witnessed,
            color: step,
          },
          {
            id: 'merged',
            label: t('usage.board.work.funnelMerged'),
            value: props.slice.workSummary?.mergedSessionCount ?? null,
            color: usageSeriesColor(appTheme, 0),
          },
        ],
      },
      groups: moneyGroups.map((group): Extract<UsageOutcomesModel, { kind: 'work' }>['groups'][number] => ({
            id: group.key,
            label: t('usage.board.work.prLabel'),
            valueFormatter: value => captioned(value, group.moneyBasis),
            basis: basisToSay(group.moneyBasis),
            // Lab d2work "Cost per PR": the number quiet before its title, who worked on it leading the facts, and the
            // amount at the row's end over its short bar. The row itself opens its Sessions, so it carries no caret.
            amountAside: true,
            titles: Object.fromEntries(group.rows.map(row => [row.key, usageWorkPullRequestTitleParts(row.outcome.pullRequest)])),
            unknownLabel: format(null),
            testID: `${props.testID}.prs`,
            leads: Object.fromEntries(
              group.rows.map((row): [string, React.ReactNode] => [
                row.key,
                <UsageWorkRowLead icon="git-pull-request" color={usageWorkPullRequestColor(appTheme.colors, row.outcome.pullRequest)} />,
              ]),
            ),
            trails: Object.fromEntries(
              group.rows.map((row): [string, React.ReactNode] => [
                row.key,
                <UsageWorkMarks
                  agentIds={row.agentIds}
                  providers={row.providers}
                  serverId={props.serverId}
                  testID={props.testID}
                />,
              ]),
            ),
            rows: group.rows.map((row) => {
              const pullRequest = row.outcome.pullRequest;
              // "merged in 3 min" already says the state, so the line names it once (lab fidelity D12).
              const merged = mergedIn(row, sessionToMerge);
              return {
                id: row.key,
                value: row.amount,
                color: usageAmountBarFill(appTheme),
                label: usageWorkPullRequestTitle(pullRequest),
                annotation: merged
                  ? `${t('usage.board.work.sessionCount', { count: row.sessions.length })} · ${merged}`
                  : t('usage.board.work.prLine', { sessions: row.sessions.length, state: usageWorkPullRequestState(pullRequest) }),
              };
            }),
            rowDatums: group.rows.map(row => datum(usageWorkPullRequestTitle(row.outcome.pullRequest), row.amount, row.moneyBasis)),
            renderIdentity: (ranked, visual) => {
              const row = byKey.get(ranked.id)!;
              return <HappierPressable accessibilityLabel={ranked.label} expanded={disclosures.isOpen(row.key)}
                testID={`${props.testID}.pr.${row.key}.toggle`} onPress={() => disclosures.toggle(row.key)}>{visual}</HappierPressable>;
            },
            renderRow: (ranked, visual) => {
              const row = byKey.get(ranked.id)!;
              const testID = `${props.testID}.pr.${row.key}`;
              const merged = mergedIn(row, sessionToMerge, formatUsageDuration);
              return (
                <UsageWorkDisclosure
                  expanded={disclosures.isOpen(row.key)}
                  testID={testID}
                  detail={() => <>
                    {merged ? <Text style={[styles.merged, { fontSize, lineHeight }]} testID={`${testID}.merged`}>{merged}</Text> : null}
                    <UsageWorkSessionRows
                      parts={row.sessions}
                      summary={summary}
                      format={format}
                      cell={cell}
                      datum={datum}
                      sessionLabel={sessionLabel}
                      navigateSession={navigateSession}
                      serverId={props.serverId}
                      testID={`${testID}.session`}
                    />
                  </>}
                >
                  {visual}
                </UsageWorkDisclosure>
              );
            },
          })),
  };
  const notice = usageWorkLinksNotice(props.slice, pageHasDetail);
  return <UsageOutcomesBody theme={theme} model={model} sectionGap={appTheme.space.s10} testID={`${props.testID}.outcomes`}
      sectionTitle={perPr ? undefined : <UsageWorkSectionTitle>{t('usage.board.work.prLabel')}</UsageWorkSectionTitle>}
      empty={funnelOnly ? null : <UsageBodyInsufficient testID={`${props.testID}.noPrs`} replacesContent={false}
        title={t('usage.board.work.noPrsTitle')} reason={notice.cause ?? t('usage.board.work.noPrsReason')} />}
      coverage={<>
        {perPr || funnelOnly ? null : <UsageSessionToMergeBody slice={props.slice} query={props.query} serverId={props.serverId} testID={props.testID} work={read} />}
        <UsageWorkPendingNotice notice={notice} testID={`${props.testID}.workProgress`} fallback={<UsageCoverageLine
          slice={props.slice}
          sources={['work']}
          onRetry={props.model.refresh}
          testID={`${props.testID}.coverage`}
        />} />
      </>} />;
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: 14, minWidth: 0 },
  merged: { ...Typography.default(), color: theme.colors.text.tertiary },
}));

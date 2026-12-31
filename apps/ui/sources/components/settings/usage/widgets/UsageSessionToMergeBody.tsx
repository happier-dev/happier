import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { UsageSessionToMerge, type UsageSessionToMergeModel } from '@happier-dev/plugin-ui/presentation';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { UsageSessionToMerge as UsageSessionToMergeTimes } from '@happier-dev/protocol/usage/usageOutcomeAllocation';
import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { formatUsageCalendarDate } from '@/sync/domains/usage/usageCalendarPresentation';
import { t } from '@/text';
import { usageOtherColor } from '../usageAccent';
import type { UsageBodyProps } from './usageBodyKit';
import { usageChartValuesLabels, useUsageChartHost } from './usageChartHost';
import { formatUsageElapsedLong } from './usageHowYouWorkPresentation';
import type { useUsageWork } from './useUsageWork';
import type { UsageWorkOutcomeRow } from './usageWorkPresentation';
import { UsageWorkSectionTitle, usageWorkPullRequestTitle } from './UsageWorkParts';

const DAY_MS = 86_400_000;

type MergeStory = Readonly<{
  row: UsageWorkOutcomeRow; startMs: number; endMs: number; mergedAtMs: number; elapsedMs: number; commits: number;
  sessions: readonly Readonly<{ sessionId: string; agentId: string | null; startMs: number; endMs: number }>[];
}>;

/**
 * The one pull request the chart tells (lab `d2work` "Session → merge"): the first of Cost per PR whose time is known. Its
 * first Session stands `days` before its merge; each Session runs from its first to its last usage reading.
 */
function readMergeStory(slice: Pick<UsageQueryResultSlice, 'work' | 'accounting'>, outcomes: readonly UsageWorkOutcomeRow[], times: UsageSessionToMergeTimes): MergeStory | null {
  const daysByKey = new Map(times.rows.map(row => [row.key, row.days]));
  const row = outcomes.find(outcome => daysByKey.has(outcome.key));
  const mergedAtMs = row?.outcome.pullRequest.mergedAtMs;
  const contributions = slice.accounting?.contributions;
  if (!row || mergedAtMs === undefined || !slice.work || !contributions) return null;
  const elapsedMs = daysByKey.get(row.key)! * DAY_MS;
  const sessions = new Map<string, { sessionId: string; agentId: string | null; startMs: number; endMs: number }>();
  const commits = new Set<string>();
  for (const [index, { outcome, evidence }] of slice.work.allocations.entries()) {
    if (outcome?.key !== row.key) continue;
    for (const witness of evidence) commits.add(witness.commitSha);
    const { sessionId, agentId, observedAtMs } = contributions[index]!;
    if (sessionId === null) continue;
    const session = sessions.get(sessionId);
    if (!session) sessions.set(sessionId, { sessionId, agentId, startMs: observedAtMs, endMs: observedAtMs });
    else {
      session.startMs = Math.min(session.startMs, observedAtMs);
      session.endMs = Math.max(session.endMs, observedAtMs);
      session.agentId ??= agentId;
    }
  }
  const ordered = [...sessions.values()].sort((left, right) => left.startMs - right.startMs);
  return { row, mergedAtMs, elapsedMs, commits: commits.size, sessions: ordered,
    startMs: Math.min(mergedAtMs - elapsedMs, ...ordered.map(session => session.startMs)),
    // Work that went on after the merge keeps its place behind it.
    endMs: Math.max(mergedAtMs, ...ordered.map(session => session.endMs)) };
}

/** Day names on the page's own calendar; a pull request merged the day it began says the two times instead. */
function mergeTicks(startMs: number, endMs: number, offset: number): UsageSessionToMergeModel['ticks'] {
  const { bucketEndMs } = resolveUsageBucketBounds('day', startMs, offset);
  const label = (atMs: number, options: Intl.DateTimeFormatOptions) => ({ atMs, label: formatUsageCalendarDate(atMs, offset, options) });
  if (endMs < bucketEndMs) return [startMs, endMs].map(atMs => label(atMs, { hour: 'numeric', minute: '2-digit' }));
  const day = { weekday: 'short', day: 'numeric' } as const;
  const days = [label(startMs, day)];
  for (let atMs = bucketEndMs; atMs <= endMs; atMs += DAY_MS) days.push(label(atMs, day));
  return days;
}

/** "Session → merge": one merged pull request from its first Session on. Nothing stands here without a known time. */
export function UsageSessionToMergeBody(props: Pick<UsageBodyProps, 'slice' | 'query' | 'serverId' | 'testID'> & Readonly<{
  work: Pick<ReturnType<typeof useUsageWork>, 'summary' | 'sessionToMerge' | 'captioned' | 'format' | 'sessionLabel'>;
}>) {
  const { theme } = useUnistyles();
  const host = useUsageChartHost(props.serverId);
  const { summary, sessionToMerge, captioned, format, sessionLabel } = props.work;
  const story = React.useMemo(() => summary && sessionToMerge ? readMergeStory(props.slice, summary.outcomes, sessionToMerge) : null,
    [props.slice, sessionToMerge, summary]);
  if (!story) return null;
  const { row, sessions } = story;
  const { pullRequest } = row.outcome;
  const parts = new Map(row.sessions.map(part => [part.sessionId, part]));
  const agentOf = (agentId: string | null) => agentId === null
    ? { name: t('usage.board.page.agentNotReported'), color: usageOtherColor(theme) } : host.agent(agentId);
  // The line adds up to the pull request's own amount, so it is drawn only when every Session has one in the same measure.
  const priced = props.query.metric === 'cost' && row.amount !== null && row.moneyBasis !== null && sessions.every(({ sessionId }) => {
    const part = parts.get(sessionId);
    return part !== undefined && part.amount !== null && part.moneyBasis?.kind === row.moneyBasis?.kind && part.moneyBasis?.currency === row.moneyBasis?.currency;
  });
  let sum = 0;
  const points = !priced ? [] : [...sessions].sort((left, right) => left.endMs - right.endMs)
    .map(session => ({ atMs: session.endMs, value: sum += parts.get(session.sessionId)!.amount! }));
  const model: UsageSessionToMergeModel = {
    startMs: story.startMs, endMs: story.endMs,
    sessions: sessions.map(session => {
      const agent = agentOf(session.agentId), part = parts.get(session.sessionId);
      return { id: session.sessionId, label: sessionLabel(session.sessionId), agent: agent.name, color: agent.color, startMs: session.startMs, endMs: session.endMs,
        value: part && part.amount !== null ? captioned(part.amount, part.moneyBasis) : format(null) };
    }),
    ...(points.length > 0 ? { cost: { points, total: captioned(row.amount!, row.moneyBasis) } } : {}),
    ...(pullRequest.createdAtMs !== undefined && pullRequest.createdAtMs >= story.startMs && pullRequest.createdAtMs <= story.mergedAtMs
      ? { opened: { atMs: pullRequest.createdAtMs, color: theme.colors.state.success.foreground,
        label: pullRequest.number ? t('usage.board.work.prOpened', { number: `#${pullRequest.number}` }) : t('usage.board.work.funnelWitnessed') } } : {}),
    merged: { atMs: story.mergedAtMs, label: t('usage.board.work.funnelMerged'), color: theme.colors.accent.purple },
    ticks: mergeTicks(story.startMs, story.endMs, props.query.timeZoneOffsetMinutes ?? 0),
  };
  return <View style={styles.section} testID={`${props.testID}.sessionToMerge`}>
    <UsageWorkSectionTitle caption={usageWorkPullRequestTitle(pullRequest)}>{t('usage.board.work.sessionToMerge')}</UsageWorkSectionTitle>
    <UsageSessionToMerge theme={host.theme} paint={host.paint} model={model} testID={`${props.testID}.sessionToMergeChart`}
      label={`${t('usage.board.work.sessionToMerge')} · ${usageWorkPullRequestTitle(pullRequest)}`}
      labels={{
        costSoFar: t('usage.board.work.costSoFar'), sessionsByAgent: t('usage.board.work.sessionsByAgent'),
        facts: [t('usage.board.work.sessionCount', { count: row.sessions.length }), t('usage.board.work.commitCount', { count: story.commits }),
          t('usage.board.work.timeToMerge', { duration: formatUsageElapsedLong(story.elapsedMs) })].join(' · '),
        sessionColumn: t('usage.board.work.funnelSessions'), agentColumn: t('usage.board.charts.agentColumn'),
        amountColumn: t(props.query.metric === 'cost' ? 'usage.cost' : 'usage.tokens'), values: usageChartValuesLabels(),
      }} />
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.space.s10, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default, minWidth: 0 },
}));

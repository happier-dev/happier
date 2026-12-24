import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  CompositionStrip,
  HappierDataRows,
  HappierDataTable,
  UsageDailyChart,
  UsagePeriodSummaryBody,
  type HappierDataColumn,
  type UsageSummaryMetric,
} from '@happier-dev/plugin-ui/presentation';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';
import type { TeamSharedUsageMemberV1, TeamSharedUsageV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useUsageAgentSeriesColor, usageOtherColor, usageSeriesColor } from '@/components/settings/usage/usageAccent';
import { usageCostKindPhrase } from '@/components/settings/usage/usageCostPresentation';
import {
  usageAxisTicks,
  usageDailyBarGeometry,
  usageSeriesGapLabel,
  usageSeriesValueFormatters,
  useUsageSeriesLens,
  useUsageSeriesMotion,
} from '@/components/settings/usage/usageSeriesPresentation';
import { usagePartialHistoryLabel } from '@/components/settings/usage/widgets/usageBodyKit';
import { useUsageDailyChartShape } from '@/components/settings/usage/widgets/UsageDailyWidget';
import { useUsageChartDetails } from '@/components/settings/usage/widgets/usageMountedControls';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { usageAgentTitle } from '@/sync/domains/usage/usageLabels';
import type { TeamSharedUsageRead } from '@/sync/ops/teams/teamUsageSharingOperations';
import { t } from '@/text';
import { formatTokenCount } from '@/utils/format/usageNumbers';
import { useDeviceType } from '@/utils/platform/responsive';

import { teamRoleLabel } from '../teamLabels';
import {
  formatTeamSharedUsageAmount,
  isSharingMember,
  orderTeamSharedUsageMembers,
  readTeamSharedUsageFigure,
  teamSharedUsageAgentMix,
  teamSharedUsageSeries,
  teamUsageSharingLabel,
  UNKNOWN_VALUE,
  type TeamSharedUsageMetric,
} from './teamSharedUsageModel';

const AVATAR = 22;
const LEGEND_AVATAR = 14;
/** A number still being read. */
const PENDING_VALUE = '…';
const NO_IDS: readonly string[] = [];

export type TeamUsagePeople = Readonly<{ roster: readonly TeamMembershipV1[]; viewerAccountId: string }>;

/** How the Team's usage names a person: the roster's name and picture, the same in the table, the chart and the mix. */
function useTeamPeople({ roster, viewerAccountId }: TeamUsagePeople) {
  return React.useMemo(() => {
    const memberships = new Map(roster.map((membership) => [membership.accountId, membership]));
    const person = (accountId: string) => {
      const membership = memberships.get(accountId);
      return { membership, display: resolveAccountDisplayName({ profile: membership?.account ?? null, accountId, viewerAccountId }) };
    };
    return {
      name: (accountId: string) => person(accountId).display.name,
      role: (accountId: string) => {
        const role = person(accountId).membership?.role;
        return role === 'owner' || role === 'admin' ? teamRoleLabel(role) : null;
      },
      avatar: (accountId: string, size: number) => {
        const { membership, display } = person(accountId);
        return <Avatar id={accountId} size={size} imageUrl={membership?.account.avatarUrl} monogram={display.named ? display.name : null} />;
      },
    };
  }, [roster, viewerAccountId]);
}

/** A member's amount as a row says it: "At least $12.40", "$12.40 · Partial history", or a dash when it is not known. */
function memberAmount(usage: TeamSharedUsageV1 | null, metric: TeamSharedUsageMetric): string {
  if (!usage) return UNKNOWN_VALUE;
  const { value, bound, currency } = readTeamSharedUsageFigure([usage], metric);
  const amount = formatTeamSharedUsageAmount(value, metric, currency);
  if (value === null || bound === 'exact') return amount;
  return bound === 'at_least' ? `${t('usage.board.page.atLeast')} ${amount}` : `${amount} · ${usagePartialHistoryLabel()}`;
}

/**
 * The members and what each one shares (lab `d2team` A and P). A person who shares nothing is a row that says so, never
 * a 0. A phone draws each member as a row: the shown amount at its end, what they share beneath the name. While the first
 * read runs (`members: null`) the roster's names already stand and only the numbers wait.
 */
export function TeamSharedUsageMembers(props: TeamUsagePeople & Readonly<{
  members: readonly TeamSharedUsageMemberV1[] | null;
  metric: TeamSharedUsageMetric;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const people = useTeamPeople(props);
  const phone = useDeviceType() === 'phone';
  const { members, metric } = props;
  const rows = React.useMemo(() => orderTeamSharedUsageMembers(members ?? [], metric), [members, metric]);
  const columns: readonly HappierDataColumn[] = phone
    ? [{ label: t('teams.usage.member') }, { label: '' }, { label: metric === 'cost' ? t('usage.cost') : t('usage.tokens'), trailing: true }]
    : [{ label: t('teams.usage.member') }, { label: t('teams.usage.shared.shares'), priority: 'secondary' },
      { label: t('usage.cost'), trailing: true }, { label: t('usage.tokens'), priority: metric === 'tokens' ? 'primary' : 'secondary' }];
  const waiting = members ? NO_IDS : props.roster.filter((membership) => membership.status === 'active').map((membership) => membership.accountId);
  const ids = members ? rows.map((member) => member.accountId) : waiting;
  const Rows = phone ? HappierDataRows : HappierDataTable;
  const list = (
    <Rows
      theme={pluginTheme}
      label={t('teams.tabs.members')}
      columns={columns}
      rowIds={ids}
      rows={!members ? waiting.map((accountId) => [people.name(accountId), ...columns.slice(1).map(() => PENDING_VALUE)]) : rows.map(({ accountId, sharing, usage }) => phone
        ? [people.name(accountId), teamUsageSharingLabel(sharing), memberAmount(usage, metric)]
        : [people.name(accountId), teamUsageSharingLabel(sharing), memberAmount(usage, 'cost'), memberAmount(usage, 'tokens')])}
      rowLeads={ids.map((accountId) => people.avatar(accountId, AVATAR))}
      rowTrails={ids.map((accountId) => {
        const role = people.role(accountId);
        return role ? <Text variant="meta" style={styles.quiet}>{role}</Text> : undefined;
      })}
      {...(members ? {} : { pendingRows: 4 })}
    />
  );
  return (
    <View testID="team-shared-usage-members" accessibilityState={{ busy: !members }}>
      {/* A table insets its own rows from the section's edge; plain rows stand in a content row, as the Agents below do. */}
      {phone ? <SectionContentRow>{list}</SectionContentRow> : list}
    </View>
  );
}

/** Which Agents each sharing member used: one bar per person in the Agents' own colours, under one legend. */
export function TeamSharedUsageAgentMix(props: TeamUsagePeople & Readonly<{
  members: readonly TeamSharedUsageMemberV1[];
  metric: TeamSharedUsageMetric;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const people = useTeamPeople(props);
  const { members, metric } = props;
  const { rows, agents } = React.useMemo(() => {
    const mixes = orderTeamSharedUsageMembers(members, metric).filter(isSharingMember)
      .map((member) => ({ accountId: member.accountId, usage: member.usage, figure: readTeamSharedUsageFigure([member.usage], metric),
        ...teamSharedUsageAgentMix(member.usage, metric) }));
    const totals = new Map<string, { label: string; value: number }>();
    for (const part of mixes.flatMap((mix) => mix.parts)) {
      totals.set(part.agentId, { label: usageAgentTitle(part.agentId, part.label), value: (totals.get(part.agentId)?.value ?? 0) + part.value });
    }
    return { rows: mixes, agents: [...totals].map(([agentId, total]) => ({ agentId, ...total })).sort((left, right) => right.value - left.value) };
  }, [members, metric]);
  const population = React.useMemo(() => agents.map((agent) => ({ agentId: agent.agentId, weight: agent.value })), [agents]);
  const color = useUsageAgentSeriesColor(theme, population);
  return (
    <View style={styles.mix} testID="team-shared-usage-agents">
      {rows.map(({ accountId, usage, figure, parts, unknown }) => {
        const total = parts.reduce((sum, part) => sum + part.value, 0);
        // An Agent whose amount is unknown is named beside the bar, which would otherwise look complete.
        const missing = unknown.length > 0 ? `${unknown.map((agent) => usageAgentTitle(agent.agentId, agent.label)).join(', ')}: ${t('common.unavailable')}` : null;
        const note = missing ?? (total > 0 ? null : figure.value === null ? t('common.unavailable')
          : usage.totals.eventCount === 0 && figure.bound === 'exact' ? t('teams.usage.shared.nothingUsed') : memberAmount(usage, metric));
        const spoken = parts.map((part) => `${usageAgentTitle(part.agentId, part.label)} ${formatTeamSharedUsageAmount(part.value, metric, figure.currency)}`);
        return (
          <View key={accountId} style={styles.mixRow} accessible accessibilityLabel={[people.name(accountId), ...spoken, ...(note ? [note] : [])].join(', ')}>
            {people.avatar(accountId, AVATAR)}
            <Text style={styles.mixName} numberOfLines={1}>{people.name(accountId)}</Text>
            <View style={styles.mixBar}>
              {total > 0 ? (
                <CompositionStrip theme={pluginTheme} variant="bar" label={people.name(accountId)} total={total}
                  segments={parts.map((part) => ({ id: part.agentId, label: usageAgentTitle(part.agentId, part.label), value: part.value, color: color(part.agentId) }))} />
              ) : null}
              {note ? <Text variant="meta" style={styles.quiet}>{note}</Text> : null}
            </View>
          </View>
        );
      })}
      {agents.length > 0 ? (
        <CompositionStrip theme={pluginTheme} variant="legend" label={t('teams.usage.shared.agentsTitle')} appearance={{ legend: 'compact' }}
          total={agents.reduce((sum, agent) => sum + agent.value, 0)}
          segments={agents.map((agent) => ({ id: agent.agentId, label: agent.label, value: agent.value, color: color(agent.agentId) }))} />
      ) : null}
    </View>
  );
}

/** The Team's total and its days, one part per member who shares. */
function TeamSharedUsageTotal(props: TeamUsagePeople & Readonly<{ read: TeamSharedUsageRead; metric: TeamSharedUsageMetric }>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const people = useTeamPeople(props);
  const { read: { members, range }, metric } = props;
  const usages = React.useMemo(() => members.filter(isSharingMember).map((member) => member.usage), [members]);
  const figures = React.useMemo(() => ({ cost: readTeamSharedUsageFigure(usages, 'cost'), tokens: readTeamSharedUsageFigure(usages, 'tokens') }), [usages]);
  const { valueFormatter: format, formattedReadings } = usageSeriesValueFormatters(metric, figures.cost.currency);
  const series = React.useMemo(() => teamSharedUsageSeries({ members, range, metric, name: people.name,
    color: (index) => usageSeriesColor(theme, index), otherColor: usageOtherColor(theme) }), [members, range, metric, people, theme]);
  const leads = React.useMemo(() => Object.fromEntries(series.filter((entry) => !entry.foldedMembers)
    .map((entry): [string, React.ReactNode] => [entry.id, people.avatar(entry.id, LEGEND_AVATAR)])), [series, people]);
  const days = series[0]?.points ?? [];
  const title = metric === 'cost' ? t('teams.usage.shared.costByMember') : t('teams.usage.shared.tokensByMember');
  const shape = useUsageDailyChartShape();
  const motion = useUsageSeriesMotion(days.length, 'bucket');
  const details = useUsageChartDetails(title, days.length > 0);
  const gapLabel = usageSeriesGapLabel(metric);
  const lens = useUsageSeriesLens({ gapLabel, series, format, accentColor: theme.colors.text.primary, testID: 'team-shared-usage-days.lens' });
  const metricOf = (id: TeamSharedUsageMetric): UsageSummaryMetric => {
    const figure = figures[id];
    return {
      id,
      label: id === 'cost' ? t('usage.cost') : t('usage.tokens'),
      value: figure.value ?? UNKNOWN_VALUE,
      valueFormatter: id === 'cost' ? (value) => formatTeamSharedUsageAmount(value, 'cost', figure.currency) : formatTokenCount,
      ...(figure.value !== null && figure.bound === 'at_least' ? { qualifier: t('usage.board.page.atLeast') } : {}),
      caption: [id === 'cost' && figure.costKind ? usageCostKindPhrase(figure.costKind) : null,
        figure.value !== null && figure.bound === 'partial' ? usagePartialHistoryLabel() : null].filter(Boolean).join(' · ') || undefined,
    };
  };
  const other = metric === 'cost' ? 'tokens' : 'cost';
  return (
    <>
      <SectionContentRow>
        <UsagePeriodSummaryBody
          testID="team-shared-usage"
          theme={pluginTheme}
          spacing={{ body: theme.space.s20, statColumns: theme.space.s24, statRows: theme.space.s16 }}
          hero={metricOf(metric)}
          subline={t('teams.usage.shared.shareCount', { shared: usages.length, total: members.length })}
          stats={[metricOf(other)]}
        />
      </SectionContentRow>
      <SectionContentRow>
        <UsageDailyChart theme={pluginTheme} gap={theme.space.s10} testID="team-shared-usage-days" chart={{
          ...details,
          ...motion,
          ...lens,
          label: title,
          series,
          leads,
          size: 'full',
          viewportHeight: shape.plotPx,
          ...usageDailyBarGeometry(days.length),
          axisTicks: usageAxisTicks(days.map((day) => day.label ?? '')),
          ...(metric === 'cost' ? {} : { minimumMaximum: 1 }),
          showScaleValues: true,
          showPeakValue: shape.peak,
          // A member's colour means nothing without the name, so the legend stays for one person too.
          showLegend: true,
          gapLabel,
          unknownLabel: t('common.unavailable'),
          showReadout: false,
          valuesLabel: t('usage.showAll'),
          valuesCoordinateLabel: t('usage.board.charts.dayColumn'),
          valuesCollapseLabel: t('usage.showLess'),
          valueFormatter: format,
          formattedReadings,
        }} />
      </SectionContentRow>
    </>
  );
}

/** What the Team used, as far as its members share it: total and days, members, Agents (lab `d2team` A). */
export function TeamSharedUsageView(props: TeamUsagePeople & Readonly<{
  read: TeamSharedUsageRead;
  metric: TeamSharedUsageMetric;
  /** These numbers are another period's, kept until the chosen one arrives. */
  replacing?: boolean;
}>) {
  const { read, metric, replacing = false, ...people } = props;
  return (
    <View style={replacing ? styles.replacing : undefined} accessibilityState={{ busy: replacing }} testID="team-shared-usage-view">
      <ItemGroup testID="team-shared-usage-total" title={t('teams.usage.shared.totalTitle')} description={t('teams.usage.shared.totalDescription')}
        action={replacing ? <Text variant="meta" style={styles.quiet} testID="team-shared-usage-refreshing">{t('widgetDefinition.refreshing')}</Text> : undefined}>
        <TeamSharedUsageTotal {...people} read={read} metric={metric} />
      </ItemGroup>
      <ItemGroup testID="team-shared-usage-members-section" title={t('teams.tabs.members')} description={t('teams.usage.shared.membersDescription')}>
        <TeamSharedUsageMembers {...people} members={read.members} metric={metric} />
      </ItemGroup>
      <ItemGroup title={t('teams.usage.shared.agentsTitle')}>
        <SectionContentRow>
          <TeamSharedUsageAgentMix {...people} members={read.members} metric={metric} />
        </SectionContentRow>
      </ItemGroup>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // As the Usage widgets dim the facts being replaced.
  replacing: { opacity: 0.55 },
  quiet: { color: theme.colors.text.secondary },
  mix: { gap: theme.space.s12 },
  mixRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
  mixName: { width: 120, flexShrink: 1, color: theme.colors.text.primary },
  mixBar: { flex: 1, minWidth: 0, gap: theme.space.s4 },
}));

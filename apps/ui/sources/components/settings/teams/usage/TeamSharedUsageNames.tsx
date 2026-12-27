import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierDataRows, HappierDataTable, type HappierDataColumn } from '@happier-dev/plugin-ui/presentation';
import { TEAM_USAGE_NAME_LISTS_V1, type TeamUsageSessionTitlesV1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import type { TeamSharedUsageMemberV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { leadingUsageRows, usagePartialHistoryLabel, UsageShowAllRows } from '@/components/settings/usage/widgets/usageBodyKit';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { TeamSharedUsageNameList, TeamSharedUsageNames } from '@/sync/ops/teams/teamUsageNames';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { administratorList } from '../collection/teamsCreateGuidanceText';
import {
  formatTeamSharedUsageAmount,
  readTeamSharedUsageRowFigure,
  teamSharedUsageProjectRows,
  teamSharedUsageSessionRows,
  type TeamSharedUsageMetric,
  type TeamSharedUsageNamedRow,
  type TeamSharedUsageFigure,
} from './teamSharedUsageModel';
import { useTeamPeople, type TeamUsagePeople } from './teamUsagePeople';

/** A year can hold thousands of Sessions; each press shows this many more. */
const ROWS_PER_PRESS = 100;

export function formatBoundedTeamSharedUsageAmount({ value, bound, currency }: TeamSharedUsageFigure, metric: TeamSharedUsageMetric): string {
  const amount = formatTeamSharedUsageAmount(value, metric, currency);
  if (value === null || bound === 'exact') return amount;
  return bound === 'at_least' ? `${t('usage.board.page.atLeast')} ${amount}` : `${amount} · ${usagePartialHistoryLabel()}`;
}

function rowAmount(row: TeamSharedUsageNamedRow, metric: TeamSharedUsageMetric): string {
  return formatBoundedTeamSharedUsageAmount(readTeamSharedUsageRowFigure(row, metric), metric);
}

function rowTitle(row: TeamSharedUsageNamedRow, untitled: string): string {
  switch (row.kind) {
    case 'named': return row.name ?? untitled;
    case 'waiting': return t('teams.usage.shared.namesWaiting');
    case 'unreadable': return t('teams.usage.shared.namesUnreadable');
    case 'without_project': return t('teams.usage.shared.withoutProject');
    case 'totals_only': return t('teams.usage.shared.totalsOnly', { count: row.accountIds.length });
    case 'usage_unknown': return t('usage.board.page.unattributed');
  }
}

/** Inside an opened member a line sits plainly under its list; in a section it is a row of that section. */
const NestedContext = React.createContext(false);
function Row(props: Readonly<{ children: React.ReactNode }>) {
  return React.useContext(NestedContext) ? <View>{props.children}</View> : <SectionContentRow>{props.children}</SectionContentRow>;
}

/** One list of names with their amounts: its largest rows first, then in words what has no name of its own. */
function TeamSharedUsageNamedList(props: TeamUsagePeople & Readonly<{
  testID: string;
  label: string;
  nameLabel: string;
  untitled: string;
  rows: readonly TeamSharedUsageNamedRow[];
  metric: TeamSharedUsageMetric;
  /** What each row says between its name and its amounts. */
  facts: readonly Readonly<{ label: string; value: (row: TeamSharedUsageNamedRow) => string }>[];
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const people = useTeamPeople(props);
  const phone = useDeviceType() === 'phone';
  const { rows, metric, facts, testID } = props;
  const [shown, setShown] = React.useState(0);
  const named = rows.filter((row) => row.kind === 'named');
  const lead = leadingUsageRows(named, shown > 0);
  const drawn = [...(shown > 0 ? lead.rows.slice(0, shown) : lead.rows), ...rows.filter((row) => row.kind !== 'named')];
  const waiting = [...new Set(rows.flatMap((row) => row.kind === 'waiting' ? row.accountIds : []))];
  const columns: readonly HappierDataColumn[] = [
    { label: props.nameLabel },
    ...facts.map(({ label }) => ({ label, priority: 'secondary' as const })),
    ...(phone ? [{ label: metric === 'cost' ? t('usage.cost') : t('usage.tokens'), trailing: true }]
      : [{ label: t('usage.cost'), trailing: true }, { label: t('usage.tokens'), trailing: true, priority: metric === 'tokens' ? 'primary' as const : 'secondary' as const }]),
  ];
  const Rows = phone ? HappierDataRows : HappierDataTable;
  const list = (
    <Rows theme={pluginTheme} testID={testID} label={props.label} columns={columns} rowIds={drawn.map((row) => row.id)}
      rows={drawn.map((row) => [rowTitle(row, props.untitled), ...facts.map(({ value }) => value(row)),
        ...(phone ? [rowAmount(row, metric)] : [rowAmount(row, 'cost'), rowAmount(row, 'tokens')])])} />
  );
  return (
    <>
      {phone ? <Row>{list}</Row> : list}
      {lead.hidden > 0 || shown > 0 ? (
        <Row>
          <UsageShowAllRows testID={`${testID}-more`} label={props.label} total={named.length} hidden={lead.hidden} expanded={shown > 0}
            onToggle={() => setShown((current) => current > 0 ? 0 : ROWS_PER_PRESS)} />
        </Row>
      ) : null}
      {shown > 0 && shown < named.length ? (
        <SectionButtonRow>
          <RoundButton testID={`${testID}-next`} size="small" display="inverted" title={t('common.loadMore')}
            onPress={() => setShown((current) => current + ROWS_PER_PRESS)} />
        </SectionButtonRow>
      ) : null}
      {waiting.length > 0 ? (
        <Row>
          <Text variant="meta" style={styles.quiet} testID={`${testID}-waiting`}>
            {t('teams.usage.shared.namesWaitingNote', { names: administratorList(waiting.map(people.name)) })}
          </Text>
        </Row>
      ) : null}
      {rows.some((row) => row.kind === 'unreadable') ? (
        <Row>
          <Text variant="meta" style={styles.quiet} testID={`${testID}-unreadable`}>{t('teams.usage.shared.namesUnreadableNote')}</Text>
        </Row>
      ) : null}
    </>
  );
}

/** Names that are on their way, or could not be read; the amounts above stay. */
export function TeamSharedUsageNamesPending(props: Readonly<{ testID: string; label: string; onRetry?: () => void }>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  return (
    <Row>
      {props.onRetry ? (
        <SurfaceStateCard testID={`${props.testID}-failed`} kind="error" size="line" title={t('teams.usage.shared.namesFailed')}
          action={{ label: t('common.retry'), onPress: props.onRetry }} />
      ) : <HappierDataRows theme={pluginTheme} testID={`${props.testID}-loading`} label={props.label} columns={[{ label: props.label }]} rows={[]} pendingRows={3} />}
    </Row>
  );
}

/** What the shared usage went to, by Project; several members' work in one repository is one line. */
export function TeamSharedUsageProjects(props: TeamUsagePeople & Readonly<{
  members: readonly TeamSharedUsageMemberV1[];
  names: TeamSharedUsageNames;
  metric: TeamSharedUsageMetric;
  testID: string;
}>) {
  const { members, names, metric, testID, ...viewer } = props;
  const people = useTeamPeople(viewer);
  const rows = React.useMemo(() => teamSharedUsageProjectRows(members, names, metric), [members, names, metric]);
  if (rows.length === 0) return <TeamSharedUsageNothing />;
  return (
    <TeamSharedUsageNamedList {...viewer} testID={testID} label={t('teams.usage.shared.projects')} nameLabel={t('usage.board.work.projectColumn')}
      untitled={t('usage.board.work.unknownProject')} rows={rows} metric={metric}
      facts={[
        { label: t('teams.usage.shared.repository'), value: (row) => row.repository?.repository ?? '' },
        ...(members.length > 1 ? [{ label: t('teams.tabs.members'), value: (row: TeamSharedUsageNamedRow) => administratorList(row.accountIds.map(people.name)) }] : []),
      ]} />
  );
}

/** The Sessions of the one member who shares their titles. */
export function TeamSharedUsageSessions(props: TeamUsagePeople & Readonly<{
  accountId: string;
  usage: NonNullable<TeamSharedUsageMemberV1['usage']>;
  titles: TeamSharedUsageNameList<TeamUsageSessionTitlesV1>;
  metric: TeamSharedUsageMetric;
  testID: string;
}>) {
  const { accountId, usage, titles, metric, testID, ...viewer } = props;
  const rows = React.useMemo(() => teamSharedUsageSessionRows(accountId, usage, titles, metric), [accountId, usage, titles, metric]);
  if (rows.length === 0) return <TeamSharedUsageNothing />;
  return (
    <TeamSharedUsageNamedList {...viewer} testID={testID} label={t('teams.usage.shared.sessionsTitle')} nameLabel={t('teams.usage.shared.sessionColumn')}
      untitled={t('session.untitled')} rows={rows} metric={metric} facts={[]} />
  );
}

function TeamSharedUsageNothing() {
  return <Row><Text variant="meta" style={styles.quiet}>{t('teams.usage.shared.nothingUsed')}</Text></Row>;
}

export const sharesSessionTitles = (member: TeamSharedUsageMemberV1) => TEAM_USAGE_NAME_LISTS_V1[member.sharing.level].includes('sessions');

/** An opened member: their Projects, and their Sessions when they share those too. */
export function TeamSharedUsageMemberDetail(props: TeamUsagePeople & Readonly<{
  member: TeamSharedUsageMemberV1;
  /** `null` while they are read. */
  names: TeamSharedUsageNames | null;
  /** The same member with their Sessions; `null` while they are read. */
  sessions: TeamSharedUsageMemberV1 | null;
  titles: TeamSharedUsageNames | null;
  metric: TeamSharedUsageMetric;
  onRetryNames?: () => void;
  onRetrySessions?: () => void;
}>) {
  const { member, names, sessions, titles, metric, onRetryNames, onRetrySessions, ...viewer } = props;
  const { accountId } = member;
  const sessionUsage = sessions?.usage;
  const list = titles?.[accountId]?.sessions;
  const id = `team-shared-usage-member-${accountId}`;
  return (
    <NestedContext.Provider value>
      <View style={styles.detail} testID={id}>
        <Text variant="meta" style={styles.quiet}>{t('teams.usage.shared.projects')}</Text>
        {names ? <TeamSharedUsageProjects {...viewer} testID={`${id}-projects`} members={[member]} names={names} metric={metric} />
          : <TeamSharedUsageNamesPending testID={`${id}-projects`} label={t('teams.usage.shared.projects')} {...(onRetryNames ? { onRetry: onRetryNames } : {})} />}
        {sharesSessionTitles(member) ? (
          <>
            <Text variant="meta" style={styles.quiet}>{t('teams.usage.shared.sessionsTitle')}</Text>
            {sessionUsage && titles ? <TeamSharedUsageSessions {...viewer} testID={`${id}-sessions`} accountId={accountId} usage={sessionUsage} titles={list ?? 'waiting'} metric={metric} />
              : <TeamSharedUsageNamesPending testID={`${id}-sessions`} label={t('teams.usage.shared.sessionsTitle')} {...(onRetrySessions ? { onRetry: onRetrySessions } : {})} />}
          </>
        ) : null}
      </View>
    </NestedContext.Provider>
  );
}

const styles = StyleSheet.create((theme) => ({
  quiet: { color: theme.colors.text.secondary },
  detail: { gap: theme.space.s8, paddingBottom: theme.space.s12 },
}));

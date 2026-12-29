import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { TEAM_USAGE_NAME_LISTS_V1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import { TEAM_USAGE_SHARING_LEVELS_V1, type TeamSharedUsageMemberV1, type TeamUsageSharingLevelV1,
  type TeamUsageSharingV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { usageTokensCostMetricOptions } from '@/components/settings/usage/UsageFilterBar';
import { useHomeUsageQueryModel } from '@/components/settings/usage/useHomeUsageQueryModel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useTeamManagerNames } from '@/hooks/teams/useTeamManagerNames';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { serverAccountScopedTeamKey } from '@/sync/domains/teams/teamAddress';
import type { HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { previewOwnTeamUsageNames, type TeamSharedUsageNames } from '@/sync/ops/teams/teamUsageNames';
import { readTeamUsageSharing, readTeamUsageSharingLevels, resolveTeamSharedUsageRange, setTeamUsageSharing } from '@/sync/ops/teams/teamUsageSharingOperations';
import { t } from '@/text';

import { administratorList } from '../collection/teamsCreateGuidanceText';
import { useTeamPlanRead } from '../plan/useTeamPlanRead';
import { TeamSection } from '../TeamSection';
import { TeamReadFailureRows } from '../TeamReadFailureRows';
import { teamMutationFailureLabel } from '../teamMutationPresentation';
import { useTeamOverviewDestinations } from '../teamOverviewDestinations';
import type { TeamSectionAccountContext, TeamSectionContext } from '../teamSectionContext';
import { WITHOUT_PROJECT, type TeamSharedUsageMetric } from './teamSharedUsageModel';
import { TeamSharedUsageMemberDetail } from './TeamSharedUsageNames';
import { TeamSharedUsageAgentMix, TeamSharedUsageMembers } from './TeamSharedUsageView';
import { teamUsageBudgetMoney } from './teamUsageBudgetMoney';
import type { TeamUsagePeople } from './teamUsagePeople';

const NOTHING: TeamUsageSharingV1 = { level: 'none', includeOutside: false };
const WITHDRAWAL_LEVELS = ['none'] as const;
const LEVELS_WITHOUT_NAMES = TEAM_USAGE_SHARING_LEVELS_V1.filter((level) => TEAM_USAGE_NAME_LISTS_V1[level].length === 0);
const sameChoice = (left: TeamUsageSharingV1, right: TeamUsageSharingV1) => left.level === right.level && left.includeOutside === right.includeOutside;

function levelOption(level: TeamUsageSharingLevelV1): Readonly<{ id: TeamUsageSharingLevelV1; title: string; description: string }> {
  switch (level) {
    case 'none': return { id: level, title: t('teams.usage.shared.nothing'), description: t('teams.usage.shared.nothingDescription') };
    case 'totals': return { id: level, title: t('teams.usage.shared.totals'), description: t('teams.usage.shared.totalsDescription') };
    case 'projects': return { id: level, title: t('teams.usage.shared.projects'), description: t('teams.usage.shared.projectsLevelDescription') };
    case 'sessions': return { id: level, title: t('teams.usage.shared.sessions'), description: t('teams.usage.shared.sessionsLevelDescription') };
  }
}

function TeamUsageSharingWithTeam({ context }: Readonly<{ context: TeamSectionContext }>) {
  const managers = useTeamManagerNames(context, true);
  // Where the Home has plans, the Team's plan shows each member's use of it whatever they choose here.
  const { plansState } = useTeamOverviewDestinations(context.address.serverId, context.team);
  return <TeamUsageSharingBody context={context} details={{ context, managers, plansEnabled: plansState === 'enabled' }} />;
}

export function renderTeamUsageSharingWithdrawal(context: TeamSectionAccountContext, unavailable: React.ReactNode) {
  return <TeamUsageSharingBody context={context} unavailable={unavailable} />;
}

/**
 * "What you share" (lab `d2team` C): the one place a person decides what this Team's owners and admins see of their
 * usage. Nothing is shared until they save it, and the row below shows beforehand exactly what those people would see.
 */
function TeamUsageSharingBody(props: Readonly<{
  context: TeamSectionAccountContext;
  details?: Readonly<{ context: TeamSectionContext; managers: readonly string[]; plansEnabled: boolean }>;
  unavailable?: React.ReactNode;
}>) {
  const { context, details } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const sharing = useTeamPlanRead(context, readTeamUsageSharing);
  // A Home that already holds a choice with names knows them all; any other is asked, so an older one offers less.
  const [knowsNames, setKnowsNames] = React.useState(false);
  const holdsNames = sharing.value !== null && TEAM_USAGE_NAME_LISTS_V1[sharing.value.level].length > 0;
  React.useEffect(() => { if (holdsNames) setKnowsNames(true); }, [holdsNames]);
  const offered = useTeamPlanRead(context, readTeamUsageSharingLevels, details !== undefined && sharing.value !== null && !holdsNames && !knowsNames);
  const levels = !details ? WITHDRAWAL_LEVELS
    : holdsNames || knowsNames ? TEAM_USAGE_SHARING_LEVELS_V1
      : offered.value ?? (offered.failure ? LEVELS_WITHOUT_NAMES : null);
  const [draft, setDraft] = React.useState<TeamUsageSharingV1 | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<HomeDomainFailure<string> | null>(null);

  const failed = [sharing, offered].find((read) => !read.value && read.failure);
  const readFailure = failed?.failure
    ? <TeamReadFailureRows testID="team-usage-sharing-load" failure={failed.failure} onRetry={failed.reload} address={context.address} serverId={context.address.serverId} />
    : null;
  if (!details && sharing.value?.level === 'none') return props.unavailable;
  if (!sharing.value || !levels) {
    if (!details) {
      return sharing.failure?.retryable ? <>{props.unavailable}{readFailure}</> : props.unavailable;
    }
    return (
      <ItemGroup title={t('teams.usage.shared.choiceTitle')}>
        {readFailure ?? <ItemLoadStateRows testID="team-usage-sharing-load" rows={2} state={{ kind: 'loading' }} />}
      </ItemGroup>
    );
  }
  const saved = sharing.value;
  const choice = draft ?? saved;
  const changed = !sameChoice(choice, saved);
  const choose = (next: TeamUsageSharingV1) => { setDraft(next); setError(null); };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const outcome = await setTeamUsageSharing({ scope: context.scope, address: context.address, ...choice });
      if (outcome.kind === 'succeeded') {
        // The answer to a choice says nothing about the budget, which stays.
        sharing.accept({ ...saved, ...outcome.value });
        setDraft(null);
      } else setError(outcome.failure);
    } catch (cause) {
      if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
      else setError({ kind: 'unknown', code: null, retryable: false });
    } finally {
      setSaving(false);
    }
  };
  const visibleTo = details && details.managers.length > 0
    ? t('teams.usage.shared.visibleToNamed', { names: administratorList(details.managers) })
    : t('teams.usage.shared.visibleTo');
  const controlsDisabled = saving || (!details && context.approvalPending);
  const errorMessage = error ? teamMutationFailureLabel(error) : null;
  return (
    <>
      {details ? null : props.unavailable}
      <ItemGroup
        title={t('teams.usage.shared.choiceTitle')}
        description={details ? `${visibleTo} ${t('teams.usage.shared.neverShared')}` : undefined}
        action={changed ? (
          <SectionButtonRow>
            <RoundButton testID="team-usage-sharing-cancel" size="small" display="inverted" title={t('common.cancel')}
              disabled={saving} onPress={() => { setDraft(null); setError(null); }} />
            <RoundButton testID="team-usage-sharing-save" size="small" title={t('common.save')} loading={saving}
              disabled={controlsDisabled} onPress={() => void save()} />
          </SectionButtonRow>
        ) : undefined}
      >
        <SectionContentRow>
          <HappierRadioChoiceList<TeamUsageSharingLevelV1>
            theme={pluginTheme}
            accessibilityLabel={t('teams.usage.shared.choiceTitle')}
            testIDPrefix="team-usage-sharing-level"
            disabled={controlsDisabled}
            value={choice.level}
            // Nothing means nothing: a later Totals starts without the wider choice.
            onChange={(level) => choose(level === 'none' ? NOTHING : { ...choice, level })}
            options={levels.map(levelOption)}
          />
        </SectionContentRow>
        {readFailure}
        {details && choice.level !== 'none' ? (
          <Item
            testID="team-usage-sharing-outside"
            title={t('teams.usage.shared.outsideTitle')}
            subtitle={t('teams.usage.shared.outsideDescription')}
            accessibilityRole="checkbox"
            accessibilityChecked={choice.includeOutside}
            disabled={saving}
            onPress={() => choose({ ...choice, includeOutside: !choice.includeOutside })}
            rightElement={<Switch testID="team-usage-sharing-outside-switch" value={choice.includeOutside} disabled={saving}
              onValueChange={(includeOutside) => choose({ ...choice, includeOutside })} />}
            showChevron={false}
          />
        ) : null}
      </ItemGroup>
      {errorMessage ? <SectionButtonRow footnote={errorMessage} footnoteTone="danger" footnoteTestID="team-usage-sharing-error">{null}</SectionButtonRow> : null}
      {details ? <TeamUsageSharingPreview context={details.context} choice={choice} /> : null}
      {details && saved.monthlyBudgetUsd !== undefined ? (
        <ItemGroup>
          <Item testID="team-usage-sharing-budget" title={t('teams.usage.budget.ownTitle')} subtitle={t('teams.usage.budget.ownDescription')}
            detail={t('teams.usage.budget.perMonth', { amount: teamUsageBudgetMoney(saved.monthlyBudgetUsd) })} mode="info" showChevron={false} />
        </ItemGroup>
      ) : null}
      {details ? <ItemGroup surface="none">
        {TEAM_USAGE_NAME_LISTS_V1[choice.level].length > 0 ? (
          <Text variant="meta" style={styles.foot} testID="team-usage-sharing-names">{t('teams.usage.shared.namesRemoved')}</Text>
        ) : null}
        <Text variant="meta" style={styles.foot} testID="team-usage-sharing-membership">{t('teams.usage.shared.membership')}</Text>
        {details.plansEnabled ? (
          <Text variant="meta" style={styles.foot} testID="team-usage-sharing-plan-notice">{t('teams.usage.memberNotice')}</Text>
        ) : null}
      </ItemGroup> : null}
    </>
  );
}

/**
 * The person's own row, drawn by the page the owners and admins read, for the choice made above. Nothing needs no
 * numbers, so only a choice that shares some asks for them.
 */
function TeamUsageSharingPreview(props: Readonly<{ context: TeamSectionContext; choice: TeamUsageSharingV1 }>) {
  const { context, choice } = props;
  const roster = useTeamMembersRoster({ scope: context.scope, address: context.address, filter: 'all', enabled: context.team.capabilities.viewRoster });
  const viewerAccountId = context.scope.accountId;
  // The preview is the person's own row, so nobody else's name stands in for it while it is read.
  const people = { roster: roster.rows.filter((membership) => membership.accountId === viewerAccountId), viewerAccountId };
  if (choice.level !== 'none') return <TeamUsageSharingAmounts context={context} choice={choice} people={people} />;
  return (
    <TeamUsageSharingPreviewSection>
      <TeamSharedUsageMembers {...people} members={[{ accountId: viewerAccountId, sharing: choice, usage: null }]} metric="cost" />
    </TeamUsageSharingPreviewSection>
  );
}

function TeamUsageSharingPreviewSection(props: Readonly<{ action?: React.ReactNode; children: React.ReactNode }>) {
  return (
    <ItemGroup testID="team-usage-sharing-preview" title={t('teams.usage.shared.previewTitle')} description={t('teams.usage.shared.previewDescription')} action={props.action}>
      {props.children}
    </ItemGroup>
  );
}

function TeamUsageSharingAmounts(props: Readonly<{
  context: TeamSectionContext;
  choice: TeamUsageSharingV1;
  people: TeamUsagePeople;
}>) {
  const { context, choice, people } = props;
  const { viewerAccountId } = people;
  const [metric, setMetric] = React.useState<TeamSharedUsageMetric>('cost');
  const [range] = React.useState(() => resolveTeamSharedUsageRange('30days'));
  const lists = TEAM_USAGE_NAME_LISTS_V1[choice.level];
  const withProjects = lists.includes('projects');
  const withSessions = lists.includes('sessions');
  const query = React.useMemo(() => normalizeUsageQuery({
    // The same finished UTC days as the Team is asked for.
    period: { startMs: range.startMs, endMs: range.endMs },
    granularity: range.granularity,
    timeZoneOffsetMinutes: range.timeZoneOffsetMinutes,
    breakdown: ['agent', ...(withProjects ? ['project' as const] : []), ...(withSessions ? ['session' as const] : [])],
    // Sharing folds every row. The preview must include the same rows.
    topLimit: Number.MAX_SAFE_INTEGER,
    // The Home leaves out what was not proven to run in Happier, exactly as this filter does.
    ...(choice.includeOutside ? {} : { execution: 'happier' }),
    // The Home's own prices, as the owners and admins get them, whatever this person set for themselves.
    includePriceCatalog: false,
    includeComparison: false,
    includeQuotaHistory: false,
    includeQuota: false,
    includeSessionEvidence: false,
    includeTranscriptEvidence: false,
    includeWorkEvidence: false,
  }), [choice.includeOutside, range, withProjects, withSessions]);
  const own = useHomeUsageQueryModel({ serverId: context.scope.serverId, accountId: viewerAccountId, query, instanceId: 'team-usage-sharing' });
  const accounting = own.slice?.accounting;
  const member = React.useMemo((): TeamSharedUsageMemberV1 | null => accounting?.coverage ? { accountId: viewerAccountId, sharing: choice, usage: {
      totals: accounting.totals, days: accounting.series ?? [], agents: accounting.breakdowns?.agent ?? [], coverage: accounting.coverage,
      ...(withProjects ? { projects: accounting.breakdowns?.project ?? [] } : {}),
      ...(withSessions ? { sessions: accounting.breakdowns?.session ?? [] } : {}),
    } } : null, [accounting, choice, viewerAccountId, withProjects, withSessions]);
  const names = useOwnNames(context, member);
  const members = React.useMemo(() => member ? [member] : null, [member]);
  const failed = !member && (own.error || own.slice?.sources.some((source) => source.source === 'accounting' && source.status === 'error'));
  return (
    <TeamUsageSharingPreviewSection
      action={member ? (
        <SegmentedTabBar<TeamSharedUsageMetric> role="radiogroup" testIDPrefix="team-usage-sharing-preview.metric" tabs={usageTokensCostMetricOptions()}
          activeTabId={metric} onSelectTab={setMetric} segmentSizing="content" accessibilityLabel={t('usage.board.page.metricLabel')} />
      ) : undefined}>
      {failed ? (
        <SurfaceStateCard testID="team-usage-sharing-preview-failed" kind="error" size="line" title={t('usage.board.page.readFailedTitle')}
          action={{ label: t('common.retry'), onPress: () => void own.refresh() }} />
      ) : <TeamSharedUsageMembers {...people} members={members} metric={metric} />}
      {members ? (
        <SectionContentRow><TeamSharedUsageAgentMix {...people} members={members} metric={metric} /></SectionContentRow>
      ) : null}
      {member && withProjects ? (
        <SectionContentRow>
          <TeamSharedUsageMemberDetail {...people} member={member} sessions={member} metric={metric} names={names.value} titles={names.value}
            {...(names.failed ? { onRetryNames: names.retry, onRetrySessions: names.retry } : {})} />
        </SectionContentRow>
      ) : null}
    </TeamUsageSharingPreviewSection>
  );
}

/** The names the person would share, read from where their App writes them; nothing is sent to the Team by looking. */
function useOwnNames(context: TeamSectionContext, member: TeamSharedUsageMemberV1 | null) {
  const { serverId, accountId } = context.scope;
  const [attempt, setAttempt] = React.useState(0);
  const [read, setRead] = React.useState<Readonly<{ value: TeamSharedUsageNames | null; failed: boolean }>>({ value: null, failed: false });
  const wanted = React.useMemo(() => {
    const keys = (entries: readonly Readonly<{ key: string }>[] | undefined) => (entries ?? []).map((entry) => entry.key);
    return member?.usage?.projects ? { projectKeys: keys(member.usage.projects).filter((key) => key !== WITHOUT_PROJECT), sessionIds: keys(member.usage.sessions) } : null;
  }, [member]);
  React.useEffect(() => {
    if (!wanted) return;
    const demand = new AbortController();
    setRead((current) => current.failed ? { value: null, failed: false } : current);
    void previewOwnTeamUsageNames({ scope: { serverId, accountId }, ...wanted, signal: demand.signal }).then(
      (value) => { if (!demand.signal.aborted) setRead({ value, failed: false }); },
      () => { if (!demand.signal.aborted) setRead({ value: null, failed: true }); },
    );
    return () => demand.abort();
  }, [wanted, serverId, accountId, attempt]);
  return { ...read, retry: () => setAttempt((current) => current + 1) };
}

export const TeamUsageSharingScreen = React.memo(function TeamUsageSharingScreen(props: Readonly<{ serverId: string; teamId: string }>) {
  return (
    <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('teams.usage.shared.ownTitle')} description={t('teams.usage.shared.ownDescription')}
      renderNotFound={renderTeamUsageSharingWithdrawal}>
      {(context) => <TeamUsageSharingWithTeam key={serverAccountScopedTeamKey(context.scope, context.address)} context={context} />}
    </TeamSection>
  );
});

const styles = StyleSheet.create((theme) => ({
  foot: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16 },
}));

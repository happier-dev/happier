import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { TeamSharedUsageMemberV1, TeamUsageSharingV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';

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
import { readTeamUsageSharing, resolveTeamSharedUsageRange, setTeamUsageSharing } from '@/sync/ops/teams/teamUsageSharingOperations';
import { t } from '@/text';

import { administratorList } from '../collection/teamsCreateGuidanceText';
import { useTeamPlanRead } from '../plan/useTeamPlanRead';
import { TeamSection } from '../TeamSection';
import { TeamReadFailureRows } from '../TeamReadFailureRows';
import { teamMutationFailureLabel } from '../teamMutationPresentation';
import { useTeamOverviewDestinations } from '../teamOverviewDestinations';
import type { TeamSectionContext } from '../teamSectionContext';
import type { TeamSharedUsageMetric } from './teamSharedUsageModel';
import { TeamSharedUsageAgentMix, TeamSharedUsageMembers, type TeamUsagePeople } from './TeamSharedUsageView';

type OfferedLevel = 'none' | 'totals';
type Choice = Readonly<{ level: OfferedLevel; includeOutside: boolean }>;

const NOTHING: Choice = { level: 'none', includeOutside: false };
const offered = (sharing: TeamUsageSharingV1): Choice => sharing.level === 'none' ? NOTHING : { level: 'totals', includeOutside: sharing.includeOutside };
const sameChoice = (left: Choice, right: Choice) => left.level === right.level && left.includeOutside === right.includeOutside;

/**
 * "What you share" (lab `d2team` C): the one place a person decides what this Team's owners and admins see of their
 * usage. Nothing is shared until they save it, and the row below shows beforehand exactly what those people would see.
 */
function TeamUsageSharingBody(props: Readonly<{ context: TeamSectionContext }>) {
  const { context } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const sharing = useTeamPlanRead(context, readTeamUsageSharing);
  const managers = useTeamManagerNames(context, true);
  // Where the Home has plans, the Team's plan shows each member's use of it whatever they choose here.
  const { plansState } = useTeamOverviewDestinations(context.address.serverId, context.team);
  const [draft, setDraft] = React.useState<Choice | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<HomeDomainFailure<string> | null>(null);

  if (!sharing.value) {
    return (
      <ItemGroup title={t('teams.usage.shared.choiceTitle')}>
        {sharing.failure
          ? <TeamReadFailureRows testID="team-usage-sharing-load" failure={sharing.failure} onRetry={sharing.reload} address={context.address} serverId={context.address.serverId} />
          : <ItemLoadStateRows testID="team-usage-sharing-load" rows={2} state={{ kind: 'loading' }} />}
      </ItemGroup>
    );
  }
  const saved = offered(sharing.value);
  const choice = draft ?? saved;
  const changed = !sameChoice(choice, saved);
  const choose = (next: Choice) => { setDraft(next); setError(null); };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const outcome = await setTeamUsageSharing({ scope: context.scope, address: context.address, ...choice });
      if (outcome.kind === 'succeeded') {
        sharing.accept(outcome.value);
        setDraft(null);
      } else setError(outcome.failure);
    } catch (cause) {
      if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
      else setError({ kind: 'unknown', code: null, retryable: false });
    } finally {
      setSaving(false);
    }
  };
  const visibleTo = managers.length > 0
    ? t('teams.usage.shared.visibleToNamed', { names: administratorList(managers) })
    : t('teams.usage.shared.visibleTo');
  const errorMessage = error ? teamMutationFailureLabel(error) : null;
  return (
    <>
      <ItemGroup
        title={t('teams.usage.shared.choiceTitle')}
        description={`${visibleTo} ${t('teams.usage.shared.neverShared')}`}
        action={changed ? (
          <SectionButtonRow>
            <RoundButton testID="team-usage-sharing-cancel" size="small" display="inverted" title={t('common.cancel')}
              disabled={saving} onPress={() => { setDraft(null); setError(null); }} />
            <RoundButton testID="team-usage-sharing-save" size="small" title={t('common.save')} loading={saving}
              disabled={saving} onPress={() => void save()} />
          </SectionButtonRow>
        ) : undefined}
      >
        <SectionContentRow>
          <HappierRadioChoiceList<OfferedLevel>
            theme={pluginTheme}
            accessibilityLabel={t('teams.usage.shared.choiceTitle')}
            testIDPrefix="team-usage-sharing-level"
            disabled={saving}
            value={choice.level}
            // Nothing means nothing: a later Totals starts without the wider choice.
            onChange={(level) => choose(level === 'none' ? NOTHING : { ...choice, level })}
            options={[
              { id: 'none', title: t('teams.usage.shared.nothing'), description: t('teams.usage.shared.nothingDescription') },
              { id: 'totals', title: t('teams.usage.shared.totals'), description: t('teams.usage.shared.totalsDescription') },
            ]}
          />
        </SectionContentRow>
        {choice.level === 'totals' ? (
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
      <TeamUsageSharingPreview context={context} choice={choice} />
      <ItemGroup surface="none">
        <Text variant="meta" style={styles.foot} testID="team-usage-sharing-membership">{t('teams.usage.shared.membership')}</Text>
        {plansState === 'enabled' ? (
          <Text variant="meta" style={styles.foot} testID="team-usage-sharing-plan-notice">{t('teams.usage.memberNotice')}</Text>
        ) : null}
      </ItemGroup>
    </>
  );
}

/**
 * The person's own row, drawn by the page the owners and admins read, for the choice made above. Nothing needs no
 * numbers, so only a choice that shares some asks for them.
 */
function TeamUsageSharingPreview(props: Readonly<{ context: TeamSectionContext; choice: Choice }>) {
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
  choice: Choice;
  people: TeamUsagePeople;
}>) {
  const { context, choice, people } = props;
  const { viewerAccountId } = people;
  const [metric, setMetric] = React.useState<TeamSharedUsageMetric>('cost');
  const [range] = React.useState(() => resolveTeamSharedUsageRange('30days'));
  const query = React.useMemo(() => normalizeUsageQuery({
    // The same finished UTC days as the Team is asked for.
    period: { startMs: range.startMs, endMs: range.endMs },
    granularity: range.granularity,
    timeZoneOffsetMinutes: range.timeZoneOffsetMinutes,
    breakdown: ['agent'],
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
  }), [choice.includeOutside, range]);
  const own = useHomeUsageQueryModel({ serverId: context.scope.serverId, accountId: viewerAccountId, query, instanceId: 'team-usage-sharing' });
  const accounting = own.slice?.accounting;
  const member = React.useMemo((): TeamSharedUsageMemberV1 | null => accounting?.coverage ? { accountId: viewerAccountId, sharing: choice, usage: {
      totals: accounting.totals, days: accounting.series ?? [], agents: accounting.breakdowns?.agent ?? [], coverage: accounting.coverage,
    } } : null, [accounting, choice, viewerAccountId]);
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
    </TeamUsageSharingPreviewSection>
  );
}

export const TeamUsageSharingScreen = React.memo(function TeamUsageSharingScreen(props: Readonly<{ serverId: string; teamId: string }>) {
  return (
    <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('teams.usage.shared.ownTitle')} description={t('teams.usage.shared.ownDescription')}>
      {(context) => <TeamUsageSharingBody key={serverAccountScopedTeamKey(context.scope, context.address)} context={context} />}
    </TeamSection>
  );
});

const styles = StyleSheet.create((theme) => ({
  foot: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16 },
}));

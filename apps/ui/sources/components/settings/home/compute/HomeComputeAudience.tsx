import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { AccountDisplayProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type { HomeComputeAccessV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { alertComputeFailure } from '@/components/settings/compute/computeOwner';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homePagedReadFailureLabel } from '@/components/settings/home/governance/homeGovernanceLabels';
import { presentShareSheet } from '@/components/sharing/presentShareSheet';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { withItemGroupDividers } from '@/components/ui/lists/ItemGroup.dividers';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import {
  SELECTION_LIST_MODAL_MAX_HEIGHT,
  SelectionList,
  resolveSelectionListModalHeightBehavior,
  type SelectionListOption,
  type SelectionListSectionDescriptor,
} from '@/components/ui/selectionList';
import { useHomeAccountDetail } from '@/hooks/home/useHomeAccountDetail';
import { useHomeAccountRoster, type HomeAccountRoster } from '@/hooks/home/useHomeAccountRoster';
import { useHomeAccountSearch, type HomeAccountSearchState } from '@/hooks/home/useHomeAccountSearch';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { Modal } from '@/modal';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';

import { useHomeComputeOwner, type HomeComputeOwner } from './useHomeCompute';

type Who = HomeComputeAccessV1['who'];
type PrincipalKind = 'person' | 'team';
type HomeTeam = Readonly<{ id: string; name: string; logoUrl: string | null }>;

/** The Home's own people and Teams, to name the chosen ones and to choose more. `teams` null: this Home has none. */
export type HomeComputePrincipals = Readonly<{
  people: Pick<HomeAccountRoster, 'rows' | 'status' | 'error' | 'cursor' | 'hasMore' | 'loadMore' | 'retry'>;
  teams: Readonly<{ rows: readonly HomeTeam[]; isLoading: boolean; hasFailed: boolean; retry: () => void }> | null;
}>;

/** Reads them only while somebody can be chosen. */
export function useHomeComputePrincipals({ scope, projection }: HomeAdministrationContext, enabled: boolean): HomeComputePrincipals {
  const { capabilities, teamsEnabled } = projection;
  const people = useHomeAccountRoster(scope, enabled && capabilities.manageAccounts);
  const hasTeams = teamsEnabled && capabilities.manageAllTeams;
  const serverIds = React.useMemo(() => [scope.serverId], [scope.serverId]);
  const directory = useTeamsDirectory({ scope: 'administered', serverIds, enabled: enabled && hasTeams, requireComplete: true });
  const teams = React.useMemo(() => hasTeams ? {
    rows: directory.rows.map(({ team }) => ({ id: team.id, name: team.name, logoUrl: team.logo?.url ?? null })),
    isLoading: directory.kind === 'loading',
    hasFailed: directory.unavailableHomes.some(({ reason }) => reason !== 'loading'),
    retry: directory.refresh,
  } : null, [directory, hasTeams]);
  return React.useMemo(() => ({ people, teams }), [people, teams]);
}

function withPrincipal(access: HomeComputeAccessV1, kind: PrincipalKind, id: string, isChosen: boolean): HomeComputeAccessV1 {
  const key = kind === 'person' ? 'accountIds' : 'teamIds';
  const others = (access[key] ?? []).filter((entry) => entry !== id);
  return { ...access, [key]: isChosen ? [...others, id] : others };
}

/**
 * Who may start computers on the Home's providers: everyone, nobody, or the people and Teams chosen here (lab
 * cloud-machines-r2 b4). The Access tab and the step after a new key show this same choice; every press saves it.
 */
export function HomeComputeAudience(props: Readonly<{
  owner: HomeComputeOwner;
  access: HomeComputeAccessV1;
  principals: HomeComputePrincipals;
  onAdd: (event?: unknown) => void;
}>) {
  const { owner, access, principals, onAdd } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const [choosing, setChoosing] = React.useState<Who | null>(null);
  const disabled = !owner.canChange || choosing !== null;
  const accountIds = access.accountIds ?? [];
  const teamIds = access.teamIds ?? [];
  const isNobodyChosen = accountIds.length + teamIds.length === 0;
  const choose = async (who: Who) => {
    if (who === access.who) return;
    setChoosing(who);
    const result = await owner.setAccess((current) => ({ ...current, who }));
    setChoosing(null);
    await alertComputeFailure(result);
  };
  // One component gives several rows, so it draws their hairlines, on the page and in the sheet alike.
  return withItemGroupDividers(
    <>
      <SectionContentRow>
        <HappierRadioChoiceList<Who>
          theme={pluginTheme}
          accessibilityLabel={t('homeGovernance.compute.who')}
          testIDPrefix="home-compute-who"
          value={choosing ?? access.who}
          disabled={disabled}
          onChange={(who) => { void choose(who); }}
          options={[
            { id: 'everyone', title: t('homeGovernance.compute.everyone'), description: t('homeGovernance.compute.everyoneBody') },
            { id: 'selected', title: t('homeGovernance.compute.chosen'), description: t('homeGovernance.compute.chosenBody') },
            { id: 'nobody', title: t('homeGovernance.compute.nobody'), description: t('homeGovernance.compute.nobodyBody') },
          ]}
        />
      </SectionContentRow>
      {access.who === 'selected' ? teamIds.map((id) => (
        <ChosenTeam key={`team:${id}`} id={id} teams={principals.teams} owner={owner} />
      )) : null}
      {access.who === 'selected' ? accountIds.map((id) => (
        <ChosenPerson key={`person:${id}`} id={id} people={principals.people} owner={owner} />
      )) : null}
      {access.who === 'selected' ? (
        <Item testID="home-compute-chosen-add" icon={<Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} title={t('homeGovernance.compute.chosenAdd')} disabled={disabled} onPress={onAdd} showChevron={false}
          subtitle={t(isNobodyChosen ? 'homeGovernance.compute.chosenNone' : 'homeGovernance.compute.chosenRemoved')} subtitleLines={0} />
      ) : null}
    </>,
  );
}

type RowProps = Readonly<{ id: string; owner: HomeComputeOwner; showDivider?: boolean }>;

function ChosenTeam(props: RowProps & Readonly<{ teams: HomeComputePrincipals['teams'] }>) {
  const { id, teams, owner } = props;
  const team = teams?.rows.find((row) => row.id === id);
  const isGone = !team && !teams?.isLoading && !teams?.hasFailed;
  return <ChosenRow owner={owner} showDivider={props.showDivider} kind="team" id={id} name={team?.name ?? t('homeGovernance.invite.team')} imageUrl={team?.logoUrl ?? null}
    detail={isGone ? t('homeGovernance.compute.chosenGone') : team ? t('homeGovernance.invite.team') : null} />;
}

function ChosenPerson(props: RowProps & Readonly<{ people: HomeComputePrincipals['people'] }>) {
  const { id, people, owner } = props;
  const row = people.rows.find(({ accountId }) => accountId === id);
  // Only somebody who isn't on the first pages is asked for alone.
  const { detail, error } = useHomeAccountDetail(owner.scope, id, !row && people.status !== 'loading');
  const found = row ?? detail;
  const person = resolveAccountDisplayName({ profile: found?.profile, accountId: id, signInEmail: found?.authentication.signInEmail, viewerAccountId: owner.scope.accountId });
  return <ChosenRow owner={owner} showDivider={props.showDivider} kind="person" id={id} name={person.name} imageUrl={found?.profile.avatarUrl ?? null}
    detail={!found && error?.code === 'home_account_not_found' ? t('homeGovernance.compute.chosenGone') : person.hint} />;
}

function ChosenRow(props: RowProps & Readonly<{ kind: PrincipalKind; name: string; imageUrl: string | null; detail: string | null }>) {
  const { owner, kind, id, name } = props;
  const [isRemoving, setIsRemoving] = React.useState(false);
  const remove = async () => {
    setIsRemoving(true);
    const result = await owner.setAccess((access) => withPrincipal(access, kind, id, false));
    setIsRemoving(false);
    await alertComputeFailure(result);
  };
  return (
    <Item
      testID={`home-compute-chosen:${id}`}
      showDivider={props.showDivider}
      mode="info"
      title={name}
      subtitle={props.detail ?? undefined}
      leftElement={<Avatar id={id} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={props.imageUrl} />}
      showChevron={false}
      rightElement={(
        <RoundButton testID={`home-compute-chosen-remove:${id}`} size="small" display="inverted" title={t('common.remove')}
          accessibilityLabel={`${t('common.remove')}: ${name}`} loading={isRemoving} disabled={!owner.canChange || isRemoving} onPress={() => { void remove(); }} />
      )}
    />
  );
}

/** The list the chosen ones come from: Teams, then people. It stays open, so several can be ticked one after the other. */
export function HomeComputeAudiencePicker(props: Readonly<{
  owner: HomeComputeOwner;
  access: HomeComputeAccessV1;
  principals: HomeComputePrincipals;
  query: string;
  onQuery: (query: string) => void;
  search: Pick<HomeAccountSearchState, 'rows' | 'searching' | 'failure' | 'retry'>;
  onClose: () => void;
}>) {
  const { owner, access, principals: { people, teams }, query, search } = props;
  const option = (kind: PrincipalKind, id: string, label: string, imageUrl: string | null, subtitle?: string, isEligible = true): SelectionListOption => {
    const isChosen = (access[kind === 'person' ? 'accountIds' : 'teamIds'] ?? []).includes(id);
    return {
      id: `${kind}:${id}`,
      testID: `home-compute-pick:${id}`,
      label,
      subtitle,
      icon: <Avatar id={id} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={imageUrl} />,
      selected: isChosen,
      disabled: !owner.canChange || (!isEligible && !isChosen),
      onSelect: () => { void owner.setAccess((current) => withPrincipal(current, kind, id, !isChosen)).then(alertComputeFailure); },
    };
  };
  const person = (row: Readonly<{ accountId: string; profile: AccountDisplayProfileV1 }>, signInEmail: string | null, isEligible: boolean) => {
    const { name, hint } = resolveAccountDisplayName({ profile: row.profile, accountId: row.accountId, signInEmail, viewerAccountId: owner.scope.accountId });
    return option('person', row.accountId, name, row.profile.avatarUrl ?? null, hint ?? undefined, isEligible);
  };
  const isSearching = query.trim() !== '';
  const failure = isSearching ? search.failure : people.error;
  const isLoading = isSearching ? search.searching && search.rows.length === 0 : people.status === 'loading';
  const sections: SelectionListSectionDescriptor[] = [
    ...(teams && (teams.rows.length > 0 || teams.isLoading || teams.hasFailed) ? [{
      kind: 'static' as const,
      id: 'teams',
      title: t('homeGovernance.teams'),
      options: teams.rows.map((team) => option('team', team.id, team.name, team.logoUrl)),
      ...(teams.isLoading ? { status: { kind: 'loading' as const } } : teams.hasFailed ? { status: {
        kind: 'failed' as const, hint: t('homeGovernance.invite.teamsFailed'), retry: { label: t('common.retry'), onPress: teams.retry } } } : {}),
    }] : []),
    {
      kind: 'static',
      id: 'people',
      title: t('homeGovernance.people'),
      // The Home answers the search; its rows stand as they come.
      whileSearching: 'keep' as const,
      options: isSearching ? search.rows.map((row) => person(row, null, row.eligible))
        : people.rows.filter(({ status }) => status === 'active').map((row) => person(row, row.authentication.signInEmail, true)),
      ...(isLoading ? { status: { kind: 'loading' as const } } : failure ? { status: {
        kind: 'failed' as const, hint: homePagedReadFailureLabel(failure, t('homeGovernance.searchFailed')),
        ...(failure.retryable ? { retry: { label: t('common.retry'), onPress: isSearching ? search.retry : people.retry } } : {}) } }
        : isSearching && search.rows.length === 0 ? { resultHint: t('homeGovernance.searchEmpty') } : {}),
    },
  ];
  return (
    <SelectionList
      testID="home-compute-audience-picker"
      rootStep={{ id: 'home-compute-audience', inputPlaceholder: t('common.search'), emptyStateLabel: t('common.noMatches'), sections }}
      inputValue={query}
      onChangeInputValue={props.onQuery}
      listAccessibilityLabel={t('homeGovernance.compute.chosenAdd')}
      maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
      heightBehavior={resolveSelectionListModalHeightBehavior()}
      onRequestClose={props.onClose}
      onSelect={() => {}}
      pagination={!isSearching && people.hasMore && !people.error ? {
        hasMore: true,
        loadingMore: people.status === 'loading_more',
        requestKey: people.cursor,
        onEndReached: people.loadMore,
        loadingLabel: t('common.loading'),
        moreLabel: t('homeGovernance.loadMore'),
        retryLabel: t('common.retry'),
        endReachedLabel: t('session.access.allLoaded'),
      } : undefined}
    />
  );
}

/** Reads the owner itself, so its ticks follow what is saved while it is open. */
function PickerContent({ context, onClose }: Readonly<{ context: HomeAdministrationContext; onClose: () => void }>) {
  const owner = useHomeComputeOwner(context);
  const principals = useHomeComputePrincipals(context, true);
  const [query, setQuery] = React.useState('');
  const search = useHomeAccountSearch(context.scope, query, context.projection.capabilities.manageAccounts, { hidePreviousRowsOnFailure: true });
  const access = owner.state.read?.access;
  return access ? <HomeComputeAudiencePicker owner={owner} access={access} principals={principals} query={query} onQuery={setQuery} search={search} onClose={onClose} /> : null;
}

/** The choice with everything it reads; the list opens from its Add row and closes with it. */
export function HomeComputeAccessChoice(props: Readonly<{ context: HomeAdministrationContext; owner: HomeComputeOwner; access: HomeComputeAccessV1 }>) {
  const { context, owner, access } = props;
  const principals = useHomeComputePrincipals(context, access.who === 'selected');
  const opened = React.useRef<string | null>(null);
  const close = React.useCallback(() => {
    if (opened.current) Modal.hide(opened.current);
    opened.current = null;
  }, []);
  React.useEffect(() => close, [close]);
  return (
    <HomeComputeAudience owner={owner} access={access} principals={principals} onAdd={(event) => {
      close();
      const anchor = resolvePressTriggerAnchor(event);
      opened.current = presentShareSheet({ component: PickerContent, props: { context }, title: t('homeGovernance.compute.chosenAdd'),
        testID: 'home-compute-audience-sheet', ...(anchor ? { anchor } : {}) });
    }} />
  );
}

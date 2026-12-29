import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1 } from '@happier-dev/protocol/teams/teamShareableResourceKindV1';
import { DetailsPaneHost, type DetailsPaneContent } from '@/components/appShell/panes/details/DetailsPaneHost';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useUnistyles } from 'react-native-unistyles';

import { presentHomeInvitePeople, teamInvitePeopleAction } from '@/components/settings/home/governance/HomeInvitePeopleDialog';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { TeamHeaderAvatar } from './TeamHeaderAvatar';
import { createTeamAddress, type TeamAddress } from '@/sync/domains/teams/teamAddress';
import { AvatarStack } from '@/components/ui/avatar/AvatarStack';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SetupSteps, type SetupStep } from '@/components/ui/setupBlocks/SetupSteps';
import { PageHeader, PageHeaderPlaceholder } from '@/components/ui/layout/PageHeader';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useTeamInvitations } from '@/hooks/teams/useTeamInvitations';
import { useTeamManagerNames } from '@/hooks/teams/useTeamManagerNames';
import { useTeamSharedResourcesSummary } from '@/hooks/teams/useTeamSharedResourcesSummary';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { t } from '@/text';

import { askTeamManagersText } from './collection/teamsCreateGuidanceText';
import { directorySourcePresentationState } from './identity/directoryAdministrationPresentation';
import { useDirectoryAdministration } from './identity/useDirectoryAdministration';
import { TeamSection } from './TeamSection';
import { renderTeamUsageSharingWithdrawal } from './usage/TeamUsageSharingScreen';
import { TeamSharedResourcesSection, teamSharedOverviewRowKey, type TeamSharedOverviewRow } from './TeamSharedResourcesSection';
import { TeamSharedKindBody, TeamSharedKindNewAction, TeamSharedKindShareAction, useTeamSharedPresetScroll } from './shared/TeamSharedKindScreen';
import { TEAM_SHARED_KIND_PRESENTATION, readTeamSharedListKind } from './shared/teamSharedKindPresentation';
import type { TeamSectionContext } from './teamSectionContext';
import { isTeamViewerSuspended, teamRoleLabel, teamViewerStandingLabel } from './teamLabels';
import type { TeamMembershipV1, TeamSeatsV1, TeamSummaryV1 } from '@happier-dev/protocol/teams';
import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { useTeamsDirectoryRow } from '@/hooks/teams/useTeamsDirectoryRow';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { TeamOwnerRequiredNotice } from './members/TeamOwnerRequiredNotice';
import { TeamLeaveAction } from './members/TeamLeaveAction';
import { TeamSuspendedNotice } from './members/TeamSuspendedNotice';
import {
  teamAuthenticationPath,
  teamDirectorySourcePath,
  teamGroupsPath,
  teamInvitationsPath,
  teamComputePath,
  teamMembersPath,
  teamSeatsPath,
  teamSetupPath,
  teamSettingsPath,
  teamUsagePath,
  teamUsageSharingPath,
} from './teamsRoutes';
import { useTeamOverviewDestinations } from './teamOverviewDestinations';
import { resolveTeamSetupSteps, type TeamSetupStep } from './teamOverviewSetup';
import {
  resolveTeamOverviewAttention,
  teamOverviewAuthenticationSummary,
  teamOverviewGroupsSummary,
  teamOverviewInvitationsSummary,
  teamOverviewMembersSummary,
  teamOverviewSettingsSummary,
  type TeamOverviewAttentionItem,
} from './teamOverviewSummary';
import { Icon } from '@/components/ui/icons/Icon';
import { readTeamSeats, readTeamUsage } from '@/sync/ops/teams/teamSeatOperations';
import { readTeamUsageSharing } from '@/sync/ops/teams/teamUsageSharingOperations';
import { renderTeamSeatReviewButton, seatRequestRoleWords, seatRequestSubject } from './plan/TeamSeatReviewSheet';
import { teamUsageSharingLabel } from './usage/teamSharedUsageModel';
import { TeamPaymentOverdueRow } from './plan/TeamBillingControls';
import { shownTeamSeatPrice, teamSeatsOverviewSummary, teamUsageOverviewSummary } from './plan/teamPlanOverviewSummary';
import { useTeamPlanRead } from './plan/useTeamPlanRead';

/** The size of an entity mark at the head of its page. */
/** The Members row shows this many faces before its chevron (lab `tsOverview-A`). */
const MEMBER_PREVIEW_COUNT = 4;
const MEMBER_PREVIEW_AVATAR_SIZE = 22;

/** Whether this viewer may invite to the Team right now, by the Team's own projected capability. */
function canInvite(context: TeamSectionContext): boolean {
  return context.team.capabilities.manageInvitations && context.canMutate;
}

function openInvite(context: TeamSectionContext): void {
  presentHomeInvitePeople({
    serverId: context.address.serverId,
    teamId: context.address.teamId,
  });
}

/**
 * The Team's own identity heads its page, the same lockup the directory row and the join screen
 * show, so somebody arriving from either recognizes where they are. The avatar owner derives the
 * monogram and accent from the immutable Team id, never from the name — two Teams may share a name.
 * Inviting people is the Team's most frequent owner job, so it is the page's one primary action
 * (DR-06): it opens the one Invite people dialog with this Team already chosen.
 */
const TeamOverviewHeader = React.memo(function TeamOverviewHeader(
  props: Readonly<{
    context: TeamSectionContext;
  }>,
) {
  const { team, address, homeName } = props.context;
  return (
    <TeamOverviewIdentityHeader
      testID="team-overview-identity"
      address={address}
      team={team}
      homeName={homeName}
      invite={teamOverviewOffersInvite(team, props.context.archived)}
      inviteDisabled={!props.context.canMutate}
    />
  );
});

/** Inviting is offered once the Team is set up and in use, to a viewer who manages invitations. */
function teamOverviewOffersInvite(team: TeamSummaryV1, archived: boolean): boolean {
  return team.capabilities.manageInvitations && !archived && resolveTeamSetupSteps(team) === null;
}

/**
 * The Team's identity header: its mark, name and purpose, then the viewer's standing and its Home. The same header
 * stands while the Team is read when the Teams directory already holds the Team's row, so the two never differ.
 */
const TeamOverviewIdentityHeader = React.memo(function TeamOverviewIdentityHeader(
  props: Readonly<{
    testID: string;
    address: TeamAddress;
    team: TeamSummaryV1;
    homeName: string | undefined;
    invite: boolean;
    inviteDisabled: boolean;
  }>,
) {
  const { team, address, homeName } = props;
  const standing = teamViewerStandingLabel(team);
  return (
    <PageHeader
      testID={props.testID}
      alwaysShowTitle
      title={team.name}
      description={team.description ?? undefined}
      leading={<TeamHeaderAvatar address={address} team={team} />}
      meta={[
        ...(standing ? [{ key: 'role', testID: 'team-overview-role', text: standing }] : []),
        ...(homeName ? [{ key: 'home', testID: 'team-overview-home', icon: 'house' as const, text: homeName }] : []),
      ]}
      primaryAction={
        props.invite
          ? teamInvitePeopleAction({
              serverId: address.serverId,
              teamId: address.teamId,
              testID: 'team-overview-invite',
              disabled: props.inviteDisabled,
            })
          : undefined
      }
    />
  );
});

/**
 * "Get {Team} ready" (lab `tsOverview-E`): a just-created Team's setup as the one numbered-step
 * anatomy (`SetupSteps`, the same the WorkOS connection setup uses). Each step's operation sits at
 * its end; only the current step's is the filled primary, the rest are bordered. The section leaves
 * as soon as the Team is in use.
 */
const TeamSetupSection = React.memo(function TeamSetupSection(
  props: Readonly<{
    context: TeamSectionContext;
    steps: readonly TeamSetupStep[];
  }>,
) {
  const router = useRouter();
  const { context } = props;
  const steps = props.steps.map((step): SetupStep => {
    const state = step.current ? 'current' : 'upcoming';
    switch (step.id) {
      case 'invite':
        return {
          key: step.id,
          state,
          testID: 'team-overview-setup-invite',
          title: t('homeGovernance.invite.action'),
          detail: t('teams.overview.setup.inviteBody'),
          action: (
            <RoundButton
              testID="team-overview-setup-invite-action"
              size="small"
              display={step.current ? 'default' : 'secondary'}
              title={t('homeGovernance.invite.action')}
              disabled={!canInvite(context)}
              onPress={() => openInvite(context)}
            />
          ),
        };
      case 'sign_in':
        return {
          key: step.id,
          state,
          testID: 'team-overview-setup-sign-in',
          title: t('teams.overview.setup.signInTitle'),
          detail: t('teams.overview.setup.signInBody'),
          action: (
            <RoundButton
              testID="team-overview-setup-sign-in-action"
              size="small"
              display={step.current ? 'default' : 'secondary'}
              title={t('teams.overview.setup.signInAction')}
              onPress={() => router.push(teamAuthenticationPath(context.address))}
            />
          ),
        };
      case 'share':
        return {
          key: step.id,
          state,
          testID: 'team-overview-setup-share',
          title: t('teams.overview.setup.shareTitle'),
          detail: t('teams.overview.setup.shareBody'),
        };
    }
  });
  return (
    <ItemGroup
      title={t('teams.overview.setup.title')}
      description={t('teams.overview.setup.description')}
    >
      <SectionContentRow>
        <SetupSteps testID="team-overview-setup" steps={steps} />
      </SectionContentRow>
    </ItemGroup>
  );
});

/**
 * "Needs your attention" (lab `tsOverview-T`): only trouble speaks, and each line carries the way
 * to deal with it. Healthy, the section is absent.
 */
const TeamAttentionSection = React.memo(function TeamAttentionSection(
  props: Readonly<{
    context: TeamSectionContext;
    items: readonly TeamOverviewAttentionItem[];
    /** The billing owner's seats read: names, price and the seats paid for, for a seat request's review. */
    seats: TeamSeatsV1 | null;
    roster: readonly TeamMembershipV1[];
    onSeatDecided: () => void;
  }>,
) {
  const router = useRouter();
  const { theme } = useUnistyles();
  const { address } = props.context;
  if (props.items.length === 0) return null;
  const seats = props.seats;
  const price = shownTeamSeatPrice(seats);
  const seatPrice = price ? formatMinorAmount(price.amountMinor, price.currency, getAppFormattingLocale()) : null;
  return (
    <ItemGroup
      title={t('homeGovernance.overviewPage.attention')}
      description={props.items.some((item) => item.kind === 'seat_request') ? t('teams.billing.attentionDescription') : undefined}
    >
      {props.items.map((item) =>
        item.kind === 'seat_request' ? (() => {
          const request = seats?.pendingRequests.find((row) => row.id === item.requestId);
          const profile = request?.profile ?? props.roster.find((row) => row.accountId === item.accountId)?.account ?? null;
          const subject = seatRequestSubject({ ...item, status: request?.status }, profile, props.context.scope.accountId);
          return (
            <Item
              key={`seat:${item.requestId}`}
              testID={`team-overview-attention-seat:${item.requestId}`}
              leftElement={
                <Avatar
                  id={item.accountId}
                  size={PAGE_LIST_METRICS.rowIdentityMarkPx}
                  imageUrl={subject.avatarUrl}
                />
              }
              title={t('teams.billing.attentionTitle', { name: subject.name })}
              subtitle={t('teams.billing.attentionBody', { role: seatRequestRoleWords(item.requestedRole), price: seatPrice })}
              subtitleLines={0}
              mode="info"
              showChevron={false}
              accessoryLayout="adaptive"
              rightElement={
                seats ? renderTeamSeatReviewButton({
                  testID: `team-overview-attention-seat-review:${item.requestId}`,
                  title: t('homeGovernance.overviewPage.review'),
                  disabled: !props.context.canMutate,
                }, {
                  context: props.context,
                  subject,
                  seats,
                  onDecided: props.onSeatDecided,
                }) : undefined
              }
            />
          );
        })() : item.kind === 'directory_failed' ? (
          <Item
            key={`directory:${item.sourceId}`}
            testID={`team-overview-attention-directory:${item.sourceId}`}
            icon={
              <Icon
                name="warning"
                color={theme.colors.state.danger.foreground}
              />
            }
            title={t('teams.overview.attention.directoryFailedTitle', {
              name: item.name,
            })}
            subtitle={t('teams.overview.attention.directoryFailedBody')}
            subtitleLines={0}
            mode="info"
            showChevron={false}
            accessoryLayout="adaptive"
            rightElement={
              <RoundButton
                testID={`team-overview-attention-directory-review:${item.sourceId}`}
                size="small"
                display="secondary"
                title={t('homeGovernance.overviewPage.review')}
                onPress={() =>
                  router.push(teamDirectorySourcePath(address, item.sourceId))
                }
              />
            }
          />
        ) : item.kind === 'payment_overdue' ? (
          <TeamPaymentOverdueRow key="payment" context={props.context} portalAvailable={seats?.billingActions?.portalAvailable === true} />
        ) : (
          <Item
            key={`invitation:${item.invitationId}`}
            testID={`team-overview-attention-invitation:${item.invitationId}`}
            icon={
              <Icon
                name="envelope"
                color={theme.colors.state.warning.foreground}
              />
            }
            title={t('teams.overview.attention.invitationUndeliveredTitle')}
            subtitle={t('teams.overview.attention.invitationUndeliveredBody', {
              recipient: item.recipient,
            })}
            subtitleLines={0}
            mode="info"
            showChevron={false}
            accessoryLayout="adaptive"
            rightElement={
              <RoundButton
                testID={`team-overview-attention-invitation-review:${item.invitationId}`}
                size="small"
                display="secondary"
                title={t('homeGovernance.overviewPage.review')}
                onPress={() => router.push(teamInvitationsPath(address))}
              />
            }
          />
        ),
      )}
    </ItemGroup>
  );
});

function TeamOverviewUsageSharing({ context }: Readonly<{ context: TeamSectionContext }>) {
  const router = useRouter();
  const { value } = useTeamPlanRead(context, readTeamUsageSharing);
  return (
    <Item
      testID="team-overview-usage-sharing"
      icon={<Icon name="eye" />}
      title={t('teams.usage.shared.ownTitle')}
      subtitle={value
        ? value.level === 'none' ? t('teams.usage.shared.nothing') : teamUsageSharingLabel(value)
        : undefined}
      onPress={() => router.push(teamUsageSharingPath(context.address))}
    />
  );
}

/**
 * The Team's destinations, each stating where things stand before its chevron (DR-12, lab
 * `tsOverview-A`). The facts come from the Team projection and from the reads the destinations
 * themselves use — the roster's first faces, the directory's sources, the invitations' deliveries —
 * each asked only of a viewer the Home would answer. A fact that cannot be read is left out of its
 * row rather than guessed.
 */
const TeamOverviewBody = React.memo(function TeamOverviewBody(
  props: Readonly<{ context: TeamSectionContext; sharedBeside?: SharedBeside; trailing: React.ReactNode }>,
) {
  const router = useRouter();
  const { context } = props;
  const { theme } = useUnistyles();
  const { team, address } = context;
  const capabilities = team.capabilities;
  const { destinations, plansState } = useTeamOverviewDestinations(address.serverId, team);
  const plansEnabled = plansState === 'enabled';
  const locale = getAppFormattingLocale();
  const setupSteps = resolveTeamSetupSteps(team);
  // Seats are read by the billing owner and the plan's use by Team admins: the Home answers no one else.
  const seats = useTeamPlanRead(context, readTeamSeats, destinations.includes('seats'));
  const usage = useTeamPlanRead(context, readTeamUsage, plansEnabled && destinations.includes('usage'));
  // What the viewer shares of their own usage: every member's own choice, admins included.
  const offersSharing = team.viewerRole !== null && setupSteps === null;
  // A viewer who manages nobody is told who does, by name (lab `tsOverview-M`).
  const manages = capabilities.manageMembers || capabilities.manageInvitations;
  const managerNames = useTeamManagerNames(context, !manages);

  const roster = useTeamMembersRoster({
    scope: context.scope,
    address,
    filter: 'all',
    enabled: capabilities.viewRoster,
  });
  const directory = useDirectoryAdministration(
    context.scope,
    address.teamId,
    capabilities.manageAuthentication,
  );
  const invitations = useTeamInvitations({
    scope: context.scope,
    address,
    state: 'active',
    enabled: capabilities.manageInvitations,
  });

  const sources = React.useMemo(
    () =>
      capabilities.manageAuthentication && directory.state.kind === 'ready'
        ? directory.state.items.map((source) => {
            const state = directorySourcePresentationState(source);
            return {
              id: source.id,
              displayName: source.displayName,
              failed: state === 'failed' || state === 'needs_attention',
            };
          })
        : [],
    [capabilities.manageAuthentication, directory.state],
  );
  const attention = React.useMemo(
    () =>
      resolveTeamOverviewAttention({
        sources,
        invitations: capabilities.manageInvitations ? invitations.rows : [],
        seatRequests: seats.value?.pendingRequests,
        paymentOverdue: seats.value?.billingActions?.paymentOverdue,
        // Expiry is the Home's fact on these rows; nothing here ticks a clock.
        now: 0,
      }),
    [capabilities.manageInvitations, invitations.rows, seats.value?.pendingRequests, seats.value?.billingActions?.paymentOverdue, sources],
  );
  const undeliveredInvitations = attention.filter(
    (item) => item.kind === 'invitation_undelivered',
  ).length;
  const directoryNames = sources.map((source) => source.displayName);
  const faces = roster.rows.slice(0, MEMBER_PREVIEW_COUNT);
  // The Team section is the Team's own: it is drawn from the Team at once. The shared section above it holds its
  // last-known kinds, or the empty card's box when never seen, so the summary's answer moves nothing below it.
  const sharing = setupSteps === null;
  const sharedSummary = useTeamSharedResourcesSummary({ scope: context.scope, address, enabled: sharing });

  const usageSummary = usage.value ? teamUsageOverviewSummary(usage.value.quota, locale) : null;

  // A just-created Team's page is its setup: only the destinations the steps lead to stay, and what is the Team's
  // from the start: its plan (Seats, Usage) and its own cloud computers (lab `ts2Overview-A`).
  const shown = (id: (typeof destinations)[number]) =>
    destinations.includes(id) &&
    (setupSteps === null ||
      id === 'members' ||
      id === 'seats' ||
      id === 'usage' ||
      id === 'compute' ||
      id === 'authentication' ||
      id === 'settings');

  return (
    <>
      {/* The Team's own condition, published by the Home. The
          recovery itself happens on the roster, which is the
          only surface that knows who may be promoted. */}
      <TeamOwnerRequiredNotice
        context={context}
        onChooseOwner={() => router.push(teamMembersPath(address))}
      />

      <TeamAttentionSection
        context={context}
        items={attention}
        seats={seats.value}
        roster={roster.rows}
        onSeatDecided={seats.reload}
      />

      {setupSteps ? (
        <TeamSetupSection context={context} steps={setupSteps} />
      ) : (
        <TeamSharedResourcesSection context={context} summary={sharedSummary} besidePage={props.sharedBeside} />
      )}

      <ItemGroup
        title={t('teams.overview.teamSection')}
        description={
          manages
            ? undefined
            // The first sentence already says who to ask; only real names add to it.
            : managerNames.length > 0
              ? `${t('teams.overview.managedBy')} ${askTeamManagersText(managerNames)}`
              : t('teams.overview.managedBy')
        }
      >
        {!context.archived ? (
          <Item
            testID="team-overview-member-setup"
            icon={<Icon name="desktop" />}
            title={t('homeSetup.teamSetupTitle', { team: team.name })}
            onPress={() => router.push(teamSetupPath(address))}
          />
        ) : null}
        {shown('members') ? (
          <Item
            testID="team-overview-members"
            icon={<Icon name="users" />}
            title={t('teams.tabs.members')}
            subtitle={teamOverviewMembersSummary(team)}
            rightElement={
              faces.length > 1 ? (
                <AvatarStack
                  testID="team-overview-members-faces"
                  size={MEMBER_PREVIEW_AVATAR_SIZE}
                  entries={faces.map((membership) => ({
                    key: membership.id,
                    content: (
                      <Avatar
                        id={membership.accountId}
                        size={MEMBER_PREVIEW_AVATAR_SIZE}
                        imageUrl={membership.account.avatarUrl}
                      />
                    ),
                  }))}
                />
              ) : undefined
            }
            // The faces sit beside the chevron, as on every other row that opens a page (tsOverview-A).
            keepChevronWithRightElement
            onPress={() => router.push(teamMembersPath(address))}
          />
        ) : null}
        {shown('seats') ? (
          <Item
            testID="team-overview-plan-seats"
            icon={<Icon name="person" />}
            title={t('teams.billing.title')}
            subtitle={seats.value ? teamSeatsOverviewSummary(seats.value, locale) : undefined}
            onPress={() => router.push(teamSeatsPath(address))}
          />
        ) : null}
        {shown('usage') ? (
          <Item
            testID="team-overview-usage"
            icon={<Icon name="speedometer" />}
            title={t('teams.usage.title')}
            subtitle={usageSummary ? (
              usageSummary.warn ? (
                <TeamUsageWarnLine warn={usageSummary.warn} resets={usageSummary.resets} />
              ) : usageSummary.resets
            ) : undefined}
            {...(usageSummary?.warn
              ? { subtitleLeading: <StatusDot size={6} color={theme.colors.state.warning.foreground} /> }
              : {})}
            onPress={() => router.push(teamUsagePath(address))}
          />
        ) : null}
        {shown('compute') ? (
          <Item
            testID="team-overview-compute"
            icon={<Icon name="cloud" />}
            title={t('homeGovernance.compute.title')}
            subtitle={t('teams.compute.overview')}
            onPress={() => router.push(teamComputePath(address))}
          />
        ) : null}
        {offersSharing ? <TeamOverviewUsageSharing context={context} /> : null}
        {shown('groups') ? (
          <Item
            testID="team-overview-groups"
            icon={<Icon name="tree-structure" />}
            title={t('teams.tabs.groups')}
            subtitle={teamOverviewGroupsSummary(team, directoryNames)}
            onPress={() => router.push(teamGroupsPath(address))}
          />
        ) : null}
        {shown('invitations') ? (
          <Item
            testID="team-overview-invitations"
            icon={<Icon name="envelope" />}
            title={t('teams.tabs.invitations')}
            subtitle={teamOverviewInvitationsSummary(
              team,
              undeliveredInvitations,
            )}
            onPress={() => router.push(teamInvitationsPath(address))}
          />
        ) : null}
        {shown('authentication') ? (
          <Item
            testID="team-overview-authentication"
            icon={<Icon name="fingerprint" />}
            title={t('teams.tabs.authentication')}
            subtitle={teamOverviewAuthenticationSummary(team, directoryNames)}
            onPress={() => router.push(teamAuthenticationPath(address))}
          />
        ) : null}
        {shown('settings') ? (
          <Item
            testID="team-overview-settings"
            icon={<Icon name="gear" />}
            title={t('teams.tabs.settings')}
            subtitle={teamOverviewSettingsSummary(team)}
            onPress={() => router.push(teamSettingsPath(address))}
          />
        ) : null}
      </ItemGroup>

      {plansEnabled && !capabilities.manageMembers ? (
        <ItemGroup surface="none">
          <Text variant="meta" style={{ color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16 }} testID="team-overview-usage-notice">
            {t('teams.usage.memberNotice')}
          </Text>
        </ItemGroup>
      ) : null}

      {/* What closes the page (a member's Leave Team) stands under the sections, drawn with them. */}
      {props.trailing}
    </>
  );
});

/**
 * The Team's header while the Team is read. When the Teams directory already holds its row (the rail beside it draws
 * that row), the header stands whole from it: name, mark, role and Home, with Invite held until the Team answers.
 * Otherwise only its identity is known: its mark (the artwork comes from the Team id) and its Home, with a role-wide
 * bar before the Home so the Home stands where it lands. Which sections follow is the Team's answer, so one quiet line
 * waits where they begin and nothing below the header is guessed.
 */
/** The Usage row's line when a pooled meter runs near its limit: the amber words and the reset day, one sentence. */
function TeamUsageWarnLine(props: Readonly<{ warn: string; resets: string }>) {
  const { theme } = useUnistyles();
  const lineStyle = useItemSubtitleTextStyle();
  return (
    <Text style={lineStyle}>
      <Text style={{ color: theme.colors.state.warning.foreground }}>{props.warn}</Text>
      {` · ${props.resets}`}
    </Text>
  );
}

const TeamOverviewLoadingHeader = React.memo(function TeamOverviewLoadingHeader(props: Readonly<{
  address: TeamAddress | null;
  homeName: string | undefined;
  scope: ServerAccountScope | null;
}>) {
  const { address, homeName } = props;
  const row = useTeamsDirectoryRow(props.scope, address?.teamId ?? '');
  if (address && row) {
    return (
      <TeamOverviewIdentityHeader
        testID="team-overview-identity"
        address={address}
        team={row}
        homeName={homeName}
        invite={teamOverviewOffersInvite(row, row.archivedAt !== null)}
        inviteDisabled
      />
    );
  }
  return (
    <PageHeaderPlaceholder
      testID="team-overview-identity-loading"
      alwaysShowTitle
      leading={address ? <TeamHeaderAvatar address={address} team={null} /> : undefined}
      meta={homeName ? [
        { key: 'role', testID: 'team-overview-role', text: teamRoleLabel('member'), pending: true },
        { key: 'home', testID: 'team-overview-home', icon: 'house', text: homeName },
      ] : undefined}
    />
  );
});

/**
 * The Team entry surface.
 *
 * It answers "which Team am I in, on which Home, as what" before offering any
 * destination, and it offers only the destinations this viewer's server-projected
 * capabilities actually back — an absent producer or a withheld capability omits
 * the row rather than rendering a control that would fail. Each destination row
 * says where things stand there, so the page is a summary rather than a list of links.
 */
export const TeamOverviewScreen = React.memo(function TeamOverviewScreen(
  props: Readonly<{
    serverId: string;
    teamId: string;
  }>,
) {
  // A shared kind opens its list beside the overview where a pane fits (plan F §6, lab L12-documents); without one
  // (a phone, panes off) the row pushes the kind's own page.
  const besidePage = useDetailsPaneAvailable();
  // The open kind belongs to the Team it was opened on; another Team on the same route body starts closed.
  const teamKey = `${props.serverId}\u0000${props.teamId}`;
  const [opened, setOpened] = React.useState<Readonly<{
    teamKey: string; teamName: string; row: TeamSharedOverviewRow;
  }> | null>(null);
  const current = opened?.teamKey === teamKey ? opened : null;
  const openShared = current?.row ?? null;
  const closeShared = React.useCallback(() => setOpened(null), []);
  const openSharedRow = React.useCallback((row: TeamSharedOverviewRow, teamName: string) =>
    setOpened({ teamKey, teamName, row }), [teamKey]);
  const sharedBeside = React.useMemo<SharedBeside | undefined>(() => besidePage ? {
    openKey: openShared ? teamSharedOverviewRowKey(openShared) : null,
    onOpen: openSharedRow,
  } : undefined, [besidePage, openShared, openSharedRow]);
  const router = useRouter();
  const details = React.useMemo<DetailsPaneContent | null>(() => current && openShared ? {
    header: {
      title: sharedKindTitle(openShared),
      subtitle: sharedKindDescription(openShared) ?? (openShared.status === 'available'
        ? t('teams.overview.summary.credentialsShared', { count: openShared.count })
        : undefined),
      lineTrailing: <TeamSharedKindShareAction kind={openShared.kind} teamName={current.teamName}
        testID="team-overview-shared-pane-share" onOpen={(href) => router.push(href as never)} />,
    },
    content: <TeamSharedKindPane serverId={props.serverId} teamId={props.teamId} row={openShared} />,
  } : null, [current, openShared, props.serverId, props.teamId, router]);
  return (
    <DetailsPaneHost
      testID="team-overview-shared-pane"
      details={details}
      onCloseDetails={closeShared}
      main={(
    <TeamSection
      serverId={props.serverId}
      teamId={props.teamId}
      renderNotFound={renderTeamUsageSharingWithdrawal}
      renderHeader={(context) => <TeamOverviewHeader context={context} />}
      renderLoadingHeader={(known) => (
        <TeamOverviewLoadingHeader address={createTeamAddress(props.serverId, props.teamId)} homeName={known.homeName} scope={known.scope} />
      )}
    >
      {(context) => {
        const trailing = (
          <>
            {isTeamViewerSuspended(context.team) ? (
              <>
                <TeamSuspendedNotice />
                <ItemGroup><TeamOverviewUsageSharing context={context} /></ItemGroup>
              </>
            ) : null}
            {!context.team.capabilities.manageMembers && !context.team.capabilities.manageInvitations ? (
              <TeamLeaveAction context={context} testID="team-overview-leave" />
            ) : null}
          </>
        );
        return context.team.capabilities.viewTeam
          ? <TeamOverviewBody context={context} sharedBeside={sharedBeside} trailing={trailing} />
          : trailing;
      }}
    </TeamSection>
      )}
    />
  );
});

type SharedBeside = Readonly<{ openKey: string | null; onOpen: (row: TeamSharedOverviewRow, teamName: string) => void }>;

function sharedKindTitle(row: TeamSharedOverviewRow): string {
  return row.kind === TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1
    ? row.collection.collectionId
    : t(TEAM_SHARED_KIND_PRESENTATION[row.kind].title);
}

function sharedKindDescription(row: TeamSharedOverviewRow): string | undefined {
  const description = TEAM_SHARED_KIND_PRESENTATION[row.kind].description;
  return description ? t(description) : undefined;
}

/** One shared kind's list in the overview's details pane; the pane header names the kind and its count. */
const TeamSharedKindPane = React.memo(function TeamSharedKindPane(props: Readonly<{
  serverId: string;
  teamId: string;
  row: TeamSharedOverviewRow;
}>) {
  const { row } = props;
  const collection = row.kind === TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1 ? row.collection : null;
  const kind = collection ? TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1 : readTeamSharedListKind(row.kind);
  const { continuation, listScroll } = useTeamSharedPresetScroll(kind === 'machinePresets');
  if (!kind) return null;
  return (
    <ItemList testID="team-overview-shared-pane-list" {...listScroll}>
      <TeamSection serverId={props.serverId} teamId={props.teamId} presentation="embedded">
        {(context) => <>
          <TeamSharedKindNewAction context={context} kind={kind} testID="team-overview-shared-pane-new" />
          <TeamSharedKindBody context={context} kind={kind} collection={collection} presetScrollContinuation={continuation} besideOverview />
        </>}
      </TeamSection>
    </ItemList>
  );
});

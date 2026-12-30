import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { CLOUD_TEAM_MEMBER_LIMITS, HAPPIER_CLOUD_PAID_TEAM_GUESTS_PER_SEAT, paidTeamGuestCapacity } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type {
  TeamMembershipV1,
  TeamSeatsV1,
} from '@happier-dev/protocol/teams';

import { formatMinorAmount, formatPlanDate } from '@/components/plans/planSurfaceCopy';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { useSupporterRingsForHome } from '@/components/account/useSupporterRingsForHome';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { Switch } from '@/components/ui/forms/Switch';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { setTeamPolicy } from '@/sync/ops/teams/teamOperations';
import { readTeamSeats } from '@/sync/ops/teams/teamSeatOperations';
import { t } from '@/text';
import { getAppFormattingLocale, formatCalendarDate, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { useHomePlans } from '../../home/billing/useHomeBillingReads';
import { TeamSection, TeamSectionPageHeader, type TeamSectionRenderHeader } from '../TeamSection';
import { TeamSeatsCheckout } from '../seats/TeamSeatsSection';
import { teamRoleLabel } from '../teamLabels';
import { teamMutationFailureLabel, teamReadFailureLabel } from '../teamMutationPresentation';
import type { TeamSectionContext } from '../teamSectionContext';
import { useTeamReadFailureAction } from '../useTeamReadFailureAction';
import { useTeamOverviewDestinations } from '../teamOverviewDestinations';
import { TeamBillingControls } from './TeamBillingControls';
import {
  seatRequestRoleWords,
  seatRequestSubject,
  renderTeamSeatReviewButton,
  type TeamSeatReviewSubject,
} from './TeamSeatReviewSheet';
import { shownTeamSeatPrice, teamNextBill, teamSeatedCount } from './teamPlanOverviewSummary';
import { useTeamPlanRead } from './useTeamPlanRead';

const DAY_MS = 86_400_000;
const NO_ROWS: readonly TeamMembershipV1[] = Object.freeze([]);

/**
 * Team › Seats (lab `ts2Seats-A/F`): one seat per member and admin, guests free and capped, the requests an owner
 * says yes to, and who holds a seat. A seat follows the role; there are no seat switches. The Home answers this page
 * for the Team's billing owner only.
 */
function TeamSeatsBody(props: Readonly<{ context: TeamSectionContext; renderHeader: TeamSectionRenderHeader }>) {
  const { context } = props;
  const readFailureAction = useTeamReadFailureAction(context.address);
  const locale = getAppFormattingLocale();
  const { destinations, plansState, paidPlansState } = useTeamOverviewDestinations(context.address.serverId, context.team);
  const billingAvailable = destinations.includes('seats');
  const seats = useTeamPlanRead(context, readTeamSeats, billingAvailable);
  const supporterRings = useSupporterRingsForHome(context.address.serverId);
  const roster = useTeamMembersRoster({
    scope: context.scope,
    address: context.address,
    filter: 'all',
    enabled: billingAvailable,
  });
  const rows = roster.rows ?? NO_ROWS;
  const value = seats.value;
  const pageHeader = (
    <TeamSectionPageHeader
      title={t('teams.billing.title')}
      description={t('teams.billing.description')}
      alwaysShowTitle
      teamName={context.team.name}
      homeName={context.homeName}
    />
  );

  if (!billingAvailable && (plansState === 'disabled' || plansState === 'unsupported'
      || (plansState === 'enabled' && paidPlansState && paidPlansState !== 'unknown'))) {
    return <>{pageHeader}{props.renderHeader()}<SurfaceStateCard
      testID="team-seats-unavailable"
      kind="unavailable"
      title={plansState === 'enabled' && paidPlansState === 'enabled'
        ? t('errors.permissionDenied') : t('homeGovernance.billing.sheets.refused.plansUnavailable')}
    /></>;
  }
  if (!value) {
    const unavailable = seats.failure ? (
      <SurfaceStateCard
        testID="team-seats-unavailable"
        kind="unavailable"
        title={teamReadFailureLabel(seats.failure)}
        action={readFailureAction(seats.failure, {
          onPress: seats.reload,
          testIDPrefix: 'team-seats',
        })}
      />
    ) : (
      <SeatsSummary seats={null} context={context} />
    );
    return <>{pageHeader}{props.renderHeader()}{unavailable}</>;
  }
  const price = shownTeamSeatPrice(value);
  const seatPrice = price
    ? formatMinorAmount(price.amountMinor, price.currency, locale)
    : null;
  const guests = rows.filter(
    (membership) =>
      membership.role === 'guest' && membership.status === 'active',
  );
  const review = { context, seats: value, onDecided: seats.reload };
  const teamFree = value.paidSeats === 0;
  // On Team Free a guest takes a place like everyone, so the list is everyone the count says.
  const seated = rows.filter((membership) => teamFree ? membership.role !== 'guest' || membership.status === 'active' : membership.role !== 'guest');
  const allAwaitOwnerApproval = value.pendingRequests.every((request) => request.status === 'pending_approval');
  const person = (membership: TeamMembershipV1) =>
    resolveAccountDisplayName({
      profile: membership.account,
      accountId: membership.accountId,
      viewerAccountId: context.scope.accountId,
    });
  return (
    <>
      {pageHeader}
      {/* A refresh that fails after the first answer keeps the bill on screen under the page's one stale notice. */}
      {props.renderHeader(seats.failure ? [{ failure: seats.failure, retry: seats.reload }] : undefined)}
      <SeatsSummary seats={value} context={context} />
      {value.billingActions ? (
        <TeamBillingControls
          context={context}
          actions={value.billingActions}
          disabled={!context.canMutate || seats.loading}
          reload={seats.reload}
        />
      ) : null}
      {value.pendingRequests.length > 0 ? (
        <ItemGroup
          testID="team-seats-requests"
          title={t(allAwaitOwnerApproval ? 'teams.billing.waitingTitle' : 'teams.billing.requestsLine', {
            count: value.pendingRequests.length,
          })}
          description={
            allAwaitOwnerApproval && seatPrice
              ? t('teams.billing.waitingDescription', { price: seatPrice })
              : undefined
          }
        >
          {value.pendingRequests.map((request) => {
            const subject = seatRequestSubject(
              { requestId: request.id, accountId: request.accountId, requestedRole: request.requestedRole, askedAt: request.createdAt, status: request.status },
              request.profile,
              context.scope.accountId,
            );
            return (
              <Item
                key={request.id}
                testID={`team-seats-request:${request.id}`}
                leftElement={
                  <Avatar
                    id={request.accountId}
                    size={PAGE_LIST_METRICS.rowIdentityMarkPx}
                    imageUrl={
                      subject.kind === 'request' ? subject.avatarUrl : null
                    }
                    supporter={supporterRings && request.profile?.supporter === true}
                  />
                }
                title={subject.name}
                subtitle={
                  request.status === 'pending_confirmation'
                    ? t('teams.billing.requestAdding')
                    : t('teams.billing.requestWaiting', {
                        role: seatRequestRoleWords(request.requestedRole),
                      })
                }
                mode="info"
                showChevron={false}
                accessoryLayout="adaptive"
                rightElement={renderTeamSeatReviewButton({
                  testID: `team-seats-review:${request.id}`,
                  title: t('homeGovernance.overviewPage.review'),
                  disabled: !context.canMutate,
                }, { ...review, subject })}
              />
            );
          })}
        </ItemGroup>
      ) : null}
      {teamFree ? null : (
        <AutoApproveSeats context={context} seats={value} accept={seats.accept} reload={seats.reload} />
      )}
      <ItemGroup
        testID="team-seats-seated"
        title={
          teamFree
            ? t('teams.billing.peopleTitle')
            : t('teams.billing.seatedTitle', { count: teamSeatedCount(value) })
        }
        description={
          teamFree ? undefined : t('teams.billing.seatedDescription')
        }
      >
        {seated.map((membership) => {
          const who = person(membership);
          const suspended = membership.status === 'suspended';
          return (
            <Item
              key={membership.id}
              testID={`team-seats-person:${membership.accountId}`}
              leftElement={
                <Avatar
                  id={membership.accountId}
                  size={PAGE_LIST_METRICS.rowIdentityMarkPx}
                  imageUrl={membership.account.avatarUrl}
                  supporter={supporterRings && membership.account.supporter === true}
                />
              }
              title={who.name}
              subtitle={[
                teamRoleLabel(membership.role),
                who.viewer ? t('teams.members.you') : null,
                suspended ? t('teams.status.suspended') : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              detail={
                teamFree
                  ? undefined
                  : suspended
                    ? t('teams.billing.noSeatSuspended')
                    : t('teams.billing.seat')
              }
              dimmed={suspended}
              mode="info"
              showChevron={false}
            />
          );
        })}
        {roster.hasMore && roster.status !== 'loading' ? (
          <Item
            testID="team-seats-more"
            title={t('teams.billing.showMore')}
            onPress={() => void roster.loadMore()}
            showChevron={false}
          />
        ) : null}
      </ItemGroup>
      {teamFree ? (
        <TeamFreeAdds price={seatPrice} />
      ) : (
        <ItemGroup
          testID="team-seats-guests"
          title={t('teams.billing.guestsTitle', {
            count: value.activeGuestCount,
            cap: paidTeamGuestCapacity(value),
          })}
          description={t('teams.billing.guestsDescription', {
            perSeat: HAPPIER_CLOUD_PAID_TEAM_GUESTS_PER_SEAT,
          })}
        >
          {guests.length === 0 ? (
            <Item
              testID="team-seats-guests-empty"
              title={t('teams.billing.guestsEmpty')}
              mode="info"
              showChevron={false}
            />
          ) : (
            guests.map((membership) => {
              const who = person(membership);
              const subject: TeamSeatReviewSubject = {
                kind: 'guest',
                membershipId: membership.id,
                name: who.name,
                accountId: membership.accountId,
                avatarUrl: membership.account.avatarUrl,
                joinedAt: membership.joinedAt,
              };
              return (
                <Item
                  key={membership.id}
                  testID={`team-seats-guest:${membership.accountId}`}
                  leftElement={
                    <Avatar
                      id={membership.accountId}
                      size={PAGE_LIST_METRICS.rowIdentityMarkPx}
                      imageUrl={membership.account.avatarUrl}
                      supporter={supporterRings && membership.account.supporter === true}
                    />
                  }
                  title={who.name}
                  subtitle={t('teams.billing.guestSince', {
                    date: formatCalendarDate(membership.joinedAt, undefined),
                  })}
                  mode="info"
                  showChevron={false}
                  accessoryLayout="adaptive"
                  rightElement={
                    membership.capabilities.setRole ? renderTeamSeatReviewButton({
                      testID: `team-seats-give:${membership.accountId}`,
                      title: seatPrice ? t('teams.billing.giveSeat', { price: seatPrice }) : t('teams.billing.giveSeatShort'),
                      disabled: !context.canMutate,
                    }, { ...review, subject }) : undefined
                  }
                />
              );
            })
          )}
        </ItemGroup>
      )}
      <TeamSeatsCheckout key={context.address.teamId} context={context} teamFree={teamFree} price={seatPrice}
        checkoutAvailable={value.checkoutAvailable} paymentMayNeedRecovery={value.billingActions?.cancellationAvailable === true}
        full={value.full} reload={seats.reload} />
    </>
  );
}

/** Whether a new person's seat is bought at once or waits for an owner's yes. Off until an owner turns it on, where seats are bought; the phone apps show it. */
function AutoApproveSeats({ context, seats, accept, reload }: Readonly<{ context: TeamSectionContext; seats: TeamSeatsV1; accept: (seats: TeamSeatsV1) => void; reload: () => void }>) {
  // The choice shows at once, until the Home has answered it.
  const [chosen, setChosen] = React.useState<boolean | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const shown = chosen ?? seats.autoApproveSeats;
  const disabled = !context.canMutate || chosen !== null;
  const choose = async (autoApproveSeats: boolean) => {
    setChosen(autoApproveSeats);
    setFailure(null);
    try {
      const outcome = await setTeamPolicy({ scope: context.scope, address: context.address, autoApproveSeats });
      if (outcome.kind === 'succeeded') {
        accept({ ...seats, autoApproveSeats });
        reload();
      } else setFailure(teamMutationFailureLabel(outcome.failure, 'policy'));
    } catch (error) {
      if (isTeamActionApprovalPendingError(error)) context.requestApproval(error.registration);
      else setFailure(t('teams.errors.generic'));
    }
    setChosen(null);
  };
  return (
    <>
      <ItemGroup testID="team-seats-auto-approve">
        <Item
          testID="team-seats-auto-approve-row"
          title={t('teams.billing.autoApproveTitle')}
          subtitle={t('teams.billing.autoApproveBody')}
          subtitleLines={0}
          showChevron={false}
          {...(supportsHostedCheckout() ? {
            accessibilityRole: 'checkbox' as const,
            accessibilityChecked: shown,
            disabled,
            onPress: () => void choose(!shown),
            rightElement: <Switch testID="team-seats-auto-approve-switch" value={shown} disabled={disabled}
              onValueChange={(next) => void choose(next)} />,
          } : { mode: 'info' as const, detail: shown ? t('common.on') : t('common.off') })}
        />
      </ItemGroup>
      {failure ? <SectionButtonRow footnote={failure} footnoteTone="danger" footnoteTestID="team-seats-auto-approve-error">{null}</SectionButtonRow> : null}
    </>
  );
}

/**
 * The page's glance (lab `ts2SeatSummary`): how many seats, what they cost, and one block per seat; under it the
 * guests a seat admits and the requests waiting. Team Free counts people against its free places instead.
 */
function SeatsSummary(
  props: Readonly<{
    seats: TeamSeatsV1 | null;
    context: TeamSectionContext;
  }>,
) {
  const { seats } = props;
  const locale = getAppFormattingLocale();
  const teamFree = seats !== null && seats.paidSeats === 0;
  const blocks =
    seats === null ? 0 : teamFree ? seats.freeSeats : seats.paidSeats;
  const filled =
    seats === null
      ? 0
      : teamFree
        ? seats.activeMemberCount
        : Math.min(teamSeatedCount(seats), seats.paidSeats);
  const price = shownTeamSeatPrice(seats);
  const endedAt = teamFree && seats.billingActions?.periodEndsAt ? Date.parse(seats.billingActions.periodEndsAt) : null;
  const graceDays = useHomePlans(props.context.scope, endedAt !== null)?.graceDays;
  const historyUntil = endedAt !== null && graceDays ? endedAt + graceDays * DAY_MS : null;
  const headline =
    seats === null
      ? ''
      : teamFree
        ? t('teams.billing.freeHeadline')
        : t('teams.billing.seatsHeadline', { count: seats.paidSeats });
  const detail =
    seats === null
      ? ''
      : teamFree
        ? t('teams.billing.freeHeadlineDetail', {
            count: filled,
            max: seats.freeSeats,
          })
        : t('teams.billing.seatsHeadlineDetail');
  const nextAmount = seats ? teamNextBill(seats, locale) : null;
  const nextBill = nextAmount ? t('teams.billing.nextBill', { amount: nextAmount }) : null;
  const spareSeats = seats && price && !teamFree ? seats.paidSeats - filled : 0;
  const sub =
    seats === null
      ? ''
      : teamFree
        ? t('teams.billing.freeSub', { max: seats.freeSeats })
        : price
          ? [t('teams.billing.pricePerSeat', { price: formatMinorAmount(price.amountMinor, price.currency, locale) }), nextBill]
              .filter(Boolean)
              .join(' · ')
          : '';
  return (
    <ItemGroup testID="team-seats-summary">
      <View
        style={styles.summary}
        accessible
        accessibilityLabel={`${headline} ${detail}. ${sub}`}
      >
        <Text
          variant="title"
          emphasis="semiBold"
          style={styles.tabular}
          testID="team-seats-headline"
        >
          {headline}
          {detail ? (
            <Text variant="body" style={styles.secondary}>{` · ${detail}`}</Text>
          ) : null}
        </Text>
        {sub ? (
          <Text variant="body" style={styles.secondary} testID="team-seats-sub">
            {sub}
          </Text>
        ) : null}
        {endedAt !== null && (historyUntil === null || historyUntil > Date.now()) ? (
          <Text variant="body" style={styles.secondary} testID="team-seats-ended">
            {t('teams.billing.planEnded', { date: formatPlanDate(endedAt), until: historyUntil === null ? null : formatPlanDate(historyUntil) })}
          </Text>
        ) : null}
        <View style={styles.blocks} testID="team-seats-blocks">
          {Array.from({ length: blocks }, (_, index) => (
            <View
              key={index}
              style={[styles.block, index < filled ? styles.blockOn : null]}
            />
          ))}
        </View>
        {spareSeats > 0 ? (
          <Text variant="meta" style={styles.secondary} testID="team-seats-spare">
            {t(seats?.billingActions?.cancellationScheduled ? 'teams.billing.spareSeatsEnding' : 'teams.billing.spareSeats', { count: spareSeats })}
          </Text>
        ) : null}
        {seats && !teamFree ? (
          <View style={styles.facts}>
            <View style={styles.fact}>
              <Icon name="person" size={14} color={styles.secondary.color} />
              <Text
                variant="meta"
                style={styles.secondary}
                testID="team-seats-guests-line"
              >
                {t('teams.billing.guestsLine', {
                  count: seats.activeGuestCount,
                  cap: paidTeamGuestCapacity(seats),
                })}
              </Text>
            </View>
            {seats.pendingRequests.length > 0 ? (
              <View style={styles.fact}>
                <Icon name="hand" size={14} color={styles.secondary.color} />
                <Text
                  variant="meta"
                  style={styles.secondary}
                  testID="team-seats-requests-line"
                >
                  {t('teams.billing.requestsLine', {
                    count: seats.pendingRequests.length,
                  })}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </ItemGroup>
  );
}

/** Team Free (lab `ts2Seats-F`): what moving to Team adds. Buying it is the Team checkout's step. */
function TeamFreeAdds(props: Readonly<{ price: string | null }>) {
  return (
    <ItemGroup
      testID="team-seats-with-team"
      title={t('teams.billing.withTeamTitle')}
      description={
        props.price
          ? t('teams.billing.withTeamDescription', { price: props.price })
          : undefined
      }
    >
      <Item
        icon={<Icon name="users" />}
        title={t('teams.billing.withTeamPeople')}
        subtitle={t('teams.billing.withTeamPeopleSub', {
          perSeat: HAPPIER_CLOUD_PAID_TEAM_GUESTS_PER_SEAT,
        })}
        subtitleLines={0}
        mode="info"
        showChevron={false}
      />
      <Item
        icon={<Icon name="lightning" />}
        title={t('teams.billing.withTeamPooled')}
        subtitle={t('teams.billing.withTeamPooledSub')}
        subtitleLines={0}
        mode="info"
        showChevron={false}
      />
      <Item
        icon={<Icon name="star" />}
        title={t('teams.billing.withTeamPro')}
        subtitle={t('teams.billing.withTeamProSub')}
        subtitleLines={0}
        mode="info"
        showChevron={false}
      />
      <Item
        icon={<Icon name="cloud" />}
        title={t('cloudComputers.titlePlural')}
        subtitle={`${t('cloudComputers.planPerMember', {
          hours: formatWithCachedNumberFormatter(CLOUD_TEAM_MEMBER_LIMITS.cloudComputerHoursPerMonth),
        })} · ${t('cloudComputers.preview')}`}
        subtitleLines={0}
        mode="info"
        showChevron={false}
      />
    </ItemGroup>
  );
}

export const TeamSeatsScreen = React.memo(function TeamSeatsScreen(
  props: Readonly<{ serverId: string; teamId: string }>,
) {
  return (
    <TeamSection
      serverId={props.serverId}
      teamId={props.teamId}
      title={t('teams.billing.title')}
      description={t('teams.billing.description')}
      childRendersHeader
    >
      {(context, _header, renderHeader) => <TeamSeatsBody context={context} renderHeader={renderHeader} />}
    </TeamSection>
  );
});

const styles = StyleSheet.create((theme) => ({
  summary: {
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s16,
    gap: theme.space.s8,
  },
  tabular: {
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  secondary: {
    color: theme.colors.text.secondary,
  },
  blocks: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s4,
    paddingTop: theme.space.s4,
  },
  block: {
    flexGrow: 1,
    flexBasis: 24,
    height: 8,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.border.default,
  },
  blockOn: {
    backgroundColor: theme.colors.text.primary,
  },
  facts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: theme.space.s16,
    rowGap: theme.space.s4,
    paddingTop: theme.space.s4,
  },
  fact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
}));

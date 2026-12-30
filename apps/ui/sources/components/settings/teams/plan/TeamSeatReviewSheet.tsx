import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { isTeamActiveSubscriptionRequiredV1, isTeamSeatPriceConfirmationRequiredV1, type TeamRoleV1, type TeamSeatsV1 } from '@happier-dev/protocol/teams';
import type { AccountDisplayProfileV1 } from '@happier-dev/protocol';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { decideTeamSeatRequest, readTeamSeats } from '@/sync/ops/teams/teamSeatOperations';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { reactivateTeamMember, setTeamMemberRole } from '@/sync/ops/teams/teamMemberOperations';
import { t } from '@/text';
import { getAppFormattingLocale, formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { useTeamSeatsCheckout } from '../seats/TeamSeatsSection';
import { teamRoleDescription, teamRoleLabel } from '../teamLabels';
import { teamMutationFailureLabel } from '../teamMutationPresentation';
import type { TeamSectionContext } from '../teamSectionContext';
import { readTeamSeatCost, TeamSeatReceipt, type TeamSeatCost } from './TeamSeatReceipt';
import { useTeamPlanRead } from './useTeamPlanRead';

type SeatedRole = Exclude<TeamRoleV1, 'guest'>;

/** Who the sheet is about: a queued request to approve, a guest to give a seat to, or a suspended person to bring back. */
export type TeamSeatReviewSubject =
  | Readonly<{
      kind: 'request';
      requestId: string;
      requestedRole: TeamRoleV1;
      name: string;
      accountId: string;
      avatarUrl: string | null;
      askedAt: string;
      status?: TeamSeatsV1['pendingRequests'][number]['status'];
    }>
  | Readonly<{
      kind: 'guest';
      membershipId: string;
      /** The role already chosen on the member's page. */
      role?: SeatedRole;
      name: string;
      accountId: string;
      avatarUrl: string | null;
      joinedAt: number;
    }>
  | Readonly<{
      kind: 'suspended';
      membershipId: string;
      name: string;
      accountId: string;
      avatarUrl: string | null;
      joinedAt: number;
    }>;

/** A queued request names its person from the profile its read returned. */
export function seatRequestSubject(
  request: Readonly<{ requestId: string; accountId: string; requestedRole: TeamRoleV1; askedAt: string;
    status?: TeamSeatsV1['pendingRequests'][number]['status'] }>,
  profile: AccountDisplayProfileV1 | null,
  viewerAccountId: string,
): TeamSeatReviewSubject {
  return {
    kind: 'request',
    requestId: request.requestId,
    requestedRole: request.requestedRole,
    name: resolveAccountDisplayName({ profile, accountId: request.accountId, viewerAccountId }).name,
    accountId: request.accountId,
    avatarUrl: profile?.avatarUrl ?? null,
    askedAt: request.askedAt,
    status: request.status,
  };
}

export type TeamSeatReviewProps = Readonly<{
  context: TeamSectionContext;
  subject: TeamSeatReviewSubject;
  /** The billing owner's read: the receipt says what one more seated person costs now and on the next bill. */
  seats: TeamSeatsV1;
  onDecided?: () => void;
}>;

type Phase =
  | Readonly<{ kind: 'choose' }>
  | Readonly<{ kind: 'busy' }>
  | Readonly<{ kind: 'adding' }>
  | Readonly<{ kind: 'done' }>
  | Readonly<{ kind: 'declined' }>;

/**
 * Give a seat (lab `ts2Give-A/R/P/D`): the flow sheet for an owner's yes. A queued request approves as asked; a guest
 * chooses a seated role, or stays a guest; a suspended person comes back as they were. The receipt says what one more
 * seat costs from the next bill, the primary names the charge, and the answer stays in the sheet: added, still being
 * added by billing, or declined. A Team without a running plan has nothing to add a seat to, so there the primary is the
 * way into the Team checkout, and the yes follows once the plan runs.
 */
export function TeamSeatReviewSheet(
  props: TeamSeatReviewProps & CustomModalInjectedProps,
) {
  const { context, subject, onClose, setChrome, onDecided } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const phoneSheet = useIsBottomSheet();
  const locale = getAppFormattingLocale();
  const [role, setRole] = React.useState<SeatedRole | 'guest'>(
    (subject.kind === 'guest' ? subject.role : undefined) ?? 'member',
  );
  const [phase, setPhase] = React.useState<Phase>({ kind: 'choose' });
  const [failure, setFailure] = React.useState<HomeDomainFailure<string> | null>(null);
  const request = subject.kind === 'request';
  const { value: currentSeats, loading: readingPrice, failure: priceReadFailure, reload: reloadSeats } = useTeamPlanRead(context, readTeamSeats);
  const quotedSeats = currentSeats ?? props.seats;
  // Stable between reads: the chrome effect below depends on it.
  const quotedCost = React.useMemo(() => readTeamSeatCost(quotedSeats, locale), [locale, quotedSeats]);
  // The answer keeps the seats and prices the person agreed to; the live read then already counts the added seat.
  const [agreedCost, setAgreedCost] = React.useState<TeamSeatCost | null>(null);
  const cost = agreedCost ?? quotedCost;
  const { seats, monthlyIncrease, renewsAgain } = cost;
  const currentRequest = request
    ? currentSeats?.pendingRequests.find((item) => item.id === subject.requestId)
    : undefined;
  const recovering = request && (currentRequest?.status ?? subject.status) === 'pending_confirmation';
  const reviewEnded = request && currentSeats !== null && !currentRequest;
  const needsPriceConfirmation = failure !== null && isTeamSeatPriceConfirmationRequiredV1(failure.code, failure.details);
  const retryPriceRead = needsPriceConfirmation && (priceReadFailure !== null || !currentSeats);
  const suspended = subject.kind === 'suspended';
  const charges = subject.kind !== 'guest' || role !== 'guest';
  // The Home offers its Team checkout, or calls it full, only while no subscription runs. A waiting request can't be
  // approved then; a role change may still fit the free places, so there the Home's own refusal decides.
  const planMissing = quotedSeats.checkoutAvailable || quotedSeats.full === true;
  const planRefused = failure !== null
    && (failure.code === 'team_seats_required' || isTeamActiveSubscriptionRequiredV1(failure.code, failure.details));
  // Paid seats can be retained while the provider has no subscription. The live seat quote confirms it.
  const planRefusalResolved = planRefused && !readingPrice && priceReadFailure === null
    && currentSeats?.nextSeatBuysSeat !== undefined && currentSeats.paidSeats > 0;
  const message = failure && !planRefusalResolved && !(recovering && failure.code === 'provider_unavailable')
    ? teamMutationFailureLabel(failure, 'seat')
    : null;
  const needsPlan = planMissing && charges && (request || planRefused);
  const checkout = useTeamSeatsCheckout(context, reloadSeats);
  const { awaitingPayment, busy: openingCheckout, feedback: checkoutFeedback } = checkout;
  const continueCheckout = useEventCallback(() => void checkout.continueCheckout());
  const dismissCheckout = useEventCallback(checkout.dismiss);
  React.useEffect(() => {
    if (!planMissing && awaitingPayment) dismissCheckout();
    if (planRefusalResolved) setFailure(null);
  }, [awaitingPayment, dismissCheckout, planMissing, planRefusalResolved]);

  React.useEffect(() => {
    if (reviewEnded && (phase.kind === 'choose' || phase.kind === 'adding')) onClose();
  }, [onClose, phase.kind, reviewEnded]);

  const finish = React.useCallback(
    (status: 'confirmed' | 'pending_confirmation' | 'cancelled') => {
      onDecided?.();
      setPhase({
        kind:
          status === 'confirmed'
            ? 'done'
            : status === 'pending_confirmation'
              ? 'adding'
              : 'declined',
      });
    },
    [onDecided],
  );

  // The Home's refusal stays beside the choice in the Team's own failure words; declining the approval says nothing.
  const refused = React.useCallback((failure: HomeDomainFailure<string>) => {
    setPhase({ kind: 'choose' });
    setAgreedCost(null);
    setFailure(failure);
    if (failure.code === 'provider_unavailable' || failure.code === 'team_seats_required'
      || isTeamSeatPriceConfirmationRequiredV1(failure.code, failure.details)
      || isTeamActiveSubscriptionRequiredV1(failure.code, failure.details)) {
      reloadSeats();
    }
  }, [reloadSeats]);

  const decide = React.useCallback(
    async (requestId: string, decision: 'approve' | 'reject', shownCost?: TeamSeatCost) => {
      const outcome = await decideTeamSeatRequest({
        scope: context.scope,
        address: context.address,
        requestId,
        decision,
        renewalShown: shownCost?.renewsAgain,
        purchaseShown: shownCost?.purchaseShown,
      });
      if (outcome.kind === 'succeeded') return finish(outcome.value);
      if (outcome.kind === 'approvalPending') return onClose();
      refused(outcome.failure);
    },
    [context.address, context.scope, finish, onClose, refused],
  );

  const confirm = React.useCallback(async () => {
    if (phase.kind !== 'choose' || reviewEnded) return;
    if (!charges) return onClose();
    if (needsPriceConfirmation && readingPrice) return;
    if (retryPriceRead) return reloadSeats();
    setFailure(null);
    setAgreedCost(cost);
    setPhase({ kind: 'busy' });
    if (subject.kind === 'request') return decide(subject.requestId, 'approve', cost);
    const target = {
      scope: context.scope,
      address: context.address,
      membershipId: subject.membershipId,
      approveSeat: true,
      renewalShown: cost.renewsAgain,
      purchaseShown: cost.purchaseShown,
      onApprovalSucceeded: onDecided,
    };
    let changed: Awaited<ReturnType<typeof setTeamMemberRole>>;
    try {
      changed = subject.kind === 'suspended'
        ? await reactivateTeamMember(target)
        : await setTeamMemberRole({ ...target, role });
    } catch (cause) {
      if (!isTeamActionApprovalPendingError(cause)) throw cause;
      context.requestApproval(cause.registration);
      return onClose();
    }
    if (changed.kind === 'seatPending') return finish('pending_confirmation');
    if (changed.kind === 'succeeded') return finish('confirmed');
    refused(changed.failure);
  }, [
    charges,
    context,
    cost,
    decide,
    finish,
    needsPriceConfirmation,
    onClose,
    onDecided,
    phase.kind,
    readingPrice,
    refused,
    reloadSeats,
    retryPriceRead,
    reviewEnded,
    role,
    subject,
  ]);

  const decline = React.useCallback(async () => {
    if (subject.kind !== 'request' || phase.kind !== 'choose' || reviewEnded) return onClose();
    setFailure(null);
    setPhase({ kind: 'busy' });
    await decide(subject.requestId, 'reject');
  }, [decide, onClose, phase.kind, reviewEnded, subject]);

  const settled =
    phase.kind === 'adding' ||
    phase.kind === 'done' ||
    phase.kind === 'declined';
  const title =
    phase.kind === 'done'
      ? t('teams.billing.doneTitle', { name: subject.name })
      : phase.kind === 'adding'
        ? t('teams.billing.addingTitle')
        : phase.kind === 'declined'
          ? t('teams.billing.declinedTitle')
          : request
            ? t('teams.billing.reviewTitle', { name: subject.name })
            : suspended
              ? t('teams.members.reactivateTitle', { name: subject.name })
              : t('teams.billing.giveTitle', { name: subject.name });
  const asksForPlan = needsPlan && !settled;
  const subtitle = asksForPlan ? (planRefused ? message ?? undefined : t('teams.billing.activePlanNeeded'))
    : needsPriceConfirmation ? message ?? undefined : recovering
    ? phase.kind === 'declined' ? t('teams.billing.declinedLead')
      : phase.kind === 'done' ? undefined : t('teams.billing.requestAdding')
    : phase.kind === 'done'
      ? t('teams.billing.doneLead', { team: context.team.name, count: seats })
      : phase.kind === 'adding'
        ? t('teams.billing.addingLead', {
            team: context.team.name,
            count: seats,
          })
        : phase.kind === 'declined'
          ? t('teams.billing.declinedLead')
          : request
            ? t('teams.billing.reviewLead')
            : suspended
              ? t('teams.billing.suspendedSeatSub')
              : t('teams.billing.giveLead');
  const primaryTitle = recovering || retryPriceRead ? t('common.retry') : !charges
    ? t('common.done')
    : request
      ? t('teams.billing.approve', { price: monthlyIncrease ?? '' })
      : suspended
        ? [t('teams.members.reactivate'), monthlyIncrease ? `+${t('teams.billing.perMonthShort', { price: monthlyIncrease })}` : null]
          .filter(Boolean).join(' · ')
        : t('teams.billing.give', { price: monthlyIncrease ?? '' });

  const note = React.useMemo(
    () => (
      <Text
        variant="meta"
        style={styles.secondary}
        testID="team-seat-review-note"
      >
        {!asksForPlan ? t('teams.billing.billedMonthly')
          : awaitingPayment ? t('planSurface.checkoutPendingTitle')
            : cost.monthlyRate ? t('teams.seats.checkoutHelp', { price: cost.monthlyRate }) : null}
      </Text>
    ),
    [asksForPlan, awaitingPayment, cost.monthlyRate],
  );
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      title,
      subtitle,
      testID: 'team-seat-review',
      scrollHost: 'bounded',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: settled ? (
        <ModalCardFooterActions>
          <RoundButton
            size="small"
            title={t('common.done')}
            onPress={onClose}
            testID="team-seat-review-done"
          />
        </ModalCardFooterActions>
      ) : asksForPlan ? (
        <ModalCardFooterActions {...(phoneSheet || quotedSeats.full ? {} : { lead: note })}>
          <RoundButton
            size="small"
            display="inverted"
            title={awaitingPayment ? t('planSurface.cancel') : request ? t('teams.billing.decline') : t('teams.billing.notNow')}
            disabled={openingCheckout || phase.kind === 'busy'}
            onPress={() => awaitingPayment ? dismissCheckout() : void decline()}
            testID={awaitingPayment ? 'team-seat-review-checkout-cancel' : 'team-seat-review-decline'}
          />
          {quotedSeats.full && !awaitingPayment ? (
            <Text variant="meta" emphasis="semiBold" testID="team-seat-review-full">{t('planSurface.planFull')}</Text>
          ) : (
            <RoundButton
              size="small"
              testID={awaitingPayment ? 'team-seat-review-check-again' : 'team-seat-review-start-plan'}
              title={awaitingPayment ? t('planSurface.checkAgain') : t('teams.seats.moveToTeam')}
              loading={openingCheckout}
              disabled={phase.kind === 'busy'}
              onPress={continueCheckout}
            />
          )}
        </ModalCardFooterActions>
      ) : (
        <ModalCardFooterActions
          {...(phoneSheet || !charges || recovering ? {} : { lead: note })}
        >
          <RoundButton
            size="small"
            display="inverted"
            title={
              request ? t('teams.billing.decline') : t('teams.billing.notNow')
            }
            disabled={phase.kind === 'busy'}
            onPress={() => void decline()}
            testID="team-seat-review-decline"
          />
          <RoundButton
            size="small"
            testID="team-seat-review-confirm"
            title={primaryTitle}
            loading={phase.kind === 'busy' || Boolean(needsPriceConfirmation && readingPrice)}
            onPress={() => void confirm()}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [
    asksForPlan,
    awaitingPayment,
    charges,
    confirm,
    continueCheckout,
    decline,
    dismissCheckout,
    needsPriceConfirmation,
    note,
    onClose,
    openingCheckout,
    phase.kind,
    phoneSheet,
    primaryTitle,
    quotedSeats.full,
    readingPrice,
    recovering,
    request,
    setChrome,
    settled,
    subtitle,
    title,
  ]);

  const receipt = <TeamSeatReceipt cost={cost} testID="team-seat-review-receipt" />;
  const when = formatWithCachedDateTimeFormatter(
    subject.kind === 'request' ? Date.parse(subject.askedAt) : subject.joinedAt,
    locale,
    { day: 'numeric', month: 'short' },
  );
  if (settled) {
    return (
      <View style={styles.body} testID="team-seat-review-result">
        {phase.kind === 'declined' ? null : receipt}
      </View>
    );
  }
  return (
    <View style={styles.body} testID="team-seat-review-body">
      <View style={styles.who} testID="team-seat-review-who">
        <Avatar
          id={subject.accountId}
          size={28}
          imageUrl={subject.avatarUrl}
        />
        <View style={styles.whoText}>
          <Text variant="label" emphasis="medium" style={styles.name} testID="team-seat-review-name">
            {subject.name}
          </Text>
          <Text variant="meta" style={styles.secondary}>
            {subject.kind === 'request'
              ? t('teams.billing.askedOn', {
                  role: seatRequestRoleWords(subject.requestedRole),
                  date: when,
                })
              : subject.kind === 'suspended'
                ? t('teams.members.joined', { when })
                : t('teams.billing.guestSince', { date: when })}
          </Text>
        </View>
      </View>
      {subject.kind === 'guest' ? (
        <HappierRadioChoiceList<SeatedRole | 'guest'>
          presentation="rows"
          theme={pluginTheme}
          accessibilityLabel={t('teams.billing.roleLabel')}
          testIDPrefix="team-seat-review-role"
          value={role}
          onChange={setRole}
          disabled={phase.kind === 'busy'}
          options={[
            ...(subject.role === 'owner' ? [{
              id: 'owner' as const,
              title: teamRoleLabel('owner'),
              description: teamRoleDescription('owner'),
              trailing: monthlyIncrease ? `+${monthlyIncrease}` : undefined,
              trailingUnit: t('teams.billing.perMonthUnit'),
              ...(role === 'owner' ? { detail: receipt } : {}),
            }] : []),
            {
              id: 'member',
              title: t('teams.billing.roleMember'),
              description: t('teams.billing.roleMemberSub'),
              trailing: monthlyIncrease ? `+${monthlyIncrease}` : undefined,
              trailingUnit: t('teams.billing.perMonthUnit'),
              ...(role === 'member' ? { detail: receipt } : {}),
            },
            {
              id: 'admin',
              title: t('teams.billing.roleAdmin'),
              description: t('teams.billing.roleAdminSub', {
                team: context.team.name,
              }),
              trailing: monthlyIncrease ? `+${monthlyIncrease}` : undefined,
              trailingUnit: t('teams.billing.perMonthUnit'),
              ...(role === 'admin' ? { detail: receipt } : {}),
            },
            {
              id: 'guest',
              title: t('teams.billing.keepGuest'),
              description: t('teams.billing.keepGuestSub'),
              tag: t('teams.billing.now'),
              trailing: t('teams.billing.free'),
            },
          ]}
        />
      ) : asksForPlan ? null : (
        receipt
      )}
      {renewsAgain && charges ? (
        <Text variant="meta" style={styles.secondary} testID="team-seat-review-renews">
          {t('planSurface.renewsAgain')}
        </Text>
      ) : null}
      {asksForPlan && checkoutFeedback ? (
        <Text variant="body" style={checkoutFeedback.tone === 'danger' ? styles.error : styles.secondary}
          accessibilityLiveRegion="polite" testID="team-seat-review-checkout-message">
          {checkoutFeedback.message}
        </Text>
      ) : null}
      {message && !needsPriceConfirmation && !(asksForPlan && planRefused) ? (
        <Text
          variant="body"
          style={styles.error}
          testID="team-seat-review-message"
        >
          {message}
        </Text>
      ) : null}
      {phoneSheet && charges && !(asksForPlan && quotedSeats.full) ? note : null}
    </View>
  );
}

/** "as a member": the role a seat is asked for, as it reads after a name. */
export function seatRequestRoleWords(role: TeamRoleV1): string {
  return role === 'owner'
    ? t('teams.billing.asOwner')
    : role === 'admin'
      ? t('teams.billing.asAdmin')
      : t('teams.billing.asMember');
}

export function renderTeamSeatReviewButton(
  button: Readonly<{ testID: string; title: string; disabled: boolean }>,
  review: TeamSeatReviewProps,
): React.ReactElement | undefined {
  if (!supportsHostedCheckout()) return undefined;
  return (
    <RoundButton
      {...button}
      size="small"
      display="secondary"
      onPress={() => showTeamSeatReview(review)}
    />
  );
}

export function showTeamSeatReview(params: TeamSeatReviewProps): void {
  Modal.show({
    component: TeamSeatReviewSheet,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      dimensions: { size: 'md' },
    },
    props: params,
  });
}

const styles = StyleSheet.create((theme) => ({
  body: {
    paddingHorizontal: theme.space.s24,
    gap: theme.space.s20,
  },
  who: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  whoText: {
    flex: 1,
    gap: theme.space.s2,
  },
  name: {
    color: theme.colors.text.primary,
  },
  secondary: {
    color: theme.colors.text.secondary,
  },
  error: {
    color: theme.colors.state.danger.foreground,
  },
}));

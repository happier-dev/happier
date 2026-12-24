import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierMetadata,
  HappierRadioChoiceList,
} from '@happier-dev/plugin-ui/presentation';
import type { TeamRoleV1, TeamSeatsV1 } from '@happier-dev/protocol/teams';
import type { AccountDisplayProfileV1 } from '@happier-dev/protocol';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { decideTeamSeatRequest } from '@/sync/ops/teams/teamSeatOperations';
import { setTeamMemberRole } from '@/sync/ops/teams/teamMemberOperations';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { teamMutationFailureLabel } from '../teamMutationPresentation';
import type { TeamSectionContext } from '../teamSectionContext';
import { shownTeamSeatPrice, teamNextBill, teamSeatedCount } from './teamPlanOverviewSummary';

type SeatedRole = Extract<TeamRoleV1, 'member' | 'admin'>;

/** Who the sheet is about: a queued request to approve, or a guest to give a seat to. */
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
 * chooses Member or Admin, or stays a guest. The receipt says what one more seat costs from the next bill, the primary
 * names the charge, and the answer stays in the sheet: added, still being added by billing, or declined.
 */
export function TeamSeatReviewSheet(
  props: TeamSeatReviewProps & CustomModalInjectedProps,
) {
  const { context, subject, onClose, setChrome, onDecided } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const phoneSheet = useIsBottomSheet();
  const locale = getPreferredLanguage();
  const [role, setRole] = React.useState<SeatedRole | 'guest'>('member');
  const [phase, setPhase] = React.useState<Phase>({ kind: 'choose' });
  const [message, setMessage] = React.useState<string | null>(null);
  const { paidSeats, nextSeatDueNowMinor } = props.seats;
  const price = shownTeamSeatPrice(props.seats);
  const seatPrice = price
    ? formatMinorAmount(price.amountMinor, price.currency, locale)
    : null;
  // Someone new takes a seat the Team already pays for before another one is bought.
  const seatedAfter = teamSeatedCount(props.seats) + 1;
  const seats = Math.max(paidSeats, seatedAfter);
  // Buying a seat for a plan set to end turns its renewal on again; filling a paid one lets it end.
  // Polar can already hold a seat the Home hasn't recorded yet, so the amount due decides when it is known.
  const buysSeat = nextSeatDueNowMinor === undefined ? seats > paidSeats : nextSeatDueNowMinor > 0;
  const renewsAgain = buysSeat && props.seats.billingActions?.cancellationScheduled === true;
  const nextTotal = teamNextBill(renewsAgain ? { ...props.seats, billingActions: undefined } : props.seats, seatedAfter, locale);
  const dueNowAmount = price && nextSeatDueNowMinor !== undefined
    ? formatMinorAmount(nextSeatDueNowMinor, price.currency, locale)
    : null;
  // A discount, an open balance or the moment of the charge can move it a little; a paid seat costs nothing for certain.
  const dueNow = dueNowAmount && nextSeatDueNowMinor ? t('teams.billing.aboutAmount', { amount: dueNowAmount }) : dueNowAmount;
  // A seat that ends with the plan adds nothing to a monthly bill.
  const monthlyIncrease = nextTotal ? seatPrice : null;
  const request = subject.kind === 'request';
  const recovering = request && subject.status === 'pending_confirmation';
  const charges = request || role !== 'guest';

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
    setMessage(teamMutationFailureLabel(failure, 'seat'));
  }, []);

  const decide = React.useCallback(
    async (requestId: string, decision: 'approve' | 'reject') => {
      const outcome = await decideTeamSeatRequest({
        scope: context.scope,
        address: context.address,
        requestId,
        decision,
      });
      if (outcome.kind === 'succeeded') return finish(outcome.value);
      if (outcome.kind === 'approvalPending') return onClose();
      refused(outcome.failure);
    },
    [context.address, context.scope, finish, onClose, refused],
  );

  const confirm = React.useCallback(async () => {
    if (phase.kind !== 'choose') return;
    if (!charges) return onClose();
    setMessage(null);
    setPhase({ kind: 'busy' });
    if (subject.kind === 'request') return decide(subject.requestId, 'approve');
    // Giving a seat is the guest's new role; a hosted Team queues it, and this owner's yes is the approval.
    const changed = await setTeamMemberRole({
      scope: context.scope,
      address: context.address,
      membershipId: subject.membershipId,
      role: role as SeatedRole,
    });
    if (changed.kind === 'seatPending')
      return decide(changed.requestId, 'approve');
    if (changed.kind === 'succeeded') return finish('confirmed');
    refused(changed.failure);
  }, [
    charges,
    context.address,
    context.scope,
    decide,
    finish,
    onClose,
    phase.kind,
    refused,
    role,
    subject,
  ]);

  const decline = React.useCallback(async () => {
    if (subject.kind !== 'request' || phase.kind !== 'choose') return onClose();
    setMessage(null);
    setPhase({ kind: 'busy' });
    await decide(subject.requestId, 'reject');
  }, [decide, onClose, phase.kind, subject]);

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
            : t('teams.billing.giveTitle', { name: subject.name });
  const subtitle = recovering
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
            : t('teams.billing.giveLead');
  const primaryTitle = recovering ? t('common.retry') : !charges
    ? t('common.done')
    : request
      ? t('teams.billing.approve', { price: monthlyIncrease ?? '' })
      : t('teams.billing.give', { price: monthlyIncrease ?? '' });

  const note = React.useMemo(
    () => (
      <Text
        variant="meta"
        style={styles.secondary}
        testID="team-seat-review-note"
      >
        {t('teams.billing.billedMonthly')}
      </Text>
    ),
    [],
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
            loading={phase.kind === 'busy'}
            onPress={() => void confirm()}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [
    charges,
    confirm,
    decline,
    note,
    onClose,
    phase.kind,
    phoneSheet,
    primaryTitle,
    recovering,
    request,
    setChrome,
    settled,
    subtitle,
    title,
  ]);

  const glyph = (name: React.ComponentProps<typeof Icon>['name']) => (
    <Icon name={name} size={13} color={theme.colors.text.secondary} />
  );
  const receipt =
    dueNow || nextTotal ? (
      <HappierMetadata
        presentation="leaders"
        theme={pluginTheme}
        testID="team-seat-review-receipt"
        entries={[
          {
            label: t('teams.billing.receiptSeats'),
            value: buysSeat ? `${paidSeats} → ${seats}` : `${seats}`,
            glyph: glyph('users'),
          },
          ...(dueNow ? [{
            label: t('planSurface.estimatedBeforeTax'),
            value: dueNow,
            glyph: glyph('credit-card'),
          }] : []),
          ...(nextTotal ? [{
            label: t('teams.billing.receiptNextBill'),
            value: t('teams.billing.perMonth', { amount: nextTotal }),
            glyph: glyph('calendar'),
          }] : []),
        ]}
      />
    ) : null;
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
          monogram={subject.name}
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
      ) : (
        receipt
      )}
      {renewsAgain && charges ? (
        <Text variant="meta" style={styles.secondary} testID="team-seat-review-renews">
          {t('planSurface.renewsAgain')}
        </Text>
      ) : null}
      {message ? (
        <Text
          variant="body"
          style={styles.error}
          testID="team-seat-review-message"
        >
          {message}
        </Text>
      ) : null}
      {phoneSheet && charges ? note : null}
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

function showTeamSeatReview(params: TeamSeatReviewProps): void {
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

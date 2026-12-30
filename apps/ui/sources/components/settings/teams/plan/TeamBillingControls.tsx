import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import {
  TEAM_BILLING_CANCEL_ACTION_ID_V1,
  TEAM_BILLING_PORTAL_OPEN_ACTION_ID_V1,
  TeamBillingCancellationV1Schema,
  type TeamSeatsV1,
} from '@happier-dev/protocol/teams';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { Modal } from '@/modal';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { formatPlanDate } from '@/components/plans/planSurfaceCopy';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { isTeamActionApprovalPendingError, runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';

import { teamMutationFailureLabel } from '../teamMutationPresentation';
import type { TeamSectionContext } from '../teamSectionContext';

/** Opens the provider's portal, or says why it could not. */
async function openTeamBillingPortal(context: TeamSectionContext): Promise<string | null> {
  try {
    const outcome = await runTeamAction({
      actionId: TEAM_BILLING_PORTAL_OPEN_ACTION_ID_V1,
      scope: context.scope,
      input: { v: 1, teamId: context.address.teamId },
      parse: () => null,
    });
    return outcome.kind === 'failed' ? teamMutationFailureLabel(outcome.failure, 'billing_portal') : null;
  } catch (error) {
    if (!isTeamActionApprovalPendingError(error)) return t('teams.billing.portalFailed');
    context.requestApproval(error.registration);
    return null;
  }
}

/** The Team page's line for a bill that was not paid; the portal, where the card is fixed, is on the web only. */
export function TeamPaymentOverdueRow({ context, portalAvailable }: Readonly<{ context: TeamSectionContext; portalAvailable: boolean }>) {
  const { theme } = useUnistyles();
  const [failure, setFailure] = React.useState<string | null>(null);
  return (
    <Item
      testID="team-overview-attention-payment"
      icon={<Icon name="warning" color={theme.colors.state.danger.foreground} />}
      title={t('teams.billing.paymentOverdueTitle')}
      subtitle={failure ?? t('teams.billing.paymentOverdueBody')}
      subtitleLines={0}
      mode="info"
      showChevron={false}
      accessoryLayout="adaptive"
      rightElement={portalAvailable && supportsHostedCheckout() ? (
        <RoundButton testID="team-overview-attention-payment-portal" title={t('teams.billing.openPortal')}
          size="small" display="secondary" action={async () => { setFailure(null); setFailure(await openTeamBillingPortal(context)); }} />
      ) : undefined}
    />
  );
}

export function TeamBillingControls({ context, actions, disabled, reload }: Readonly<{
  context: TeamSectionContext;
  actions: NonNullable<TeamSeatsV1['billingActions']>;
  disabled: boolean;
  reload: () => void;
}>) {
  const [failure, setFailure] = React.useState<string | null>(null);
  const [cancelled, setCancelled] = React.useState(false);
  const mounted = useMountedRef();
  const { portalAvailable, cancellationAvailable, cancellationPending, cancellationScheduled, paymentOverdue, periodEndsAt } = actions;
  const endsOn = periodEndsAt ? t('planSurface.planEndsLine', { date: formatPlanDate(Date.parse(periodEndsAt)) }) : null;
  // The payer can be ending while another Team subscription still renews.
  const teamCancellationScheduled = !cancellationAvailable && cancellationScheduled;
  const cancellationStatus = cancellationPending
    ? t('teams.billing.cancellationPending')
    : teamCancellationScheduled ? t('teams.billing.cancellationScheduled') : null;
  const cancellationEnd = !cancellationPending && teamCancellationScheduled ? endsOn : null;
  if (!supportsHostedCheckout()) {
    return cancellationStatus ? (
      <ItemGroup surface="none">
        <Item title={cancellationStatus} titleLines={0} subtitle={cancellationEnd ?? undefined} subtitleLines={0}
          mode="info" showChevron={false} />
      </ItemGroup>
    ) : null;
  }
  const status = paymentOverdue
    ? t('teams.billing.paymentOverdueBody')
    : cancellationStatus
      ? [cancellationStatus, cancellationEnd].filter(Boolean).join(' ')
      : cancelled && !cancellationAvailable ? t('teams.billing.subscriptionCancelled') : null;
  if (!portalAvailable && !cancellationAvailable && !status && !failure) return null;

  const openPortal = async () => {
    setFailure(null);
    setFailure(await openTeamBillingPortal(context));
  };

  const cancel = async () => {
    const confirmed = await Modal.confirm(
      t('teams.billing.cancelSubscriptionTitle', { team: context.team.name }),
      [t('teams.billing.cancelSubscriptionBody'), endsOn].filter(Boolean).join('\n\n'),
      {
        confirmText: t('teams.billing.cancelSubscription'),
        cancelText: t('teams.billing.keepSubscription'),
        destructive: true,
      },
    );
    if (!confirmed || !mounted.current) return;
    setFailure(null);
    const onSettled = ({ status }: ReturnType<typeof TeamBillingCancellationV1Schema.parse>) => {
      if (!mounted.current) return;
      setCancelled(status === 'cancelled');
      reload();
    };
    try {
      const outcome = await runTeamAction({
        actionId: TEAM_BILLING_CANCEL_ACTION_ID_V1,
        scope: context.scope,
        input: { v: 1, teamId: context.address.teamId },
        approval: 'surface_confirmed',
        outputSchema: TeamBillingCancellationV1Schema,
        onApprovalSucceeded: onSettled,
        onApprovalFailed: (errorCode, failure) => {
          setFailure(teamMutationFailureLabel(homeDomainFailureFromActionFailure(
            failure ?? { errorCode },
            TEAM_BILLING_CANCEL_ACTION_ID_V1,
          )));
        },
      });
      if (outcome.kind === 'succeeded') onSettled(outcome.value);
      else {
        setFailure(teamMutationFailureLabel(outcome.failure));
        if (outcome.failure.kind === 'outcome_unknown') reload();
      }
    } catch (error) {
      if (isTeamActionApprovalPendingError(error)) context.requestApproval(error.registration);
      else setFailure(t('teams.errors.generic'));
    }
  };

  return (
    <ItemGroup surface="none">
      <SectionButtonRow footnote={failure ?? status} footnoteTone={failure || paymentOverdue ? 'danger' : 'secondary'}>
        {portalAvailable ? (
          <RoundButton testID="team-billing-portal" title={t('teams.billing.openPortal')}
            size="small" display="secondary" disabled={disabled} action={openPortal} />
        ) : null}
        {cancellationAvailable ? (
          <RoundButton testID="team-billing-cancel" title={t('teams.billing.cancelSubscription')}
            size="small" display="quietDestructive" disabled={disabled} action={cancel} />
        ) : null}
      </SectionButtonRow>
    </ItemGroup>
  );
}

import * as React from 'react';
import {
  TEAM_BILLING_CANCEL_ACTION_ID_V1,
  TEAM_BILLING_PORTAL_OPEN_ACTION_ID_V1,
  TeamBillingCancellationV1Schema,
  type TeamSeatsV1,
} from '@happier-dev/protocol/teams';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { Modal } from '@/modal';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { isTeamActionApprovalPendingError, runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';

import { teamMutationFailureLabel } from '../teamMutationPresentation';
import type { TeamSectionContext } from '../teamSectionContext';

export function TeamBillingControls({ context, actions, disabled, reload }: Readonly<{
  context: TeamSectionContext;
  actions: NonNullable<TeamSeatsV1['billingActions']>;
  disabled: boolean;
  reload: () => void;
}>) {
  const [failure, setFailure] = React.useState<string | null>(null);
  const [cancelled, setCancelled] = React.useState(false);
  const mounted = useMountedRef();
  const { portalAvailable, cancellationAvailable, cancellationPending, cancellationScheduled } = actions;
  const status = cancellationScheduled
    ? t('teams.billing.cancellationScheduled')
    : cancellationPending
      ? t('teams.billing.cancellationPending')
      : cancelled && !cancellationAvailable ? t('teams.billing.subscriptionCancelled') : null;
  if (!supportsHostedCheckout() || (!portalAvailable && !cancellationAvailable && !status && !failure)) return null;

  const openPortal = async () => {
    setFailure(null);
    try {
      const outcome = await runTeamAction({
        actionId: TEAM_BILLING_PORTAL_OPEN_ACTION_ID_V1,
        scope: context.scope,
        input: { v: 1, teamId: context.address.teamId },
        parse: () => null,
      });
      if (outcome.kind === 'failed') setFailure(teamMutationFailureLabel(outcome.failure, 'billing_portal'));
    } catch (error) {
      if (isTeamActionApprovalPendingError(error)) context.requestApproval(error.registration);
      else setFailure(t('teams.billing.portalFailed'));
    }
  };

  const cancel = async () => {
    const confirmed = await Modal.confirm(
      t('teams.billing.cancelSubscriptionTitle', { team: context.team.name }),
      t('teams.billing.cancelSubscriptionBody'),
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
      <SectionButtonRow footnote={failure ?? status} footnoteTone={failure ? 'danger' : 'secondary'}>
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

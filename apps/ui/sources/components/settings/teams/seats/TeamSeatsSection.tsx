import * as React from 'react';
import { TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/teams';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { isTeamActionApprovalPendingError, runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';

import { teamMutationFailureLabel } from '../teamMutationPresentation';
import type { TeamSectionContext } from '../teamSectionContext';

export async function openTeamSeatsCheckout(context: TeamSectionContext): Promise<string | null> {
    try {
        const result = await runTeamAction({
            actionId: TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
            scope: context.scope,
            input: { v: 1, teamId: context.address.teamId },
            parse: () => null,
        });
        return result.kind === 'failed' ? teamMutationFailureLabel(result.failure) : null;
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) context.requestApproval(error.registration);
        else return t('teams.seats.checkoutFailed');
        return null;
    }
}

export function TeamSeatsCheckout({ context }: Readonly<{ context: TeamSectionContext }>) {
    const [pending, setPending] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);

    if (!supportsHostedCheckout() || !context.canMutate) return null;

    const checkout = async () => {
        if (pending) return;
        setPending(true);
        setFailure(await openTeamSeatsCheckout(context));
        setPending(false);
    };

    return (
        <ItemGroup surface="none">
            <RoundButton testID="team-seats-checkout" title={t('teams.seats.checkout')} loading={pending} onPress={() => void checkout()} />
            {failure ? <Text accessibilityRole="alert">{failure}</Text> : null}
        </ItemGroup>
    );
}

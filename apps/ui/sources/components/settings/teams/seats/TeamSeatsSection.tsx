import * as React from 'react';
import { TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/teams';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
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

/**
 * The way into hosted seat checkout (lab `ts2Seats-F`): one compact button at the end of the page, with the
 * line that says what happens there beside it. A Team on Team Free moves to Team; a paid Team adds seats.
 */
export function TeamSeatsCheckout({ context, teamFree, price }: Readonly<{
    context: TeamSectionContext;
    teamFree: boolean;
    price: string | null;
}>) {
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
        <SectionButtonRow
            footnote={failure ?? (price ? t('teams.seats.checkoutHelp', { price }) : null)}
            footnoteTone={failure ? 'danger' : 'secondary'}
            footnoteTestID="team-seats-checkout-note"
        >
            <RoundButton testID="team-seats-checkout" size="small"
                title={teamFree ? t('teams.seats.moveToTeam') : t('teams.seats.checkout')}
                loading={pending} onPress={() => void checkout()} />
        </SectionButtonRow>
    );
}

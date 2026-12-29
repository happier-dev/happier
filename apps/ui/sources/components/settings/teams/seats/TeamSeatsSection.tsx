import * as React from 'react';
import { BILLING_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { BillingRefreshResultV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1, TeamBillingCheckoutOpenedV1Schema } from '@happier-dev/protocol/teams';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { isTeamActionApprovalPendingError, runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';

import { teamMutationFailureLabel } from '../teamMutationPresentation';
import type { TeamSectionContext } from '../teamSectionContext';

export function useTeamSeatsCheckout(context: TeamSectionContext, reloadPlan?: () => void, recoverPayment = false) {
    const [busy, setBusy] = React.useState(false);
    const [feedback, setFeedback] = React.useState<Readonly<{ message: string; tone: 'secondary' | 'danger' }> | null>(null);
    const [checkoutId, setCheckoutId] = React.useState<string>();
    const teamId = context.address.teamId;
    // A declined approval has no failure to show.
    const setFailure = (message: string | null) => setFeedback(message ? { message, tone: 'danger' } : null);

    const continueCheckout = async () => {
        if (busy) return;
        setBusy(true);
        setFeedback(null);
        try {
            if (!checkoutId && !recoverPayment) {
                const acceptCheckout = (result: { checkoutId?: string }) => setCheckoutId(result.checkoutId);
                const open = (receiptEmail?: string) => runTeamAction({
                    actionId: TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
                    scope: context.scope,
                    input: { v: 1, teamId, ...(receiptEmail ? { receiptEmail } : {}) },
                    outputSchema: TeamBillingCheckoutOpenedV1Schema,
                    onApprovalSucceeded: acceptCheckout,
                });
                let result = await open();
                // Until the Team has paid, the Home asks when the owner has no single verified e-mail or Polar refused it.
                while (result.kind === 'failed'
                    && (result.failure.code === 'receipt_email_required' || result.failure.code === 'receipt_email_refused')) {
                    const refused = result.failure.code === 'receipt_email_refused';
                    const receiptEmail = (await Modal.prompt(
                        t('teams.seats.receiptEmailTitle'),
                        [refused ? t('teams.seats.receiptEmailRefused') : null, t('teams.seats.receiptEmailHelp')].filter(Boolean).join(' '),
                        { placeholder: t('teams.invitations.emailPlaceholder'), confirmText: t('common.continue'), inputType: 'email-address' },
                    ))?.trim();
                    if (!receiptEmail) {
                        if (refused) setFailure(teamMutationFailureLabel(result.failure));
                        return;
                    }
                    result = await open(receiptEmail);
                }
                if (result.kind === 'succeeded') acceptCheckout(result.value);
                else setFailure(teamMutationFailureLabel(result.failure));
                return;
            }
            const acceptReceipt = ({ checkoutReceipt, checkoutRefunded }: ReturnType<typeof BillingRefreshResultV1Schema.parse>) => {
                if (checkoutRefunded) {
                    setCheckoutId(undefined);
                    setFeedback({ message: t('homeGovernance.billing.sheets.refundSucceededWithoutAmount'), tone: 'secondary' });
                    reloadPlan?.();
                } else if (checkoutReceipt?.status === 'settled' || (!checkoutId && !checkoutReceipt)) {
                    setCheckoutId(undefined);
                    reloadPlan?.();
                } else if (checkoutReceipt?.status === 'refused') {
                    setCheckoutId(undefined);
                    setFailure(checkoutReceipt.reason === 'checkout_unavailable'
                        ? t('planSurface.checkoutUnavailable') : t('teams.seats.checkoutFailed'));
                }
            };
            const result = await runTeamAction({
                actionId: BILLING_REFRESH_ACTION_ID_V1,
                scope: context.scope,
                input: { teamId, checkoutId },
                outputSchema: BillingRefreshResultV1Schema,
                onApprovalSucceeded: acceptReceipt,
            });
            if (result.kind === 'succeeded') acceptReceipt(result.value);
            else setFailure(teamMutationFailureLabel(result.failure));
        } catch (error) {
            if (isTeamActionApprovalPendingError(error)) context.requestApproval(error.registration);
            else setFailure(t('teams.seats.checkoutFailed'));
        } finally {
            setBusy(false);
        }
    };

    return {
        busy,
        awaitingPayment: checkoutId !== undefined,
        feedback,
        continueCheckout,
        dismiss: () => { setCheckoutId(undefined); setFeedback(null); },
    };
}

/**
 * The way into hosted seat checkout (lab `ts2Seats-F`): one compact button at the end of the page, with the
 * line that says what happens there beside it. A Team on Team Free moves to Team; a paid Team adds seats. When the
 * Home's Team plan is full it says Beta full where the button would be, as the plan ladder and upgrade sheet do.
 */
export function TeamSeatsCheckout({ context, teamFree, price, checkoutAvailable, paymentMayNeedRecovery, full, reload }: Readonly<{
    context: TeamSectionContext;
    teamFree: boolean;
    price: string | null;
    checkoutAvailable: boolean;
    paymentMayNeedRecovery: boolean;
    full?: true;
    reload: () => void;
}>) {
    const recoverPayment = teamFree && paymentMayNeedRecovery;
    const checkout = useTeamSeatsCheckout(context, reload, recoverPayment);
    const checkPayment = checkout.awaitingPayment || recoverPayment;
    // The Home records the payment while this page waits: paid seats are the sign to read this checkout's receipt.
    const seenFree = React.useRef(teamFree);
    React.useEffect(() => {
        if (checkout.busy) return;
        const wasFree = seenFree.current;
        seenFree.current = teamFree;
        if (wasFree && !teamFree && checkout.awaitingPayment) void checkout.continueCheckout();
    }, [checkout, teamFree]);
    if (!supportsHostedCheckout() || !context.canMutate) return null;
    if (!checkoutAvailable && !full && !checkPayment && !checkout.feedback) return null;

    return (
        <SectionButtonRow
            footnote={checkout.feedback?.message ?? (checkPayment ? t('planSurface.checkoutPendingTitle')
                : full ? null : price ? t('teams.seats.checkoutHelp', { price }) : null)}
            footnoteTone={checkout.feedback?.tone ?? 'secondary'}
            footnoteTestID="team-seats-checkout-note"
        >
            {checkPayment ? (
                <>
                    <RoundButton testID="team-seats-check-again" size="small" title={t('planSurface.checkAgain')}
                        loading={checkout.busy} action={checkout.continueCheckout} />
                    {checkout.awaitingPayment ? <RoundButton size="small" display="inverted" title={t('planSurface.cancel')}
                        disabled={checkout.busy} onPress={checkout.dismiss} /> : null}
                </>
            ) : full ? (
                <Text variant="meta" emphasis="semiBold" testID="team-seats-full">{t('planSurface.planFull')}</Text>
            ) : checkoutAvailable ? (
                <RoundButton testID="team-seats-checkout" size="small"
                    title={teamFree ? t('teams.seats.moveToTeam') : t('teams.seats.checkout')}
                    loading={checkout.busy} action={checkout.continueCheckout} />
            ) : null}
        </SectionButtonRow>
    );
}

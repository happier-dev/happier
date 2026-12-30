import { BILLING_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { BillingRefreshActionResultV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

import { refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';

import { formatPlanCheckoutActionError, formatPlanCheckoutError, planCheckoutActionFailure } from '../planSurfaceCopy';

type PendingCheckout = Readonly<{ checkoutId?: string; acceptsSupporterCode?: boolean; scope: ServerAccountScopeLifetime }>;
type CheckoutCheck =
    | { status: 'pending' | 'settled' | 'ended' | 'stale' }
    | { status: 'refused' | 'failed'; message: string };

export async function checkCheckoutReceipt(
    actions: ReturnType<typeof createDefaultActionExecutor>,
    checkout: PendingCheckout | null,
    stillPending: () => boolean,
    refreshPlan = true,
): Promise<CheckoutCheck> {
    try {
        const scope = checkout?.scope.scope;
        const checkoutId = checkout?.checkoutId;
        const result = await actions.execute(BILLING_REFRESH_ACTION_ID_V1, checkoutId ? { checkoutId } : {}, {
            surface: 'ui', serverId: scope?.serverId, expectedAccountId: scope?.accountId,
        });
        if (checkout && (!stillPending() || !checkout.scope.isCurrent())) return { status: 'stale' };
        // Why it failed or was refused is said at once; the plan catches up behind it.
        const refreshed = checkout && checkoutId && refreshPlan ? refreshAccountPlan() : null;
        if (!result.ok) {
            const failure = planCheckoutActionFailure(result.errorCode);
            return { status: 'failed', message: failure === 'failed' ? t('planSurface.checkFailed') : formatPlanCheckoutError(failure) };
        }
        const { checkoutReceipt: receipt, supporterCodeStatus, backupVaultCheckoutEnded } = BillingRefreshActionResultV1Schema.parse(result.result);
        if (receipt?.status === 'refused') {
            // The checkout page did open: what failed there is the payment.
            const message = receipt.reason === 'checkout_failed'
                ? t('planSurface.checkoutPaymentIncomplete') : formatPlanCheckoutActionError(receipt.reason);
            return { status: 'refused', message };
        }
        if (checkout && refreshed) {
            await refreshed;
            if (!stillPending() || !checkout.scope.isCurrent()) return { status: 'stale' };
        }
        if (checkout?.acceptsSupporterCode) {
            if (supporterCodeStatus === 'applied') return { status: 'settled' };
            if (supporterCodeStatus === 'revoked') return { status: 'refused', message: formatPlanCheckoutActionError('checkout_failed') };
        }
        if (checkout && backupVaultCheckoutEnded) return { status: 'ended' };
        return { status: checkout && receipt?.status === 'settled' ? 'settled' : 'pending' };
    } catch {
        // A transport failure leaves the checkout available to check again.
    }
    return { status: 'failed', message: t('planSurface.checkFailed') };
}

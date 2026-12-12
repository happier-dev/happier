import type { BillingCheckoutReceiptV1 } from "@happier-dev/protocol/plans/accountPlanV1";

import { PolarRequestError, isPolarSettledOrderStatus, type PolarClient, type PolarOrder } from "./polarClient";

type UnsettledCheckout = Exclude<BillingCheckoutReceiptV1, { status: "settled" }>;
export type PaidPolarCheckout = Readonly<{
    status: "paid";
    checkoutId: string;
    productId: string;
    email: string | null;
}>;

/** Resolve the provider session once and disclose only a checkout owned by this Account. */
export async function readAccountPolarCheckout(
    polar: Pick<PolarClient, "getCheckoutReceipt"> | null | undefined, accountId: string, checkoutId: string,
): Promise<UnsettledCheckout | PaidPolarCheckout> {
    const unavailable = { status: "refused", reason: "checkout_unavailable" } as const;
    if (!polar) return unavailable;
    try {
        const session = await polar.getCheckoutReceipt(checkoutId);
        if (session.external_customer_id !== accountId) return unavailable;
        switch (session.status) {
            case "open":
            case "confirmed":
                return { status: "pending" };
            case "failed":
            case "expired":
                return { status: "refused", reason: "checkout_failed" };
            case "succeeded":
                return session.product_id ? {
                    status: "paid", checkoutId, productId: session.product_id, email: session.customer_email ?? null,
                } : unavailable;
            default:
                return unavailable;
        }
    } catch (error) {
        if (error instanceof PolarRequestError && error.status === 404) return unavailable;
        throw error;
    }
}

export function findAccountPolarCheckoutOrder(checkout: PaidPolarCheckout, accountId: string, orders: readonly PolarOrder[]) {
    return orders.find(order => order.checkout_id === checkout.checkoutId && order.product_id === checkout.productId
        && order.customer?.external_id === accountId && order.metadata?.reference_id === accountId
        && isPolarSettledOrderStatus(order.status));
}

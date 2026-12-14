import type { BillingCheckoutReceiptV1 } from "@happier-dev/protocol/plans/accountPlanV1";

import { PolarRequestError, isPolarSettledOrderStatus, teamCustomerId, type PolarClient, type PolarOrder } from "./polarClient";

type UnsettledCheckout = Exclude<BillingCheckoutReceiptV1, { status: "settled" }>;
export type PaidPolarCheckout = Readonly<{
    status: "paid";
    checkoutId: string;
    productId: string;
    customerId: string | null;
    email: string | null;
}>;

export const polarCheckoutUnavailable = { status: "refused", reason: "checkout_unavailable" } as const;

/** Resolve the provider session once and disclose it only to its authorized billing customer. */
export async function readPolarCheckoutForCustomer(
    polar: Pick<PolarClient, "getCheckoutReceipt"> | null | undefined, customerId: string, checkoutId: string,
): Promise<UnsettledCheckout | PaidPolarCheckout> {
    if (!polar) return polarCheckoutUnavailable;
    try {
        const session = await polar.getCheckoutReceipt(checkoutId);
        if (session.external_customer_id !== customerId) return polarCheckoutUnavailable;
        switch (session.status) {
            case "open":
            case "confirmed":
                return { status: "pending" };
            case "failed":
            case "expired":
                return { status: "refused", reason: "checkout_failed" };
            case "succeeded":
                return session.product_id ? {
                    status: "paid", checkoutId, productId: session.product_id,
                    customerId: session.customer_id ?? null, email: session.customer_email ?? null,
                } : polarCheckoutUnavailable;
            default:
                return polarCheckoutUnavailable;
        }
    } catch (error) {
        if (error instanceof PolarRequestError && error.status === 404) return polarCheckoutUnavailable;
        throw error;
    }
}

function matchesPolarCheckoutCustomer(checkout: PaidPolarCheckout, order: PolarOrder, externalCustomerId: string): boolean {
    // The signed checkout binds the customer. A reused Polar customer can retain an older external ID on the order.
    if (checkout.customerId !== null && order.customer_id != null) return checkout.customerId === order.customer_id;
    return order.customer?.external_id === externalCustomerId;
}

export function findAccountPolarCheckoutOrder(checkout: PaidPolarCheckout, accountId: string, orders: readonly PolarOrder[]) {
    return orders.find(order => order.checkout_id === checkout.checkoutId && order.product_id === checkout.productId
        && order.metadata?.reference_id === accountId
        && matchesPolarCheckoutCustomer(checkout, order, accountId)
        && isPolarSettledOrderStatus(order.status));
}

export function findTeamPolarCheckoutOrder(checkout: PaidPolarCheckout, teamId: string, orders: readonly PolarOrder[]) {
    return orders.find(order => order.checkout_id === checkout.checkoutId && order.product_id === checkout.productId
        && order.metadata?.team_id === teamId && matchesPolarCheckoutCustomer(checkout, order, teamCustomerId(teamId))
        && isPolarSettledOrderStatus(order.status));
}

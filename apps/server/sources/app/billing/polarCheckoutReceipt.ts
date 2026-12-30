import type { BillingCheckoutReceiptV1 } from "@happier-dev/protocol/plans/accountPlanV1";

import { PolarRequestError, isPolarSettledOrderStatus, teamCustomerId, type PolarAccountSessionClient, type PolarOrder } from "./polarClient";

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
    polar: Pick<PolarAccountSessionClient, "getCheckoutReceipt"> | null | undefined, customerId: string, checkoutId: string,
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

type PolarCustomerRecord = Readonly<{
    id?: string;
    customer_id?: string | null;
    customer?: Readonly<{ external_id?: string | null }> | null;
}>;

/**
 * The Polar customers proven to pay for one Account or Team (`externalCustomerId`). Polar reuses a customer by
 * email, so a reused customer keeps the external ID of the Account or Team that first created it.
 */
export type PolarCustomerProof = Readonly<{ externalCustomerId: string; customerIds: ReadonlySet<string> }>;

/**
 * Build a ref's proof from what billing already read for it: the signed checkout's customer, the customers of the
 * ref's own subscriptions (listed by server-written metadata), customers whose Polar external ID names the ref,
 * and customers of orders this server already credited to the ref after an earlier proof.
 */
export function provePolarCustomer(externalCustomerId: string, evidence: Readonly<{
    checkout?: PaidPolarCheckout | null;
    subscriptions?: readonly PolarCustomerRecord[];
    orders?: readonly PolarCustomerRecord[];
    creditedOrderIds?: readonly string[];
}> = {}): PolarCustomerProof {
    const customerIds = new Set<string>();
    if (evidence.checkout?.customerId) customerIds.add(evidence.checkout.customerId);
    for (const subscription of evidence.subscriptions ?? []) if (subscription.customer_id) customerIds.add(subscription.customer_id);
    const credited = new Set(evidence.creditedOrderIds);
    for (const order of evidence.orders ?? []) {
        if (order.customer_id && (order.customer?.external_id === externalCustomerId || (order.id && credited.has(order.id)))) {
            customerIds.add(order.customer_id);
        }
    }
    return { externalCustomerId, customerIds };
}

/**
 * The one "this Polar order belongs to this Account or Team" decision. A known provider customer decides it; the
 * nested external ID decides only when no customer ID is known on either side.
 */
export function isPolarOrderOfCustomer(proof: PolarCustomerProof, order: PolarCustomerRecord): boolean {
    if (order.customer_id != null && proof.customerIds.size > 0) return proof.customerIds.has(order.customer_id);
    return order.customer?.external_id === proof.externalCustomerId;
}

/** A paid plan checkout can settle after its subscription has ended. */
export function hasCompletedPolarCheckoutSubscription(
    order: Pick<PolarOrder, "subscription_id">, subscriptions: readonly Readonly<{ id: string; status: string }>[],
): boolean {
    const bought = subscriptions.find(({ id }) => id === order.subscription_id);
    return bought !== undefined && bought.status !== "incomplete";
}

export function findAccountPolarCheckoutOrder(checkout: PaidPolarCheckout, accountId: string, orders: readonly PolarOrder[]) {
    // The checkout order must be paid by the checkout's own customer, so its proof is the signed checkout alone.
    const proof = provePolarCustomer(accountId, { checkout });
    return orders.find(order => order.checkout_id === checkout.checkoutId && order.product_id === checkout.productId
        && order.metadata?.reference_id === accountId && isPolarOrderOfCustomer(proof, order)
        && isPolarSettledOrderStatus(order.status));
}

export function findTeamPolarCheckoutOrder(checkout: PaidPolarCheckout, teamId: string, orders: readonly PolarOrder[]) {
    const proof = provePolarCustomer(teamCustomerId(teamId), { checkout });
    return orders.find(order => order.checkout_id === checkout.checkoutId && order.product_id === checkout.productId
        && order.metadata?.team_id === teamId && isPolarOrderOfCustomer(proof, order)
        && isPolarSettledOrderStatus(order.status));
}

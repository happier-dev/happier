import { inTx } from "@/storage/inTx";
import { isPrismaErrorCode } from "@/storage/prisma";
import { log } from "@/utils/logging/log";

import { isPolarOrderOfCustomer, provePolarCustomer, type PolarCustomerProof } from "./polarCheckoutReceipt";
import { isPolarSettledOrderStatus, PolarRefundNotSubmittedError, PolarRequestError, type PolarOrder, type PolarRefundClient } from "./polarClient";

export type PolarLastOrderRefundResult =
    | Readonly<{ status: "submitted"; orderId: string; refundId: string; amountCents: number; currency?: string; providerStatus: "pending" | "succeeded" }>
    | Readonly<{ status: "refused"; reason: "no_verified_order" | "already_refunded" | "provider_mismatch" | "attempt_already_started" | "provider_unavailable" }>
    | Readonly<{ status: "refused"; reason: "provider_rejected"; providerStatus?: number }>
    | Readonly<{ status: "outcome_unknown"; orderId: string }>;

function belongsToSubscription(order: PolarOrder, customer: PolarCustomerProof, subscriptionId: string): boolean {
    return order.metadata?.reference_id === customer.externalCustomerId && isPolarOrderOfCustomer(customer, order)
        && order.metadata.team_id == null && order.subscription_id === subscriptionId;
}

/**
 * A refund is a single outward financial write. The per-order key prevents a repeated POST after an uncertain result.
 * `subscriptionCustomerId` is the Polar customer of the Account's own subscription, which proves a reused customer.
 */
export async function refundLastVerifiedPolarOrder({ accountId, subscriptionId, subscriptionCustomerId, polar }: Readonly<{
    accountId: string;
    subscriptionId: string;
    subscriptionCustomerId: string | null;
    polar: PolarRefundClient;
}>): Promise<PolarLastOrderRefundResult> {
    let customer: PolarCustomerProof;
    let order: PolarOrder;
    let providerOrder: PolarOrder;
    let refunds: Awaited<ReturnType<PolarRefundClient["listRefundsForOrder"]>>;
    try {
        const orders = await polar.listOrdersForRef(accountId, subscriptionId);
        customer = provePolarCustomer(accountId, { subscriptions: [{ customer_id: subscriptionCustomerId }], orders });
        const newest = orders
            .filter(candidate => belongsToSubscription(candidate, customer, subscriptionId)
                && isPolarSettledOrderStatus(candidate.status)
                && (candidate.net_amount ?? 0) > 0)
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id))[0];
        if (!newest) return { status: "refused", reason: "no_verified_order" };
        order = newest;
    } catch (error) {
        return refundPreflightRefusal(error);
    }

    const attemptKey = `billing.polar-refund-attempt.v1:${order.id}`;
    const priorAttempt = await inTx(tx => tx.simpleCache.findUnique({ where: { key: attemptKey }, select: { key: true } }),
        { readOnly: true, singleStatementRead: true });
    if (priorAttempt) return { status: "refused", reason: "attempt_already_started" };

    try {
        [providerOrder, refunds] = await Promise.all([
            polar.getOrder(order.id), polar.listRefundsForOrder(order.id),
        ]);
    } catch (error) {
        return refundPreflightRefusal(error);
    }
    const currency = order.currency?.toLowerCase();
    if (providerOrder.id !== order.id || !belongsToSubscription(providerOrder, customer, subscriptionId)
        || !Number.isFinite(Date.parse(order.created_at)) || order.net_amount === undefined
        || providerOrder.net_amount !== order.net_amount || !currency || providerOrder.currency?.toLowerCase() !== currency) {
        return { status: "refused", reason: "provider_mismatch" };
    }
    if (providerOrder.status === "refunded" || providerOrder.status === "partially_refunded"
        || (providerOrder.refunded_amount ?? 0) > 0 || refunds.some(refund =>
            refund.order_id === order.id && (refund.status === "pending" || refund.status === "succeeded"))) {
        return { status: "refused", reason: "already_refunded" };
    }
    const refundableNet = providerOrder.refundable_amount;
    const refundableTax = providerOrder.refundable_tax_amount;
    if (providerOrder.status !== "paid" || providerOrder.paid !== true
        || refundableNet === undefined || refundableTax === undefined || refundableNet > order.net_amount
        || refundableNet <= 0 || !Number.isSafeInteger(refundableNet + refundableTax)) {
        return { status: "refused", reason: "provider_mismatch" };
    }
    const amountCents = refundableNet + refundableTax;

    try {
        await inTx(tx => tx.simpleCache.create({ data: { key: attemptKey, value: "attempted" } }));
    } catch (error) {
        if (isPrismaErrorCode(error, "P2002")) return { status: "refused", reason: "attempt_already_started" };
        throw error;
    }

    let refusal: Extract<PolarLastOrderRefundResult, { reason: "provider_rejected" }>;
    try {
        // Polar computes tax from the requested subtotal. The Home result includes that tax.
        const refund = await polar.createRefund({ orderId: order.id, amountCents: refundableNet });
        if (refund.order_id !== order.id || refund.amount !== refundableNet
            || refund.currency.toLowerCase() !== currency) {
            return { status: "outcome_unknown", orderId: order.id };
        }
        if (refund.status === "pending" || refund.status === "succeeded") {
            return { status: "submitted", orderId: order.id, refundId: refund.id,
                amountCents, ...(/^[a-z]{3}$/.test(currency) ? { currency } : {}), providerStatus: refund.status };
        }
        // A matched failed or canceled refund returned no money.
        refusal = { status: "refused", reason: "provider_rejected" };
    } catch (error) {
        if (!(error instanceof PolarRefundNotSubmittedError)) return { status: "outcome_unknown", orderId: order.id };
        refusal = { status: "refused", reason: "provider_rejected", providerStatus: error.status };
    }
    await inTx(tx => tx.simpleCache.deleteMany({ where: { key: attemptKey } })).catch(() => {
        log({ module: "billing", level: "warn" }, "Could not release a rejected Polar refund attempt");
    });
    return refusal;
}

function refundPreflightRefusal(error: unknown): PolarLastOrderRefundResult {
    if (error instanceof PolarRequestError && error.status !== null && error.status >= 400 && error.status < 500 && error.status !== 408) {
        return { status: "refused", reason: "provider_rejected", providerStatus: error.status };
    }
    return { status: "refused", reason: "provider_unavailable" };
}

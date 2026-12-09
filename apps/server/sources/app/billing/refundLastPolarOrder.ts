import { inTx } from "@/storage/inTx";
import { isPrismaErrorCode } from "@/storage/prisma";
import { log } from "@/utils/logging/log";

import { PolarRequestError, type PolarRefundClient } from "./polarClient";

export type PolarLastOrderRefundResult =
    | Readonly<{ status: "submitted"; orderId: string; refundId: string; amountCents: number; providerStatus: "pending" | "succeeded" }>
    | Readonly<{ status: "refused"; reason: "no_verified_order" | "already_refunded" | "provider_mismatch" | "attempt_already_started" | "provider_unavailable" }>
    | Readonly<{ status: "refused"; reason: "provider_rejected"; providerStatus: number }>
    | Readonly<{ status: "outcome_unknown"; orderId: string }>;

/** A refund is a single outward financial write. The per-order key prevents a repeated POST after an uncertain result. */
export async function refundLastVerifiedPolarOrder(accountId: string, deps: Readonly<{
    polar: PolarRefundClient;
}>): Promise<PolarLastOrderRefundResult> {
    const order = await inTx(tx => tx.billingRevenueEntry.findFirst({
        where: { accountId, provider: "polar", kind: "order", grossCents: { gt: 0 } },
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        select: { id: true, externalId: true, grossCents: true, currency: true },
    }), { readOnly: true, singleStatementRead: true });
    if (!order) return { status: "refused", reason: "no_verified_order" };

    const attemptKey = `billing.polar-refund-attempt.v1:${order.externalId}`;
    const priorAttempt = await inTx(tx => tx.simpleCache.findUnique({ where: { key: attemptKey }, select: { key: true } }),
        { readOnly: true, singleStatementRead: true });
    if (priorAttempt) return { status: "refused", reason: "attempt_already_started" };

    let providerOrder: Awaited<ReturnType<PolarRefundClient["getOrder"]>>;
    let refunds: Awaited<ReturnType<PolarRefundClient["listRefundsForOrder"]>>;
    try {
        [providerOrder, refunds] = await Promise.all([
            deps.polar.getOrder(order.externalId), deps.polar.listRefundsForOrder(order.externalId),
        ]);
    } catch (error) {
        if (error instanceof PolarRequestError && error.status !== null && error.status >= 400 && error.status < 500 && error.status !== 408) {
            return { status: "refused", reason: "provider_rejected", providerStatus: error.status };
        }
        return { status: "refused", reason: "provider_unavailable" };
    }
    if (providerOrder.id !== order.externalId || providerOrder.metadata?.reference_id !== accountId
        || providerOrder.customer?.external_id !== accountId || providerOrder.paid !== true
        || providerOrder.status !== "paid" || providerOrder.net_amount !== order.grossCents
        || providerOrder.currency?.toLowerCase() !== order.currency.toLowerCase()) {
        return { status: "refused", reason: "provider_mismatch" };
    }
    if ((providerOrder.refunded_amount ?? 0) > 0 || refunds.some(refund =>
        refund.order_id === order.externalId && (refund.status === "pending" || refund.status === "succeeded"))) {
        return { status: "refused", reason: "already_refunded" };
    }
    const refundableNet = providerOrder.refundable_amount;
    const refundableTax = providerOrder.refundable_tax_amount;
    if (refundableNet === undefined || refundableTax === undefined || refundableNet > order.grossCents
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

    try {
        // Polar computes tax from the requested subtotal. The Home result includes that tax.
        const refund = await deps.polar.createRefund({ orderId: order.externalId, amountCents: refundableNet });
        if (refund.order_id !== order.externalId || refund.amount !== refundableNet
            || refund.currency.toLowerCase() !== order.currency.toLowerCase()
            || (refund.status !== "pending" && refund.status !== "succeeded")) {
            return { status: "outcome_unknown", orderId: order.externalId };
        }
        return { status: "submitted", orderId: order.externalId, refundId: refund.id,
            amountCents, providerStatus: refund.status };
    } catch (error) {
        if (error instanceof PolarRequestError && error.status !== null && error.status >= 400 && error.status < 500 && error.status !== 408) {
            if (error.status === 422) {
                // A validation rejection happens before submission and allows another explicit request.
                await inTx(tx => tx.simpleCache.deleteMany({ where: { key: attemptKey } })).catch(() => {
                    log({ module: "billing", level: "warn" }, "Could not release a rejected Polar refund attempt");
                });
            }
            return { status: "refused", reason: "provider_rejected", providerStatus: error.status };
        }
        return { status: "outcome_unknown", orderId: order.externalId };
    }
}

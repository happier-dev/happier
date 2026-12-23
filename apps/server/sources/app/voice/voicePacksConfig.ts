import { readServerConfig } from "@happier-dev/protocol/serverConfig/serverConfigCodec";
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { z } from "zod/mini";

import { BILLING_SERVER_CONFIG } from "@/app/billing/billingServerConfig";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { isPolarOrderOfCustomer, type PolarCustomerProof } from "@/app/billing/polarCheckoutReceipt";
import { PolarRequestError, readPolarConfig, type PolarClient, type PolarOrder } from "@/app/billing/polarClient";
import { isCloudPlansCatalog } from "@/app/plans/plansConfig";
import type { PolarVoicePackOrder } from "./voicePackLedger";

const VoicePacksConfigSchema = z.strictObject({
    v: z.literal(1),
    packs: z.array(z.strictObject({
        // Ledger seconds use Prisma Int, a signed 32-bit storage value on every supported engine.
        minutes: z.int().check(z.positive(), z.maximum(Math.floor(2_147_483_647 / 60))),
        polarProductId: z.uuid(),
        amountMinor: z.int().check(z.positive()),
        currency: z.string().check(z.regex(/^[a-z]{3}$/)),
    })),
});

export type VoicePacksConfig = z.infer<typeof VoicePacksConfigSchema>;
export type VoicePacksConfigRead = Readonly<{ ok: true; config: VoicePacksConfig | null }>
    | Readonly<{ ok: false; error: string }>;

function isPaidPackOrder(order: PolarOrder): boolean {
    return order.paid === true && order.subscription_id == null && order.billing_reason === 'purchase'
        && (order.status === 'paid' || order.status === 'partially_refunded' || order.status === 'refunded');
}

/** One operator catalog owns both checkout selection and seconds granted for each Polar SKU. */
export function readVoicePacksConfig(env: NodeJS.ProcessEnv): VoicePacksConfigRead {
    const raw = readServerConfig(env, BILLING_SERVER_CONFIG.HAPPIER_VOICE_PACKS__CONFIG);
    if (!raw) return { ok: true, config: null };
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return { ok: false, error: "HAPPIER_VOICE_PACKS__CONFIG is not valid JSON" }; }
    const parsed = VoicePacksConfigSchema.safeParse(value);
    if (!parsed.success) return { ok: false, error: "HAPPIER_VOICE_PACKS__CONFIG is invalid" };
    const { packs } = parsed.data;
    if (new Set(packs.map(pack => pack.minutes)).size !== packs.length
        || new Set(packs.map(pack => pack.polarProductId)).size !== packs.length) {
        return { ok: false, error: "HAPPIER_VOICE_PACKS__CONFIG has duplicate minute sizes or products" };
    }
    if (isCloudPlansCatalog(env) && packs.some(pack =>
        pack.minutes !== HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.voicePack.minutes
        || pack.amountMinor !== HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.voicePack.amountMinor
        || pack.currency !== HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.voicePack.currency)) {
        return { ok: false, error: "HAPPIER_VOICE_PACKS__CONFIG does not match the Cloud offer" };
    }
    return { ok: true, config: parsed.data };
}

/** New purchases require a working Voice configuration and verified billing ingestion. */
export function isVoicePackCheckoutReady(env: NodeJS.ProcessEnv): boolean {
    return Boolean(readPolarConfig(env)?.webhookSecret) && isServerFeatureEnabledForRequest("voice.happierVoice", env);
}

/** The signed order.paid event being answered: it dates the payment. Whether the order is paid still comes from the order itself. */
export type PolarPaidOrderNotice = Readonly<{ orderId: string; paidAt: Date }>;

/** Re-read only pack orders' disputes; signed events supply identity and the payment date, never credit or payment facts. */
export async function readPolarVoicePackOrders(
    polar: PolarClient,
    orders: readonly PolarOrder[],
    env: NodeJS.ProcessEnv,
    knownOrderIds: readonly string[],
    customer: PolarCustomerProof,
    checkoutOrderId?: string,
    paidOrder?: PolarPaidOrderNotice,
): Promise<readonly PolarVoicePackOrder[]> {
    const accountId = customer.externalCustomerId;
    const config = readVoicePacksConfig(env);
    // A typo disables new grants while old credits still receive refunds and chargebacks.
    const packs = new Map((config.ok ? config.config?.packs ?? [] : []).map(pack => [pack.polarProductId, pack]));
    const known = new Set(knownOrderIds);
    const relevant = orders.filter(order => order.metadata?.reference_id === accountId
        && isPolarOrderOfCustomer(customer, order)
        && (packs.has(order.product_id ?? "") || known.has(order.id)));
    if (relevant.length === 0) return [];
    if (!polar.listDisputesForOrders) throw new PolarRequestError("Polar dispute reader is unavailable", null);
    const newPaidPackOrders = relevant.filter(order => packs.has(order.product_id ?? '')
        && isPaidPackOrder(order) && !known.has(order.id));
    if (newPaidPackOrders.length > 0 && !polar.listOrderPaidEvents) {
        throw new PolarRequestError('Polar paid-order event reader is unavailable', null);
    }
    // Polar files order.paid under the paying customer. Query those customers; the external ID only when none is known.
    const payers = newPaidPackOrders.flatMap(order => order.customer_id ? [order.customer_id] : []);
    const [disputes, paidEvents] = await Promise.all([
        polar.listDisputesForOrders(relevant.map(order => order.id)),
        newPaidPackOrders.length > 0 ? polar.listOrderPaidEvents!(payers.length === newPaidPackOrders.length
            ? { customerIds: [...new Set(payers)] } : { externalCustomerId: accountId }) : [],
    ]);
    const paidAtByOrder = new Map<string, Date>();
    for (const event of paidEvents) {
        const timestamp = new Date(event.timestamp);
        if (!Number.isFinite(timestamp.getTime())) throw new PolarRequestError('Invalid Polar paid-order event date', null);
        const previous = paidAtByOrder.get(event.metadata.order_id);
        if (!previous || timestamp < previous) paidAtByOrder.set(event.metadata.order_id, timestamp);
    }
    if (paidOrder && !paidAtByOrder.has(paidOrder.orderId)) paidAtByOrder.set(paidOrder.orderId, paidOrder.paidAt);
    // A won dispute leaves the payment with us, so the buyer keeps the pack.
    const reversed = new Set(disputes.filter(dispute => dispute.status === "prevented" || dispute.status === "lost")
        .map(dispute => dispute.order_id));
    return relevant.map(order => {
        const pack = packs.get(order.product_id ?? "");
        const grantSeconds = pack && isPaidPackOrder(order) ? pack.minutes * 60 : null;
        const purchasedAt = grantSeconds !== null && !known.has(order.id) ? paidAtByOrder.get(order.id) : undefined;
        if (grantSeconds !== null && !known.has(order.id) && !purchasedAt) {
            if (order.id === checkoutOrderId) return { id: order.id, grantSeconds: null, refund: null };
            throw new PolarRequestError('Polar paid-order event is unavailable', null);
        }
        let refund: PolarVoicePackOrder["refund"] = null;
        if (order.status === "refunded" || reversed.has(order.id)) refund = "full";
        else if (order.status === "partially_refunded") {
            // Polar's paid/refunded principal excludes tax and includes any applied customer balance.
            const orderNetMinor = (order.net_amount ?? Number.NaN) + (order.applied_balance_amount ?? 0);
            const refundedMinor = order.refunded_amount;
            if (!Number.isSafeInteger(orderNetMinor) || orderNetMinor <= 0
                || refundedMinor === undefined || !Number.isSafeInteger(refundedMinor) || refundedMinor <= 0) {
                throw new PolarRequestError("Invalid Polar Voice Pack refund amounts", null);
            }
            refund = { refundedMinor, orderNetMinor };
        }
        return { id: order.id, grantSeconds, refund, purchasedAt };
    });
}

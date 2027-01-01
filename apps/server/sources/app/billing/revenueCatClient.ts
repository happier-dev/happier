import { SERVER_CONFIG } from "@happier-dev/protocol/serverConfig/registry";
import { readServerConfig, type ServerConfigEnv } from "@happier-dev/protocol/serverConfig/serverConfigCodec";
import { z } from "zod/mini";

import { BILLING_PROVIDER_REQUEST_TIMEOUT_MS } from "./billingProviderRequestTimeout";
import { BILLING_SERVER_CONFIG } from "./billingServerConfig";

const date = z.iso.datetime({ offset: true });
const storeTransactionId = z.nullish(z.union([z.string(), z.number()]));
const purchase = z.object({
    purchase_date: date,
    store: z.string(),
    is_sandbox: z.boolean(),
    refunded_at: z.nullish(date),
});
const responseSchema = z.object({
    subscriber: z.object({
        entitlements: z.record(z.string(), z.object({ product_identifier: z.string() })),
        subscriptions: z.record(z.string(), z.extend(purchase, {
            billing_issues_detected_at: z.nullish(date),
            expires_date: z.nullable(date),
            grace_period_expires_date: z.nullish(date),
            unsubscribe_detected_at: z.nullish(date),
            ownership_type: z.optional(z.string()),
            original_purchase_date: z.nullish(date),
            period_type: z.nullish(z.string()),
            store_transaction_id: storeTransactionId,
        })),
        non_subscriptions: z.record(z.string(), z.array(z.extend(purchase, {
            store_transaction_id: storeTransactionId,
        }))),
    }),
});

export type RevenueCatSubscriber = z.infer<typeof responseSchema>["subscriber"];

const STORE_CANCELLATION_URLS = {
    app_store: "https://apps.apple.com/account/subscriptions",
    play_store: "https://play.google.com/store/account/subscriptions",
    amazon: "https://www.amazon.com/gp/mas/your-account/myapps/yoursubscriptions",
} as const;

/** A finished store period the store has neither renewed, ended nor reported a payment problem for: it can still renew and charge. */
export function awaitsStoreRenewal(subscription: RevenueCatSubscriber["subscriptions"][string], now: Date): boolean {
    return !subscription.is_sandbox && !subscription.refunded_at && !subscription.unsubscribe_detected_at
        && !subscription.billing_issues_detected_at && !subscription.grace_period_expires_date
        && subscription.expires_date !== null && new Date(subscription.expires_date) <= now;
}

/** RevenueCat v1 has one subscriber-wide management_url; mixed-store purchases need each store's destination. */
export function readRevenueCatErasureStoreCancellations(subscriber: RevenueCatSubscriber | null | undefined, now = new Date()) {
    const stores = new Set<keyof typeof STORE_CANCELLATION_URLS>();
    // Unknown provider state still lets the person review every possible store destination before erasure.
    if (subscriber === undefined) {
        for (const store of Object.keys(STORE_CANCELLATION_URLS) as Array<keyof typeof STORE_CANCELLATION_URLS>) stores.add(store);
    }
    const entries = Object.values(subscriber?.subscriptions ?? {});
    // Only the store's last period can still renew; an earlier one was left for another plan.
    const isLastPeriod = (entry: RevenueCatSubscriber["subscriptions"][string]) => !entries.some(other =>
        other.store === entry.store && !other.is_sandbox && other.expires_date !== null
        && Date.parse(other.expires_date) > Date.parse(entry.expires_date ?? ""));
    for (const entry of entries) {
        const store = entry.store;
        if (!(store === "app_store" || store === "play_store" || store === "amazon")
            || entry.is_sandbox || entry.refunded_at || entry.unsubscribe_detected_at) continue;
        if (!(entry.expires_date !== null && new Date(entry.expires_date) > now
            || entry.grace_period_expires_date !== null && entry.grace_period_expires_date !== undefined
                && new Date(entry.grace_period_expires_date) > now
            || awaitsStoreRenewal(entry, now) && isLastPeriod(entry))) continue;
        stores.add(store);
    }
    return [...stores].sort().map(store => ({ store, url: STORE_CANCELLATION_URLS[store] }));
}

/** Fields from authenticated webhooks consumed by billing reconciliation and the revenue ledger. */
export const RevenueCatWebhookEventSchema = z.object({
    id: z.optional(z.string()),
    type: z.string(),
    app_user_id: z.optional(z.string()),
    transferred_from: z.optional(z.array(z.string())),
    transferred_to: z.optional(z.array(z.string())),
    transaction_id: z.optional(z.string()),
    original_transaction_id: z.optional(z.string()),
    currency: z.nullish(z.string()),
    price_in_purchased_currency: z.nullish(z.number()),
    tax_percentage: z.nullish(z.number()),
    commission_percentage: z.nullish(z.number()),
    cancel_reason: z.nullish(z.string()),
    entitlement_ids: z.nullish(z.array(z.string())),
    expiration_at_ms: z.nullish(z.number()),
    purchased_at_ms: z.optional(z.number()),
    event_timestamp_ms: z.optional(z.number()),
    environment: z.optional(z.string()),
    store: z.optional(z.string()),
    product_id: z.optional(z.string()),
    offer_code: z.nullish(z.string()),
    is_family_share: z.optional(z.boolean()),
});
export type RevenueCatWebhookEvent = z.infer<typeof RevenueCatWebhookEventSchema>;
export type RevenueCatSupporterRefund = Readonly<{
    productId: string;
    transactionId: string;
    store: string;
    sandbox: boolean;
    purchasedAtMs: number | undefined;
    eventAt: number | undefined;
    reversed: boolean;
}>;

export function isRevenueCatRefund(event: RevenueCatWebhookEvent): boolean {
    return event.type === "CANCELLATION" && event.cancel_reason === "CUSTOMER_SUPPORT";
}

export function readRevenueCatSupporterRefund(event: RevenueCatWebhookEvent): RevenueCatSupporterRefund | undefined {
    const reversed = event.type === "REFUND_REVERSED";
    if ((!reversed && !isRevenueCatRefund(event)) || event.expiration_at_ms !== null || !event.entitlement_ids?.includes("supporter")
        || !event.product_id || !event.transaction_id || !event.store
        || (event.environment !== "PRODUCTION" && event.environment !== "SANDBOX")) return undefined;
    return {
        productId: event.product_id,
        transactionId: event.transaction_id,
        store: event.store.toLowerCase(),
        sandbox: event.environment === "SANDBOX",
        purchasedAtMs: event.purchased_at_ms,
        eventAt: event.event_timestamp_ms,
        reversed,
    };
}

export type RevenueCatClient = Readonly<{
    readSubscriber(ref: string): Promise<RevenueCatSubscriber | null>;
    deferPlaySubscription?(ref: string, productId: string, expiryMs: number): Promise<RevenueCatSubscriber>;
}>;
export class RevenueCatRequestError extends Error {
    override name = "RevenueCatRequestError";
}

export function readRevenueCatConfig(env: ServerConfigEnv) {
    const secret = readServerConfig(env, SERVER_CONFIG.REVENUECAT_SECRET_KEY);
    return secret ? { secret, webhookAuth: readServerConfig(env, BILLING_SERVER_CONFIG.REVENUECAT_WEBHOOK_AUTH) ?? null } : null;
}

/** A missing subscriber is empty. Every other failure must stop reconciliation. */
export function createRevenueCatClient(secret: string, fetchImpl: typeof fetch = fetch): RevenueCatClient {
    async function readResponse(path: string, expiryMs?: number): Promise<RevenueCatSubscriber | null> {
        const headers = { authorization: `Bearer ${secret}`, accept: "application/json" };
        try {
            const result = await fetchImpl(`https://api.revenuecat.com/v1/subscribers/${path}`, {
                headers: expiryMs === undefined ? headers : { ...headers, "content-type": "application/json" },
                ...(expiryMs === undefined ? {} : { method: "POST", body: JSON.stringify({ expiry_time_ms: expiryMs }) }),
                signal: AbortSignal.timeout(BILLING_PROVIDER_REQUEST_TIMEOUT_MS),
            });
            if (expiryMs === undefined && result.status === 404) return null;
            if (!result.ok) throw new RevenueCatRequestError(`RevenueCat answered ${result.status}`);
            return responseSchema.parse(await result.json()).subscriber;
        } catch (error) {
            if (error instanceof RevenueCatRequestError) throw error;
            throw new RevenueCatRequestError("RevenueCat subscriber request failed");
        }
    }
    return {
        readSubscriber: (ref) => readResponse(encodeURIComponent(ref)),
        async deferPlaySubscription(ref, productId, expiryMs) {
            const subscriber = await readResponse(`${encodeURIComponent(ref)}/subscriptions/${encodeURIComponent(productId)}/defer`, expiryMs);
            if (!subscriber) throw new RevenueCatRequestError("RevenueCat did not return the deferred subscription");
            return subscriber;
        },
    };
}

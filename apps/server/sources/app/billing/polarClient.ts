import { readServerConfig, type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { z } from "zod/mini";

import { BILLING_PROVIDER_REQUEST_TIMEOUT_MS } from './billingProviderRequestTimeout';
import { BILLING_SERVER_CONFIG } from './billingServerConfig';

/** Polar's documented page-size maximum for list endpoints. */
const POLAR_PAGE_LIMIT = 100;
// Unit pricing and dispute reconciliation use Polar's 2026-10 contract.
const POLAR_API_VERSION = "2026-10";

export type PolarConfig = Readonly<{
    accessToken: string;
    webhookSecret: string | null;
    baseUrl: string;
}>;

/**
 * Billing is configured on this server when a Polar server token is present (Happier Cloud).
 * Absent env disables requests to Polar.
 */
export function readPolarConfig(env: ServerConfigEnv): PolarConfig | null {
    const accessToken = readServerConfig(env, BILLING_SERVER_CONFIG.POLAR_ACCESS_TOKEN);
    if (!accessToken) return null;
    const webhookSecret = readServerConfig(env, BILLING_SERVER_CONFIG.POLAR_WEBHOOK_SECRET) ?? null;
    const baseUrl = readServerConfig(env, BILLING_SERVER_CONFIG.POLAR_SERVER) === "sandbox" ? "https://sandbox-api.polar.sh" : "https://api.polar.sh";
    return { accessToken, webhookSecret, baseUrl };
}

/** A provider request that did not complete. */
export class PolarRequestError extends Error {
    readonly status: number | null;

    constructor(message: string, status: number | null) {
        super(message);
        this.name = "PolarRequestError";
        this.status = status;
    }
}

/** Polar gave no clear answer to a change, so it may have been made and charged. */
export class PolarChangeUnconfirmedError extends PolarRequestError {}

/** Polar refused the refund before it asked the card processor, so nothing was paid back. */
export class PolarRefundNotSubmittedError extends PolarRequestError {
    constructor(readonly status: number) {
        super("Polar refused the refund before submitting it", status);
    }
}

const MetadataSchema = z.nullish(z.record(z.string(), z.unknown()));
const ProductMetadataSchema = z.nullish(z.object({ metadata: MetadataSchema }));
const PolarCatalogProductSchema = z.object({
    id: z.string(),
    metadata: MetadataSchema,
    is_archived: z.boolean(),
    recurring_interval: z.nullable(z.string()),
    recurring_interval_count: z.nullable(z.number()),
    prices: z.array(z.object({
        amount_type: z.string(),
        is_archived: z.boolean(),
        price_currency: z.optional(z.nullable(z.string())),
        price_amount: z.optional(z.number()),
        minimum_amount: z.optional(z.number()),
        tiers: z.optional(z.object({
            tiers: z.array(z.object({ bound: z.nullable(z.number()), unit_amount: z.string() })),
        })),
    })),
});
export type PolarCatalogProduct = z.infer<typeof PolarCatalogProductSchema>;


const PolarSubscriptionSchema = z.object({
    id: z.string(),
    status: z.string(),
    product_id: z.optional(z.string()),
    recurring_interval: z.nullish(z.string()),
    units: z.nullish(z.int().check(z.minimum(1))),
    pending_update: z.nullish(z.object({
        units: z.nullish(z.int().check(z.minimum(1))),
        product_id: z.nullish(z.string()),
    })),
    recurring_interval_count: z.nullish(z.number()),
    current_period_start: z.nullish(z.string()),
    amount: z.nullish(z.number()),
    current_period_end: z.nullish(z.string()),
    discount_id: z.nullish(z.string()),
    currency: z.nullish(z.string()),
    cancel_at_period_end: z.nullish(z.boolean()),
    started_at: z.nullish(z.string()),
    trial_start: z.nullish(z.string()),
    trial_end: z.nullish(z.string()),
    canceled_at: z.nullish(z.string()),
    ended_at: z.nullish(z.string()),
    customer_id: z.nullish(z.string()),
    customer: z.nullish(z.object({ email: z.nullish(z.string()), external_id: z.nullish(z.string()) })),
    metadata: MetadataSchema,
    product: ProductMetadataSchema,
});
export type PolarSubscription = z.infer<typeof PolarSubscriptionSchema>;

const PolarProductSubscriptionSchema = z.object({
    id: PolarSubscriptionSchema.shape.id,
    status: PolarSubscriptionSchema.shape.status,
    cancel_at_period_end: PolarSubscriptionSchema.shape.cancel_at_period_end,
    pending_update: PolarSubscriptionSchema.shape.pending_update,
    product_id: z.string(),
    metadata: MetadataSchema,
});
type PolarProductSubscription = z.infer<typeof PolarProductSubscriptionSchema>;

const PolarUnitSubscriptionSchema = z.object({
    ...PolarSubscriptionSchema.shape,
    product_id: z.string(),
    units: z.nullish(z.int().check(z.minimum(1))),
});
export type PolarUnitSubscription = z.infer<typeof PolarUnitSubscriptionSchema>;
const PolarCheckoutSchema = z.object({ url: z.url({ protocol: /^https$/ }), id: z.optional(z.uuid()) });
const PolarCheckoutReceiptSchema = z.object({
    status: z.string(),
    product_id: z.nullish(z.string()),
    external_customer_id: z.nullish(z.string()),
    customer_id: z.nullish(z.string()),
    customer_email: z.nullish(z.string()),
});
/** Team customers have exactly one owner; its mailbox gets the receipts and signed-in billing links. */
const PolarMemberSchema = z.object({ id: z.string(), customer_id: z.string(), email: z.nullish(z.string()), role: z.string() });
const PolarPortalSchema = z.object({ customer_portal_url: z.url({ protocol: /^https$/ }) });
const MissingCustomerSchema = z.object({
    detail: z.array(z.object({
        loc: z.tuple([z.literal("body"), z.literal("external_customer_id")]),
        msg: z.literal("Customer does not exist."),
    })),
});
const RefundRequestValidationSchema = z.object({
    detail: z.array(z.object({
        loc: z.tuple([z.literal("body")], z.union([z.string(), z.int()])),
        msg: z.string(),
        type: z.string(),
    })).check(z.minLength(1)),
});
const RefundRefusedBeforeSubmissionSchema = z.object({ error: z.enum(["insufficient_scope", "RefundsBlocked"]) });
const PolarUnitChangeSchema = z.object({ units: z.int().check(z.minimum(1)) });

const PolarOrderSchema = z.object({
    id: z.string(),
    email: z.nullish(z.string()),
    status: z.string(),
    paid: z.optional(z.boolean()),
    product_id: z.nullish(z.string()),
    net_amount: z.optional(z.int()),
    platform_fee_amount: z.nullish(z.int()),
    platform_fee_currency: z.nullish(z.string()),
    refundable_amount: z.optional(z.int().check(z.minimum(0))),
    refundable_tax_amount: z.optional(z.int().check(z.minimum(0))),
    applied_balance_amount: z.optional(z.int()),
    refunded_amount: z.optional(z.int().check(z.minimum(0))),
    currency: z.optional(z.string()),
    customer_id: z.nullish(z.string()),
    customer: z.optional(z.object({ external_id: z.nullish(z.string()) })),
    created_at: z.string(),
    checkout_id: z.nullish(z.string()),
    subscription_id: z.nullish(z.string()),
    billing_reason: z.nullish(z.string()),
    items: z.optional(z.array(z.object({
        amount: z.int(),
        start_timestamp: z.nullish(z.string()),
        end_timestamp: z.nullish(z.string()),
    }))),
    discount_id: z.nullish(z.string()),
    metadata: MetadataSchema,
    product: ProductMetadataSchema,
});
export type PolarOrder = z.infer<typeof PolarOrderSchema>;

export function isPolarSettledOrderStatus(status: PolarOrder["status"]): boolean {
    return status === "paid" || status === "partially_refunded" || status === "refunded";
}

const PolarOrderPaidEventSchema = z.object({
    name: z.literal('order.paid'),
    source: z.literal('system'),
    timestamp: z.iso.datetime({ offset: true }),
    metadata: z.object({ order_id: z.string() }),
});
export type PolarOrderPaidEvent = z.infer<typeof PolarOrderPaidEventSchema>;

export const PolarRefundSchema = z.object({
    id: z.string(), order_id: z.string(),
    status: z.enum(['pending', 'succeeded', 'failed', 'canceled']),
    amount: z.int().check(z.minimum(0)), currency: z.string(),
    created_at: z.iso.datetime({ offset: true }),
    modified_at: z.optional(z.nullable(z.iso.datetime({ offset: true }))),
    dispute: z.optional(z.nullable(z.object({ id: z.string() }))),
});
export type PolarRefund = z.infer<typeof PolarRefundSchema>;

const PolarDisputeSchema = z.object({
    id: z.string(), order_id: z.string(),
    status: z.enum(["early_warning", "prevented", "needs_response", "under_review", "won", "lost"]),
});
export type PolarDispute = z.infer<typeof PolarDisputeSchema>;

export const PolarDisputeWebhookSchema = z.extend(PolarDisputeSchema, {
    amount: z.optional(z.int().check(z.minimum(0))),
    currency: z.optional(z.string()),
    modified_at: z.optional(z.nullable(z.iso.datetime({ offset: true }))),
});
export type PolarDisputeWebhook = z.infer<typeof PolarDisputeWebhookSchema>;

function listPageSchema<T extends z.ZodMiniType>(item: T) {
    return z.object({
        items: z.array(item),
        pagination: z.object({ total_count: z.number(), max_page: z.number() }),
    });
}

export type PolarReferralDiscountClient = Readonly<{
    createReferralDiscount(productIds: readonly string[], amountCents: number, kind: 'first_month' | 'reward'): Promise<string>;
    setReferralDiscount(subscriptionId: string, discountId: string | null): Promise<void>;
}>;

export type PolarEventCustomer = Readonly<{ customerIds: readonly string[] }> | Readonly<{ externalCustomerId: string }>;

export type PolarClient = Readonly<{
    listSubscriptionsForRef(ref: string, version?: "units"): Promise<PolarSubscription[]>;
    listOrdersForRef(ref: string, subscriptionId?: string): Promise<PolarOrder[]>;
    /** Polar dates a paid order by its customer. A reused customer's events keep its older external ID. */
    listOrderPaidEvents?(customer: PolarEventCustomer): Promise<PolarOrderPaidEvent[]>;
    listDisputesForOrders?(orderIds: readonly string[]): Promise<PolarDispute[]>;
    revokeSubscription?(subscriptionId: string): Promise<void>;
}> & Partial<PolarReferralDiscountClient>;

export type PolarRefundClient = Pick<PolarClient, "listOrdersForRef"> & Readonly<{
    getOrder(orderId: string): Promise<PolarOrder>;
    listRefundsForOrder(orderId: string): Promise<PolarRefund[]>;
    createRefund(input: Readonly<{ orderId: string; amountCents: number }>): Promise<PolarRefund>;
}>;

/** `invoice` charges the difference now, `prorate` settles it on the next bill, `next_period` changes at renewal. */
export type PolarUnitProration = "invoice" | "prorate" | "next_period";

export type PolarTeamClient = Readonly<{
    listSubscriptionsForTeam(teamId: string): Promise<PolarUnitSubscription[]>;
    listOrdersForTeam?(teamId: string): Promise<PolarOrder[]>;
    createTeamCustomerSession(teamId: string): Promise<string>;
    revokeSubscription(subscriptionId: string): Promise<void>;
    cancelSubscriptionAtPeriodEnd(subscriptionId: string): Promise<void>;
    resumeSubscription(subscriptionId: string): Promise<void>;
    /**
     * The Team's own Polar customer, made once: a checkout by e-mail alone would fall to the payer's own customer.
     * Until the Team's first payment a typed e-mail corrects it; afterwards nothing is asked or changed.
     * A verified e-mail only makes a new customer, so another owner's press never takes over the receipts.
     */
    prepareTeamCustomer(input: Readonly<{ teamId: string; teamName: string; typedEmail: string | null; verifiedEmail: string | null }>): Promise<"ready" | "receipt_email_required" | "receipt_email_refused">;
    createTeamCheckout(input: Readonly<{ teamId: string; billingAccountId: string; productId: string; units: number; customerIp: string; affonsoReferral?: string; discountId?: string }>): Promise<{ url: string; checkoutId?: string }>;
    changeTeamSubscriptionUnits(subscriptionId: string, units: number, proration?: PolarUnitProration): Promise<{ units: number }>;
}>;

export type PolarAccountSessionClient = Readonly<{
    getProduct(productId: string): Promise<PolarCatalogProduct>;
    getOrder(orderId: string): Promise<PolarOrder>;
    getCheckoutReceipt(checkoutId: string): Promise<z.infer<typeof PolarCheckoutReceiptSchema>>;
    createCheckout(input: Readonly<{
        accountId: string; productId: string; successUrl: string; amountCents?: number; units?: number;
        affonsoReferral?: string; discountId?: string;
    }>): Promise<z.infer<typeof PolarCheckoutSchema>>;
    createCustomerSession(accountId: string): Promise<string>;
    /** `invoice` charges the difference now, `prorate` settles it on the next bill, `next_period` changes at renewal. */
    changeSubscriptionProduct(subscriptionId: string, productId: string, proration: 'invoice' | 'prorate' | 'next_period'): Promise<void>;
    resumeSubscription(subscriptionId: string): Promise<void>;
    clearPendingSubscriptionUpdate(subscriptionId: string): Promise<void>;
    changeSubscriptionUnits(subscriptionId: string, units: number, proration?: PolarUnitProration): Promise<{ units: number }>;
    revokeSubscription(subscriptionId: string): Promise<void>;
    cancelSubscriptionAtPeriodEnd(subscriptionId: string): Promise<void>;
}>;

export function teamCustomerId(teamId: string): string {
    return `team:${teamId}`;
}

export function createPolarClient(config: PolarConfig, fetchImpl: typeof fetch = fetch):
    PolarClient & PolarTeamClient & PolarAccountSessionClient & PolarRefundClient & PolarReferralDiscountClient & Readonly<{
        getReferralDiscountAmount(discountId: string, productId: string): Promise<number | null>;
        listSubscriptionOwnersForProducts(
            productIds: readonly string[], ownerKey: "reference_id" | "team_id",
            statuses: ReadonlySet<string>, shouldStop: () => boolean,
        ): Promise<Array<Pick<PolarProductSubscription, "id" | "status" | "cancel_at_period_end"> & { productId: string; ownerId: string; pendingProductId: string | null }>>;
    }> {
    async function request(path: string, options: Readonly<{
        version?: string;
        method?: "POST" | "PATCH" | "DELETE";
        body?: object;
    }> = {}): Promise<unknown> {
        let response: Response;
        try {
            response = await fetchImpl(`${config.baseUrl}${path}`, {
                method: options.method,
                headers: {
                    authorization: `Bearer ${config.accessToken}`,
                    accept: "application/json",
                    ...(options.version ? { "Polar-Version": options.version } : {}),
                    ...(options.body ? { "content-type": "application/json" } : {}),
                },
                body: options.body ? JSON.stringify(options.body) : undefined,
                redirect: "error",
                signal: AbortSignal.timeout(BILLING_PROVIDER_REQUEST_TIMEOUT_MS),
            });
        } catch (error) {
            const name = error instanceof Error ? error.name : "Error";
            throw new PolarRequestError(`Polar request failed (${name})`, null);
        }
        if (!response.ok) {
            if (path === "/v1/customer-sessions/" && response.status === 422) {
                const error = MissingCustomerSchema.safeParse(await response.json().catch(() => null));
                if (error.success && error.data.detail.length > 0) throw new PolarRequestError("Polar customer not found", 404);
            }
            if (path === "/v1/refunds/" && options.method === "POST") {
                // Polar checks the token, its rights, the body and a blocked order before it calls the card processor.
                // Every other refusal, an unnamed 403 included, can follow a refund that was made.
                const body: unknown = await response.json().catch(() => null);
                if (response.status === 401
                    || (response.status === 403 && RefundRefusedBeforeSubmissionSchema.safeParse(body).success)
                    || (response.status === 422 && RefundRequestValidationSchema.safeParse(body).success)) {
                    throw new PolarRefundNotSubmittedError(response.status);
                }
            }
            throw new PolarRequestError(`Polar answered ${response.status}`, response.status);
        }
        if (response.status === 204 && options.method === "DELETE") return null;
        try {
            return await response.json();
        } catch {
            throw new PolarRequestError("Polar response was not JSON", response.status);
        }
    }

    async function listAll<T extends z.ZodMiniType>(
        path: string, filters: readonly (readonly [string, string])[], item: T, version?: string,
        shouldStop?: () => boolean,
    ): Promise<z.infer<T>[]> {
        const pageSchema = listPageSchema(item);
        const items: z.infer<T>[] = [];
        for (let page = 1; ; page++) {
            const query = new URLSearchParams([
                ...filters.map<[string, string]>(([key, value]) => [key, value]),
                ["limit", String(POLAR_PAGE_LIMIT)],
                ["page", String(page)],
            ]);
            const parsed = pageSchema.safeParse(await request(`${path}?${query.toString()}`, { version }));
            if (!parsed.success) throw new PolarRequestError(`Polar ${path} response did not match the expected shape`, null);
            items.push(...parsed.data.items);
            if (page >= parsed.data.pagination.max_page || shouldStop?.()) return items;
        }
    }

    async function changeSubscriptionUnits(subscriptionId: string, units: number, proration?: PolarUnitProration): Promise<{ units: number }> {
        const parsed = PolarUnitChangeSchema.safeParse(await request(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
            version: POLAR_API_VERSION, method: "PATCH",
            body: { units, ...(proration ? { proration_behavior: proration } : {}) },
        }));
        if (!parsed.success) throw new PolarRequestError("Invalid Polar units response", null);
        return parsed.data;
    }

    async function createCustomerSession(externalCustomerId: string): Promise<string> {
        const parsed = PolarPortalSchema.safeParse(await request("/v1/customer-sessions/", {
            method: "POST", body: { external_customer_id: externalCustomerId },
        }));
        if (!parsed.success) throw new PolarRequestError("Invalid Polar customer session response", null);
        return parsed.data.customer_portal_url;
    }

    const listOrdersForTeam = async (teamId: string) =>
        await listAll("/v1/orders/", [["metadata[team_id]", teamId]], PolarOrderSchema, POLAR_API_VERSION);

    return {
        listSubscriptionsForRef: async (ref, version) => await listAll("/v1/subscriptions/", [["metadata[reference_id]", ref]], PolarSubscriptionSchema,
            version === "units" ? POLAR_API_VERSION : undefined),
        async listOrdersForRef(ref, subscriptionId) {
            const filter: [string, string][] = [["metadata[reference_id]", ref]];
            if (subscriptionId !== undefined) filter.push(["subscription_id", subscriptionId]);
            return await listAll("/v1/orders/", filter, PolarOrderSchema);
        },
        listOrderPaidEvents: async (customer) => await listAll('/v1/events/', [
            ...('customerIds' in customer ? customer.customerIds.map(id => ['customer_id', id] as const)
                : [['external_customer_id', customer.externalCustomerId] as const]),
            ['name', 'order.paid'], ['source', 'system'],
        ], PolarOrderPaidEventSchema, POLAR_API_VERSION),
        listOrdersForTeam,
        async getCheckoutReceipt(checkoutId) {
            const parsed = PolarCheckoutReceiptSchema.safeParse(await request(`/v1/checkouts/${encodeURIComponent(checkoutId)}`, { version: POLAR_API_VERSION }));
            if (!parsed.success) throw new PolarRequestError("Invalid Polar checkout receipt", null);
            return parsed.data;
        },
        async getProduct(productId) {
            const response = await request(`/v1/products/${encodeURIComponent(productId)}`, { version: POLAR_API_VERSION });
            const parsed = PolarCatalogProductSchema.safeParse(response);
            if (!parsed.success) throw new PolarRequestError("Invalid Polar product response", null);
            return parsed.data;
        },
        async getOrder(orderId: string): Promise<PolarOrder> {
            const parsed = PolarOrderSchema.safeParse(await request(`/v1/orders/${encodeURIComponent(orderId)}`, { version: POLAR_API_VERSION }));
            if (!parsed.success) throw new PolarRequestError("Invalid Polar order response", null);
            return parsed.data;
        },
        listRefundsForOrder: async (orderId) => await listAll("/v1/refunds/", [["order_id", orderId]], PolarRefundSchema, POLAR_API_VERSION),
        async createRefund({ orderId, amountCents }) {
            const parsed = PolarRefundSchema.safeParse(await request("/v1/refunds/", {
                version: POLAR_API_VERSION, method: "POST",
                body: { order_id: orderId, reason: "customer_request", amount: amountCents },
            }));
            if (!parsed.success) throw new PolarRequestError("Invalid Polar refund response", null);
            return parsed.data;
        },
        listDisputesForOrders: async (orderIds: readonly string[]) => orderIds.length === 0 ? []
            : await listAll("/v1/disputes/", orderIds.map(id => ["order_id", id] as const), PolarDisputeSchema, POLAR_API_VERSION),
        listSubscriptionsForTeam: async (teamId) => await listAll(
            "/v1/subscriptions/", [["metadata[team_id]", teamId]], PolarUnitSubscriptionSchema, POLAR_API_VERSION,
        ),
        async listSubscriptionOwnersForProducts(productIds, ownerKey, statuses, shouldStop) {
            if (productIds.length === 0 || shouldStop()) return [];
            const subscriptions = await listAll("/v1/subscriptions/", [
                ...productIds.map(productId => ["product_id", productId] as const),
                ...Array.from(statuses, status => ["status", status] as const),
            ], PolarProductSubscriptionSchema, POLAR_API_VERSION, shouldStop);
            return subscriptions.flatMap(({ id, status, cancel_at_period_end, product_id, pending_update, metadata }) => {
                const ownerId = metadata?.[ownerKey];
                return typeof ownerId === "string" && ownerId
                    ? [{ productId: product_id, ownerId, id, status, cancel_at_period_end,
                        pendingProductId: pending_update?.product_id ?? null }] : [];
            });
        },
        async createReferralDiscount(productIds, amountCents, kind) {
            const parsed = z.object({ id: z.uuid() }).safeParse(await request('/v1/discounts/', {
                method: 'POST', version: POLAR_API_VERSION,
                body: { name: kind === 'first_month' ? 'Happier first-month referral' : 'Happier referral credit', type: 'fixed', duration: 'once',
                    amounts: { usd: amountCents }, products: productIds, max_redemptions: 1 },
            }));
            if (!parsed.success) throw new PolarRequestError('Invalid Polar referral discount response', null);
            return parsed.data.id;
        },
        async getReferralDiscountAmount(discountId, productId) {
            const parsed = z.object({
                type: z.literal('fixed'), duration: z.literal('once'),
                amounts: z.object({ usd: z.int().check(z.positive()) }),
                products: z.array(z.object({ id: z.string() })),
            }).safeParse(await request(`/v1/discounts/${encodeURIComponent(discountId)}`, { version: POLAR_API_VERSION }));
            if (!parsed.success) throw new PolarRequestError('Invalid Polar referral discount response', null);
            return parsed.data.products.some(product => product.id === productId) ? parsed.data.amounts.usd : null;
        },
        async setReferralDiscount(subscriptionId, discountId) {
            await request(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
                method: 'PATCH', version: POLAR_API_VERSION, body: { discount_id: discountId },
            });
        },
        async createCheckout({ accountId, productId, successUrl, amountCents, units, affonsoReferral, discountId }) {
            const parsed = PolarCheckoutSchema.safeParse(await request("/v1/checkouts/", {
                method: "POST",
                ...(units === undefined && !discountId ? {} : { version: POLAR_API_VERSION }),
                body: { products: [productId], external_customer_id: accountId,
                    metadata: { reference_id: accountId, ...(affonsoReferral ? { affonso_referral: affonsoReferral } : {}) },
                    success_url: successUrl, amount: amountCents, units,
                    ...(discountId ? { discount_id: discountId } : {}),
                    ...(discountId || affonsoReferral ? { allow_discount_codes: false } : {}) },
            }));
            if (!parsed.success) throw new PolarRequestError("Invalid Polar checkout response", null);
            return parsed.data;
        },
        createCustomerSession,
        createTeamCustomerSession: teamId => createCustomerSession(teamCustomerId(teamId)),
        async prepareTeamCustomer({ teamId, teamName, typedEmail, verifiedEmail }) {
            const externalId = teamCustomerId(teamId);
            const path = `/v1/customers/external/${encodeURIComponent(externalId)}`;
            const exists = async () => {
                try {
                    await request(path, { version: POLAR_API_VERSION });
                    return true;
                } catch (error) {
                    if (error instanceof PolarRequestError && error.status === 404) return false;
                    throw error;
                }
            };
            const known = await exists();
            if (known && (await listOrdersForTeam(teamId)).some(order => order.paid)) return "ready";
            const receiptEmail = typedEmail ?? verifiedEmail;
            if (!receiptEmail) return "receipt_email_required";
            if (known && !typedEmail) return "ready";
            if (known) {
                const owner = (await listAll(`${path}/members`, [], PolarMemberSchema, POLAR_API_VERSION)).find(member => member.role === "owner");
                if (!owner) throw new PolarRequestError("Polar Team customer has no owner", null);
                if (owner.email?.toLowerCase() === receiptEmail.toLowerCase()) return "ready";
                try {
                    await request(`/v1/customers/${encodeURIComponent(owner.customer_id)}/members/${encodeURIComponent(owner.id)}`,
                        { version: POLAR_API_VERSION, method: "PATCH", body: { email: receiptEmail } });
                    return "ready";
                } catch (error) {
                    if (error instanceof PolarRequestError && error.status === 422) return "receipt_email_refused";
                    throw error;
                }
            }
            try {
                // Polar allows one individual customer per e-mail; a Team customer only names it as its owner's.
                await request("/v1/customers/", { version: POLAR_API_VERSION, method: "POST",
                    body: { type: "team", external_id: externalId,
                        // Polar takes no web address as a name.
                        ...(/https?:\/\//i.test(teamName) ? {} : { name: teamName }), owner: { email: receiptEmail } } });
                return "ready";
            } catch (error) {
                if (!(error instanceof PolarRequestError) || error.status !== 422) throw error;
                // Another press at the same moment made it; otherwise Polar did not take the e-mail.
                return await exists() ? "ready" : "receipt_email_refused";
            }
        },
        async createTeamCheckout({ teamId, billingAccountId, productId, units, customerIp, affonsoReferral, discountId }) {
            const parsed = PolarCheckoutSchema.safeParse(await request("/v1/checkouts/", {
                version: POLAR_API_VERSION, method: "POST",
                body: { products: [productId], units, external_customer_id: teamCustomerId(teamId),
                    metadata: { team_id: teamId, billing_account_id: billingAccountId,
                        ...(affonsoReferral ? { affonso_referral: affonsoReferral } : {}) },
                    customer_ip_address: customerIp,
                    ...(discountId ? { discount_id: discountId } : {}),
                    ...(discountId || affonsoReferral ? { allow_discount_codes: false } : {}) },
            }));
            if (!parsed.success) throw new PolarRequestError("Invalid Polar Team checkout response", null);
            return { url: parsed.data.url, checkoutId: parsed.data.id };
        },
        changeTeamSubscriptionUnits: changeSubscriptionUnits,
        async changeSubscriptionProduct(subscriptionId, productId, proration) {
            await request(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
                version: POLAR_API_VERSION, method: "PATCH",
                body: { product_id: productId, proration_behavior: proration },
            });
        },
        async resumeSubscription(subscriptionId) {
            await request(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
                version: POLAR_API_VERSION, method: "PATCH", body: { cancel_at_period_end: false },
            });
        },
        async clearPendingSubscriptionUpdate(subscriptionId) {
            await request(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
                version: POLAR_API_VERSION, method: "PATCH", body: { pending_update: null },
            });
        },
        changeSubscriptionUnits,
        async revokeSubscription(subscriptionId) {
            await request(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
                version: POLAR_API_VERSION, method: "DELETE",
            });
        },
        async cancelSubscriptionAtPeriodEnd(subscriptionId) {
            await request(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
                version: POLAR_API_VERSION, method: "PATCH", body: { cancel_at_period_end: true },
            });
        },
    };
}

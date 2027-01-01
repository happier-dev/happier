import { randomUUID } from "node:crypto";

export const productId = "34c6bbff-168b-45a7-a383-d9a54ea1cdad";
export const managedServersProductId = "7d0a6a0e-6f43-4a53-9e0a-0f1b7a0c9d11";
export const serverMonitorsProductId = "7d0a6a0e-6f43-4a53-9e0a-0f1b7a0c9d12";
export const signingKey = Buffer.from("team-journey-webhook-signing-key");
export const DAY_MS = 86_400_000;
export const PERIOD_MS = 30 * DAY_MS;
export const SEAT_CENTS = 2400;

type Charge = Readonly<{ reason: string; amount: number; paid: boolean }>;
type Subscription = {
    id: string; teamId: string; status: string; units: number; pendingUnits: number | null;
    start: number; end: number; cancelAtPeriodEnd: boolean; payerId: string; startedAt: number; endedAt: number | null;
    recurringIntervalCount?: number;
};
type Customer = { readonly id: string; readonly externalId: string; email: string; readonly team: boolean; readonly name: string | null };
type Order = Charge & Readonly<{ refunded?: true; id: string; teamId: string; subscriptionId: string; checkoutId: string | null; createdAt: number; payerId: string }>;

/**
 * Polar as the Team flow sees it. The rules follow Polar's own subscription service: an ending
 * subscription refuses unit changes, `invoice` charges the rest of the period or changes nothing,
 * and `prorate` (the organization default) puts that amount on the next bill.
 */
export function createPolarSimulator() {
    const checkouts = new Map<string, { teamId: string; payerId: string; units: number; paid: boolean }>();
    /** One individual customer per e-mail; a customer of type team only names its owner's e-mail. */
    const customers: Customer[] = [];
    /** Customers with a running plan of their own: the organization allows one running subscription per customer. */
    const personalPlans = new Set<string>();
    /** Always-On extras a person pays for themselves. */
    const extras: { id: string; accountId: string; productId: string; units: number; status: string; start: number; end: number }[] = [];
    let openExtraCheckout: { accountId: string; productId: string; units: number } | null = null;
    const personalOrders: { id: string; accountId: string; customerId: string }[] = [];
    const customerOf = (externalId: string) => customers.find(item => item.externalId === externalId);
    const teamCustomer = (teamId: string) => customerOf(`team:${teamId}`)?.id ?? null;
    const subscriptions: Subscription[] = [];
    const orders: Order[] = [];
    const nextBill = new Map<string, number>();
    const state = { cardRefused: false, unitChangesDown: false, unitAnswersLost: false, unitAnswersCutOff: false, ordersDown: false, teamListDown: false, customerRefused: false, unlistedSubscriptionId: null as string | null };
    /** Runs once, after Polar answered the first unit change and before the Home hears it. */
    let duringUnitChange: (() => Promise<void>) | null = null;
    let duringSubscriptionLookup: (() => Promise<void>) | null = null;
    let beforeReduction: (() => Promise<void>) | null = null;
    /** Customer lookups that wait for each other, so two presses see the same moment. */
    let customerLookups: { expected: number; arrived: number; all: Promise<void>; open: () => void } | null = null;
    let unitChangeAttempts = 0;
    const teamReads = { checkouts: 0, orders: 0, subscriptions: 0 };
    const order = (subscription: Subscription, reason: string, amount: number, paid: boolean, checkoutId: string | null = null) => {
        orders.push({ id: randomUUID(), teamId: subscription.teamId, subscriptionId: subscription.id, checkoutId,
            reason, amount, paid, createdAt: Date.now(), payerId: subscription.payerId });
    };
    const live = (teamId: string) => {
        const found = subscriptions.find(item => item.teamId === teamId && item.status !== "canceled");
        if (!found) throw new Error("No live Team subscription");
        return found;
    };
    const page = (items: readonly object[]) => Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
    const projectSubscription = (item: Subscription) => ({
        id: item.id, product_id: productId, status: item.status, units: item.units, recurring_interval: "month",
        recurring_interval_count: item.recurringIntervalCount ?? 1, amount: item.units * SEAT_CENTS, currency: "usd", customer_id: teamCustomer(item.teamId),
        current_period_start: new Date(item.start).toISOString(), current_period_end: new Date(item.end).toISOString(),
        cancel_at_period_end: item.cancelAtPeriodEnd, pending_update: item.pendingUnits === null ? null : { units: item.pendingUnits },
        started_at: new Date(item.startedAt).toISOString(), ended_at: item.endedAt === null ? null : new Date(item.endedAt).toISOString(),
        metadata: { team_id: item.teamId, billing_account_id: item.payerId }, product: { metadata: { happier_kind: "team" } },
    });
    const patch = (item: Subscription, body: Record<string, unknown>): Response => {
        if (typeof body.cancel_at_period_end === "boolean") {
            if (body.cancel_at_period_end === item.cancelAtPeriodEnd) return new Response(null, { status: 403 });
            item.cancelAtPeriodEnd = body.cancel_at_period_end;
        } else if (typeof body.units === "number") {
            if (item.cancelAtPeriodEnd) return new Response(null, { status: 403 });
            if (body.proration_behavior === "next_period") {
                item.pendingUnits = body.units;
            } else {
                const remaining = (item.end - Date.now()) / (item.end - item.start);
                const amount = Math.round((body.units - item.units) * SEAT_CENTS * remaining);
                if (body.proration_behavior === "invoice" && amount > 0) {
                    if (state.cardRefused) return new Response(null, { status: 402 });
                    order(item, "subscription_update", amount, true);
                } else if (amount !== 0) {
                    nextBill.set(item.id, (nextBill.get(item.id) ?? 0) + amount);
                }
                item.units = body.units;
                item.pendingUnits = null;
            }
        }
        return Response.json(projectSubscription(item));
    };
    const fetchImpl: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        const [, , resource, id] = url.pathname.split("/");
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const teamId = url.searchParams.get("metadata[team_id]");
        if (resource === "customers" && init?.method === "POST") {
            const taken = customerOf(body.external_id) !== undefined
                || (body.type !== "team" && customers.some(item => !item.team && item.email === body.email));
            // Polar takes no web address as a customer's name.
            if (/https?:\/\//i.test(body.name ?? "")) return new Response(null, { status: 422 });
            if (state.customerRefused || taken || !(body.type === "team" ? body.owner?.email : body.email)) return new Response(null, { status: 422 });
            const created = { id: randomUUID(), externalId: body.external_id, email: body.owner?.email ?? body.email,
                team: body.type === "team", name: body.name ?? null };
            customers.push(created);
            return Response.json({ id: created.id, external_id: created.externalId }, { status: 201 });
        }
        if (resource === "customers" && url.pathname.includes("/members")) {
            const [, , , , key, , memberId] = url.pathname.split("/");
            const found = id === "external" ? customerOf(decodeURIComponent(key)) : customers.find(item => item.id === id);
            if (!found) return new Response(null, { status: 404 });
            if (init?.method === "PATCH") {
                if (url.pathname !== `/v1/customers/${found.id}/members/owner-${found.id}` || memberId === "") return new Response(null, { status: 404 });
                if (state.customerRefused) return new Response(null, { status: 422 });
                found.email = body.email;
            }
            const member = { id: `owner-${found.id}`, customer_id: found.id, email: found.email, role: "owner" };
            return init?.method === "PATCH" ? Response.json(member) : page([member]);
        }
        if (resource === "customers") {
            const found = customerOf(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
            const together = customerLookups;
            if (together && together.arrived < together.expected) {
                together.arrived += 1;
                if (together.arrived === together.expected) together.open();
                await together.all;
            }
            return found ? Response.json({ id: found.id, external_id: found.externalId }) : new Response(null, { status: 404 });
        }
        if (resource === "customer-sessions") {
            const found = customerOf(body.external_customer_id);
            return found ? Response.json({ customer_portal_url: `https://polar.sh/portal/${found.id}` })
                : Response.json({ detail: [{ loc: ["body", "external_customer_id"], msg: "Customer does not exist." }] }, { status: 422 });
        }
        if (resource === "checkouts" && init?.method === "POST" && body.metadata.reference_id) {
            openExtraCheckout = { accountId: body.metadata.reference_id, productId: body.products[0], units: body.units };
            return Response.json({ id: randomUUID(), url: "https://buy.polar.sh/extra" });
        }
        if (resource === "checkouts" && init?.method === "POST") {
            const checkoutId = randomUUID();
            checkouts.set(checkoutId, { teamId: body.metadata.team_id, payerId: body.metadata.billing_account_id, units: body.units, paid: false });
            return Response.json({ id: checkoutId, url: `https://buy.polar.sh/${checkoutId}` });
        }
        if (resource === "checkouts" && id) {
            teamReads.checkouts++;
            const checkout = checkouts.get(id);
            if (!checkout) return new Response(null, { status: 404 });
            return Response.json({ status: checkout.paid ? "succeeded" : "open", product_id: productId,
                external_customer_id: `team:${checkout.teamId}`, customer_id: teamCustomer(checkout.teamId) });
        }
        const extra = resource === "subscriptions" && id ? extras.find(item => item.id === id && item.status === "active") : undefined;
        if (extra && init?.method === "DELETE") {
            extra.status = "canceled";
            return Response.json({ id });
        }
        if (resource === "subscriptions" && id) {
            const item = subscriptions.find(candidate => candidate.id === id);
            if (!item || item.status === "canceled") return new Response(null, { status: 404 });
            if (init?.method === "PATCH") {
                if (typeof body.units !== "number") return patch(item, body);
                unitChangeAttempts += 1;
                if (state.unitChangesDown) return new Response(null, { status: 503 });
                if (body.proration_behavior === "next_period") {
                    const held = beforeReduction;
                    beforeReduction = null;
                    await held?.();
                }
                const answer = patch(item, body);
                const interleaved = duringUnitChange;
                duringUnitChange = null;
                await interleaved?.();
                if (state.unitAnswersCutOff) return new Response('{"id":', { status: 200 });
                return state.unitAnswersLost ? new Response(null, { status: 504 }) : answer;
            }
        }
        const extraOwner = url.searchParams.get("metadata[reference_id]");
        if (resource === "subscriptions" && extraOwner) return page(extras.filter(item => item.accountId === extraOwner).map(item => ({
            id: item.id, product_id: item.productId, status: item.status, units: item.units, recurring_interval: "month",
            recurring_interval_count: 1, started_at: new Date(item.start).toISOString(), cancel_at_period_end: false,
            current_period_end: new Date(item.end).toISOString(), metadata: { reference_id: item.accountId }, product: { metadata: {} },
        })));
        if (teamId && (resource === "orders" || resource === "subscriptions")) teamReads[resource]++;
        if (resource === "subscriptions" && state.teamListDown) return new Response(null, { status: 503 });
        if (resource === "subscriptions") {
            if (teamId) {
                const answer = page(subscriptions.filter(item => item.teamId === teamId && item.id !== state.unlistedSubscriptionId).map(projectSubscription));
                const interleaved = duringSubscriptionLookup;
                duringSubscriptionLookup = null;
                await interleaved?.();
                return answer;
            }
            const products = url.searchParams.getAll("product_id");
            const statuses = url.searchParams.getAll("status");
            return page(products.includes(productId)
                ? subscriptions.filter(item => statuses.includes(item.status)).map(projectSubscription)
                : []);
        }
        if (resource === "orders" && state.ordersDown) return new Response(null, { status: 503 });
        const accountId = url.searchParams.get("metadata[reference_id]");
        if (resource === "orders" && accountId) return page(personalOrders.filter(item => item.accountId === accountId).map(item => ({
            id: item.id, status: "paid", paid: true, product_id: randomUUID(), net_amount: 900, currency: "usd",
            created_at: new Date().toISOString(), customer_id: item.customerId, customer: { external_id: accountId },
            metadata: { reference_id: accountId },
        })));
        if (resource === "orders") return page(orders.filter(item => item.teamId === teamId).map(item => ({
            id: item.id, status: item.refunded ? "refunded" : item.paid ? "paid" : "pending", paid: item.paid,
            product_id: productId, net_amount: item.amount, refunded_amount: item.refunded ? item.amount : 0,
            currency: "usd", created_at: new Date(item.createdAt).toISOString(), checkout_id: item.checkoutId,
            subscription_id: item.subscriptionId, billing_reason: item.reason, customer_id: teamCustomer(item.teamId),
            customer: { external_id: `team:${item.teamId}` }, metadata: { team_id: item.teamId, billing_account_id: item.payerId },
            product: { metadata: { happier_kind: "team" } },
        })));
        if (resource === "discounts") return Response.json({ id: randomUUID() });
        return page([]);
    };
    return {
        state, fetchImpl, live, teamReads,
        seedOrderHistory(teamId: string, count: number) {
            for (let index = 0; index < count; index++) order(live(teamId), "subscription_cycle", SEAT_CENTS, true);
        },
        holdCustomerLookupsUntil(expected: number) {
            const gate = Promise.withResolvers<void>();
            customerLookups = { expected, arrived: 0, all: gate.promise, open: gate.resolve };
        },
        payExtra() {
            if (!openExtraCheckout) throw new Error("No open checkout for an extra");
            extras.push({ ...openExtraCheckout, id: randomUUID(), status: "active", start: Date.now(), end: Date.now() + PERIOD_MS });
            openExtraCheckout = null;
        },
        runningExtras: (accountId: string) => extras.filter(item => item.accountId === accountId && item.status === "active")
            .map(({ productId, units }) => ({ productId, units })),
        teamCustomers: (teamId: string) => customers.filter(item => item.externalId === `team:${teamId}`),
        /** The person bought a plan for themselves with this e-mail. */
        addPersonalCustomer(accountId: string, email: string, running: boolean) {
            if (customers.some(item => !item.team && item.email === email)) throw new Error("The e-mail has a customer already");
            const id = randomUUID();
            customers.push({ id, externalId: accountId, email, team: false, name: null });
            if (running) personalPlans.add(id);
            personalOrders.push({ id: randomUUID(), accountId, customerId: id });
            return id;
        },
        unitChangeAttempts: () => unitChangeAttempts,
        interleaveNextUnitChange(run: () => Promise<void>) { duringUnitChange = run; },
        interleaveNextSubscriptionLookup(run: () => Promise<void>) { duringSubscriptionLookup = run; },
        interleaveBeforeNextReduction(run: () => Promise<void>) { beforeReduction = run; },
        reverseSubscriptionList() { subscriptions.reverse(); },
        addNonMonthlyObligation(teamId: string) {
            const item = { ...live(teamId), id: randomUUID(), units: 8, recurringIntervalCount: 12 };
            subscriptions.push(item);
            return item;
        },
        /** What this Team's card was charged, in order. */
        charges: (teamId: string): Charge[] => orders.filter(item => item.teamId === teamId)
            .map(({ reason, amount, paid }) => ({ reason, amount, paid })),
        owedOnNextBill: (teamId: string) => nextBill.get(live(teamId).id) ?? 0,
        pay(checkoutId: string) {
            const checkout = checkouts.get(checkoutId);
            if (!checkout) throw new Error("Unknown checkout");
            // Without a customer of its own the checkout falls to whoever already has the payer's e-mail.
            const customerId = teamCustomer(checkout.teamId) ?? customers.find(item => !item.team)?.id;
            if (customerId && personalPlans.has(customerId)) throw new Error("You already have an active subscription");
            checkout.paid = true;
            const subscription: Subscription = { id: randomUUID(), teamId: checkout.teamId, status: "active", units: checkout.units,
                pendingUnits: null, start: Date.now(), end: Date.now() + PERIOD_MS, cancelAtPeriodEnd: false, payerId: checkout.payerId, startedAt: Date.now(), endedAt: null };
            subscriptions.push(subscription);
            order(subscription, "subscription_create", checkout.units * SEAT_CENTS, true, checkoutId);
            return subscription;
        },
        refundCheckout(checkoutId: string) {
            const index = orders.findIndex(item => item.checkoutId === checkoutId && item.paid);
            if (index < 0) throw new Error("No paid order for checkout");
            orders[index] = { ...orders[index], refunded: true };
        },
        /** Half of the paid month is over. */
        reachMidPeriod(teamId: string) {
            const item = live(teamId);
            item.start = Date.now() - PERIOD_MS / 2;
            item.end = Date.now() + PERIOD_MS / 2;
        },
        reachPeriodEnd(teamId: string) {
            const item = live(teamId);
            if (item.cancelAtPeriodEnd) {
                item.status = "canceled";
                item.end = item.endedAt = Date.now();
                return;
            }
            item.units = item.pendingUnits ?? item.units;
            item.pendingUnits = null;
            item.start = Date.now();
            item.end = Date.now() + PERIOD_MS;
            item.status = state.cardRefused ? "past_due" : "active";
            order(item, "subscription_cycle", item.units * SEAT_CENTS + (nextBill.get(item.id) ?? 0), !state.cardRefused);
            nextBill.delete(item.id);
        },
        payOpenBill(teamId: string) {
            const index = orders.findIndex(item => item.teamId === teamId && !item.paid);
            orders[index] = { ...orders[index], paid: true };
            live(teamId).status = "active";
        },
    };
}

import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';
import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import type { AuthEmailDelivery } from '@/app/auth/email/authEmailDelivery';
import { readAccountVerifiedMailboxInTx } from '@/app/auth/verifiedMailboxEvidence';
import { DEFAULT_PLAN_RETURN_URL } from '@/app/plans/planReturnUrl';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';

import type { PolarSubscription } from './polarClient';
import { readPolarAccountPlanFacts } from './polarProductFacts';

const DAY_MS = 86_400_000;
const RENEWAL_NOTICE_LEAD_DAYS = 30;
// California Business and Professions Code § 17602(c)(2).
const ANNUAL_RENEWAL_NOTICE_MINIMUM_DAYS = 15;

export function isYearlyPlusRenewalNoticeDue(periodEndMs: number, nowMs: number): boolean {
    const remaining = periodEndMs - nowMs;
    return remaining <= RENEWAL_NOTICE_LEAD_DAYS * DAY_MS && remaining >= ANNUAL_RENEWAL_NOTICE_MINIMUM_DAYS * DAY_MS;
}

// The daily billing lease supplies a single sender. Keep the last sent period of each
// current subscription in the Account's existing billing cache entry.
export const yearlyPlusRenewalReceiptKey = (accountId: string): string => `billing.yearly-plus-notice.v1:${accountId}`;

type YearlyRenewal = Readonly<{ subscriptionId: string; endsAtMs: number }>;

export function readYearlyPlusRenewalReceipts(value: string | undefined, renewals: readonly YearlyRenewal[]): Map<string, number> {
    if (!value) return new Map();
    if (!value.startsWith('{')) {
        // Older receipts carried only the period. Apply it when it names one obligation.
        const matches = renewals.filter(({ endsAtMs }) => value === String(endsAtMs));
        return new Map(matches.length === 1 ? [[matches[0].subscriptionId, matches[0].endsAtMs]] : []);
    }
    let periods: unknown;
    try {
        periods = JSON.parse(value);
    } catch {
        return new Map();
    }
    if (!periods || typeof periods !== 'object') return new Map();
    return new Map(renewals.flatMap(({ subscriptionId }) => {
        const period = Object.hasOwn(periods, subscriptionId) ? Reflect.get(periods, subscriptionId) : undefined;
        return typeof period === 'number' ? [[subscriptionId, period] as const] : [];
    }));
}

export async function deliverYearlyPlusRenewalNotice(input: Readonly<{
    accountId: string;
    subscriptions: readonly PolarSubscription[];
    config: PlansConfigV1;
    mailDelivery: AuthEmailDelivery;
}>): Promise<void> {
    const { accountId, subscriptions, config, mailDelivery } = input;
    const renewals = subscriptions.flatMap(subscription => {
        if (readPolarAccountPlanFacts(subscription, config.plans)?.interval !== 'year') return [];
        const endsAtMs = Date.parse(subscription.current_period_end ?? '');
        return Number.isFinite(endsAtMs) ? [{ subscription, subscriptionId: subscription.id, endsAtMs }] : [];
    });
    const now = Date.now();
    const due = renewals.filter(({ subscription, endsAtMs }) => {
        const pendingProduct = subscription.pending_update?.product_id;
        return subscription.status === 'active' && !subscription.cancel_at_period_end
            && (!pendingProduct || pendingProduct === subscription.product_id)
            && isYearlyPlusRenewalNoticeDue(endsAtMs, now);
    });
    if (due.length === 0) return;

    const key = yearlyPlusRenewalReceiptKey(accountId);
    const receipt = await db.simpleCache.findUnique({ where: { key }, select: { value: true } });
    const sent = readYearlyPlusRenewalReceipts(receipt?.value, renewals);
    for (const { subscription, subscriptionId, endsAtMs } of due) {
        if (sent.get(subscriptionId) === endsAtMs) continue;

        // Server-written subscription metadata identifies the Account, even for a reused Polar customer.
        const { amount, currency, customer } = subscription;
        if (amount == null || !Number.isSafeInteger(amount) || amount < 0 || !currency || !/^[a-z]{3}$/i.test(currency)) {
            log({ module: 'billing', level: 'warn', reason: 'price_unavailable' }, 'Yearly Plus renewal notice pending');
            continue;
        }
        const to = normalizeVerifiedEmail(customer?.email ?? '') ?? await inReadSnapshot(
            tx => readAccountVerifiedMailboxInTx(tx, accountId), { singleStatementRead: true },
        );
        if (!to) {
            log({ module: 'billing', level: 'warn', reason: 'no_billing_address' }, 'Yearly Plus renewal notice pending');
            continue;
        }
        const result = await mailDelivery.deliver({
            kind: 'yearly_plus_renewal_notice', to, amountMinor: amount, currency,
            renewsAt: new Date(endsAtMs), manageUrl: DEFAULT_PLAN_RETURN_URL,
        });
        if (result.status !== 'sent') {
            log({ module: 'billing', level: 'warn', reason: result.reason }, 'Yearly Plus renewal notice pending');
            continue;
        }
        sent.set(subscriptionId, endsAtMs);
        const value = JSON.stringify(Object.fromEntries(sent));
        await inTx(async tx => {
            if (!await tx.account.findUnique({ where: { id: accountId }, select: { id: true } })) return;
            await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
        }, { isolationLevel: 'Serializable' });
    }
}

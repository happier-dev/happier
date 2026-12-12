import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';
import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import type { AuthEmailDelivery } from '@/app/auth/email/authEmailDelivery';
import { readAccountVerifiedMailboxInTx } from '@/app/auth/verifiedMailboxEvidence';
import { DEFAULT_PLAN_RETURN_URL } from '@/app/plans/planReturnUrl';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';

import { selectPolarAccountPlanSubscription } from './accountPlanSubscription';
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

// The daily billing lease supplies a single sender. Keep only the last sent
// subscription period per Account, using the existing billing cache and erasure.
export const yearlyPlusRenewalReceiptKey = (accountId: string): string => `billing.yearly-plus-notice.v1:${accountId}`;

export async function deliverYearlyPlusRenewalNotice(input: Readonly<{
    accountId: string;
    subscriptions: readonly PolarSubscription[];
    config: PlansConfigV1;
    env: NodeJS.ProcessEnv;
    mailDelivery: AuthEmailDelivery;
}>): Promise<void> {
    const { accountId, subscriptions, config, env, mailDelivery } = input;
    const found = selectPolarAccountPlanSubscription(subscriptions, config, env);
    if (found.status !== 'single') return;
    const { subscription } = found;
    const plan = readPolarAccountPlanFacts(subscription, config.plans);
    const pendingProduct = subscription.pending_update?.product_id;
    if (plan?.interval !== 'year' || subscription.status !== 'active' || subscription.cancel_at_period_end
        || (pendingProduct && pendingProduct !== subscription.product_id)) return;
    const endsAt = Date.parse(subscription.current_period_end ?? '');
    if (!isYearlyPlusRenewalNoticeDue(endsAt, Date.now())) return;

    const key = yearlyPlusRenewalReceiptKey(accountId);
    const value = String(endsAt);
    const receipt = await db.simpleCache.findUnique({ where: { key }, select: { value: true } });
    if (receipt?.value === value) return;

    const { amount, currency, customer } = subscription;
    if (amount == null || !Number.isSafeInteger(amount) || amount < 0 || !currency || !/^[a-z]{3}$/i.test(currency)) {
        log({ module: 'billing', level: 'warn', reason: 'price_unavailable' }, 'Yearly Plus renewal notice pending');
        return;
    }
    if (customer?.external_id && customer.external_id !== accountId) {
        log({ module: 'billing', level: 'warn', reason: 'customer_mismatch' }, 'Yearly Plus renewal notice pending');
        return;
    }
    const to = normalizeVerifiedEmail(customer?.email ?? '') ?? await inReadSnapshot(
        tx => readAccountVerifiedMailboxInTx(tx, accountId), { singleStatementRead: true },
    );
    if (!to) {
        log({ module: 'billing', level: 'warn', reason: 'no_billing_address' }, 'Yearly Plus renewal notice pending');
        return;
    }
    const result = await mailDelivery.deliver({
        kind: 'yearly_plus_renewal_notice', to, amountMinor: amount, currency,
        renewsAt: new Date(endsAt), manageUrl: DEFAULT_PLAN_RETURN_URL,
    });
    if (result.status !== 'sent') {
        log({ module: 'billing', level: 'warn', reason: result.reason }, 'Yearly Plus renewal notice pending');
        return;
    }
    await inTx(async tx => {
        if (!await tx.account.findUnique({ where: { id: accountId }, select: { id: true } })) return;
        await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
    }, { isolationLevel: 'Serializable' });
}

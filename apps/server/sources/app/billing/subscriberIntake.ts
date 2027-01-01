import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import type { Tx } from '@/storage/inTx';

import { recordSubscriberPeriodInTx, type PaidSubscriptionFacts, type SubscriberSubjectKind } from './subscriberPeriods';

export const TEAM_SUBSCRIBER_OFFER_ID = 'team';

export type SubscriberTerm = Readonly<{ planId: string; endsAt: Date | null }>;
type Offer = Readonly<{ kind: SubscriberSubjectKind; planId: string; cap: number | null | undefined }>;

const liveTermsAt = (now: Date) => ({ OR: [{ endsAt: null }, { endsAt: { gt: now } }] });

export function isOccupyingPolarSubscription(status: string): boolean {
    return status === 'active' || status === 'trialing';
}

export function isNewAccountSubscriberIntake(
    plans: PlansConfigV1['plans'],
    targetPlanId: string,
    currentPlanId: string | undefined,
): boolean {
    const currentRank = plans.findIndex(plan => plan.id === currentPlanId);
    const targetRank = plans.findIndex(plan => plan.id === targetPlanId);
    return currentRank === -1 || currentRank < targetRank;
}

function extendsOccupancy(previous: Date | null | undefined, endsAt: Date | null): boolean {
    return previous === undefined || (previous !== null && (endsAt === null || endsAt > previous));
}

/** The provider snapshot writer replaces only the verified billing subject's terms, and records when it starts and stops paying. */
export async function writeSubscriberTermsInTx(
    tx: Tx, kind: SubscriberSubjectKind, subjectId: string, terms: readonly SubscriberTerm[], paid: PaidSubscriptionFacts, now: Date,
) {
    const byPlan = new Map<string, Date | null>();
    for (const { planId, endsAt } of terms) {
        const previous = byPlan.get(planId);
        if (extendsOccupancy(previous, endsAt)) {
            byPlan.set(planId, endsAt);
        }
    }
    const subject = { subjectKind: kind, subjectId };
    await tx.planSubscriberOccupancy.deleteMany({ where: subject });
    if (byPlan.size > 0) {
        await tx.planSubscriberOccupancy.createMany({
            data: [...byPlan].map(([planId, endsAt]) => ({ ...subject, planId, endsAt })),
        });
    }
    await recordSubscriberPeriodInTx(tx, kind, subjectId, paid, now);
}

/** Extend a verified term without displacing another subscription's longer term for the same offer. */
export async function extendSubscriberTermInTx(
    tx: Tx, subjectKind: SubscriberSubjectKind, subjectId: string, { planId, endsAt }: SubscriberTerm,
): Promise<void> {
    const subject = { subjectKind, subjectId, planId };
    const where = { subjectKind_subjectId_planId: subject };
    const occupied = await tx.planSubscriberOccupancy.findUnique({ where, select: { endsAt: true } });
    if (extendsOccupancy(occupied?.endsAt, endsAt)) {
        await tx.planSubscriberOccupancy.upsert({ where, create: { ...subject, endsAt }, update: { endsAt } });
    }
}

/** Apply one confirmed plan change and preserve terms from the other subscriptions. */
export async function writeConfirmedAccountSubscriberPlanChangeInTx(
    tx: Tx, accountId: string, change: Readonly<{
        formerOffer?: Readonly<{ planId: string; replacement?: Readonly<{ previousEnd: Date; endsAt: Date }> }>;
        term: SubscriberTerm | null;
        paidPlan: PaidSubscriptionFacts['plan'];
    }>, now: Date,
): Promise<void> {
    const subject = { subjectKind: 'account', subjectId: accountId };
    if (change.formerOffer) {
        const { planId, replacement } = change.formerOffer;
        if (replacement) {
            // A different deadline can belong to another subscription.
            await tx.planSubscriberOccupancy.updateMany({
                where: { ...subject, planId, endsAt: replacement.previousEnd }, data: { endsAt: replacement.endsAt },
            });
        } else {
            await tx.planSubscriberOccupancy.deleteMany({ where: { ...subject, planId } });
        }
    }
    if (change.term) {
        await extendSubscriberTermInTx(tx, 'account', accountId, change.term);
    }
    if (change.paidPlan) {
        await recordSubscriberPeriodInTx(tx, 'account', accountId, { plan: change.paidPlan, endedAt: null }, now);
    }
}

/** One deadline-aware count from the read snapshot used by checkout and both offer projections. */
export async function readSubscriberIntakeInTx(tx: Tx, offers: readonly Offer[], now: Date) {
    const positiveCaps = offers.filter(({ cap }) => typeof cap === 'number' && cap > 0);
    const counts = positiveCaps.length > 0 ? await tx.planSubscriberOccupancy.groupBy({
        by: ['subjectKind', 'planId'],
        where: { AND: [
            { OR: positiveCaps.map(({ kind, planId }) => ({ subjectKind: kind, planId })) },
            liveTermsAt(now),
        ] },
        _count: { _all: true },
    }) : [];
    const availability = new Map<SubscriberSubjectKind, Map<string, boolean>>();
    for (const { kind, planId, cap } of offers) {
        if (typeof cap !== 'number') continue;
        const byPlan = availability.get(kind) ?? new Map<string, boolean>();
        const count = counts.find(row => row.subjectKind === kind && row.planId === planId)?._count._all ?? 0;
        byPlan.set(planId, count >= cap);
        availability.set(kind, byPlan);
    }
    return {
        account: (planId: string) => availability.get('account')?.get(planId),
        team: availability.get('team')?.get(TEAM_SUBSCRIBER_OFFER_ID),
    };
}

export async function readSubscriberOffersInTx(tx: Tx, config: PlansConfigV1 | null, now: Date, accountId?: string) {
    const plans = config?.plans ?? [];
    const availability = await readSubscriberIntakeInTx(tx, [
        ...plans.map(({ id, maxActiveSubscribers }) => ({
            kind: 'account' as const, planId: id, cap: maxActiveSubscribers,
        })),
        { kind: 'team', planId: TEAM_SUBSCRIBER_OFFER_ID, cap: config?.teams?.maxActiveSubscribers },
    ], now);
    if (!accountId || !plans.some(plan => availability.account(plan.id) === true)) return availability;

    const terms = await tx.planSubscriberOccupancy.findMany({
        where: { subjectKind: 'account', subjectId: accountId, ...liveTermsAt(now) },
        select: { planId: true },
    });
    for (let index = plans.length - 1; index >= 0; index--) {
        const currentPlan = plans[index];
        if (!currentPlan || !terms.some(term => term.planId === currentPlan.id)) continue;
        return {
            ...availability,
            account(planId: string) {
                const full = availability.account(planId);
                return full === true && !isNewAccountSubscriberIntake(plans, planId, currentPlan.id) ? false : full;
            },
        };
    }
    return availability;
}
